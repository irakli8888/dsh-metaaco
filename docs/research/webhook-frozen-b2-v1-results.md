# Webhook B2 — частичный результат frozen baseline сравнения

28 декабря 2026, source 811c035a853bb9b869ddc39ba7167389ee97fb64,
[план](webhook-frozen-b2-v1-plan.md), [preflight](data/webhook-frozen-b2-v1-preflight.json).
Lenovo/WSL2 12:58:06–13:09:17 UTC, exit 1. Протокол остановки
сработал при provider timeout и incomplete accounting. Повтор и
resume данной серии не запускаются.

## Фактическое исполнение

B2 предусматривал 27 независимых попыток для девяти frozen
actions. Выполнено 11/27, первый repeat всех девяти и две попытки
второго. Модельных вызовов 27: 26 полностью тарифицированы, один
Pro analyze прервался по timeout 120 с. Известная расчётная цена
$0.177614, held $1.352441 (стоимость вызова неизвестна), доступный
остаток $3.469945, cap $5, violation=false. Held является
консервативным резервом, а не подтверждённым расходом. Новых calls
после stop нет. 16 незапущенных попыток не считаются неуспехами.
[Первичный аудит](data/webhook-frozen-b2-v1-audit.mjs) проверил
frozen manifests и пустые evaluation snapshots, source/preview
hashes, settlement ledger и summary; [сокращённые результаты](data/webhook-frozen-b2-v1-results.json).
Полный банк сохранён на Lenovo
/home/irakli/agent-lab/webhook-frozen-b2-v1.PwREXQ5b/study/.

| Action/условия | Наблюдалось | Primary success | Известный расход, $ |
|---|---:|---:|---:|
| Flash mono, восемь одинаковых методов | 1/3 | 0 | 0.003232 |
| historical-best, Flash mono + review | 1/3 | 1 full TDD | 0.009845 |
| direct Flash | 1/3 | 1 acceptance | 0.003536 |
| direct Pro | 1/3 | 0 acceptance | 0.010909 |
| 5 distinct random actions | 7/15 | 0 full TDD | 0.150092 + unknown |

Direct Flash acceptance подтверждена за 8.45 с; full TDD inconclusive
(отсутствовал refactor). Historical-best full TDD подтверждён за
25.75 с. Общий Flash маршрут для MetaACO/fixed/cheapest/S/четырёх
других policies завершился GREEN failure в единственной попытке.
Outcome разделён между равными action identities, он не является
восемью независимыми неуспехами.

## Разбор отказов

Из 11 попыток один full success, один direct acceptance;
9 неуспехов: 2 GREEN gate, 4 note-file contract, 1 architecture
ownership, 1 invalid JSON, 1 provider timeout. Шесть из семи
random trials имели ошибки wire/architecture, не удалось
дойти до фактического решения. Таймаут седьмого random trial
привёл к stop всего B2. Не менять протокол после просмотра
частичных исходов, не удалять неудобные наблюдения.

## Вывод

B2 не завершён, все группы цензурированы по числу repeats.
Нет сопоставимой полной выборки для проверки H2 или утверждения
best baseline. Один прямой успех Flash показывает, что
одноузловое решение возможно; он не доказывает его стабильность
или TDD equivalence. Доля реальных сложных random маршрутов с
wire failures указывает на ненадёжность текущего execution contract
для некоторых optional notes/architecture. Исправление должно
быть отдельной версией до нового протокола, с независимым evaluator
и перепроверкой совместимости эмпирических priors.

Следующий бесплатный этап — новые независимо закреплённые
Webhook-domain validation/test cases, как предусмотрено планом,
и изолированная диагностика wire contract. Продолжаем сохранять
v3 как основной known benchmark. Новый paid B2/retry потребует
отдельного решения, новую серию и авторизацию; held расход
остается неизвестным.
