# Webhook B1-v1 — план контролируемой online диагностики

28 декабря 2026, база B0p: [точные результаты](webhook-forecast-b0p-v1-results.md).
Это заранее определённая матрица для реализации runner и бесплатного
preflight. Платные вызовы требуют завершения реализации, проверки
артефактов, отдельного бюджета и авторизации.

## Стратегии и механизм

Цель — сравнить до independently verified success на том же v3.
Выделяем влияние прогнозов, поиска и exploration. Шесть условий:

| Arm | Прогноз | Выбор |
|---|---|---|
| A0 | fixed | MetaACO 100 evaluations |
| A1 | fixed + own past outcomes | MetaACO 100 evaluations |
| A2 | frozen legacy prior | MetaACO 100 evaluations |
| A3 | legacy prior + own past outcomes | MetaACO 100 evaluations |
| S | fixed | structural-init-only-v1, 1 evaluation |
| E | legacy prior + own past outcomes | MetaACO, least-observed в раунде 2 |

A0/A1/A2/A3/S не используют least-observed в unrestricted rounds
и не используют warm seeds: сравниваем текущую objective по одинаковой
information policy. E отличается от A3 только exploration в раунде 2.
Вероятность успеха оценивается одинаковым route-level Beta(1,1)
по собственному arm/seed Bank, с independent evaluator. У всех
одинаковая hard feasibility, quality rank first → predicted makespan;
стоимость — gate. S получает то же initial candidate и те же
прогнозы A0, без запуска colonies. Его оценка может отличаться
от winner full search.

## Матрица и границы

Известный Webhook v3, отдельный train wrapper
webhook-retry-v3-forecast-b1-train-v1; исходная спецификация,
base snapshot, test spec 12 target + 2 regression, typed response
contract, тарифы и лимиты A сохраняются. Исходы A не входят в
initial quality history B1. Legacy prior и сила 3 для A2/A3/E
зафиксированы; A1 начинает с совместимого пустого prior. В
A1/A3/E только предыдущие свои B1 outcomes соответствующего arm/seed
допускаются к обновлению (исходы failed с полным accounting допустимы).
Планируются 2 seeds (7, 11), четыре rounds в каждой из шести arms:

| Round | Seed 7 | Seed 11 |
|---|---|---|
| 0 | monolith Flash | monolith Pro |
| 1 | components Pro | components Flash |
| 2 | unrestricted catalog, только E explores | то же |
| 3 | unrestricted exploitation | то же |

Оба initial routes фиксируют все active nodes/model, optional
roles исключены. Model/layout crossed по seed, чтобы оба seed
получили начальный опыт обеих моделей. Внутри каждого раунда
общий deterministic shuffle arm/seed, solver seed одинаков во всех
arms одного round/seed. API sampling независим. Max 48 попыток,
312 потенциальных вызовов (12 × (2+6+9+9)); реальное число может
быть меньше. Общий ledger, отдельные истории, одинаковые $5
**предлагаемого** общего cap в preview и per-call hold floor $2.704882;
новый cap B1 не авторизован, preview не подтверждает достаточность
остатка. Повтор/резюмирование paid автоматически запрещены.

## Endpoint и интерпретация

Primary — доля arm/seed histories с подтверждённым full acceptance
и TDD success до конца 4 попыток. Secondary — суммарные measured
time и рассчитанная цена до первого success включительно;
если success отсутствует, censor at last observed attempt с
сохранением затрат, incomplete/unknown расходами и stop reason.
Отдельно считаются полные затраты накопления опыта за 4 попытки,
число вызовов, distinct routes, overhead и acceptance vs full TDD.
Primary failure count, no-success и all-failed histories не
исключаются. Descriptive hypothesis: среди пар с подтверждённым
success у обеих сторон, уменьшение cost-to-success ≥10% при
равной или большей observed success coverage; сравнения
A2/A0, A1/A0, A3/A2, A0/S и E/A3. При censored pairs сравнение
цен отдельно, без импутации. При незавершённых histories одного
из paired arms descriptive threshold остаётся null до полного
сравнения. Время анализировать отдельно и учитывать построение
sealed history/forecast в predispatch elapsed time.
Два seed и один known task — диагностический пилот; статистический
вывод об обобщении, вывод о baseline superiority и H2 across tasks
требуют независимых задач и большей выборки. Полные семь baseline
и direct Flash/Pro с отдельной acceptance/TDD шкалой — следующие
обязательные comparisons; B1 не заменяет их.

## Состояние реализации

[Offline preview](data/webhook-forecast-b1-v1-preview.json) из
examples/preview-webhook-forecast-b1.js, paidCalls=0. 48 планов,
144 calls в cold-start preview, рассчитанный forecast cost $1.200864;
312 — максимум для потенциальных unrestricted routes, а не план
будущей стоимости. Task hashes совпадают с A.

S реализован как опциональный режим одноразовой оценки штатного
structural start без ColonyManager, исходный MetaACO не изменён.
На 80/80 B0/B0q ячейках результат S точно совпал с начальным
candidate. 10 targeted Node tests (включая synthetic end-to-end
workflow), 16 Python skill decision tests и 3 B1 matrix tests
прошли. Полная регрессия source d3cb041: 210 Node unit, 48/49
integration (одна Docker-проверка локально skipped), 41 Python,
data verification и diff passed. Source отправлен в PR.

Подключён B1 execution runner: один transactional series ledger,
12 sealed arm/seed lineages, новый версионированный B1 forecast
policy (A1 compatible empty prior, A2 frozen, A3/E legacy + own past),
pinned predispatch decisions, дозапись summary по каждой попытке,
ход censoring и pairwise metrics. B1 отклоняет несовместимый или
изменённый legacy prior до dispatch. Нулевой запас бюджета
проверен: все 12 histories censored без вызовов. Synthetic smoke с
cap $2.704882: одна успешная попытка S/11, 2 calls, затем остановка
по reserve floor, учёт полный. Unit tests B1 и совместимости A
прошли, default launcher preview воспроизвёл 48/312/$1.200864.

Полная local regression source 1b66d9815906d61685f62ed0e2a81cab5026fcb2
завершена успешно: 212 unit, 49/50 integration (одна Docker skill
command integration пропущена без TEST_EVALUATION_IMAGE), 41 Python,
data verification и diff passed. Full synthetic B1 48/48 attempts,
47 success + один намеренный failed GREEN (A1/seed 7/round 0),
изолированные истории, корректный learning from failed, все
затраты по общему ledger и held=0; это техническая проверка с
mocked API. B1 integration занял 48.65 с локально.

Проверенный Git archive SHA-256
861dc70dd37e9afbe42dd847118ac3a7af988202c1fc160ddf8ee143a6d5a1f3
развёрнут в отдельном Lenovo/WSL2 каталоге
/home/irakli/agent-lab/webhook-forecast-b1-v1.EifWn37R/.
312 source files побайтово сверены с архивом, Node v24.22.1,
Python 3.14.4, Docker 29.1.3 и старые dependencies доступны.
Следующий gate — полный synthetic B1 через pinned Docker,
включая пропущенную локальную проверку. Платный launcher с explicit execute, свежим
output, source provenance, отдельным budget cap и WSL2 guard
доступен в examples/run-webhook-forecast-b1.js; до отдельного
согласования B1 оплачиваемые вызовы запрещены.

### Подтверждённый Lenovo preflight

28 декабря 2026 09:04:41–09:07:09 UTC, exit 0, 21/21 Node и
41/41 Python, в том числе ранее пропущенный локально Docker test.
Полные 48 synthetic attempts, одна намеренная GREEN failure и
47 successes, общий ledger и isolated arm/seed histories проверены
на pinned Docker. Хеши архивов/preview/logs совпали с контрольными;
[машиночитаемое подтверждение](data/webhook-forecast-b1-v1-preflight.json).
Первичный preview сохранил исходный текст статуса до реализации
runner; числовые параметры и source commit подтверждены фактическим
preflight. Новых paid calls 0. Следующий шаг — только при отдельном
разрешении владельца на B1 и согласованном cap, из этого проверенного
архива, с оригинальной матрицей и stop rules.
