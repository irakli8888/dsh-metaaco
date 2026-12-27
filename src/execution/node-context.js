import { AsyncLocalStorage } from 'node:async_hooks'

const context = new AsyncLocalStorage()

// The executor is the trusted source of ownership; parallel runs get independent stores.
export function runInDagNode(owner, operation) {
  return context.run(Object.freeze({ ...owner }), operation)
}

export function currentDagNode() {
  return context.getStore() ?? null
}
