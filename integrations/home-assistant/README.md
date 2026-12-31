# Endurance Hunters · Home Assistant

[Русский](#русский) · [English](#english)

## Русский

### План и факт за неделю

Этот пакет работает отдельно от карточки мощности. Он использует шесть текстовых полей Home Assistant. Все значения вводятся вручную. Подключений к дневнику, внешних ссылок и автоматического сброса нет.

1. Сделайте копию `configuration.yaml`. Проверьте, что имена шести полей из [eh_weekly.yaml](eh_weekly.yaml) свободны. Поместите этот файл рядом с `configuration.yaml` и подключите его следующим образом.

```yaml
homeassistant:
  packages:
    eh_weekly: !include eh_weekly.yaml
```

2. Если разделы уже существуют, дополните их без повторения ключей. При `packages: !include_dir_named packages` положите только `eh_weekly.yaml` в каталог `packages` и пропустите блок выше. Проверьте конфигурацию в разделе YAML инструментов разработчика. После успешной проверки перезапустите Home Assistant.
3. В редакторе панели добавьте карточку вручную, вставьте [weekly-ru.yaml](weekly-ru.yaml) целиком и сохраните. Для каждого вида спорта введите план на неделю и уже выполненные минуты с начала недели. Обновляйте накопленные значения после занятий.
4. Попробуйте бег 90/50, вело 60/80 и плавание 30/0. Итог — 180 минут в плане, 130 выполнено, осталось **70 минут**. Это 40 минут бега и 30 плавания. Перевыполнение плана на велосипеде не уменьшает другие цели.

Вводите от 0 до 9999 целых минут. Если занятия не планировали и не проводили, укажите два нуля. Если данных нет, оставьте поле пустым. Для неполных сумм появится прочерк. В начале новой недели очистите все шесть полей вручную.

Поля общие для пользователей с доступом к ним. При перезапуске Home Assistant восстанавливает прежние значения. Recorder может сохранять изменения в базе истории. Очистка полей не удаляет историю. Для удаления пакета уберите карточку, подключение и файл пакета, проверьте конфигурацию и перезапустите Home Assistant.

### Мощность на килограмм

Карточка делит мощность в ваттах на массу тела в килограммах. Она использует только два поля Home Assistant. Доступ к дневнику, токены и дополнительные плагины не нужны.

1. Проверьте, что `input_number.eh_power` и `input_number.eh_weight` свободны. Сохраните копию `configuration.yaml`. Добавьте содержимое [helpers.yaml](helpers.yaml). Если раздел `input_number:` уже есть, добавьте под него только два вложенных блока. При использовании `!include` поместите их в подключённый файл без верхнего ключа.
2. Проверьте конфигурацию в разделе YAML инструментов разработчика. При успешной проверке перезапустите Home Assistant в удобное время.
3. В режиме редактирования панели добавьте карточку вручную и вставьте [card-ru.yaml](card-ru.yaml) целиком в редактор YAML карточки. Сохраните.
4. Введите 240 Вт и 75 кг. Ожидаемый результат — **3.20 Вт/кг**. При нулевой массе появится подсказка.

Оба поля общие для пользователей этого экземпляра. При запуске они сбрасываются на ноль, но прошлые значения могут оставаться в истории Home Assistant. Для проверки используйте вымышленные данные. Карточка не отправляет числа на сайт. Кнопки открывают страницы Endurance Hunters только по нажатию. Для полностью автономной панели удалите последний блок `- type: horizontal-stack` вместе с вложенными кнопками.

Для удаления уберите карточку и два добавленных блока, проверьте конфигурацию и перезапустите Home Assistant.

## English

### Weekly plan and actual minutes

This package works independently of the power card. Enter all six Home Assistant text fields manually. There is no diary connection, external link or automatic reset.

1. Back up `configuration.yaml`. Check that all six entity names in [eh_weekly.yaml](eh_weekly.yaml) are unused. Put that file beside `configuration.yaml` and include it as shown below.

```yaml
homeassistant:
  packages:
    eh_weekly: !include eh_weekly.yaml
```

2. Merge existing sections without repeating keys. If you already use `packages: !include_dir_named packages`, put only `eh_weekly.yaml` in the `packages` directory and skip the snippet above. Check configuration under Developer Tools → YAML. Restart Home Assistant once the check passes.
3. Edit the dashboard, add a manual card, paste [weekly-en.yaml](weekly-en.yaml) in full and save. For each sport, enter the weekly target and minutes completed since the start of the week. Update the cumulative figures after each session.
4. Try running 90/50, cycling 60/80 and swimming 30/0. Expect 180 minutes planned, 130 completed and **70 left**. That leaves 40 minutes of running and 30 of swimming. Extra cycling minutes cannot cancel other targets.

Enter 0–9999 whole minutes. Enter two zeros for a sport with no target and no activity. Leave unknown values blank. Incomplete totals show a dash. Clear all six fields manually at the start of each week.

Anyone with access to these helpers shares their values. Home Assistant restores previous values after restart. Recorder may store changes in its history database. Clearing the fields leaves the history intact. To uninstall, remove the card, package reference and file, check the configuration and restart Home Assistant.

### Power per kilogram

The card divides power in watts by body weight in kilograms. It reads two Home Assistant helpers. It needs no training diary, tokens or custom plugins.

1. Check that `input_number.eh_power` and `input_number.eh_weight` are unused. Back up `configuration.yaml`. Add [helpers.yaml](helpers.yaml) to it. If you already have an `input_number:` section, merge only the two nested entries. For `!include`, put the nested entries in the included file without the top-level key.
2. Check the configuration under Developer Tools → YAML. If it passes, restart Home Assistant when convenient.
3. Edit the dashboard, add a manual card and paste all of [card-en.yaml](card-en.yaml) into the card YAML editor. Save.
4. Enter 240 W and 75 kg. Expect **3.20 W/kg**. Zero weight displays a prompt.

Both helpers are shared across users of the instance. They reset to zero at startup, but previous values may remain in Home Assistant history. Test with fictitious numbers. The card sends no values to the website. Buttons open Endurance Hunters pages only when tapped. To remove external links, delete the final `- type: horizontal-stack` block and its nested buttons.

To uninstall, remove the card and the two added entries, check the configuration and restart Home Assistant.

## Проверка / Tests

В каталоге примера выполните команду ниже с Python 3, PyYAML и Jinja2. Тесты проверяют YAML, ссылки и расчёты по условным данным. Они не запускают Home Assistant.

Run this command from the example directory with Python 3, PyYAML and Jinja2. These tests check YAML, links and sample calculations without running Home Assistant.

```sh
python3 -B -m unittest -v
```

## Документация / Documentation

- [Packages](https://www.home-assistant.io/docs/configuration/packages/) · [Input text](https://www.home-assistant.io/integrations/input_text) · [Recorder](https://www.home-assistant.io/integrations/recorder/)
- [Home Assistant configuration](https://www.home-assistant.io/docs/configuration/) · [Input number](https://www.home-assistant.io/integrations/input_number/)
- [Entities](https://www.home-assistant.io/dashboards/entities/) · [Markdown templates](https://www.home-assistant.io/dashboards/markdown/)
- [Vertical stack](https://www.home-assistant.io/dashboards/vertical-stack/) · [Horizontal stack](https://www.home-assistant.io/dashboards/horizontal-stack/)
- [Button](https://www.home-assistant.io/dashboards/button/) · [Dashboard actions](https://www.home-assistant.io/dashboards/actions/)
