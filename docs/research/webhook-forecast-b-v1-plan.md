# Webhook B — от точности прогнозов к качеству маршрута

28 декабря 2026. Основание — [проверенный результат A](webhook-forecast-a-v1-results.md).
Это план следующего этапа. Новые реальные условия, выборки, бюджет и
критерии B закрепляются в отдельном окончательном протоколе до B dispatch.
Бюджет A относится к завершённой серии.

## B0: бесплатная диагностика выбора

После просмотра A фиксируем отдельный exploratory replay. На неизменённом
Webhook v3 с полным каталогом навыков/моделей, двумя слотами, cap $5 и
пустым quality evidence сравниваем четыре оценки A0/A1/A2/A3 на
фактическом MetaACO decoder/SSGS. A1/A3 используют только окончательную
историю A соответствующего seed (7 или 11), A2/A3 исходный legacy prior
с силой 3. Для каждой из двух историй и каждого из solver seeds
7/11/19/23/31 условия получают одинаковые ресурсы, каталог, seed, 100
objective evaluations и отсутствие warm seeds. В replay не добавляются
новые измерения. Фиксируются route identity, модели, makespan, прогноз
цены, structural initialization и улучшение score по отношению к
инициализации в той же прогнозной функции. Сравниваются изменения
маршрутов, а не абсолютные scores разных прогнозных моделей.
Это диагностика по известным данным train; она не оценивает H2 или
фактическую стоимость альтернативного маршрута.

После B0 отдельно проверяем B0q: те же 40 planner cells, дополнительно
всем четырём arms даём одинаковое frozen route-level quality evidence
из A своего seed. Успех требует полного independent TDD, fail требует
полного accounting. Beta(1,1) route quality берётся штатной objective;
warm starts остаются пустыми. Никаких новых API outcomes или выбора
гиперпараметров. Цель: определить, меняют ли node forecasts решения при
одинаковом известном качестве маршрутов.

## B1: контролируемое same-task сравнение

- Сохранять неизменённые спецификацию v3, evaluator (12 target + 2
  regression), response/prompt contract, tariff/revision и исходный
  workflow. Все неуспехи A сохраняются как опыт. Три wire failures в A
  требуют отдельного диагностического отчёта. Изменение контракта в
  будущей серии должно быть версионировано, общий baseline повторён,
  совместимость time/cost priors проверена заново.
- Основной вопрос B1: как влияют node forecasts на выбранный маршрут и
  стоимость/время до независимо подтверждённого успеха. Условия,
  подлежащие реализации: MetaACO fixed (A0), adaptive from heuristic
  (A1), frozen empirical (A2), empirical + adaptive (A3). A1 включён
  из-за неоднородности time accuracy в A; его включение — новое решение
  для будущего B. A0/A1 начинают с одной эвристики, A2/A3 с одним
  закреплённым legacy artifact; respective adaptive arms обновляются
  только предыдущими B train outcomes своего seed/arm. Настройка
  forecast priors на outcomes B test запрещена. Если потребуется
  оценить отдельную выгоду переноса накопленного A опыта, предусмотреть
  предварительно замороженную дополнительную политику с A observations
  и учитывать $0.251608 расчётных расходов A.
- Потребуются одинаковый порядок seed/task, равное число
  solver evaluations, проверяемые реальные DAG, единый evaluator и
  неизменный hard cost/timeout rule, независимые API outcomes для
  каждого условия. Качество оценивает один и тот же механизм с
  изолированной историей каждого arm. Подтверждённый success в пределах
  общего лимита — основной endpoint; время/суммарный расход всех попыток
  до первого успеха, включая failures, — secondary endpoints.
  Отсутствие успеха в пределах лимита сохраняется как censored.
- Structural-initialization-only на той же objective и direct Flash/Pro
  помогают проверить пользу многоколониального поиска и многоузловой
  оркестрации. Зафиксировать заранее общую доступную информацию, число
  попыток и лимиты. Полное научное сравнение включает семь baseline
  из [архитектуры](../architecture.md), в частности random, fixed,
  cheapest, historical-best, contextual bandit, MetaACO without bank и
  MetaACO+bank. Не называть неполный B1 полным сравнением baseline.
- Для оценки переноса подготовить новые независимые Webhook-domain
  validation/test задачи с непересекающимися требованиями, oracle и
  regression tests; frozen policy и параметры закрепляются до test.
  Известный v3 подходит для learning diagnostics, не для теста переноса.

## Перед real B

1. Выполнить B0, проверить, различаются ли маршруты и есть ли вклад поиска
   сверх structural initialization.
2. Выбрать и закрепить objective, правила единичного и накопленного
   успеха, число повторов, caps и статистический план. B1 не должен
   выбирать маршруты или исключать роли на основе test outcomes.
3. Реализовать независимые policy modes, seed/arm history isolation и
   baseline runner на существующем MetaACO/Harness. Синтетические тесты
   должны подтвердить одинаковый evaluator, ledger, отсутствие leakage и
   реальные различия входных прогнозов. Сохранить versioned протокол.
4. Бесплатный preflight Lenovo с Docker; только после отдельного
   разрешения и бюджета выполнить новую серию. H2 остаётся открытой.

## B0 и B0q — фактическая offline диагностика

[Без quality evidence](data/webhook-forecast-b-v1-replay.json),
[с frozen same-seed quality evidence](data/webhook-forecast-b-v1-quality-replay.json),
[воспроизведение](data/webhook-forecast-b-v1-replay.mjs).

- B0: 40 планирований (10 пар на arm), 100 evaluations каждое.
  A2 и A3 изменили маршрут относительно A0 в **0/10**; A1 в 4/10
  (все четыре при history seed 7: три Pro/Pro, один Pro/Flash);
  36/40 победителей — Implement/Flash → Refactor/Flash.
  Только эти четыре A1 ячейки улучшили objective после structural start.
- B0q: 40/40 ячеек выбрали Implement/Flash → Refactor/Flash;
  0/10 изменений A1/A2/A3 относительно A0 и 0/40 улучшений
  objective сверх structural initialization. Все ячейки оценивали
  одинаковое known-quality evidence в рамках своего seed; это
  наблюдение не подтверждает выигрыша независимой API execution.

Текущий solver ранжирует маршруты по целочисленному ключу
`(1000 - BetaQualityRank) * 86401 + makespanSeconds`, цена
участвует только в feasibility gate. В B0/B0q cap $5 значительно
превышает прогноз двухузловых маршрутов. Поэтому улучшение A3
time/cost MAE не гарантирует изменений маршрута. A1 с Flash-only
history иногда выбирает Pro, длительность которого не измерена в
этом seed; это эффект неопределённости cold-start, не установленное
преимущество Pro. A показал 0/6 успехов Pro и 3/6 Flash, но с
confounding и без надёжного сравнения моделей.

### B0p — следующий бесплатный gate

До любого нового paid сравнения проверить точную область допустимых
route/schedule на том же v3, в той же метрике, с forecast catalog
B0/B0q, без нового LLM. Использовать существующий production decoder,
переиспользовать structural enumeration и полные topological priorities
из прежнего [offline reference](adaptive-node-forecasts-runtime-v1.md).
На каждом каталоге/quality scope:
- вычислить exact минимальный score текущей objective;
- для каждого route найти минимальный Cmax на той же SSGS и его
  рассчитанную прогнозную цену;
- проверить, какие cost gates действительно связующие, и Pareto-front
  «прогноз времени / прогноз цены» при максимальном quality rank;
- сравнить exact minimum с выбранным production MetaACO/structural start.

Так определяется, есть ли у B1 на текущем v3 вообще пространство для
различимых маршрутных решений. Если exact и initialization совпадают,
это свидетельство о текущей objective/catalog. Не форсировать
искусственные обязательные роли или настраивать cost weight по
наблюдённому успеху Pro/Flash. Для отдельной future objective ablation
предварительно закрепить критерий verified quality, время и цену
(например, сравнить time-first и cost-first среди равного quality rank,
либо Pareto frontier), сохранить нынешний score как control. Не менять
A и не выдавать offline optimum за API outcome.

Executor B0p: [exact frontier script](data/webhook-forecast-b-v1-frontier.py).
В input передаются каталоги от B0q replay, сохраняются hashes B0/B0q и
A audit. Smoke 7/A0/empty воспроизвёл 2268 unique routes и 32076
route-priority evaluations, 0 over-budget, exact makespan 20 s;
5/5 solver seeds и 5/5 structural starts достигли exact score.
Для полного B0p предусмотрено 16 сочетаний (8 catalog cells ×
empty/known quality), 513216 route-priority evaluations. Сохраняются
результаты отдельно от A и B0/B0q. Новых платных вызовов — 0.

Воспроизведение из repo root:

```sh
node docs/research/data/webhook-forecast-b-v1-replay.mjs \
  /tmp/webhook-b0q.json --quality --frontier-input /tmp/webhook-b0p-input.json
python3 -B docs/research/data/webhook-forecast-b-v1-frontier.py \
  /tmp/webhook-b0p-input.json docs/research/data/webhook-forecast-b-v1-replay.json \
  docs/research/data/webhook-forecast-b-v1-quality-replay.json /tmp/webhook-b0p.json
```

## Завершение B0p и решение о следующем gate

[Результаты B0p](webhook-forecast-b0p-v1-results.md). 513216 local
evaluations, 78/80 exact MetaACO, 75/80 exact structural initialization.
4/80 улучшений score (все A1/empty, три exact), 0/36288 over-budget;
в 15/16 ячеек единственная Pareto point при верхнем quality rank.
Менять cost/time веса ради отличающегося маршрута оснований нет.
B1 остаётся проверкой фактических outcomes того же Webhook v3:
приоритет — сопоставимый structural-only control (S) и исследование
качества на новых попытках. Прежнюю least-observed exploration сначала
проверить бесплатно на том же каталоге и общей A history, сохраняя
её отдельным diagnostic mode от exploitation. B1 следует сравнивать
по success/cost/time-to-success.
Если условия с одинаковыми route identities будут исполняться
независимо в B1, расхождения качества считать outcome sampling,
не причинным эффектом выбора маршрута.

### Контроль S и B0e (до B1 dispatch)

Режим structural-init-only-v1 должен исполнять ровно одну оценку
первого production structural start, без warm seeds и exploration.
Та же objective, каталог, per-call guard, SSGS, Harness, evaluator
и учёт. Обычный MetaACO сохраняет 100 evaluations и все свои
колонии. Проверяем на синтетической контрастной задаче, где дорогой
вариант короче, что S вернёт structural start и настоящий поиск
может улучшить его. Проверяем S на всей матрице B0/B0q: его score,
choices, makespan и прогнозная цена должны совпасть с первым trace
обычного MetaACO в каждой из 80 ячеек.

B0e — дополнительная бесплатная диагностика прежней least-observed
policy на 40 matched B0q каталогах с той же frozen A quality
evidence, solver seed, cap, 100 evaluations; единственное явное
изменение — exploreTraining=true. Фиксируем выбранный route,
число прошлых исходов выбранного route, objective winner до
least-observed, количество отличий от B0q, структуру и модели.
Не использовать B0e как измеренное улучшение качества или как
основание выбирать платный победитель до нового протокола.

### Итог контрольных проверок и матрицы B1

- [B0s](data/webhook-forecast-b-v1-structural-replay.json): 80/80
  score/choices/price/makespan совпали с первым trace обычного
  MetaACO. Новый исполняемый S обрабатывает ровно один candidate
  через штатный decoder/SSGS callback, без запуска ColonyManager.
  RED/GREEN проверили различие на synthetic catalog и отсутствие
  вызова search_decisions. Реальный Harness и независимый evaluator
  с synthetic API подтвердили успешное execution S (2 calls,
  полный TDD, held=0).
- [B0e](data/webhook-forecast-b-v1-exploration-replay.json): все 40
  выбранных маршрутов имели 0 прошлых наблюдений в своём seed.
  20/40 отличались от B0q (все при seed 7 / известный успешный
  Flash mono). 9 уникальных routes, 30 × 2 nodes, 8 × 3 nodes,
  2 × 4 nodes. При seed 11 Flash mono уже был unseen, поэтому
  все 20 cells сохранили этот route. Это diversity, не доказательство
  преимущества экспериментального качества.
- [Матрица B1](webhook-forecast-b1-v1-protocol.md) зафиксирована
  для шести modes, двух seed, четырёх rounds, 48 попыток/312
  потенциальных вызовов; preview cold-start — 144 calls,
  $1.200864 прогнозируемого API cost, proposed cap $5, reserve
  floor $2.704882. Реальные adaptive/free round routes ещё неизвестны.
  [Preview](data/webhook-forecast-b1-v1-preview.json) выполнен
  через готовый oracle planner. B1 runner подключён: shared series ledger, отдельные arm/seed
  manifests, sealed node quality/cost/time learning и censored
  matched endpoints. Полная local regression source 1b66d98 завершилась успешно,
  включая 48-attempt synthetic B1; следующий gate — Lenovo Docker preflight.
  Нового платного допуска нет.

## Завершившийся B1 и дальнейшая проверка

[Результаты B1](webhook-forecast-b1-v1-results.md): 48/48 attempts,
127 actual calls, 27 successes, $0.765041, все 12 histories success
by four. S и E 6/8 full success, A1 5/8, A0 4/8, A2/A3 3/8.
Три из пяти paired descriptive thresholds достигнуты, но 9/12
first successes наступили в одинаковых forced rounds. Обе E
histories достигли success до exploration, поэтому разница
E/A3 cost-to-first не идентифицирует эффект exploration.
H2 причинно не установлена.

B1m — post-hoc diagnostic на 24 unrestricted decision histories
B1. На каждой cell дать всем A0/A1/A2/A3 одинаковый sealed
quality evidence, одну и ту же историю предшествующих измеренных
узлов (для A1/A3), общий solver seed, неизменённую objective,
без warm seeds и exploration. Сравнить route identities; дополнительно
S при fixed forecast и E с A3 forecast + exploration только
для round 2. Проверить, что actual B1 decision воспроизведено для
своего arm. Использовать текущий production planner, допущенные
observations и исходный predictor. Это локальное сравнение
choices, не фактических outcomes альтернативных routes.
