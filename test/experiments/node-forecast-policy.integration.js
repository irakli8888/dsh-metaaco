import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { learningTasks } from '../../examples/learning-tasks/index.js'
import { learningReferenceFiles } from '../fixtures/learning-reference.js'
import { runScenarioTraining } from '../../src/experiments/scenario-training.js'
import { createScenarioRuntime } from '../../src/experiments/scenario-runtime.js'
import { prepareScenarioJob, planScenarioJob, runScenarioJob } from '../../src/experiments/scenario-study.js'
import { ADAPTIVE_NODE_FORECAST_ID, createNodeForecastPolicy } from '../../src/experiments/node-forecast-policy.js'
import { calibrationCompatibility, summarizeNodeCalibration } from '../../src/experiments/node-calibration.js'
import { hash } from '../../src/selector/contracts.js'
import { StrategyBank } from '../../src/bank/index.js'
import { seededIndex } from '../../src/selector/index.js'

const candidate = JSON.parse(await readFile(new URL('../../docs/research/data/node-priors-legacy-v1.json', import.meta.url), 'utf8'))
const getJSON = async path => JSON.parse(await readFile(path, 'utf8'))

function syntheticRuntime({ failFirst = false, slowImplement = false } = {}) {
  return args => createScenarioRuntime({ ...args, scenario: args.task, componentIds: args.job.componentIds, limits: args.job.limits,
    key: 'synthetic-only', fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body), prompt = body.messages[0].content
      const d = JSON.parse(prompt.match(/Response discriminator: (\{[^\n]+?\})\./)[1])
      const reply = { ...d, revision: 'fixture' }, code = learningReferenceFiles[args.task.request.taskId]
      if (d.kind === 'architecture') reply.components = [{ id: 'a', files: ['app.cjs'], contract: 'Implement public factory' },
        { id: 'b', files: ['b.cjs'], contract: 'Optional helpers' }, { id: 'c', files: ['c.cjs'], contract: 'Optional helpers' }]
      else if (prompt.includes('Your component is ')) {
        const id = prompt.match(/Your component is ([abc])\./)[1]
        reply.files = id === 'a' ? { 'app.cjs': code } : { [id + '.cjs']: 'module.exports={};' }
      } else if (prompt.includes('Return analysis.md only.')) reply.files = { 'analysis.md': 'Fixture analysis' }
      else if (prompt.includes('Return review.md only.')) reply.files = { 'review.md': 'Fixture review' }
      else if (prompt.includes('Suggest additional checks in test-plan.md.')) reply.files = { 'test-plan.md': 'Fixture plan' }
      else {
        const implementing = prompt.includes('Implement the task. Choose the internal architecture yourself.')
        if (slowImplement && implementing && body.model === 'deepseek-flash') await delay(1300)
        reply.files = { 'app.cjs': failFirst && args.seed === 7 && args.round === 0 && implementing ? 'exports.version=()=>1' : code }
      }
      return { ok: true, json: async () => ({ model: body.model,
        usage: { prompt_tokens: 10, prompt_cache_miss_tokens: 10, prompt_cache_hit_tokens: 0, completion_tokens: 10, total_tokens: 20 },
        choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }) }
    } })
}

test('real Harness updates node forecasts from successful and failed sealed train attempts and isolates seed histories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'adaptive-node-training-'))
  try {
    const [task] = await learningTasks()
    const result = await runScenarioTraining({ tasks: [task], seeds: [7, 11], rounds: 2, out: root+'/study',
      budgetMicrounits: 5000000, allowLlm: true, protocol: ADAPTIVE_NODE_FORECAST_ID, nodePriorArtifact: candidate,
      evaluationDockerImage: process.env.TEST_EVALUATION_IMAGE, createRuntime: syntheticRuntime({ failFirst: true }) })
    assert.equal(result.rows.length, 4)
    assert.equal(result.rows.find(r => r.seed === 7 && r.round === 0).state, 'failed')
    assert.ok(result.rows.filter(r => !(r.seed === 7 && r.round === 0)).every(r => r.state === 'succeeded'))
    const decisions = new Map()
    for (const row of result.rows) decisions.set(row.attemptId, await getJSON(join(root,'study','decisions',row.attemptId+'.json')))
    const exported = (await readFile(join(root,'study','bank-export.jsonl'),'utf8')).trim().split('\n').map(JSON.parse)
    const attempts = new Map(exported.filter(r => r.type === 'attempt').map(r => [r.value.attemptId,r.value]))
    for (const seed of [7,11]) {
      const first = decisions.get(`s${seed}-r0-t0`), next = decisions.get(`s${seed}-r1-t0`)
      const initial = first.planned.nodeForecastPolicy, updated = next.planned.nodeForecastPolicy
      assert.equal(initial.history.observations.length, 0)
      assert.deepEqual(updated.history.attemptIds, [first.attemptId])
      assert.ok(updated.history.observations.length > 0)
      assert.ok(updated.history.observations.every(o => o.attemptId === first.attemptId))
      let changed = false
      for (const observed of updated.history.observations) {
        const node = first.planned.nodeForecasts.nodes.find(n => n.nodeId === observed.nodeId)
        assert.equal(observed.costRatio, observed.costMicrounits / node.fixedCostMicrounits)
        const before = first.planned.forecastCatalog.find(r => r.skillId === observed.nodeId && r.model.model === observed.model)
        const after = next.planned.forecastCatalog.find(r => r.skillId === observed.nodeId && r.model.model === observed.model)
        assert.ok(after.adaptiveObservationCount > 0)
        changed ||= before.costMicrounits !== after.costMicrounits || before.durationSeconds !== after.durationSeconds
      }
      assert.ok(changed)
      for (const d of [first, next]) {
        const actual = attempts.get(d.attemptId).outcome
        assert.equal(actual.estimates.costMicrounits, d.planned.selection.estimatedCostMicrounits)
        assert.equal(actual.estimates.wallTimeMs, d.planned.selection.makespanSeconds*1000)
        assert.equal(actual.dagNodes.coverageComplete, true)
      }
    }
    assert.equal(result.budget.heldMicrounits, 0)
    assert.equal(result.rows.reduce((n,r) => n+r.costs[0].microunits,0), result.budget.spentMicrounits)
    const final = await getJSON(join(root,'study','node-forecast-history-final.json'))
    assert.deepEqual(final['7'].history.attemptIds.sort(), ['s7-r0-t0','s7-r1-t0'])
    assert.deepEqual(final['11'].history.attemptIds.sort(), ['s11-r0-t0','s11-r1-t0'])
    const bank=new StrategyBank({dataDir:join(root,'study','bank')})
    try{
      for(const seed of [7,11]){
        const rebuilt=createNodeForecastPolicy(candidate,{mode:'adaptive',bank,feedback:final[seed].history.feedback,decisions,seed})
        assert.deepEqual(rebuilt,final[seed])
      }
      const modified=new Map(decisions)
      const first=structuredClone(modified.get('s7-r0-t0'))
      first.planned.nodeForecasts.nodes[0].fixedCostMicrounits++
      modified.set(first.attemptId,first)
      assert.throws(()=>createNodeForecastPolicy(candidate,{mode:'adaptive',bank,feedback:final['7'].history.feedback,decisions:modified,seed:7}),
        /Invalid pinned adaptive decision hash/)
    }finally{bank.close()}
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a measured slow Flash node changes real MetaACO route with the same solver seed and objective', async () => {
  const root = await mkdtemp(join(tmpdir(), 'adaptive-node-route-'))
  try {
    const [task] = await learningTasks()
    const seed = seededIndex(7,`${task.request.taskId}/0`,0xffffffff)
    const job = prepareScenarioJob(task,{seed})
    job.policy.maxCostMicrounits=5000000
    const observations = ['implement','refactor'].flatMap(role => job.skills[role].map(route => {
      const price=job.prices[route.model.model].pricing
      return {taskId:task.request.taskId,role,...route.model,modelRevision:price.modelRevision,promptContract:'scenario-skill-v1',
        tariffHash:hash(price),timeMs:role==='refactor'&&route.model.model==='deepseek-v4-pro'?10000:1000,costRatio:1,sourceStudyId:'synthetic-fixture'}
    }))
    const payload={schemaVersion:1,protocol:'node-priors-legacy-v1',
      scope:{trainTaskIds:[task.request.taskId],validation:[],test:[],cutoff:'2000-01-01T00:00:00.000Z'},
      observations,calibration:summarizeNodeCalibration(observations,await calibrationCompatibility())}
    const fixtureCandidate={...payload,artifactHash:hash(payload)}
    const result=await runScenarioTraining({tasks:[task],seeds:[7],rounds:1,out:root+'/study',budgetMicrounits:5000000,
      allowLlm:true,protocol:ADAPTIVE_NODE_FORECAST_ID,nodePriorArtifact:fixtureCandidate,
      evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,createRuntime:syntheticRuntime({slowImplement:true})})
    assert.equal(result.rows[0].state,'succeeded')
    const first=await getJSON(join(root,'study','decisions','s7-r0-t0.json'))
    assert.equal(first.planned.plan.tasks.find(t=>t.id==='implement').model.model,'deepseek-flash')
    const final=(await getJSON(join(root,'study','node-forecast-history-final.json')))['7']
    const measured=final.history.observations.find(r=>r.role==='implement')
    assert.ok(measured.timeMs>1000)
    // Isolate the routing effect by holding the seed, feasible catalog, quality
    // evidence, cost cap and structural constraints constant.
    job.skills={implement:job.skills.implement,refactor:job.skills.refactor}
    const training={requiredLayout:'monolith'}
    const before=await planScenarioJob(job,{training,nodeForecastPolicy:first.planned.nodeForecastPolicy})
    const after=await planScenarioJob(job,{training,nodeForecastPolicy:final})
    assert.equal(before.plan.tasks.find(t=>t.id==='implement').model.model,'deepseek-flash')
    assert.equal(after.plan.tasks.find(t=>t.id==='implement').model.model,'deepseek-v4-pro')
    assert.ok(after.forecastCatalog.find(r=>r.skillId==='implement'&&r.model.model==='deepseek-flash').durationSeconds>1)
    assert.equal(result.budget.heldMicrounits,0)
  } finally { await rm(root,{recursive:true,force:true}) }
})


test('same-seed forecast history transfers across train tasks while quality remains task-scoped', async () => {
  const root=await mkdtemp(join(tmpdir(),'adaptive-node-transfer-'))
  try{
    const tasks=(await learningTasks()).slice(0,2)
    const result=await runScenarioTraining({tasks,seeds:[7],rounds:1,out:root+'/study',budgetMicrounits:5000000,
      allowLlm:true,protocol:ADAPTIVE_NODE_FORECAST_ID,nodePriorArtifact:candidate,
      evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,createRuntime:syntheticRuntime()})
    assert.equal(result.rows.length,2)
    assert.ok(result.rows.every(r=>r.state==='succeeded'))
    const [first,second]=result.rows
    const d=await getJSON(join(root,'study','decisions',second.attemptId+'.json'))
    assert.deepEqual(d.qualityEvidence,[])
    assert.deepEqual(d.planned.nodeForecastPolicy.history.attemptIds,[first.attemptId])
    assert.ok(d.planned.nodeForecastPolicy.history.observations.length>0)
    assert.ok(d.planned.nodeForecastPolicy.history.observations.every(o=>o.taskId===first.taskId))
    assert.notEqual(first.taskId,second.taskId)
  }finally{await rm(root,{recursive:true,force:true})}
})

test('frozen opt-in scenario executes through the normal runner with pinned forecast and full ledger', async () => {
  const root=await mkdtemp(join(tmpdir(),'frozen-node-forecasts-'))
  try{
    const [task]=await learningTasks(),job=prepareScenarioJob(task,{seed:7})
    job.policy.maxCostMicrounits=5000000
    const forecast=createNodeForecastPolicy(candidate)
    const result=await runScenarioJob({job,out:root+'/study',nodeForecastPolicy:forecast,allowLlm:true,
      evaluationDockerImage:process.env.TEST_EVALUATION_IMAGE,
      createRuntime:args=>syntheticRuntime()({...args,task,seed:7,round:0})})
    assert.equal(result.state,'succeeded')
    const manifest=await getJSON(join(root,'study','manifest.json'))
    assert.equal(manifest.planned.nodeForecastPolicy.policyHash,forecast.policyHash)
    assert.equal(result.attempt.outcome.estimates.wallTimeMs,manifest.planned.selection.makespanSeconds*1000)
    assert.equal(result.attempt.outcome.estimates.costMicrounits,manifest.planned.selection.estimatedCostMicrounits)
    assert.equal(result.accounting.heldMicrounits,0)
    assert.equal(result.attempt.outcome.dagNodes.coverageComplete,true)
  }finally{await rm(root,{recursive:true,force:true})}
})
