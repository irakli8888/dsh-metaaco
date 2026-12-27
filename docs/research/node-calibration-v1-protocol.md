# Эмпирическая калибровка веса узлов — node-calibration-v1

Дата подготовки 27 декабря 2026, база `a52493d`,
ветка `codex/adaptive-node-forecasts`, PR #31.

## Цель и набор

Получить измеренные начальные оценки времени и стоимости роли/model для
MetaACO, используя новый контракт [учёта по узлам](dag-node-accounting-v1.md).
Это calibration train, отдельный от предыдущего diagnostic replay и будущих
условий A0/A1/A2/A3. Эффект на качество выбора и перенос требуют новых задач
и отдельного протокола frozen. Прошлые исходы не импортируются в этот Bank.

Используем три уже независимо калиброванные train задачи
`lease-queue-train-v1`, `wallet-ledger-train-v1`, `ttl-cache-train-v1` из
[learning-tasks](../../examples/learning-tasks/index.js). Они остаются train-only
и не будут объявлены test. Каждый запуск — чистый исходник, те же независимые
baseline/RED/GREEN/REFACTOR, role prompt и response contract. Закрытые тесты и
oracle не входят в промпты.

Предварительно фиксируются четыре strata на задачу, без адаптивного
перевыбора по исходам. Seed 7 назначает Flash всем активным ролям, seed 11 —
Pro. Дополнительные роли analyze, design, write-tests, review обязательны
во всех strata. Implement, integrate и refactor активны по существующему
decoder. Сценарный дизайн выбирает внутренние контракты компонентов.

| Раунд | Layout | Роли |
|---|---|---|
| 0 | monolith | analyze, design, implement, write-tests, integrate, review, refactor |
| 1 | components | analyze, design, implement-a/b/c, write-tests, integrate, review, refactor |

12 попыток максимум (3 × 2 × 2), 96 запланированных вызовов максимум
(3 × 2 × (7+9)). Внутри раунда перемешивание тем же закреплённым seed и
исполнение по одному DAG; 2 agent slots. Ноды failed, blocked, censored
не заменяются повтором. Coverage каждого role/model — измеренный результат.
Даже один успешный вывод на роль недостаточен для устойчивого точного prior.
Нехватка измерений остаётся явной; расширение набора — новый протокол.

## Прогнозы и совместимость

Измерение узла связывается с pre-dispatch nodeForecasts и durable dagNodes по
attemptId/nodeId, descriptor hash, назначенной модели/revision, job/contract.
Допускаются только завершённые calibration snapshots соответствующих task IDs;
общий initial prior объединяет два model strata. Их seed не используется как
sampling seed API. Будущие online-истории методов/seed снова изолированы.

Единица прогноза — роль (component объединяет a/b/c), provider, model,
modelRevision, prompt/runtime contract и тариф. Время — полный wall time узла
completed/failed с реальным измеренным вызовом; для цены требуется полное
согласованное покрытие ledger и завершённый usage. Незавершённые/отсутствующие
измерения сохраняются, из полной выборки исключаются. Цена в USD microunits —
расчёт по pinned тарифу. Нули без фактического измерения недопустимы.

Начальный time prior — среднее калибровочных длительностей. Cost prior —
среднее отношение фактической цены к закреплённому прогнозу этого же узла,
умноженное на прогноз конкретной новой задачи. Сохраняются n, mean,
min/max и эмпирический p90 (при малом n — описательный, без статистической
гарантии). Наблюдения n=0 или несовместимой версии используют текущий
эвристический prior с явной причиной. Последующая адаптация использует
эффективный вес prior 3 и только новые завершённые train observations:
`(3*T0+sum(Ti))/(3+n)`, аналогично для cost ratio. Модель качества
маршрута и hard admission separate. Признаки до запуска — тип/стек analyzer,
явно оценённая сложность если доступна, description/source bytes, число
родителей; размер ещё не сгенерированных артефактов неизвестен.
В v1 разбиение по этим признакам не обучается из-за малой выборки.
Хранятся source/config/prompt runtime hashes, train cutoff и source attempts.

## Условия исполнения и лимиты

Платные вызовы выполняются исключительно на Lenovo/WSL2, по ранее
подтверждённому SSH-профилю. Прежде чем dispatch, нужны локальные тесты,
чистый committed source, проверка исходников на Lenovo, настоящий Docker
с pinned image и synthetic provider; явное разрешение владельца и budget cap.
Старая авторизация $5 другой серии не переносится. 27 декабря владелец явно разрешил новый суммарный бюджет до $5
для этой серии на Lenovo.

Используем те же limits что typed scenario job v3: 8192 output tokens на
вызов, 32768 суммарно на попытку, 120s timeout, 300s deadline, 2 слота.
Единый SQLite ledger на все 12 попыток, с per-call reservation/write-ahead
journal и остановкой при incomplete coverage/hold/violation, auth/rate
failure, ошибке независимой baseline/RED или отмене. Floor — две Pro
reservations до начала очередной попытки, без автоматических retry/resume.
Максимальная сумма прогнозов и conservative reserve рассчитываются preview;
budget — верхний предел, не фактическая стоимость. История всех исходов и
причина остановки сохраняются.

На 27 декабря Lenovo доступен, подтверждены Python 3.14.4, Docker 29.1.3,
pinned image sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5,
Node v24.22.1 установлен вне PATH SSH shell. Remote code attestation и
synthetic Docker проверка новой ревизии предстоят. Новых платных вызовов 0.


## Preview и локальная готовность (27 декабря)

Версионированный launcher `examples/run-node-calibration.js` по умолчанию
работает offline: 12 attempts, до 96 calls, прогноз 1,229,136 microunits
($1.229136), reserve floor 2,704,882; сумма всех per-call upper bounds
79,789,056 microunits (резервы держатся только для активных calls).
Cap $5 подтверждён оператором до платного запуска.
Платный режим требует явный execute, budget, новый output, pinned image,
commit/archive provenance и ключ на WSL2.

Локальная проверка: 196 unit, 42 integration / 1 Docker skipped, 38 Python,
verify_data.py/diff check. Synthetic calibration одного train task, 4 attempts,
32 вызова, 16 role/model groups и сверка затрат с единой ledger. Oracle fixture,
не реальные API-измерения. Snapshot формируется после завершения серии из
sealed refs, включает все допущенные наблюдения, пропуски, cutoff, hashes и
стоимость приобретения опыта. При инфраструктурной ошибке сохраняются journal
и Bank; итоговый prior не выдаётся за завершённый. Адаптивный predictor tested
offline, в runtime MetaACO его подключаем отдельным этапом.
