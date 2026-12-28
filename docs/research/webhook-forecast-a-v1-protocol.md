# Webhook-forecast-a-v1 — контролируемая проверка прогнозов

28 декабря 2026, база `18da4b4`. Новый train-only diagnostic protocol
в соответствии с [решением о Webhook](webhook-focused-research-decision.md).
Бесплатная подготовка и preflight; paid запуск требует отдельного cap.

## Задача

Исходный `webhookScenario({version:3})` остаётся неизменённым
validation-candidate. Новый wrapper `webhook-retry-v3-forecast-train-v1`
имеет split=train и отдельный taskId, тот же description, base snapshot,
test spec (12 target + 2 regression), response contract и hashes.
Никаких исходов прежнего webhook pilot в новом Bank. Это известный
для исследователей same-task сценарий, не независимый test переноса.
Чистый исходник для каждой попытки, независимые baseline/RED/GREEN/REFACTOR.

## Закреплённая матрица

Две изолированные seed histories (7 Flash, 11 Pro) × 6 раундов.
Все активные роли одного маршрута получают модель соответствующей stratum.
Внутри раунда порядок seeds детерминирован прежним shuffle. Маршрут
выбран заранее; реальные измерения не меняют структуру следующего маршрута.
Исходный MetaACO decoder/SSGS строит допустимое расписание этого каталога,
без quality evidence и warm starts; недопустимые/неактивные optional
skills исключены из каталога. Одинаковые forecast arms наблюдают одну
и ту же попытку, дополнительные LLM вызовы для shadow прогнозов отсутствуют.

| Раунд | Layout | Активные роли |
|---|---|---|
| 0 | monolith | implement, refactor |
| 1 | components | design, implement-a/b/c, integrate, refactor |
| 2 | monolith | implement, review, refactor |
| 3 | components | design, implement-a/b/c, integrate, review, refactor |
| 4 | monolith | analyze, implement, refactor |
| 5 | monolith | implement, write-tests, integrate, refactor |

Максимум 12 attempts, 50 calls (2 × (2+6+3+7+3+4)).
Optional notes не являются обязательными во всех strata, coverage и
блокировки downstream сохраняются. Roles/model/layout в каждом раунде
закреплены до новых исходов. Seed solver не фиксирует API sampling.

## Shadow forecasts

Используем существующий predictor с силой prior 3, прогнозы cost в
microunits относительно прежнего fixed cost конкретного узла. Время в
секундах (округление вверх до integer как в solver).

- A0 — fixed priors из scenario job.
- A1 — empty compatible calibration snapshot + прошлые измерения своего seed.
- A2 — pinned 52 observations из node-priors-legacy-v1, frozen.
- A3 — тот же pinned candidate + прошлые измерения своего seed.

Для A1/A3 перед каждым dispatch reading sealed Feedback прошлого,
по explicit same-protocol/same-seed lineage, hash предыдущих decisions и
cov/cost/time measurements. История зафиксирована до обновления. Все четыре
прогноза по каждому planned node записаны с фиксированными исходными
cost/duration priors, prior hash, историями и counts до dispatch. Quality
evidence не используется для выбора route в A. После завершения измерения
сопоставляются по nodeId и независимому accounting; blocked/cancelled/
timeout/interrupted/неполный usage остаются с причиной. Failed узел с полным
вызовом может дать наблюдение time/cost. Неизвестное не подставляется нулём.

Primary endpoints: mean absolute error (MAE) time_ms и рассчитанного
cost_microunits; сравнение A2−A0 (H1a), A1−A0/A3−A2 (H1b). Все arms
оцениваются на одинаковых доступных фактах; результаты по all, seed,
role/model, history coverage, signed bias и matched attempts. Для
диагностической оценки считаем снижение MAE на ≥10% предварительно
существенным для соответствующей метрики, независимо сообщаем bias.
Один сценарий, два seed и малое число наблюдений не дают статистического
заключения об обобщении; независимые validation/test задачи Webhook-домена
потребуют отдельной замороженной оценки. Не менять сравнение после исходов.

## Бюджет и исполнение

Прежние limits 8192 output/call, 32768/attempt, 120s request timeout,
300s deadline, 2 slots. Общий транзакционный series ledger с pinned tariff,
per-call hard holds и прежним reserve floor двух Pro calls. Proposed cap
до $5 (не авторизован до отдельного решения владельца); preview показывает
forecast total и техническую сумму upper bounds. Infrastructure/accounting
failure, held/violation, auth/rate fault, baseline/RED failure или отмена
останавливают серию. Нет автоматических paid retries/resume. Все попытки,
частичные расходы, decisions, observations и frozen history сохраняются.

Реальные paid calls исключительно на Lenovo/WSL2. Перед запуском:
локальные проверки, чистый committed source, preflight pinned Docker с
synthetic provider, подтверждение hash/версий, explicit execute, cap и
отдельная авторизация. Длительный процесс запустить в фоне с ETA; по
просьбе владельца дальнейшие проверки статуса только по его запросу.

### Offline preview

Зафиксированный локальный preview на базе `18da4b4` и изменений протокола:
12 attempts, 50 максимум calls, сумма fixed forecast $0.723000.
Сумма отдельных технических верхних резервов $41.556800 не является
ценой выполнения; общий cap ограничивает фактические вызовы, reserve
floor $2.704882 может остановить серию до 12 attempts. Preview не
обращается к API. Для оплачиваемого A требуется отдельный лимит.

### Локальная регрессия

Проверка 28 декабря 2026 до реальных исходов: 206/206 unit,
47/48 integration (Docker skill-slash integration пропущен, поскольку
`TEST_EVALUATION_IMAGE` не задан локально), 40/40 Python с доступным
внешним MetaACO. Проверка evidence tables/checksums и `git diff --check`
прошла. Платные вызовы: 0. Следующий технический gate — синтетический
Webhook A через pinned Docker на Lenovo.
