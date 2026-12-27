# Endurance Hunters — offline browser calculators

A Manifest V3 toolbar popup for Chrome, Edge and desktop Firefox. It calculates running pace and
elapsed splits, cycling watts per kilogram, and triathlon finish time with both
transitions. A fourth tab inspects a local GPX or TCX track. Switch between English and Russian without clearing the inputs.

## Build and install

From the repository root, use Python 3.10+ with its standard library.

```sh
python3 integrations/browser/build.py endurance-hunters-browser.zip
python3 -m zipfile -e endurance-hunters-browser.zip endurance-hunters-browser
```

Choose a new ZIP name for each build. The archive includes generated PNG icons
and the AGPL-3.0-only license. In Chrome open `chrome://extensions`, or in
Edge open `edge://extensions`. Enable developer mode, select **Load unpacked**
and choose the extracted folder containing `manifest.json`. Pin Endurance
Hunters to the toolbar. For development you can also load the source folder
directly with the browser's generic icon.

Enter times as `mm:ss` or `h:mm:ss`. Both decimal commas and decimal points
work. Running splits assume a steady pace and include any final partial split.
Power is divided by body mass in kilograms. The triathlon total adds swim time
at pace per 100 metres, cycling time at km/h, run time at pace per kilometre,
and the two changes. Use `0:00` for a transition with no delay.

In **Track**, choose a local GPX or TCX file (UTF-8 XML, up to 5,000,000
bytes). The popup counts GPX track points in track segments and TCX track
points in tracks. Route points and waypoints are outside the count. Points
with missing or out-of-range coordinates are skipped. DTDs and external
stylesheets are rejected. Elapsed time includes pauses and gaps between
segments. A dash means fewer than two usable points or missing, invalid,
timezone-free or out-of-order timestamps. The viewer shows only counts and
elapsed time, never coordinates or a map. It doesn't write a converted track.

No account, permissions, site access, storage, remote scripts or background
worker. Closing the popup discards the inputs. Only the explicit website link
opens an external page. It carries no entered values. The Chromium package and Firefox package use the same popup code. Edge has not been tested separately.

## Firefox desktop · unsigned test build

Build the separate Firefox package from the repository root.

```sh
python3 integrations/browser/build.py --firefox endurance-hunters-firefox.zip
python3 -m zipfile -e endurance-hunters-firefox.zip endurance-hunters-firefox
```

1. Extract the Firefox ZIP to its own folder. Use this build for Firefox.
   Its manifest adds a stable Gecko ID and declares no data collection.
2. Open `about:debugging` in desktop Firefox. Select **This Firefox**,
   then **Load Temporary Add-on…**.
3. Select `manifest.json` inside the extracted folder. Check that Endurance
   Hunters appears under **Temporary Extensions**.
4. Open the extensions menu in the toolbar and choose Endurance Hunters.
   Open **Track** to inspect a local file or choose a calculator.
5. Remove the extension on the debugging page or restart Firefox. Repeat
   steps 2–4 for another session.

This unsigned ZIP is for temporary testing. It does not install permanently
in standard Firefox and has no automatic updates. Keep signature checks
enabled. See Mozilla's [temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)
and [manifest reference](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings).

## Checks

The unit tests use Node.js 22+ without packages. The optional smoke check
uses the existing web workspace Playwright installation and Chromium. It
loads the unpacked distribution in a temporary profile, opens the installed
extension page offline and checks both languages.

```sh
python3 -B -m unittest discover -s integrations/browser
node --test integrations/browser/calculators.test.mjs
node integrations/browser/smoke.mjs endurance-hunters-browser
```

## Установка и работа

Для Chrome и Edge распакуйте ZIP в отдельную папку. Откройте
`chrome://extensions` или `edge://extensions`, включите режим разработчика,
нажмите **Загрузить распакованное расширение** и выберите папку с файлом
`manifest.json`. Закрепите Endurance Hunters на панели браузера.

Вводите время как `мм:сс` или `ч:мм:сс`. Для десятичных дробей подходят запятая
и точка. На вкладке «Бег» выберите шаг сплитов, чтобы увидеть время от старта
до каждой отметки. «Вело» делит мощность на массу тела. В «Триатлоне» укажите
длины этапов, темпы плавания и бега, скорость велосипеда и обе транзитки.
Если смена не занимает времени, введите `0:00`.

На вкладке «Трек» выберите локальный GPX или TCX в формате XML UTF-8
размером до 5 000 000 байт. Считаются точки трека в сегментах GPX и треках
TCX. Точки маршрута и отдельные путевые метки не входят в подсчёт.
Пропущенные координаты и координаты вне допустимых границ исключаются.
Файлы с DTD и внешними таблицами стилей отклоняются. Время включает паузы
и разрывы между сегментами. Прочерк появляется, если пригодных точек меньше
двух, у них нет времени или часового пояса, даты некорректны или идут
в обратном порядке. На экране только количество точек и длительность.
Карты, координаты и экспорт трека в этом режиме отсутствуют.

Всё считается в браузере. Расширение не запрашивает разрешений, не читает
открытые страницы и не сохраняет значения после закрытия окна. Ссылка
«Открыть на сайте» ведёт на соответствующий калькулятор без ваших данных.
Отдельного теста в Edge не было.


### Временная установка в настольном Firefox

1. Возьмите ZIP для Firefox и распакуйте его в отдельную папку. Чтобы собрать
   архив самостоятельно, используйте команды с флагом `--firefox` выше.
   В манифесте этой сборки задан постоянный ID Gecko и указано отсутствие
   сбора данных.
2. Введите `about:debugging` в адресную строку Firefox, откройте раздел
   «Этот Firefox» и нажмите «Загрузить временное дополнение…».
3. Выберите файл `manifest.json` в распакованной папке. Проверьте наличие
   Endurance Hunters в списке временных расширений.
4. Откройте меню расширений на панели браузера и выберите Endurance Hunters.
   Доступны три калькулятора и вкладка «Трек».
5. Удалите расширение на странице отладки или перезапустите Firefox.
   Для следующего сеанса повторите шаги 2–4.

ZIP без подписи подходит для временной проверки. Постоянная установка
в обычный Firefox и автоматические обновления недоступны. Оставьте проверку
подписей включённой. [Инструкция Mozilla](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/).
