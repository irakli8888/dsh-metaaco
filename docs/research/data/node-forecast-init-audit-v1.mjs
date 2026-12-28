// Post-hoc mechanism audit, separate from the recorded local search comparison.
import { readFile, writeFile } from 'node:fs/promises'
import { learningTasks } from '../../../examples/learning-tasks/index.js'
import { createNodeForecastPolicy } from '../../../src/experiments/node-forecast-policy.js'
import { prepareScenarioJob, planScenarioJob } from '../../../src/experiments/scenario-study.js'
import { resolve } from 'node:path'
import { hash } from '../../../src/selector/contracts.js'

const candidate = JSON.parse(await readFile(new URL('./node-priors-legacy-v1.json',import.meta.url),'utf8'))
const reference = JSON.parse(await readFile(new URL('./node-forecast-search-v1.json',import.meta.url),'utf8'))
const policy = createNodeForecastPolicy(candidate), [task] = await learningTasks(), rows = []
for (const mode of ['fixed','frozen']) for (const seed of reference.seeds) {
  const job=prepareScenarioJob(task,{seed})
  job.policy.maxCostMicrounits=5000000
  const result=await planScenarioJob(job,{nodeForecastPolicy:mode==='frozen'?policy:null})
  const start=result.selection.trace.evaluations[0]
  rows.push({mode,seed,initialScore:start.objective,initialMakespanSeconds:start.makespanSeconds,
    finalScore:result.selection.score,exactScore:reference.results[mode].reference.score,
    improvedBeyondInitialization:result.selection.score<start.objective})
}
const payload={schemaVersion:1,kind:'post-hoc-initialization-audit',paidCalls:0,referenceCatalogHash:reference.catalogHash,rows}
await writeFile(resolve(process.argv[2]),JSON.stringify({...payload,artifactHash:hash(payload)},null,2)+'\n',{flag:'wx'})
console.log(rows)
