# Webhook B1 — результаты paid same-task диагностики

28 декабря 2026; [протокол](webhook-forecast-b1-v1-protocol.md),
исполняемый source 1b66d9815906d61685f62ed0e2a81cab5026fcb2.
Матрица осталась закреплённой. [Preflight](data/webhook-forecast-b1-v1-preflight.json)
прошёл 21 Node и 41 Python через pinned Docker без skips.

## Исполнение и воспроизводимость

Lenovo/WSL2, 09:12:26–09:41:16 UTC, exit 0; 48/48 attempts,
127/312 возможных LLM calls, 127 наблюдаемых из 148 реально
запланированных nodes (21 blocked). 27 full acceptance + TDD success,
21 failed GREEN (13 implement, 8 integrate). Новых wire-format
failures не наблюдалось. Отдельный разрешённый cap $5; расходы по
complete usage/pinned tariff $0.765041, остаток $4.234959, held=0,
violation=false. Общая длительность ~28 мин 50 с. Preview
$1.200864 относился к cold-start плану из 144 calls; B1 изменил
выборы и часть узлов blocked, поэтому цены напрямую как paired
forecast error не сравниваются.

[Машиночитаемые результаты](data/webhook-forecast-b1-v1-results.json)
содержат 48 действий, route identity, 127 observations, time/cost
измерения, 21 блокировку, изолированные histories, хеши первичных
артефактов, метрики и подтверждённые причины failures.
[Аудит](data/webhook-forecast-b1-v1-audit.mjs) выполнен на Lenovo:
повторно построены все 48 sealed policies и solver decisions,
сверены predispatch hash, arm/seed lineage, outcome и 127 settled
series reservations, пересчитаны endpoint metrics. Primary files
в /home/irakli/agent-lab/webhook-forecast-b1-v1.EifWn37R/study/.
Сырые промпты и сгенерированный код не публикуются.

## Primary и secondary outcomes

Первый успех в пределах четырёх попыток — primary. Во всех
шести arms достигнуты 2/2 успешные истории (12/12). Поэтому
primary показатель не различает методы на текущей выборке.

| Arm | Полные успехи из 8 | Средняя цена до первого успеха, $ | Среднее время до первого успеха, с | Суммарный расход 8 попыток, $ |
|---|---:|---:|---:|---:|
| A0 fixed + MetaACO | 4 | 0.058479 | 119.53 | 0.132513 |
| A1 fixed + online + MetaACO | 5 | **0.020172** | **56.53** | **0.109929** |
| A2 frozen empirical + MetaACO | 3 | 0.023216 | 61.62 | 0.128167 |
| A3 empirical + online + MetaACO | 3 | 0.056067 | 106.62 | 0.156635 |
| S fixed + structural only | **6** | 0.022104 | 59.52 | 0.114441 |
| E empirical + online + exploration | **6** | 0.021291 | 58.56 | 0.123356 |

Два seed, цены и времена до first success включают провалы.
Условие S без colonies оказалось одним из лучших по качеству
и расходу. A1 имеет минимальный средний cost/time-to-success
и минимальный общий расход. A3, лучший aggregate forecast arm A,
оказался в числе худших по результату B1. Эти данные не обосновывают
автоматическое предпочтение более сложной политики прогнозов.

## Закреплённые парные сравнения

Median парных относительных экономий по двум seed; положительное
число означает меньший расход/время до первого успеха. Costs and
coverage полные, все истории закончены. Descriptive criterion ≥10%
с тем же success coverage.

| Сравнение | Экономия стоимости median | Экономия времени median | Порог цены |
|---|---:|---:|---|
| A2 против A0 | +33.10% | +31.30% | да |
| A1 против A0 | +43.25% | +37.98% | да |
| A3 против A2 | −417.75% | −213.51% | нет |
| A0 против S | −511.09% | −244.20% | нет |
| E против A3 | +57.67% | +31.49% | да |

При A2/A0 и A1/A0 seed 7 экономия >91%, но seed 11 расходы
выше на 25.63% и 4.79% соответственно. Отрицательные median
величины A3/A2 и A0/S вызваны особенно дорогими повторными
попытками в seed 7. Нельзя интерпретировать median двух относительных
отношений как процент от суммарного бюджета обучения.

## Сначала sampling, затем свободный выбор

Первые два rounds во всех arms были одинаковыми для каждого seed,
поэтому различавшиеся outcomes на них **не вызваны** соответствующим
методом выбора маршрута.

| Предназначенный маршрут | Полные успехи |
|---|---:|
| seed 7, Flash monolith | 4/6 |
| seed 11, Pro monolith | 1/6 |
| seed 7, Pro components | 0/6 |
| seed 11, Flash components | 4/6 |

Итого 9/24 successes forced rounds. 9/12 историй достигли первого
успеха до свободного выбора; оставшиеся три — A0/7, A1/11, A3/7.
Особенно важно: E отличается от A3 только exploration round 2,
но **обе истории E уже достигли успеха до этого раунда**. Поэтому
+57.67% median cost-to-first E/A3 не является causal estimate
эффекта exploration. A1/A2 vs A0 и A0 vs S также существенно
зависят от исходов одинаковых forced routes. У Pro homogeneous
component attempts 0/6, у Flash 4/6; seed/layout и недетерминированное
sampling ограничивают причинный вывод о моделях.

Свободные rounds 2/3: 18/24 successes, A0 3/4, A1 4/4, A2 1/4,
A3 2/4, S 4/4, E 4/4. E выбрал unseen routes в обеих exploration
cells и получил 2/2 successes round 2; один его selected route
совпал с success A3/7 round 2, второй отличался от failed A3/11.
Это потенциально полезно, но два случая и разный опыт не
обосновывают причинный эффект. Всего 7 distinct route identities.
В 6 из 48 записанных decisions выбранный score лучше первого
structural start (A0 2, A2 1, A3 3); E intentionally explores и
его route не обязан выигрывать по objective.

## Вывод и следующее действие

H1a/H1b получили предварительную поддержку time/cost MAE в A.
B1 выполнил все пять descriptive comparisons, три прошли порог,
два не прошли. Primary success одинаков, причинное преимущество
MetaACO над S и пользу adaptive priors для реального outcome эта
серия не установила. Известные расходы получения опыта между
legacy источниками, A и B1 составляют $0.500397 + $0.251608 +
$0.765041 = $1.517046; отдельный ранее held $1.352441 остаётся
неизвестным обязательством. Окупаемость ещё не измерена.

Следующие бесплатные этапы: B1m — повторный выбор при одинаковых
историях и solver seeds на фактах B1; B2 — frozen baseline preview
на общей разрешённой истории A+B1, затем независимые real outcomes
с отдельным budget. Полные семь baseline и direct controls обязательны
для полного сравнения; независимые новые задачи Webhook-domain
потребуются для оценки переноса.

### Дополнительная проверка выбора на одинаковом опыте

[Matched-history replay B1m](data/webhook-forecast-b1-v1-matched-replay.json),
[скрипт](data/webhook-forecast-b1-v1-matched-replay.mjs), offline.
24 фактических unrestricted histories, одинаковые quality evidence,
предыдущие node measurements и solver seed внутри каждой пары.
Все реальные B1 route/score/cost choices воспроизвелись.

| Сравнение | Различие route identity |
|---|---:|
| A1 против A0 | 6/24 |
| A2 против A0 | 6/24 |
| A3 против A2 | **0/24** |
| A3 против A0 | 6/24 |
| A0 против S | 5/24 |
| E против A3 (round 2 only) | 5/12 |

Обновление уже эмпирического prior в A3 изменяло прогнозы, но
при фиксированной той же history не меняло категорию маршрута
относительно A2 на этих 24 cells. Exploration E способно изменять
решение; качество таких альтернатив неизвестно. Выборы реальных
B1 arms различались также из-за разных realized quality histories.
Ни replay, ни совпадение/изменение route само по себе не оценивает
качество или цену контрфактического API исполнения.
