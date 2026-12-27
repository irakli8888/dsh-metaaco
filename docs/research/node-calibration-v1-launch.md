# Реестр запуска node-calibration-v1

27 декабря 2026, UTC start 13:43:44.115278. Платное исполнение запущено
на Lenovo/WSL2 после отдельного разрешения владельца на суммарные $5.
Источник исполнения — `1fbbe76766e643d1a3d4ac8744f501e1c0a37b88`,
archive SHA-256 `55043cabf9dc48188a29c0e65becc7cfafff653d78f4a7bfb0bb2291bf8d95c6`.
264 source-файла проверены байтово против Git-архива на Lenovo. Код и
[протокол](node-calibration-v1-protocol.md) закреплены до реальных исходов.

## Preview и environment

- 12 попыток, максимум 96 вызовов; прогноз $1.229136, reserve floor
  $2.704882, общий cap $5.
- Node v24.22.1 (установленный runtime), Python 3.14.4, Docker 29.1.3,
  image `sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`.
- Подключены существующие зависимости прежней мультитаск-серии; новых
  установок не было.
- Remote offline Docker test прошёл все 12 synthetic attempts, 96 calls,
  16 role-model groups; 5 Node tests и 38 Python tests прошли.
- Preview дал paidCalls=0. Только после его проверки и synthetic Docker
  запущена реальная серия. Предзапусковые хеши сохранены в
  [машиночитаемом реестре](data/node-calibration-v1-launch.json).

## Артефакты

Удалённый каталог: `/home/irakli/agent-lab/node-calibration-v1.lY2fNG/`.
`study/manifest.json`, `decisions/`, `study/bank/`, `journal.jsonl`,
`summary.json`, `bank-export.jsonl` и `node-calibration.json` (если серия
завершилась по предусмотренному протоколу). Script output и exit status
сохраняются отдельно. Не публиковать provider credentials и raw prompts.
Итоговые расходы вычисляются по pinned usage/tariff, не по счёту провайдера.

Серия калибровки начата. Финальные исходы и пригодные начальные оценки
будут оформлены отдельным разделом после завершения проверки.
