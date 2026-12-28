/** Analysis-only preview and exact/random comparison; no provider dispatch. */
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { learningTasks } from '../../../examples/learning-tasks/index.js'
import { prepareScenarioJob } from '../../../src/experiments/scenario-study.js'
import { createNodeForecastPolicy, applyNodeForecastPolicy } from '../../../src/experiments/node-forecast-policy.js'
import { hash } from '../../../src/selector/contracts.js'

const out = resolve(process.argv[2])
const candidate = JSON.parse(await readFile(new URL('./node-priors-legacy-v1.json', import.meta.url), 'utf8'))
const [task] = await learningTasks()
const job = prepareScenarioJob(task, { seed: 7 })
job.policy.maxCostMicrounits = 5000000
const policy = createNodeForecastPolicy(candidate)
const frozen = await applyNodeForecastPolicy(job, job.skills, policy)
const catalog = skills => ({ skills, resources: job.resources, budgetMicrounits: job.policy.maxCostMicrounits })
const catalogs = { fixed: catalog(job.skills), frozen: catalog(frozen.skills) }
const input = { taskId: task.request.taskId, priorArtifactHash: candidate.artifactHash, catalogHash: hash(catalogs), catalogs }
const dir = await mkdtemp(join(tmpdir(), 'node-forecast-search-'))
try {
  const path = join(dir, 'catalog.json')
  await writeFile(path, JSON.stringify(input))
  const { stdout } = await promisify(execFile)('python3', ['-B', fileURLToPath(new URL('./node-forecast-search-v1.py', import.meta.url)), path],
    { timeout: 180000, maxBuffer: 4 * 1024 * 1024 })
  const result = JSON.parse(stdout)
  await writeFile(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
  for (const [mode, value] of Object.entries(result.results)) {
    console.log(mode, 'exact', value.reference.makespanSeconds, value.routePriorityEvaluations,
      'MetaACO', value.methods.metaaco.map(r => r.makespanSeconds),
      'random', value.methods.random.map(r => r.makespanSeconds))
  }
} finally { await rm(dir, { recursive: true, force: true }) }
