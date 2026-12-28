/** Post-A diagnostic only: shared real solver, actual A observations, no provider dispatch. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { webhookForecastTrainTask } from '../../../examples/webhook-scenario/forecast-train.js'
import { prepareScenarioJob, planScenarioJob } from '../../../src/experiments/scenario-study.js'
import { calibrationCompatibility, predictNodeForecast, summarizeNodeCalibration } from '../../../src/experiments/node-calibration.js'
import { createNodeForecastPolicy } from '../../../src/experiments/node-forecast-policy.js'
import { canonicalJson } from '../../../src/contracts/bank.js'
import { hash } from '../../../src/selector/contracts.js'
import { routeIdentity } from '../../../src/experiments/skill-search.js'

const load = async name => JSON.parse(await readFile(new URL(name, import.meta.url)))
const audit = await load('./webhook-forecast-a-v1-results.json')
const candidate = await load('./node-priors-legacy-v1.json')
const frozen = createNodeForecastPolicy(candidate)
const compatibility = await calibrationCompatibility()
if (audit.priorArtifactHash !== frozen.priorArtifactHash ||
    canonicalJson(audit.compatibility) !== canonicalJson(compatibility)) throw Error('Incompatible A evidence')
const empty = summarizeNodeCalibration([], compatibility)
const task = await webhookForecastTrainTask()
const seeds = [7, 11, 19, 23, 31]
const withQuality = process.argv.includes('--quality')
const explore = process.argv.includes('--explore')
const structural = process.argv.includes('--structural')
if (explore && (!withQuality || structural)) throw Error('Exploration requires quality evidence and the full solver')
const frontierArg = process.argv.indexOf('--frontier-input')
const frontierCatalogs = {}
const rows = []
for (const historySeed of [7, 11]) {
  const eligible = new Set(audit.rows.filter(row => row.seed === historySeed).map(row => row.attemptId))
  const past = audit.observations.filter(row => eligible.has(row.attemptId))
  const stats = new Map()
  if (withQuality) for (const row of audit.rows.filter(row => eligible.has(row.attemptId))) {
    const key = canonicalJson(row.route)
    const stat = stats.get(key) ?? {route:row.route,attempts:0,successes:0}
    stat.attempts++
    if (row.evaluationStatus === 'success' && row.tddCompliance === 'passed') stat.successes++
    stats.set(key,stat)
  }
  const qualityEvidence = [...stats.values()]
  for (const solverSeed of seeds) for (const arm of ['A0', 'A1', 'A2', 'A3']) {
    const job = prepareScenarioJob(task, { seed: solverSeed })
    job.policy.maxCostMicrounits = 5000000
    const forecasts = []
    // Apply the same pure predictor used in A to all eligible routes, including
    // routes never evaluated in A. The held-out route outcomes remain unknown.
    if (arm !== 'A0') {
      job.skills = Object.fromEntries(Object.entries(job.skills).map(([id, routes]) => [id, routes.map(route => {
        const descriptor = JSON.parse(route.prompt)
        const pricing = job.prices[route.model.model].pricing
        const fixed = { role: descriptor.skill, ...route.model, modelRevision: pricing.modelRevision,
          promptContract: descriptor.kind, tariffHash: hash(pricing), durationSeconds: route.seconds,
          costMicrounits: route.costMicrounits }
        const prediction = predictNodeForecast(arm === 'A1' ? empty : frozen.prior,
          fixed, compatibility, ['A1','A3'].includes(arm) ? past : [])
        forecasts.push({id,model:route.model,...prediction})
        return {...route,seconds:prediction.durationSeconds,costMicrounits:prediction.costMicrounits}
      })]))
    }
    const inputHash = hash(job.skills)
    if (frontierArg !== -1 && solverSeed === seeds[0]) {
      frontierCatalogs[historySeed + '/' + arm] = {historySeed,arm,inputHash,skills:job.skills,
        resources:job.resources,budgetMicrounits:job.policy.maxCostMicrounits,qualityEvidence}
    }
    const planned = await planScenarioJob(job, {training:{qualityEvidence,exploreTraining:explore},
      ...(structural?{searchMode:'structural-init-only-v1'}:{})})
    const first = planned.selection.trace.evaluations[0]
    if (planned.selection.evaluations !== (structural?1:100) || first.rejected !== null) throw Error('Unexpected solver initialization/budget')
    rows.push({historySeed,solverSeed,arm,historyObservations:['A1','A3'].includes(arm)?past.length:0,inputHash,qualityEvidenceHash:hash(qualityEvidence),
      route:JSON.parse(routeIdentity(planned.plan)),estimatedMakespanSeconds:planned.selection.makespanSeconds,
      estimatedCostMicrounits:planned.selection.estimatedCostMicrounits,score:planned.selection.score,
      ...(explore?{exploration:planned.selection.exploration}:{}),
      initialization:{choices:first.choices,score:first.objective,estimatedMakespanSeconds:first.makespanSeconds,
        estimatedCostMicrounits:first.estimatedCostMicrounits},
      improvedBeyondInitialization:planned.selection.score<first.objective,
      evaluations:planned.selection.evaluations,
      selectedForecasts:planned.plan.tasks.map(t=>forecasts.find(f=>f.id===t.id&&f.model.model===t.model.model)??null)})
  }
}
const comparisons = []
for (const historySeed of [7,11]) for (const solverSeed of seeds) {
  const cells = rows.filter(row=>row.historySeed===historySeed&&row.solverSeed===solverSeed)
  const base = cells.find(row=>row.arm==='A0')
  comparisons.push({historySeed,solverSeed,changed:Object.fromEntries(cells.filter(r=>r.arm!=='A0')
    .map(r=>[r.arm,canonicalJson(r.route)!==canonicalJson(base.route)]))})
}
const payload = {schemaVersion:1, protocol:structural?'webhook-forecast-b0s-v1':explore?'webhook-forecast-b0e-v1':withQuality?'webhook-forecast-b0q-v1':'webhook-forecast-b0-v1', paidCalls:0,
  source:'post-A train replay', qualityEvidence:withQuality?'same-seed frozen A route evidence':'empty', priorArtifactHash:candidate.artifactHash,
  auditHash:hash(audit), seedHistories:[7,11],solverSeeds:seeds,rows,comparisons}
await writeFile(resolve(process.argv[2]),JSON.stringify({...payload,artifactHash:hash(payload)},null,2)+'\n',{flag:'wx'})
console.log(JSON.stringify({cells:rows.length,changes:Object.fromEntries(['A1','A2','A3'].map(arm=>[arm,comparisons.filter(row=>row.changed[arm]).length])),
  improvedBeyondInitialization:rows.filter(row=>row.improvedBeyondInitialization).length}))

if (frontierArg !== -1) {
  if (!withQuality || explore || structural || !process.argv[frontierArg+1]) throw Error('Frontier input requires --quality and an output path')
  await writeFile(resolve(process.argv[frontierArg+1]), JSON.stringify({schemaVersion:1,
    protocol:'webhook-forecast-b0p-v1',auditHash:hash(audit),catalogs:frontierCatalogs},null,2)+'\n',{flag:'wx'})
}
