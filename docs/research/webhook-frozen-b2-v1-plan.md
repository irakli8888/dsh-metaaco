# Webhook B2 — frozen baseline comparison, подготовка

28 декабря 2026, после [результатов B1](webhook-forecast-b1-v1-results.md)
и matched-history replay. Это план новой проверки, не авторизация
платного исполнения. B1 показал, что полный success-to-limit одинаков,
различия first-success часто произошли ещё на одинаковых forced routes.
Поэтому следующий этап отделяет выбор стратегии от stochastic API
outcomes с одинаковой замороженной историей.

## Offline выбор

Тот же Webhook v3. Общий разрешённый frozen train pool A+B1:
60 attempts, все успешные и неуспешные исходы, 162 допущенных
node observations. Эти исходы известны исследователям и относятся
к известной задаче. Новые outcomes B2 не обновляют pool. Для новых
задач нужен отдельный held-out protocol; этот B2 измеряет same-task
frozen exploitation.

Полный catalog production decoder содержит 2268 feasible route
identities при текущем cap $5. Фиксированные прогнозы исходного v3,
минимальный SSGS makespan для каждого route по всем topological
priorities, одинаковые role/model choices, ресурсы и ограничения.
Catalogue work отдельно от selector overhead. Семь canonical
baseline (архитектура), дополнительный structural-only, два
калибровочных ablations и два direct controls:

| Метод | Общая история / правило |
|---|---|
| random | равномерный seeded draw по unique feasible routes |
| fixed | Flash implement → Flash refactor |
| cheapest | минимальная прогнозная цена по fixed catalog |
| historical-best | pooled train mean reward, штатный baseline |
| contextual-bandit | frozen LinUCB exploitation, alpha=0, lambda=1, intercept-only |
| metaaco-without-bank | fixed priors, empty quality |
| metaaco-with-bank | fixed priors и pooled route Beta counts |
| structural-only | fixed priors и pooled quality, 1 structural evaluation |
| calibrated-with-bank | frozen legacy prior и те же pooled Beta counts |
| updated-with-bank | legacy prior + pooled measured observations A/B1, frozen forecasts и те же Beta counts |
| direct-flash | один implement на Flash |
| direct-pro | один implement на Pro |

Полный solver 100 evaluations, S 1. Solver seeds 7/11/19/23/31.
Никаких новых результатов или tuning. Для A/B1 justified success
reward=1, complete failed=-1, unknown=null; используем только
доступные совместимые records. Historical-best/contextual reuse
chooseOnlineRoute и штатный scoreContext. Fixed/cheapest/random
не получают quality history. Direct correctness и TDD представлены
раздельно. Preview включает source hashes, history hash, selection
для каждого mode/seed, objective (где определена), predicted cost,
makespan и selection overhead.

## Frozen execution и эквивалентные действия

Результаты выбора фиксируем до paid dispatch. Различные policies
могут дать **одинаковый исполняемый DAG** с тем же ordered tasks,
prompt descriptors, model/revision/pricing, limits, test hashes,
resource slots и execution/evaluation contract. На known frozen
task для таких policy cells runtime action одинаков. Pre-register
общие группы по execution signature, каждый distinct action имеет
три независимых исполнения (API sampling независим). Shared outcome
используется для всех policy cells этого action; нельзя считать
эти policy cells независимыми повторениями. Selection overhead
измеряется отдельно для каждой policy/seed. Direct evaluation
contract отличается, поэтому direct отдельно даже при похожих nodes.
Этот способ уменьшает лишние вызовы на identical frozen actions,
при сохранении всех baseline definitions. Если разные dispatch order,
контракт или модель, это different action с independent outcomes.

Primary endpoint полных DAG — independently verified acceptance
и full TDD success. Direct controls сравнивать по acceptance,
отдельно указывать TDD inconclusive. Secondary — elapsed/cost
всех попыток, цена/время до первого success within three, censoring
и total cost опыта. Все errors имеют recorded cause; общая серия
ограничена separately authorized cap и reserve policies. Primary
comparison раздельно по distinct actions и mapped selectors;
учитывать отсутствие независимых задач и shared action outcomes.
Никакого обобщающего вывода из трёх повторов известного сценария.

## Gate

1. Free preview и проверка полного catalogue, pooling и
   equivalence groups. Определить фактические planned attempts/calls
   и cost estimate до paid. Не использовать B2 outcomes для выбора.
2. Frozen runner со shared ledger, source/decision/action seals,
   independent evaluator, direct accounting и новым evaluation
   scope. Synthetic test/pinned Lenovo Docker preflight.
3. Новый отдельно разрешённый cap для B2. Если реальные routes
   совпадут по execution signature, не делать дополнительных
   вызовов ради искусственного статистического преимущества
   одного метода. Независимые новые задачи Webhook-domain —
   следующая проверка applicability и transfer.

## Результат бесплатного preview и состояние реализации

[Preview](data/webhook-frozen-b2-v1-preview.json) прошёл:
2268 unique routes, 32076 priorities, 60 frozen policy/seed choices,
9 distinct execution signatures, три повторения каждой = 27
planned attempts, максимум 135 calls, fixed forecast $1.781937.
40/60 policy cells объединились в один Flash monolith:
fixed, cheapest, contextual-bandit, MetaACO with/without bank,
S, calibrated-with-bank, updated-with-bank (5 seeds каждый).
Historical-best выбрал Flash monolith + review (1/1 успех в
training pool против 20/24 у Flash monolith); пять random seeds
выбрали пять разных routes; direct Flash/Pro образуют две
отдельные группы. Pool: 60 attempts, 30 successes, 15 observed
route identities, 162 node observations.
Одинаковые действия оцениваются один раз на repeat и не
создают независимые policy outcomes.

Реализован frozen action-group runner в src/experiments/webhook-frozen-b2.js,
проверка signatures, frozen lineage, единый series budget с direct
controls, checkpoint и censoring endpoints. Shared reserve/settlement
переиспользован для direct и DAG; targeted unit tests подтвердили
отказ dispatch при исчерпании общего cap, отсутствие double-counting
и раздельные direct acceptance/full TDD. Далее полная synthetic
integrated regression, Lenovo preflight и новый paid budget approval.

### Локальная проверка

Source 025d46f: 215 unit, 50/51 integration (одна локальная
Docker skip), 41 Python passed, data and diff checks passed.
Полная B2 synthetic integration: 27 grouped attempts, 135 mocked
calls, 21 verified full-TDD success и 6 direct acceptance success
с TDD inconclusive, shared ledger matched, held=0. 32 с локально.
Добавлен guarded launcher examples/run-webhook-frozen-b2.js;
default preview подтверждает 60/9/27/135 и $1.781937, hashes
A/B1 train evidence, proposed cap $5, reserve floor $2.704882.
Explicit execute требует отдельно подтверждённый $5 и Lenovo WSL2.
Платных B2 calls 0. Следующий gate — тот же committed source
через pinned Docker на Lenovo.

### Подтверждённый Lenovo preflight

28 декабря 2026, 12:54:46–12:56:06 UTC, source
811c035a853bb9b869ddc39ba7167389ee97fb64,
327 source files совпали с архивом. Exit 0: 13 Node и 41 Python,
без skips, включая 27 full synthetic actions/135 mocked calls,
direct and DAG shared ledger. [Evidence](data/webhook-frozen-b2-v1-preflight.json).
Frozen previewHash и все preflight hashes проверены.
Владелец отдельно разрешил cap $5 для real B2; запускать только
этот проверенный source на Lenovo. Предыдущие бюджеты не переносятся.

### Итог реальной попытки

[B2 partial results](webhook-frozen-b2-v1-results.md): 11/27
attempts, 27 calls, $0.177614 known cost, $1.352441 unresolved hold,
stop on 120s timeout. Исходы всех девяти actions сохранены,
незапущенные 16 attempts не считаются failed. Полное сравнение
не завершено. Не продолжать B2 автоматически. Следующий
бесплатный этап — independently specified Webhook-domain
validation/test tasks и диагностика response contract.
