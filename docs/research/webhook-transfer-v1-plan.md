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
- Held-out family 1 (ещё не реализовано): tenant isolation и
  распределение per-tenant quota при burst/fairness, отдельный
  public API и независимые oracle/tests.
- Held-out family 2 (ещё не реализовано): versioned signing keys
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
