# 07 — Bootstrap и boot-классы

> **Зачем читать:** понимать, как расширяется контейнер «сверху»: что такое boot-класс, как он загружается, и что делают стандартные boot-классы — ядерные (входят в `MainProcess.DEFAULT_BOOTLIST`) и опциональные (opt-in).
> **Кому:** интеграторам и авторам boot-классов.
>
> ← [06-Container](06-Container.md) · [Далее: 08-Errors](08-Errors.md) →

## Что такое boot-класс

Boot-класс — служебный модуль, работающий **вместе с** контейнером: слушает его события и оказывает вспомогательные услуги — сохраняет состояние устройств на диск, пишет метрики в базу, ведёт реестр доступных устройств.

В отличие от устройства boot-класс не является частью сервиса: у него нет портов, соединений и структуры. Он живёт вне контейнера, поэтому его можно заменить своей реализацией, не трогая устройства. Пример: `DeviceManager` — нужен для запуска сервиса, но заменяемый и настраиваемый.

> **Примечание:** в списке boot-классов разрешён и `Device` (устройство) — его опции валидируются лоадером тем же валидатором, что и у `BootClass`. А ссылка (`path`) указывает не только на пакет, но и на **файл** — см. ниже, `Bootstrap` лоадер.

Каждый boot-класс создаётся один раз на контейнер (внутри `Bootstrap`) и общается с контейнером через события (`on` / `emit`).

## `BootClass` API

```ts
class MyBoot extends BootClass {
    id: string                 // уникальный id из списка
    type: string               // путь к классу, 'vendor.MyBoot'
    Container: Container       // контейнер, для которого загружен
    options: object            // опции из списка (валидируются)

    checkOptions(): { [key: string]: BasicType } { ... }  // правила опций
    onStart() { }               // входная точка старта (синхронная)
    async onStartAsync() { }    // асинхронный старт (лоадер ждёт всех)
    async onDestroy() { }       // graceful-остановка (вызывается Bootstrap.destroyAll())
    error(error: Error) { }     // Container.emit('system.error', error)
}
```

Конструктор: `(id, type, Container, options)` — проверяет `options` по правилам `checkOptions()`; при несовпадении — исключение (тот же валидатор, что и для опций устройств).

## `Bootstrap` лоадер

```ts
interface IBootListConfig {
    [id: string]: { path: string, options: { [key: string]: any } }
}

new Bootstrap(config)
await bootstrap.loadBootList(Container)
bootstrap.getBootClass('DeviceMetrics', JournalDbMetrics)
await bootstrap.destroyAll()   // graceful-остановка ВСЕХ boot-классов
```

`loadBootList(Container)`:

`path` в записи — **универсальная ссылка** на класс: это либо VRack-путь пакета
(`'vrack2-core.DeviceManager'`), либо **путь к файлу** (абсолютный или относительный
от рабочей директории, `'./boot/MyRegistry.js'`). Тип определяется автоматически
(`ImportManager.importClassUniversal()`). Разрешённый класс может наследовать и
`BootClass`, и `Device` (устройство тоже допустимо в роли boot-класса — его опции
валидируются в лоадере тем же валидатором, что и у `BootClass`).

```
для каждого класса из config:
  ExClass = await ImportManager.importClassUniversal(path)
  inst = new ExClass(id, ExClass.name, Container, options)
  if (!(inst instanceof BootClass || inst instanceof Device)) throw BTSP_INSTANCE_OF_INCORRECT
  if (inst instanceof Device)
      inst.options = options
      Validator.validate(inst.checkOptions(), inst.options)   // дефолты + required
  loaded[id] = inst

для каждого загруженного: onStart()
для каждого загруженного: await onStartAsync()
```

Ошибки: `BTSP_CLASS_ID_NOT_FOUND`, `BTSP_INSTANCE_OF_INCORRECT`, `BTSP_TERMINATE_FAILED`.

### `destroyAll()` — остановка boot-классов

Boot-классы владеют ресурсами уровня процесса (пул БД, файловые дескрипторы), которые живут всё время жизни сервиса, поэтому останавливаются **только все сразу** — нет публичного «остановить один boot-класс»: закрыть один общий ресурс, пока сервис ещё работает, оставило бы остальные без него.

```
для каждого загруженного В ОБРАТНОМ порядке загрузки: await onDestroy()   // ошибки не прерывают цикл
```

Поведение:

- Вызывается один раз на процесс; повторный вызов — no-op (лatch, симметрия `loadAttempted`-флага `loadBootList()`).
- Порядок — **обратный** порядку загрузки (симметрия `Container.stopAll()`): сначала высвобождаются поздние boot-классы, общие ресурсы (например, БД) нижних классов живут, пока зависящие от них завершаются.
- Сбой `onDestroy()` одного boot-класса **не блокирует** остальные — они всё равно останавливаются, а ошибка уходит в `system.error` (`BTSP_TERMINATE_FAILED`).
- `onDestroy()` — lifecycle-хук, а не публичный API: device-коду обращаться к ресурсам boot-класса следует через их публичные методы (как `JournalDbMetrics.read()` / `JournalDbMetrics.has()`), а `onDestroy()` используется только самим `Bootstrap`.

## Стандартные boot-классы

### Ядерные (входят в `MainProcess.DEFAULT_BOOTLIST`)

Загружаются автоматически при каждом запуске `MainProcess`:

| id | Класс | Назначение |
|---|---|---|
| `DeviceManager` | `DeviceManager` | Реестр устройств — **обязателен**: без него сервис не запустится |
| `DeviceStorage` | `DeviceFileStorage` | Сохранение состояния устройств на диск |
| `StructureStorage` | `StructureStorage` | Сохранение структуры контейнера на диск |

### Опциональные (opt-in)

Не входят в `DEFAULT_BOOTLIST` — подключаются явно через `bootstrap` в `service.json`, конф-файле или аргументе конструктора:

| id | Класс | Назначение |
|---|---|---|
| `DeviceMetrics` | `JournalDbMetrics` / `VrackDbMetrics` | Движок метрик: пишет `device.metric` в журнал/БД |
| `ServiceLogger` | `ServiceLogger` | Журнал событий устройств (`device_log`) |
| `PortLogger` | `PortLogger` | Журнал трафика выходных портов (`port_log`) |

> **Зачем opt-in:** метрики и журналирование создают каталоги на диске, открывают journal-db store'ы и подписываются на события контейнера. Для минимального сервиса (embedded, воркер, тест) это лишний I/O. События (`device.metric`, `device.port`, каналы устройств) эмитятся контейнером всегда — просто без boot-класса их никто не слушает.

> **Важно:** `DeviceManager` — единственная **обязательная** запись: `ServiceLoader.createDevice()` ищет его по id (`Bootstrap.getBootClass('DeviceManager', DeviceManager)`), без него сервис с устройствами не запустится. Остальные — необязательны: без `DeviceFileStorage` нет сохранения состояний, без `StructureStorage` — структуры на диске, без `BootDatabase*` — общей базы данных устройств (см. [03-Device](03-Device.md), `getDB()`). Каждый можно заменить своей реализацией.

### `DeviceManager`

Реестр устройств: сканирует `devices/` и предоставляет доступ к классам.

| Опция | По умолчанию |
|---|---|
| `dir` | `./devices` |
| `systemDir` | `ImportManager.systemPath()` |

Методы: `getVendorList()`, `getVendorDeviceList(vendor)`, `getDeviceInfo(vendor, device)`, `get(device)` (возвращает класс устройства).

При `onStart()` — `updateDeviceList()`: для каждого вендора читает `list.json` (массив или объект); ошибки (`DM_LIST_NOT_FOUND`, `DM_LIST_INCORRECT`, `DM_DEVICE_NOT_FOUND`) собираются в `vendor.errors`, группа сохраняется.

### `DeviceFileStorage`

Сохраняет состояние устройства (`device.storage`) на диск.

| Опция | По умолчанию |
|---|---|
| `storageDir` | `./storage` |

События:

- `service.start.begin` (старт сервиса) → `dev.storage = loadDeviceStorage(id)`;
- `device.save` → `saveDeviceStorage(device, trace)`.

Файл: `storage/{containerId}/{deviceId}.json`. Сохранение: запись в `-tmp`, затем rename. Загрузка: если основного файла нет — берётся `-tmp`-резерв и переименовывается. Ошибка — `emit('system.error')`.

### `DeviceMetrics`

Хранит метрики устройств в базе. Две реализации — переключаются в `service.json` (ключ `bootstrap.DeviceMetrics`):

| Класс | Бэкенд | Когда использовать |
|---|---|---|
| `JournalDbMetrics` | `vrack2-journal-db` | **по умолчанию**; новые сервисы |
| `VrackDbMetrics` | `vrack-db` | обратная совместимость со старыми сервисами |

Опции `JournalDbMetrics`:

| Опция | По умолчанию | Значение |
|---|---|---|
| `path` | `'./journals'` | База каталога; store коренится в `<path>/{containerId}` |
| `retention` | `5s:10m, 1m:2h, 15m:1d, 1h:1w, 6h:1mon, 1d:1y` | Сервисный retention (Graphite-стиль); одна пара `res:ttl` — чистый TTL без rollup |
| `clusterCompactInterval` | `600000` | Период фоновой компакции кластера, мс (`0` — выключено) |
| `maxReadPoints` | `200000` | Максимум бакетов/строк, материализуемых одним `read()`/`percentile()` (сверх — `JDM_POINTS_LIMIT`) |

События:

- `device.metric.register` → регистрация объявления (точные пути и wildcard-паттерны групп `'group.*'`; пер-метрических хранилищ не создаётся);
- `device.metric` → пишет строку `{ ts, dev, met, value }` в единую таблицу `metrics`. Любое имя пишется молча — декларация не является разрешением.

Методы `JournalDbMetrics`: `has(device, name)`, `read(device, name, period, precision, func?)`, `aggregate(device, name, period)` (всегда `avg`), `percentile(device, name, period, p)`.
Методы `VrackDbMetrics` (in-memory, обратная совместимость): `has(device, name)`, `read(device, name, period, precision, func?)` — та же форма `read()`; опция `retentions` задаётся **сервисно** и применяется всем метрикам (единица времени — секунды, базовый `Interval` vrack-db, как у `JournalDbMetrics`); незадекларированные имена создают серии лениво при первой записи.

### `StructureStorage`

Сохраняет структуру контейнера на диск.

| Опция | По умолчанию |
|---|---|
| `structureDir` | `./structure` |

События: `service.loaded` → `structureStorage()`.

Файл: `structure/{containerId}.json`. При записи сохраняется поле `display` из файла (если оно есть в файле). Методы: `getById(id)`, `updateById(id, structure)`.

### `BootDatabase` / `BootDatabaseSqlite` / `BootDatabaseMemory`

Общая база данных сервиса: один экземпляр на id, доступен всем устройствам через `Device.getDB()` (см. [03-Device](03-Device.md)). Это **единый** ресурс уровня процесса — не «база на устройство», а общая для всего контейнера.

Три класса из коробки:

| Класс | Бэкенд | Когда использовать |
|---|---|---|
| `BootDatabase` | Абстрактная база (машина состояний + транзакции) | Наследовать под свой драйвер/БД |
| `BootDatabaseSqlite` | SQLite (`node:sqlite`, встроено в Node ≥ 22.5) | Файловая БД без внешних зависимостей — основной вариант |
| `BootDatabaseMemory` | In-memory SQLite (наследуется от Sqlite, `file = ':memory:'`) | Тесты и throwaway-данные, не переживающие процесс |

Базовый класс владеет: машиной состояний (`pending → ready → closed`), гвардами публичных методов, переупаковкой ошибок драйвера в кодовые `BDB_*`, и **всей** логикой транзакций (`acquire()` → `BEGIN` → `fn(tx)` → `COMMIT`/`ROLLBACK` → `release()`). Адаптер реализует только контрактные методы `connect/disconnect/_query/_execute/acquire/release` (+ опционально `checkOptions`).

Опции `BootDatabaseSqlite`:

| Опция | По умолчанию |
|---|---|
| `file` | **обязательна** — путь к файлу БД (`':memory:'` допустим) |
| `wal` | `true` (WAL-режим журнала; не действует на in-memory и read-only) |
| `readOnly` | `false` |

Публичный API:

```ts
db.query(sql, params?)      // все строки
db.get(sql, params?)        // первая строка или undefined
db.execute(sql, params?)    // { affectedRows, insertId? }
await db.transaction(fn)     // fn получает tx-контекст; авто COMMIT/ROLLBACK
await db.ping()             // SELECT 1; бросает, если БД недоступна
```

Параметры — только позиционные (`?`). Ошибки: `BDB_NOT_READY` / `BDB_CLOSED` (жизненный цикл), `BDB_QUERY_FAILED` (ошибка драйвера), `BDB_BUSY` (одновременная транзакция на одном соединении), `BDB_TX_LOCKED` (вложенный `transaction()`), `BDB_TRANSACTION_FAILED` — полный список в [08-Errors](08-Errors.md).

Поведение:

- Старт — fail-fast: сбой `connect()` → сервис **не стартует** (`BDB_CONNECT_FAILED`); повторные попытки — за супервайзером.
- Остановка только через `Bootstrap.destroyAll()`: «закрыть одну БД» из device-кода нельзя (это общий ресурс).

### `ServiceLogger`

Журналирует события устройств в `vrack2-journal-db` (таблица `device_log`): все каналы событий — `device.terminal`, `device.notify`, `device.event`, `device.alert`, `device.error`, `device.terminate`, кроме `device.render`. Opt-in — подключается явно (см. «Опциональные boot-классы» выше).

| Опция | По умолчанию |
|---|---|
| `enabled` | `true` (захват включён на старте; живое переключение — `enable()`/`disable()`) |
| `path` | `./journals` (хранилище коренится в `<path>/{containerId}`) |
| `channels` | все каналы, кроме `render` |

Строка журнала: `{ ts, device, event, data, trace }`.

Публичный API:

```ts
logger.DB                 // Store vrack2-journal-db (внешний доступ к базе)
logger.table              // таблица 'device_log'
logger.enabled            // живое состояние захвата
logger.enable()           // включить захват (идемпотентно; при enabled: false — создаёт журнал и подписки)
logger.disable()          // выключить захват (журнал и подписки остаются — включение мгновенное)
logger.query(period)      // { relevant, start, end, rows } — period вида 'now-6h:now'
logger.tail(count?)       // последние N строк (старые → новые)
logger.count()            // всего строк
logger.truncate()         // полностью очистить таблицу (в памяти и на диске) → { removedRows }
```

Поведение: fail-soft — сбой записи → `SLG_APPEND_FAILED` на `system.error`, логирование продолжается. `enabled: false` — журнал на диске не создаётся, а `query()`/`tail()`/`count()`/`truncate()` до `enable()` бросают `SLG_NOT_STARTED` (см. [08-Errors](08-Errors.md)). Полное отключение boot-класса — `"ServiceLogger": null` в секции `bootstrap` (см. слоевую конфигурацию ниже).

### `PortLogger`

Журналирует трафик **выходных портов** в `vrack2-journal-db` (таблица `port_log`): каждое событие `device.port` — по умолчанию создаётся каждым выходным портом на каждый `push` (см. [04-Ports-Actions-Metrics](04-Ports-Actions-Metrics.md)), кроме портов с модификатором `noCapture()`. Opt-in — подключается явно (см. «Опциональные boot-классы» выше).

Хранилище коренится в том же каталоге, что и `ServiceLogger` / `JournalDbMetrics` — `<path>/{containerId}`, каждый boot-класс владеет своей таблицей в одном общем каталоге. Все хранилища (`JournalDbMetrics`, `ServiceLogger`, `PortLogger`) открываются с `lock: 'off'` — у каждой таблицы один владелец в рамках процесса, записи сериализованы event loop'ом, а межпроцессный `.lock`-файл `vrack2-journal-db` здесь не нужен.

| Опция | По умолчанию |
|---|---|
| `enabled` | `true` (захват включён на старте; живое переключение — `enable()`/`disable()`) |
| `path` | `./journals` (хранилище коренится в `<path>/{containerId}`) |

Строка журнала: `{ ts, device, port, data }` — `port` — имя выходного порта, `data` — переданные данные.

Публичный API — как у `ServiceLogger`: `logger.DB` (Store), `logger.table` (таблица `port_log`), `logger.enabled`, `logger.enable()`, `logger.disable()`, `logger.query(period)`, `logger.tail(count?)`, `logger.count()`, `logger.truncate()`.

Поведение: fail-soft — сбой записи → `PLG_APPEND_FAILED` на `system.error`, логирование продолжается. `enabled: false` — журнал на диске не создаётся, а `query()`/`tail()`/`count()`/`truncate()` до `enable()` бросают `PLG_NOT_STARTED` (см. [08-Errors](08-Errors.md)). Полное отключение boot-класса — `"PortLogger": null` в секции `bootstrap` (см. слоевую конфигурацию ниже).

## Стандартный список boot-классов

Ядерные дефолты (`MainProcess.DEFAULT_BOOTLIST`):

```ts
const DEFAULT_BOOTLIST = {
    DeviceManager:    { path: 'vrack2-core.DeviceManager',     options: { storageDir: './storage' } },
    DeviceStorage:    { path: 'vrack2-core.DeviceFileStorage', options: {} },
    StructureStorage: { path: 'vrack2-core.StructureStorage',  options: {} },
}
```

### Как включить метрики и журналирование

Добавьте opt-in boot-классы в `bootstrap` — в `service.json`, конф-файле или аргументе конструктора:

```json
{
  "devices": [],
  "connections": [],
  "bootstrap": {
    "DeviceMetrics": { "path": "vrack2-core.JournalDbMetrics", "options": { "path": "./journals" } },
    "ServiceLogger": { "path": "vrack2-core.ServiceLogger",    "options": { "path": "./journals" } },
    "PortLogger":    { "path": "vrack2-core.PortLogger",       "options": { "path": "./journals" } }
  }
}
```

Результат подключения:

| Boot-класс | Что даёт |
|---|---|
| `DeviceMetrics` | Метрики устройств пишутся в journal-db (таблица `metrics`); доступны `read()` / `aggregate()` / `percentile()` |
| `ServiceLogger` | События каналов устройств (terminal, notify, event, alert, error, terminate) пишутся в `device_log`; доступны `query()` / `tail()` / `count()` |
| `PortLogger` | Трафик выходных портов пишется в `port_log`; доступны `query()` / `tail()` / `count()` |

Все три открывают store в одном каталоге `<path>/{containerId}` — при совместном использовании укажи один `path`.

## Слоевая конфигурация

Состав boot-классов можно перекрывать на четырёх слоях (приоритет снизу вверх; конструктор `MainProcess` мержит их в единый список через `mergeBootList()`):

| # | Слой | Где |
|---|---|---|
| 1 | Ядерные дефолты | `MainProcess.DEFAULT_BOOTLIST` |
| 2 | Файл сервиса | `bootstrap` в `service.json` (`IServiceStructure.bootstrap`) |
| 3 | Конф-файл | секция `bootstrap` конф-файла (`confFile`) |
| 4 | Аргумент конструктора | `MainProcess({ bootstrap })` |

Семантика записи (значение по id) в каждом из слоёв 2–4:

- запись **с `path`** — добавляет класс либо **полностью заменяет** запись нижнего слоя (включая `options`);
- запись **без `path`** — **поштучно** перекрывает `options` уже объявленного id (выигрывает верхний слой, остальные опции сохраняются). Id обязан быть объявлен в нижнем слое — иначе ошибка `BTSP_BAD_BOOTLIST`;
- **`null`** — удаляет id из итогового списка (даже если нижний слой его объявлял).

Входные слои `mergeBootList()` не мутируются; порядок первого появления id сохраняется. Типы: `IBootListConfig` (мапа id → запись/`null`), `IBootstrapEntry` (`path?` + `options`).

Пример — переопределение DeviceMetrics и отключение DeviceFileStorage из файла сервиса:

```json
{
  "devices": [],
  "connections": [],
  "bootstrap": {
    "DeviceMetrics": { "options": { "retention": "10s:1h, 1h:30d" } },
    "DeviceFileStorage": null
  }
}
```

## Связанные документы

- Контейнер — [06-Container](06-Container.md)
- Метрики — [04-Ports-Actions-Metrics](04-Ports-Actions-Metrics.md)
- Ошибки — [08-Errors](08-Errors.md)