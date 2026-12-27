import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as calibration from '../../src/experiments/node-calibration.js'
import {learningTasks} from '../../examples/learning-tasks/index.js'
import {prepareScenarioJob,planScenarioJob} from '../../src/experiments/scenario-study.js'

test('calibration covers every active role and both models with pinned strata',async()=>{
 const [task]=await learningTasks()
 for(const seed of [7,11])for(const round of [0,1]){
  const job=prepareScenarioJob(task,{seed})
  job.policy.maxCostMicrounits=5000000
  const plan=await planScenarioJob(job,{training:calibration.calibrationIntervention(round,seed)})
  assert.equal(plan.plan.tasks.length,round===0?7:9)
  assert.ok(plan.plan.tasks.every(t=>t.model.model===(seed===7?'deepseek-flash':'deepseek-v4-pro')))
  assert.ok(['analyze','design','review','write-tests','integrate','refactor'].every(id=>plan.plan.tasks.some(t=>t.id===id)))
 }
})

const compatibility={promptRuntimeHash:'runtime',scenarioJobVersion:3}
const key={role:'implement',provider:'deepseek',model:'deepseek-flash',modelRevision:'rev',promptContract:'scenario-skill-v1',tariffHash:'tariff'}
test('empirical weight and new observations update with fixed strength; missing compatibility falls back',()=>{
 const rows=[{...key,timeMs:12000,costRatio:0.5},{...key,timeMs:16000,costRatio:0.7}]
 const snapshot=calibration.summarizeNodeCalibration(rows,compatibility)
 const fixed={...key,durationSeconds:10,costMicrounits:1000}
 const prior=calibration.predictNodeForecast(snapshot,fixed,compatibility)
 assert.equal(prior.durationSeconds,14)
 assert.equal(prior.costMicrounits,600)
 assert.equal(prior.calibrationCount,2)
 assert.equal(snapshot.groups[0].timeMs.p90,16000)
 const learned=calibration.predictNodeForecast(snapshot,fixed,compatibility,[{...key,timeMs:22000,costRatio:1}])
 assert.equal(learned.durationSeconds,16)
 assert.equal(learned.costMicrounits,700)
 const fallback=calibration.predictNodeForecast(snapshot,fixed,{...compatibility,promptRuntimeHash:'different'})
 assert.equal(fallback.durationSeconds,10)
 assert.equal(fallback.costMicrounits,1000)
 assert.equal(fallback.reason,'incompatible-calibration')
})

test('unknown role and missing measurements retain existing priors; tampering is rejected',()=>{
 const snapshot=calibration.summarizeNodeCalibration([{...key,timeMs:12000,costRatio:null}],compatibility)
 const fixed={...key,durationSeconds:10,costMicrounits:1000}
 assert.equal(calibration.predictNodeForecast(snapshot,fixed,compatibility).costMicrounits,1000)
 const unseen=calibration.predictNodeForecast(snapshot,{...fixed,role:'review'},compatibility)
 assert.equal(unseen.durationSeconds,10)
 assert.equal(unseen.costMicrounits,1000)
 assert.equal(unseen.reason,'no-matching-calibration-observations')
 assert.throws(()=>calibration.predictNodeForecast({...snapshot,groups:[]},fixed,compatibility),/Invalid calibration snapshot/)
})

test('calibration extraction rejects future or out-of-split attempts without inventing observations',()=>{
 const attempt={attemptId:'a',request:{taskId:'train-seed-7'},state:'succeeded',finishedAt:'2026-01-01T00:00:01.000Z'}
 const d={attemptId:'a',protocol:calibration.NODE_CALIBRATION_ID,logicalTaskId:'train',taskId:'train-seed-7'}
 const args={attempts:[attempt],decisions:new Map([['a',d]]),taskIds:['train'],cutoff:'2026-01-01T00:00:00.000Z',
  expectedAttempts:1,compatibility,feedbackRefs:{},provenance:{},budget:{}}
 assert.throws(()=>calibration.buildCalibrationArtifact(args),/sealed train/)
 assert.throws(()=>calibration.buildCalibrationArtifact({...args,cutoff:'2026-01-01T00:00:02.000Z',taskIds:['other']}),/sealed train/)
})
