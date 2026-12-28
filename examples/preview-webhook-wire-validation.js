// No paid calls. Identical prescribed routes isolate the old/new response contract.
import {orderedOutboxScenario} from './webhook-transfer/ordered-outbox.js'
import {buildWireValidationMatrix} from '../src/experiments/webhook-wire-validation.js'
const {artifact}=await buildWireValidationMatrix(await orderedOutboxScenario())
console.log(JSON.stringify(artifact,null,2))
