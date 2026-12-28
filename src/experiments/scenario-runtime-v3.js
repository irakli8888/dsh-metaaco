/**
 * Opt-in response contract v3. The original v2 prompt/runtime remain byte-identical.
 * The wire DTO stays schemaVersion 2; the host contract and prompt schema are versioned.
 */
import {readFile} from 'node:fs/promises'
import {digest} from '../evaluation/runner.js'
import {hash} from '../selector/contracts.js'
import {responseContractFor,responseSchema} from './scenario-response.js'
import {scenarioPrompt,validateScenarioOutput,validateArchitecture} from './scenario-runtime.js'
import {calibrationCompatibility} from './node-calibration.js'
import {prepareScenarioJob,runScenarioTrial} from './scenario-study.js'
import {createDeepSeekAdapter} from '../adapters/harness/deepseek.js'
import {createOutputBudget} from './output-budget.js'
import {createTextRuntime} from '../../examples/offline-runtime.js'

const NOTE_FILES=Object.freeze({analyze:'analysis.md',review:'review.md','write-tests':'test-plan.md'})

/** Project only host contract metadata for reuse of the established decoder. */
function project(scenario){
  if(scenario.responseContract?.schemaVersion!==3)throw Error('Strict wire requires response contract v3')
  const projected={...scenario,responseContract:{...scenario.responseContract,schemaVersion:2}}
  responseContractFor(projected)
  return projected
}

export function strictWireScenario(scenario){
  if(scenario.responseContract?.schemaVersion!==2)throw Error('Strict wire derives from typed response contract v2')
  responseContractFor(scenario)
  const responseContract={...structuredClone(scenario.responseContract),schemaVersion:3}
  const strict={...structuredClone(scenario),responseContract,
    request:{...structuredClone(scenario.request),taskId:scenario.request.taskId+'-wire3',
      provenance:{...scenario.request.provenance,responseContractVersion:3}},
    hashes:{...scenario.hashes,responseContract:digest(responseContract)}}
  project(strict)
  return strict
}

export async function strictWireCompatibility(){
  const legacy=await calibrationCompatibility()
  const source=await readFile(new URL(import.meta.url),'utf8')
  return {scenarioJobVersion:legacy.scenarioJobVersion,
    promptRuntimeHash:hash({legacyPromptRuntimeHash:legacy.promptRuntimeHash,strictWireSource:source,contractVersion:3})}
}

function roleOf(envelope){
  const descriptor=JSON.parse(envelope.task)
  if(descriptor.kind!=='scenario-skill-v1')throw Error('Invalid strict wire role descriptor')
  return descriptor
}

function exactFiles(paths){
  return {type:'object',properties:Object.fromEntries(paths.map(path=>[path,{type:'string'}])),required:[...paths],additionalProperties:false}
}

export function strictResponseSchema(envelope,scenario,componentIds){
  const projected=project(scenario),role=roleOf(envelope)
  const schema=responseSchema(role.skill,componentIds)
  if(Object.hasOwn(NOTE_FILES,role.skill))schema.properties.files=exactFiles([NOTE_FILES[role.skill]])
  if(role.skill==='design'){
    const files=schema.properties.components.items.properties.files
    const forbidden=['architecture.json',...projected.responseContract.readOnlyFiles,
      ...projected.request.testSpec.suites.flatMap(s=>Object.keys(s.files))]
    files.items={type:'string',pattern:'^(?!.*\\.test\\.).+\\.cjs$',not:{enum:[...new Set(forbidden)]}}
    schema.properties.components.allOf=componentIds.map(id=>({
      contains:{type:'object',properties:{id:{const:id}},required:['id']},minContains:1,maxContains:1,
    }))
  }
  if(role.skill==='component'){
    const artifact=envelope.artifacts.find(a=>a.producer==='design')
    if(!artifact)throw Error('Component requires an architecture artifact')
    const design=JSON.parse(JSON.parse(artifact.content).files['architecture.json'])
    const architecture=validateArchitecture(design,projected,componentIds)
    const assignment=architecture.components.find(c=>c.id===role.componentId)
    if(!assignment)throw Error('Unknown component assignment')
    schema.properties.files=exactFiles(assignment.files)
  }
  return schema
}

export function strictScenarioPrompt(envelope,scenario,componentIds){
  const projected=project(scenario)
  const role=roleOf(envelope)
  const oldSchema=JSON.stringify(responseSchema(role.skill,componentIds))
  const lines=scenarioPrompt(envelope,projected,componentIds).split('\n')
  const schemaIndex=lines.indexOf(oldSchema)
  if(schemaIndex<0)throw Error('Typed prompt schema missing')
  lines[schemaIndex]=JSON.stringify(strictResponseSchema(envelope,scenario,componentIds))
  const marker=lines.lastIndexOf('Parent artifacts:')
  if(marker<0)throw Error('Typed prompt artifact boundary missing')
  const requirements=['Strict response contract v3. Return the exact JSON DTO described by the schema, never a schema definition.']
  if(Object.hasOwn(NOTE_FILES,role.skill))requirements.push('The files object must contain exactly one property named '+JSON.stringify(NOTE_FILES[role.skill])+'. Do not return source code or any other file.')
  if(role.skill==='design')requirements.push('Each component id occurs exactly once. File paths must be disjoint across all components; the host rejects overlaps or missing existing editable source files.')
  if(role.skill==='component')requirements.push('The files object must contain every property named in its required list and no extra paths.')
  lines.splice(marker,0,...requirements)
  return lines.join('\n')
}

export function validateStrictScenarioOutput(output,envelope,scenario,componentIds){
  return validateScenarioOutput(output,envelope,project(scenario),componentIds)
}

/** Separate runtime avoids invalidating the archived v2 source or its prior. */
export async function createStrictScenarioRuntime({guardAdapter,signal,key,fetchImpl,scenario,componentIds,limits,bank,attemptId}){
  project(scenario)
  const outputBudget=createOutputBudget(limits)
  let artifactIndex=0
  const save=(label,value)=>{if(bank&&attemptId)bank.attachArtifact(attemptId,label,bank.putArtifact(Buffer.from(value)))}
  const runtime=await createTextRuntime({guardAdapter,signal,provider:'deepseek',
    createAdapter:()=>{
      const {adapter,quote}=createDeepSeekAdapter({key,fetchImpl,maxTokens:limits.maxTokens,maxInputBytes:limits.maxInputBytes,
        requestTimeoutMs:limits.requestTimeoutMs})
      return {adapter:outputBudget.wrap(adapter),quote}
    },
    promptFor:envelope=>{
      const prompt=strictScenarioPrompt(envelope,scenario,componentIds)
      save('scenario-prompt-'+(++artifactIndex),prompt)
      return prompt
    },
    outputFor:(output,envelope)=>{
      save('scenario-output-'+(++artifactIndex),output)
      const normalized=validateStrictScenarioOutput(output,envelope,scenario,componentIds)
      save('scenario-normalized-'+artifactIndex,normalized)
      return normalized
    },
  })
  return {...runtime,async dispose(){
    try{await runtime.dispose()}finally{save('scenario-output-budget',JSON.stringify(outputBudget.snapshot()))}
  }}
}

export function prepareStrictScenarioJob(scenario,options={}){
  const job=prepareScenarioJob(project(scenario),options)
  return {...job,scenario:structuredClone(scenario),wireContractVersion:3}
}

/** Until v3 has its own calibration, do not attach the historical v2 priors. */
export async function runStrictScenarioTrial({scenario,method='metaaco',seed=7,budgetMicrounits,...execution}){
  if(execution.nodeForecastPolicy||execution.createRuntime)throw Error('Strict wire trial requires its own runtime and uncalibrated forecasts')
  const job=prepareStrictScenarioJob(scenario,{method,seed})
  if(budgetMicrounits!==undefined)job.policy.maxCostMicrounits=budgetMicrounits
  job.wireCompatibility=await strictWireCompatibility()
  return runScenarioTrial({...execution,job,createRuntime:args=>createStrictScenarioRuntime({...args,scenario,
    componentIds:job.componentIds,limits:job.limits,key:execution.key,fetchImpl:execution.fetchImpl})})
}
