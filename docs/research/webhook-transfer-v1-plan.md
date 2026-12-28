# Webhook-domain transfer — план независимых задач

28 декабря 2026, после [частичного B2](webhook-frozen-b2-v1-results.md).
Webhook retry v3 остаётся основным known benchmark. B2 остановлен
по закреплённому правилу, новые API calls не авторизованы.
Для оценки H2 и обобщения нужны независимые новые требования
в том же домене, а не повтор known v3.

## Разбиение до новых outcomes

- Validation candidate: webhook-ordered-outbox-validation-v1.
  Новый public API синхронной очереди Webhook delivery: fanout snapshot,
  idempotent publish, FIFO внутри subscription при retries и
  конкурентно независимых lanes, lease expiry, fencing token,
  exhaustion, terminal state. Инъецированный clock, pure local.
  Проверяем более взаимозависимые state transitions в требованиях.
  Starter snapshot написан отдельно, v3 oracle не включается.
  Validation допускается для выбора параметров, не для test claims.
- Held-out family 1: webhook-tenant-quota-test-v1 — tenant isolation и
  распределение per-tenant quota при burst/fairness, отдельный
  public API и независимые oracle/tests.
- Held-out family 2: webhook-signing-replay-test-v1 — versioned signing keys
  и replay dead-letter с immutable audit/idempotent replay,
  отдельный public API и независимые oracle/tests.

Перед фактическим frozen test закрепить полные specifications,
oracle, target+regression, mutation checks, hashes и
дедупликацию требований. Измерить сложность по заранее описанным
interdependent acceptance criteria и публичным контрактам;
монолитная реализация допустима. Истории v3/A/B1 и validation
допускаются только на train/validation стороне. Ни одного
test outcome в обновление, параметры фиксируются до evaluation.

## Отдельная диагностика execution contract

B2: 4 note-file contract failures, 1 invalid JSON,
1 ownership failure и 1 provider timeout. A также содержал
note-file/invalid JSON. Это отдельная причина отказов multi-node
execution. Уточнить wire schema для assigned note file и
архитектурного ownership в новой версионированной конструкции
до новой real серии. Не править B2 и не выдавать timeout
резерв за расход. При изменении prompt/runtime hash прежние
node priors требуют повторной compatibility проверки; не
приписывать исправлению качества преимущество алгоритма.

Первый технический gate — assertion RED, baseline regression,
независимый oracle GREEN/REFACTOR и mutation controls на
ordered-outbox validation task. Paid calls: 0.

### Первый validation fixture

Реализован [ordered outbox](../../examples/webhook-transfer/ordered-outbox.js),
split validation-candidate, новый id и собственный base snapshot;
публичная спецификация задаёт 8 независимых target tests, 1
regression. Отдельный test-only oracle и 3 mutation controls
(FIFO bypass, premature retry, expired settlement) прошли:
baseline, assertion-only RED, oracle GREEN/REFACTOR и выявление
каждой мутации. Никаких model calls. Зафиксированы task hashes,
но результаты real validation отсутствуют. Следующий шаг —
полная регрессия, независимые held-out fixtures других семейств
и протокол frozen transfer. Не использовать validation outcome
как независимый test.

Offline planner smoke на validation fixture с unchanged objective,
cap $5 и empty quality evidence: обе политики выбрали
Implement/Flash → Refactor/Flash. Fixed estimates 20 с/$0.012036,
legacy frozen 13 с/$0.005573. Это предварительный forecast,
не execution outcome. Дополнительные требования сами по себе
при нынешней модели quality/time не изменили DAG. Не навязывать
обязательную декомпозицию ради MetaACO. Task hashes:
base face61ebaa89e3f7e1f6b8b379ad1177c8800781394dee79c982efb2269fc66a,
testSpec 972d86eefd01e6be48cf1ded2d3128e46c597ded6235ef8352e6816d4ff08655,
responseContract ea28fc25a52d792e60392e79837bbff17c9722be8a7fe395688955958c38a94a.


## Held-out fixtures и preview завершены

Local full regression source 0e5dab8: 219 Node unit, 50/51
integration (одна Docker skip), 41 Python, data/diff passed.
Две новые test fixtures в examples/webhook-transfer/heldout.js:
tenant quota/fairness (8 target + 1 regression) и signing replay/
rotation/audit (9 target + 1 regression). Отдельные starter
snapshots, test-only independent oracles, RED assertion,
GREEN/REFACTOR и по 3 mutation controls прошли. Проверка
training runner отвергла обе split=test задачи до dispatch.
[Manifest и validation-only preview](data/webhook-transfer-v1-preview.json)
содержит точные hashes всех трёх fixtures; heldoutSelections=0,
никаких real test outcomes. Validation использует 60 разрешённых
A/B1 train attempts и 162 node observations, B2 evaluation outcomes
исключены. Fixed, legacy-frozen, updated-frozen и structural-only
для обоих seeds выбрали Flash implement → Flash refactor.
Прогнозы соответственно 20 с/$0.012036, 13 с/$0.005573,
27 с/$0.007652 и 20 с/$0.012036; это не observed result.
Direct controls сохранены как acceptance-only.

[Wire diagnostic](../../test/experiments/webhook-wire-contract-diagnostic.test.js):
4 воспроизводимых проверки существующего v2. Note schemas
разрешают произвольные string file keys, host требует ровно один
assigned note; architecture schema проверяет uniqueness внутри
component, host дополнительно проверяет disjoint ownership.
Подтверждён разрыв contract на synthetic payloads, а не
снижение реальных failures. Изменение должно вводить новую
версию, где note schema требует точное имя и запрещает extra
properties, ownership остаётся trust-boundary проверкой.
Legacy v2 prompt/runtime hashes сохранены. Для новой версии
нужно откалибровать consistency и совместимость prior заново.

Далее: полная local regression этих fixtures; отдельно
versioned wire-contract preflight и frozen validation protocol.
До выбора окончательной policy на validation не планировать
held-out model execution. Для paid validation/transfer требуется
отдельное разрешение/бюджет, Lenovo only.

### Strict wire version and validation gate

Full regression source c8f1902 passed: 233 unit, 50/51 integration
(one Docker skip), 41 Python, evidence and diff checks. New
[wire-validation protocol](webhook-wire-validation-v1-protocol.md)
implements strict opt-in v3 runtime, exact assigned filenames,
component and architecture schema constraints. Legacy prompt/runtime
hash stays unchanged. Seven targeted strict tests passed; no
real calls. Offline paired validation preview 12 attempts,
52 maximum calls, fixed forecast $0.704288. Next implement
shared-ledger paired runner and synthetic/preflight; do not
execute held-out tasks before validation policy/compatibility
frozen and a new authorized budget.

### Paired wire runner

Source 7bc8f03 full regression successful: 238 unit, 52/53
integration, 41 Python. [Wire validation protocol](webhook-wire-validation-v1-protocol.md):
paired series runner now implemented with pinned plans and single
ledger; synthetic 12 attempts, 50 calls, 11 success + 1 intentional
note-contract failure; v2/v3 node observations separately scoped.
Next full regression, pinned Lenovo preflight, then a newly
authorized validation-only wire series. No held-out model outcomes.
