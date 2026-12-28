# Webhook B0p — точная проверка пространства маршрутов

28 декабря 2026. Источник 7644cce, [план B](webhook-forecast-b-v1-plan.md),
[машиночитаемый результат](data/webhook-forecast-b-v1-frontier.json),
[скрипт](data/webhook-forecast-b-v1-frontier.py). Локальное исполнение
exit 0. Платные вызовы: 0; outcomes альтернативных маршрутов неизвестны.

## Сравнение при текущей objective

16 ячеек: 8 forecast catalogs (2 истории A × 4 policies) × 2 quality
scopes (empty/known). Каждая содержит 2268 различных route identities и
32076 возможных route-priority schedules, проверенных production
decoder/SSGS и тем же integer score. Всего 513216 локальных evaluations.
80 записанных запусков MetaACO (5 solver seeds/ячейку, 100 evaluations)
и соответствующие 80 structural initial candidates.

| Результат | MetaACO | Structural start |
|---|---:|---:|
| Exact optimum, все ячейки | 78/80 (97.5%) | 75/80 (93.75%) |
| Empty quality | 38/40 | 35/40 |
| Known quality | 40/40 | 40/40 |

В 76/80 paired cells поиск не улучшил score инициализации. В 4/80
улучшение произошло; три случая достигли exact optimum и один
приблизился к нему. Все случаи относятся к A1/Flash-only history
при empty quality. В остальных ячейках structural start уже был
exact optimum. Пример: для A0 exact score соответствует Flash
Implement → Flash Refactor с Cmax 20 с. Для B0q с известным качеством
все политики и solver seeds выбрали тот же маршрут.

Cost gate не исключил ни одного маршрута (0/36288 проверок route
feasibility across 16 catalog/scope cells). Самый малый прогноз
маршрута $0.005888, самый большой $0.203067; cap каждой ячейки $5.
Технический per-call reserve отдельный от этой прогнозной величины.
Следовательно, cost forecast даже с уменьшенной MAE практически
не влияет через budget filter в данной постановке.

## Pareto time/cost при наивысшем quality rank

В 15/16 catalog/scope cells имеется единственная недоминируемая точка
при максимальном quality. Исключение — A1 с Flash-only history и
пустой quality evidence:

| Маршрут | Прогноз Cmax, с | Прогноз цены, $ |
|---|---:|---:|
| Pro → Pro | 20 | 0.045126 |
| Flash → Pro | 23 | 0.027479 |
| Flash → Flash | 28 | 0.010866 |

С одной стороны, A1 сделала наблюдавшийся Flash медленнее. С другой,
для Pro в данной истории не было новых измерений, и сохранилось
эвристическое 10 с. Поэтому time-first выбирает более дорогой
маршрут Pro/Pro. По данным A качество Pro в этой матрице хуже,
но модель и seed confounded. При включённом known quality даже
эта cell имеет единственную Pareto point Flash → Flash, а модель
времени/цены не способна перевесить установленный quality rank.
Переход к cost-first для 15/16 ячеек не предоставит другого
недоминируемого маршрута при том же качестве.

## Научный вывод

B0p проверяет качество оптимизации прогнозной функции. Реальные
outcomes альтернативных маршрутов неизвестны. В данном известном
сценарии почти всё достижение оптимума объясняется простой начальной
структурой: MetaACO достиг 3 дополнительных exact optima на 80 cells
и в одном дополнительном случае улучшил score, однако прогнозируемая
польза многоколониального поиска мала. Это ограничение текущей
формулировки objective и доступной route-quality evidence.

H1a/H1b по A предварительно поддержаны на измеренных узлах. H2
(экономия до подтверждённого успеха на новых outcome) остаётся открытой.
Следующий практический шаг — отдельный исполняемый structural-only
control и проверка прежней cold-start exploration policy. Сравнение
с ним и с другими baseline должно проводиться на том же Webhook
v3, не подгоняя objective после данных B. Полное сравнение новых
Webhook-domain задач потребуется для выводов о переносе.
