# Webhook wire validation — v2/v3 controlled diagnostic

28 December 2026. [B2 partial execution](webhook-frozen-b2-v1-results.md)
showed 4 note-file errors, 1 ownership error, 1 invalid JSON and 1
provider timeout. [Transfer plan](webhook-transfer-v1-plan.md)
separates this engineering mechanism from algorithm efficacy.

## Strict response contract v3

The old v2 prompt, response schema source, adapter and runtime are
unchanged. A separate strict runtime reuses the typed DTO and original
host validation; the new host contract schemaVersion=3 has stricter
prompt-side JSON Schema for exactly assigned filenames for analyze,
review, write-tests and components; architecture describes each ID
exactly once, valid editable paths and disjoint ownership remains a
host requirement. The wire DTO still has schemaVersion 2, so host
normalization and evaluator continue unchanged. These are schema
descriptions in the prompt, not forced structured API decoding.
The host still rejects invalid responses; no JSON repair, no fabricated
files and no automatic retries. A new compatibility hash includes
the strict runtime source. Legacy empirical priors are not compatible
and the planner rejects them on strict jobs. Use fixed time/cost
estimates until fresh v3 measurements are calibrated.

## New controlled validation matrix

Same ordered-outbox validation requirements/base/test spec in both
contracts, separate versioned task IDs and fresh scoped output.
No held-out tasks or outcomes. Seeds 7 and 11, fixed Flash and Pro
respectively, both versions receive the identical graph and model
per seed/stratum; API outcomes independent.

| Stratum | Active graph | Maximum calls |
|---|---|---:|
| Analysis | analyze → implement → refactor | 3 |
| Review | implement → review → refactor | 3 |
| Components + test proposal | design → 3 components + write-tests → integrate → refactor | 7 |

2 contracts × 2 seeds × 3 strata = 12 attempts, 52 potential calls.
Every stratum has fixed active roles and model; structural optional
catalog restricted before actual MetaACO so no outcome changes route.
Same public evaluator, model revisions, tariff, two slots, output
limits, timeout, shared series budget, reserve rule. No new budget
authorized. All failures/blocked nodes preserved. Paired outcomes
are compared at role/model/stratum level, with no zero imputation.

Primary diagnostic: fraction of eligible dispatched role outputs
which satisfy wire/host contract, report separate note/architecture/
component errors and number eligible/dispatched/blocked. Other
failures (JSON parse, timeout, missing accounting, GREEN/REFACTOR)
remain separate. Acceptance/full TDD, total duration/cost and
observed node time/cost are secondary. No test outcomes used in
calibration. New v3 compatible observations can be frozen in a
new prior before held-out execution. Sample is one validation task;
real v3 benefit remains unmeasured until execution.

Before paid: full synthetic matrix, one shared ledger, pinned
source/Docker preflight on Lenovo; authorization and new cap,
no reusing B1/B2 budget. Independent heldout tenant quota and
signing replay remain unopened for model execution.

## Implemented and checked

Separate opt-in src/experiments/scenario-runtime-v3.js; typed
contract version 3 and task alias, wire DTO version 2. Old v2
compatibility hash still dab8bf459d4510f1c720090127f8207a3dcba46e4d735337bb38e041389425ef;
strict hash 94b8c542589b83e3874508c24c5b34cb64bc27220e29d01d5657bbf1a8f4d05b.
Legacy prior rejected on strict jobs. Seven targeted tests passed,
including components and all note roles through published Harness
and independent validation oracle, synthetic calls only.
[Offline preview](data/webhook-wire-validation-v1-preview.json),
12 plans/52 possible calls, paired route identities identical,
fixed forecast $0.704288; actual expense unknown. Paired series
runner, full synthetic matrix, Lenovo preflight and separate
paid approval still pending.

## Paired runner and local verification

Full regression source 7bc8f03: 238 unit, 52/53 integration
(one local Docker skip), 41 Python; data and diff passed.
Paired runner implemented in src/experiments/webhook-wire-validation.js.
All 12 decisions, route and compatibility hash are pinned before
runtime, one shared series ledger, frozen isolated feedback,
conservative reserve and error stop rules. Summary reports eligible
planned/observed/dispatched role outputs, accepted/rejected, unknown
and not dispatched, rate among classified outputs and classified
coverage among dispatched, by role/model/version. GREEN failure
after validated output counts as wire accepted and independent
quality failure. Provider/unknown evidence does not count as rejected
wire. Node observations and exclusions are stored separately for
v2/v3 compatibility; no automatic merged prior.

Full targeted synthetic matrix: 12 attempts, 50 mocked calls,
11 verified successes; deliberately invalid v2 analyze note for
seed 7 rejected, two dependent nodes blocked. No unknown billing,
held=0, series reconciliation checked. Three unit tests verified
preview rebuild, classification and stop below reserve floor;
one full integration test passed. Launcher
examples/run-webhook-wire-validation.js defaults to preview;
explicit execute requires separately approved $5 cap, pinned
source/Docker and Lenovo WSL2. Default preview reproduced
12/52/$0.704288, reserve floor $2.704882. Full regression of
paired runner started. Next gate Lenovo Docker, paid 0.

### Local regression and conditionally authorized Lenovo run

Source d43d893ecfdc7acf785de955256ebea1a6d3b0ef: 241 unit, 53/54
integration (one local Docker skip), 41 Python; data and diff
passed. Full 12-attempt paired integration passed. Owner explicitly
authorized a distinct $5 cap conditional on successful Lenovo
synthetic preflight. Exact archive SHA-256
474b4dc8ec54a8531e291911cf35225d6e0f86b766b5e7a4c18e7af1b2b7ccb1
and 355 files verified in
/home/irakli/agent-lab/webhook-wire-validation-v1.tLJRmCrz/.
Preflight verifies the pinned preview and Docker image, runs
paired synthetic and regression tests without credentials, saves
hashes/exit. Only exit 0 permits a single paid launch with same
archive, $5 cap and original stop rule. No automatic retries.
