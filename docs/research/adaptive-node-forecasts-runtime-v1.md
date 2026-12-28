# Подключение начальных и обновляемых прогнозов к MetaACO

Дата подготовки 27 декабря 2026, база `7ceab40`. Инженерный этап 4/5
[чек-листа](adaptive-node-forecasts-checklist.md), без новых платных LLM.

Вход — [отдельный frozen train candidate](node-priors-legacy-v1-results.md):
52 измерения, 15/16 групп, fallback review/Flash. Исходная калибровка остаётся
partial. Режимы обычного scenario job и прежних исследований не меняются.

## Opt-in контракт

- Режимы `frozen` и `adaptive` политики `adaptive-node-forecasts-v1`.
  Перед поиском проверяются hash candidate, snapshot hash, train-only scope,
  совместимость job/prompt/runtime/model/revision/тарифа. Frozen использует
  только initial candidate, без online data; Adaptive читает только предыдущий
  sealed Feedback своего seed/online-train из данной версии протокола.
  Отсутствующие либо несовместимые группы используют прежние fixed estimates
  с указанием причины.
- Прогнозы строятся для всех допустимых альтернатив skill/model. В Python
  catalog меняются только `seconds` и `costMicrounits` вариантов. MetaACO
  сохраняет ColonyManager, UCB, local search, replication, elite archive и SSGS.
  Целевая функция прежняя: quality rank, затем прогнозный makespan; cost gate
  ограничивает допустимость. Hard per-call quote/reservation остаётся прежним.
- Предварительные и updated time/cost forecasts, baseline fixed cost,
  калибровочные и адаптивные counts, причины fallback и source hash
  сохраняются до dispatch в planned decision. В режиме opt-in общий cost
  прогноза берётся из выбранных узлов, wall time — из SSGS makespan.
  Фактические measurements по-прежнему в durable metrics/ledger.
- Для адаптации используем одни round/task/seed lineage и фиксированный prior
  strength 3. Обновление происходит после завершения попытки только с
  соответствующими pinned forecast/metrics: completed/failed узел с
  полным вызовом, проверенной revision/pricing/ownership и положительным wall time.
  Цена обновляется по отношению к **исходной эвристической** цене для узла,
  не к ранее адаптированному прогнозу. Unknown/blocked/censored не превращаются
  в полные измерения. Качество маршрута обновляется существующей независимой
  Beta policy; механизм прогнозов его не подменяет.
- Online runner вводит новый protocol ID и сохраняет frozen initial candidate,
  history snapshot ref/hash и полный pre-dispatch forecast catalog. Истории
  разных seed и validation/test исключены. Новый protocol исполняется только
  с явным allowLlm и бюджетом; эта работа запускает лишь synthetic provider.

## Проверки

RED: тесты должны обнаружить отсутствие projection и history policy до patch.
GREEN: actual solver с pinned frozen candidate, forecast cost/makespan,
совместимые альтернативы/неизменный hard quote; synthetic full attempt с
guarded calls, evaluator и feedback, следующая попытка получает лишь
прошлые измерения своего seed и изменяет прогнозы; контролируемый сценарий
при одинаковых seed/quality/constraints демонстрирует влияние этих прогнозов
на решение реального MetaACO. Отдельно проверяются fallback, tampering,
утечка seed/cutoff и legacy default. Команды и результаты заносятся в досье.
Экспериментальные outcomes H1a/H2 и научное сравнение baseline требуются отдельно.

## Offline проверка поиска (закреплено до сравнения)

28 декабря 2026. Один уже известный train fixture lease-queue; две одинаковые
каталожные конфигурации fixed и frozen initial candidate. Одинаковые
ресурсы/структурные constraints, 2 slots, cost cap $5, quality evidence пусто.
Цель — существующий integer score, не фактические API outcomes.

Для каждой конфигурации строится независимый reference через тот же
production decoder: перебираются все структурно допустимые route identities
и все допустимые topological order активных узлов, включая перестановки
параллельных implement/write-tests. Внутренний callback `search_workflow`
оценивает их штатной objective/SSGS; исходный ColonyManager не изменяется.
Разные назначения неактивных альтернатив устраняются как дубликаты.
Все topological orders достижимы Kahn priority при соответствующем порядке
активных choices, поэтому reference является минимумом используемой
прогнозной функции в данном закрытом каталоге. Он не измеряет LLM quality.

MetaACO и random search запускаются при одном и том же лимите 100 local
evaluations, seeds 7/11/19/23/31. Random равномерно выбирает из уникальных
структурно допустимых route identities и затем равномерно из их topological
orders; cost gate применяется во время оценки. Повторы расходуют лимит.
MetaACO использует штатный structural initialization в общем лимите.
Фиксируются score, predicted makespan/cost, число уникальных оценённых
маршрутов, wall time solver и отклонение от exact minimum. Время генерации
каталога для reference фиксируется отдельно; random получает материализованный
каталог, поэтому его чистое время локального поиска не включает перечисление
всех маршрутов. Никаких API. Это локальная диагностика на одном train fixture,
без причинных выводов о стоимости/надёжности реального исполнения.

## Реализация и результаты (28 декабря 2026)

Opt-in planner принимает `createNodeForecastPolicy` (frozen candidate для
одиночного scenario job; adaptive history только для нового train protocol).
В Bank и decision JSON закрепляются hash candidate, prior snapshot, policy и
decision, полный каталог прогнозов, baseline costs и counts. Adaptive history
восстанавливается из sealed refs, проверяет protocol/seed/attempt/cutoff и
согласованность decision hash. Повторное построение из одного и того же
снимка детерминировано. Совместимость старых контрактов сохранена; полный
legacy candidate воспроизведён байтово идентично после рефакторинга extractor.

Synthetic integration с настоящим Harness и MetaACO:

- 4 attempts двух изолированных seed, включая намеренный failed GREEN.
  После завершения каждого предыдущего исхода новые наблюдения обновили
  time/cost forecasts; расходы всех попыток равны ledger, held=0.
- Контролируемый пример с искусственным prior и synthetic задержкой Flash
  Implement >1 секунды: исходная оценка 1 сек. для обеих моделей, после
  завершённого измерения оценка Flash увеличилась. При точно том же seed,
  двухролёвом каталоге, budget и пустой quality evidence solver выбрал
  Implement/Pro. Это проверка причинного влияния входного прогноза на
  решение solver в fixture, без API-качества.
- Две разные train-задачи внутри одного seed: вторая получила измерения
  первой, качество осталось task-scoped. Frozen opt-in job успешно прошёл
  нормальный runner, использовал pinned forecasts и полный ledger.
- Проверены tampered candidate/policy/decision, несовместимые версии,
  fallback review/Flash, отсутствие чужого seed и hard per-call cost gate.

Offline preview всех трёх train fixtures доступен командой

```sh
node examples/preview-node-forecast-policy.js
```

При одинаковом seed 7 в обоих режимах выбран Flash implement → refactor.
В fixed forecast makespan 20 секунд, в frozen 13; для queue cost prior
$0.011540 → $0.005343. Это уточнение вычисленных прогнозов одного и того же
маршрута, без измерения нового фактического времени либо экономии.

### Точность локального поиска

[Данные сравнения](data/node-forecast-search-v1.json), SHA-256
`7825079a5075a726599e5110a00404d600e36ece40f4db704494a4f3c1da2b29`.
Для каждого режима: 10,368 raw assignments, 1,728 структурных отбрасываний,
2,268 уникальных route identities и **32,076 route/priority evaluations**.
Exact callback использует прежнюю objective и SSGS. Все методы имели
пустую quality history. В таблице только прогнозный makespan (секунды).

| Режим | Exact | MetaACO по seeds 7/11/19/23/31 | Random по тем же seeds |
|---|---:|---|---|
| Fixed | 20 | 20 / 20 / 20 / 20 / 20 | 30 / 40 / 20 / 30 / 40 |
| Frozen | 13 | 13 / 13 / 13 / 13 / 13 | 28 / 37 / 22 / 27 / 34 |

MetaACO достиг exact objective 5/5 в каждом режиме (score 43200520 и
43200513 соответственно). Random — 1/5 fixed и 0/5 frozen. MetaACO выполнил
100 локальных оценок на seed, посетил 37–47 разных допустимых структурно
маршрутов; random 97–100. На данной машине median solver wall time ~20 мс
MetaACO, ~14 мс random, exact callback ~5.3 с плюс построение каталога.
Время случайного поиска не включает создание материала всех маршрутов.

После фиксированного сравнения проведён отдельный
[mechanism audit](data/node-forecast-init-audit-v1.json), SHA-256
`0d83a4919b3e0722bdb8c61dc7addd5c71dcf3036b809350b8fa48f86deec4b7`.
В **10/10** случаях exact score достигнут уже структурным initial candidate.
Остальные муравьиные оценки его не улучшили. Следовательно этот пример
свидетельствует о корректном прогнозе/поисковой проводке, но не о
самостоятельном выигрыше MetaACO над минимальным структурным эвристическим
выбором. Для последующего научного сравнения нужны цели с реальной
комбинаторной сложностью, quality history и активные ограничения.

Воспроизведение анализа без API:

```sh
node docs/research/data/node-forecast-search-v1.mjs /tmp/new-search-report.json
node docs/research/data/node-forecast-init-audit-v1.mjs /tmp/new-init-audit.json
```

H1a/H2 всё ещё открыты; исторические priors не доказали перенос на новые
задачи. Следующий этап — отдельно закрепить эксперимент A с calibration,
validation и test, четыре режима A0/A1/A2/A3, затем проверить реальное
время/стоимость/успешность на новых задачах. Реальные вызовы только на
Lenovo с новым явно авторизованным cap.

Проверки локально (28 декабря): 202 unit, 46 integration + 1 skipped
Docker без TEST_EVALUATION_IMAGE, 40 Python с доступным внешним MetaACO;
verify_data.py и git diff --check. Установленный Node v24.24.0 / Python
3.13.3, команды package.json выполнены напрямую без установки зависимостей.
Повтор offline сравнения воспроизвёл route, score, predicted makespan/cost
и счётчики всех методов (wall times различаются). Lenovo для этой
бесплатной инженерной проверки не подключался. Paid API calls = 0.
