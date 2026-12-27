# Apple Shortcuts · Actual minus plan

Build this shortcut locally in Shortcuts. This is a recipe, with no signed shortcut file or external actions.

1. Create a shortcut named Training delta. Add **Ask for Input**, choose **Number** and enter the prompt “Planned minutes”. Rename its Magic Variable to Plan.
2. Add another **Ask for Input** with **Number** and “Actual minutes”. Rename its result Actual.
3. Add **Calculate**. Select Actual for the first variable, subtraction, then Plan for the second variable.
4. Add **Show Result** with the calculation result followed by “ min”. Run it with 30 then 32. Expect 2 min. With 60 then 55 expect −5 min.

# Быстрые команды Apple · Факт минус план

Соберите команду в приложении «Команды». Это инструкция без подписанного файла и внешних действий.

1. Создайте команду «Разница в минутах». Добавьте действие «Запросить ввод» с типом «Число» и вопросом «Сколько минут по плану?». Назовите результат «План».
2. Ещё раз запросите число с вопросом «Сколько минут по факту?». Назовите результат «Факт».
3. Добавьте вычисление. Первой переменной выберите «Факт», затем знак минус и переменную «План».
4. Добавьте действие показа результата вычисления с подписью « мин». Проверьте на числах 30 и 32. Должно получиться 2 мин. Для 60 и 55 получится −5 мин.

[Apple · Ask for Input](https://support.apple.com/guide/shortcuts-mac/use-the-ask-for-input-action-apd68b5c9161/mac)
