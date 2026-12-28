import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { release } from 'node:os'
import { webhookFrozenB2Task } from './webhook-scenario/frozen-b2.js'
import { runWebhookFrozenB2, validateWebhookFrozenB2 } from '../src/experiments/webhook-frozen-b2.js'
import { calibrationCompatibility } from '../src/experiments/node-calibration.js'
import { hash } from '../src/selector/contracts.js'

const { values } = parseArgs({ options: {
  execute: { type:'boolean', default:false }, out: { type:'string' }, 'budget-microunits': { type:'string' },
  'docker-image': { type:'string' }, 'key-file': { type:'string' }, 'source-commit': { type:'string' },
  'source-archive': { type:'string' },
} })
const load = async file => JSON.parse(await readFile(new URL('../docs/research/data/'+file, import.meta.url)))
const preview = await load('webhook-frozen-b2-v1-preview.json')
const task = await webhookFrozenB2Task()
const {job} = validateWebhookFrozenB2(task,preview)
const a = await load('webhook-forecast-a-v1-results.json')
const b1 = await load('webhook-forecast-b1-v1-results.json')
if(preview.sourceAuditHashes.A!==hash(a)||preview.sourceAuditHashes.B1!==hash(b1))throw Error('Frozen training evidence changed')
if (!values.execute) {
  console.log(JSON.stringify({protocol:preview.protocol,paidCalls:0,previewHash:preview.artifactHash,
    policySeedCells:preview.choices.length,distinctActions:preview.executions.length,maximumAttempts:preview.maximumAttempts,
    maximumPotentialCalls:preview.maximumPotentialCalls,fixedForecastCostMicrounits:preview.fixedForecastCostMicrounits,
    proposedBudgetMicrounits:5000000,conservativeReserveFloor:2*job.prices['deepseek-v4-pro'].upperBoundMicrounits},null,2))
} else {
  if (process.platform !== 'linux' || !/microsoft/i.test(release())) throw Error('Paid Webhook B2 is reserved for the remote Lenovo WSL2 environment')
  const budget = Number(values['budget-microunits'])
  if (!values.out || budget !== 5000000
    || !/^sha256:[a-f0-9]{64}$/.test(values['docker-image'] ?? '')) {
    throw Error('Execute requires fresh --out, separately authorized fixed cap of 5000000 microunits and pinned Docker image')
  }
  const root = fileURLToPath(new URL('../', import.meta.url))
  let sourceCommit = values['source-commit']
  if (!values['source-archive']) {
    const head = execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim()
    if ((sourceCommit && sourceCommit !== head) || execFileSync('git',['-C',root,'status','--porcelain'],{encoding:'utf8'}).trim()) {
      throw Error('Execute requires a clean checkout of the specified source commit')
    }
    sourceCommit = head
  }
  if (!/^[a-f0-9]{40}$/.test(sourceCommit ?? '')) throw Error('Full source commit required')
  const archiveSha256 = values['source-archive']
    ? createHash('sha256').update(await readFile(values['source-archive'])).digest('hex') : null
  const compatibility = await calibrationCompatibility()
  const provenance = { commit:sourceCommit,archiveSha256,compatibility,node:process.version,
    python:execFileSync('python3',['--version'],{encoding:'utf8'}).trim(),
    packages:Object.fromEntries(await Promise.all(['@deepseek-ai/cordis','@deepseek-ai/dsh-workflow-ptc','@deepseek-ai/dsh-agent'].map(async name=>
      [name,JSON.parse(await readFile(new URL('../node_modules/'+name+'/package.json',import.meta.url),'utf8')).version]))) }
  const key = process.env.DEEPSEEK_API_KEY ?? (values['key-file'] ? (await readFile(values['key-file'],'utf8')).trim() : null)
  if (!key) throw Error('API key required')
  const controller=new AbortController(),stop=()=>controller.abort(Error('Interrupted by operator'))
  process.once('SIGINT',stop);process.once('SIGTERM',stop)
  try {
    const result=await runWebhookFrozenB2({task,preview,
      out:resolve(values.out),budgetMicrounits:budget,evaluationDockerImage:values['docker-image'],
      key,allowLlm:true,signal:controller.signal,provenance})
    console.log(JSON.stringify(result,null,2))
  }finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop)}
}
