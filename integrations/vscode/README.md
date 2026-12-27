# Endurance Hunters · ZWO

Preview an open cycling workout without leaving VS Code. Install the VSIX using **Extensions → … → Install from VSIX**. Open a `.zwo` file and select the chart icon or run **Endurance Hunters: Preview cycling workout** in the Command Palette. Run again after editing to refresh the snapshot.

The chart uses time for width and percentage of FTP for height. The table shows start time, duration in minutes and seconds, and target power. Grey sections indicate free riding. Invalid XML or unsupported intervals produce a line hint. This is a preview of a subset of ZWO. It does not validate compatibility with devices.

## Пример для проверки

Установите VSIX через меню расширений VS Code. Откройте файл `.zwo` и нажмите значок графика или вызовите команду «Endurance Hunters: Предпросмотр велотренировки». После изменения файла повторите команду. Для примера ниже получится 6 минут.

Ширина столбца показывает время, высота — процент FTP. Серые участки обозначают свободное вращение. Таблица содержит время старта, длительность в минутах и секундах и мощность. При ошибке XML или неподдерживаемом интервале появится подсказка с номером строки. Предпросмотр не проверяет совместимость с устройствами.

```xml
<workout_file>
  <sportType>bike</sportType>
  <workout>
    <Warmup Duration="120" PowerLow="0.4" PowerHigh="0.7"/>
    <IntervalsT Repeat="2" OnDuration="45" OffDuration="15" OnPower="0.9" OffPower="0.5"/>
    <Cooldown Duration="120" PowerLow="0.7" PowerHigh="0.4"/>
  </workout>
</workout_file>
```

## Scope / Возможности

- SteadyState (Power), Warmup, Cooldown, Ramp (PowerLow, PowerHigh), IntervalsT (Repeat, OnDuration, OffDuration, OnPower, OffPower), FreeRide.
- Whole seconds 1–86400 per segment, FTP fractions 0–10, up to 1000 expanded steps, 32 XML levels and 1,048,576 UTF-16 units. Cooldown runs high to low. Cadence, text events and metadata are ignored. DTDs are rejected.
- Длительность одного отрезка от 1 до 86 400 целых секунд, мощность от 0 до 10 долей FTP. До 1000 интервалов с учётом повторов, 32 уровней XML и 1 048 576 единиц UTF-16. Заминка идёт от большей мощности к меньшей. Каденс, текст и метаданные пропускаются. DTD запрещены.
- Offline. Only the active editor buffer is analyzed. No account, scripts in the preview, file writes, requests or telemetry.
- Работает без сети. Анализирует текст активного редактора. Не требует аккаунта, не выполняет скрипты в окне просмотра, не записывает файлы и не отправляет данные.

## Build / Сборка

From this folder with Node.js 22 and npm, install the pinned runtime dependencies and official VS Code packaging tool. Run the tests and create a local VSIX. No login or publishing step is involved.

В этой папке с Node.js 22 и npm установите зависимости и официальный упаковщик VS Code. Запустите тесты и соберите локальный VSIX. Вход и публикация не нужны.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm install --prefix dist/packager --ignore-scripts --no-audit --no-fund --save-exact @vscode/vsce@4.1.1
node --test test.cjs
sh package.sh
```

AGPL-3.0-only. Bundled XML libraries / Библиотеки XML — saxes 6.0.0 (ISC) and xmlchars 2.2.0 (MIT).
