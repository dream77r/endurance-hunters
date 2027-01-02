# Карта интерфейса Endurance Hunters (обновление 2027)

Документ фиксирует оболочку, основные экраны и охват единого обновления.
Эталон: согласованный прототип статистики A (обзор) + B (тренировки) +
C (восстановление).

## Общая оболочка и навигация

- `apps/web/src/App.tsx` — шапка, основная навигация дня (ПК: сегментированная
  панель; телефон: нижняя панель), меню «Ещё», поиск по разделам, переключатель
  темы (ПК), язык, профиль.
- `apps/web/src/index.css` — единые токены света и темноты (`--eh-page`,
  `--eh-bg`, `--eh-subtle`, `--eh-border`, `--eh-ink*`, `--eh-salmon`, `--eh-hot`,
  `--eh-blue`, `--eh-purple`, `--eh-mint`, `--eh-plan`), радиус карточек 21 px,
  мягкая тень, моно-заголовки/числа и спокойный sans-текст.
- Общие примитивы: `apps/web/src/styles.ts`, `BrandMark`, `ThemeToggle`,
  `LanguageToggle`, `PublicNavigation`, `PublicLayout`.

## Основные экраны

| Экран | Маршрут | Компоненты | Охват |
| --- | --- | --- | --- |
| Сегодня | `/` | `TodayWindowPage` (не редактировался — отдельный исполнитель), оболочка и токены общие | оболочка, стили, темы |
| Календарь | `/calendar` | `CalendarAndNavigatorPage`, `TrainingWeek`, `WeekPlanner`, `ThresholdsGuide` | шапка, неделя, карточки плана/факта, сезонные инструменты, ПК и телефон |
| Статистика (A/B/C) | `/stats` | `ProAnalyticsPage`, `PeriodStatsView`, `StatsCharts`, `YearReview`, `ShareCardModal` | обзор A, тренировки B, восстановление C, графики, шаринг, ПК и телефон |
| Динамика Pro | `/pro` | `ProAnalyticsPage`, `ProAnalyticsPanels`, `AnalyticsCards`, `TrainingLoadChart` | токены, карточки, вкладки |
| Разбор тренировки | `/pro?view=session` / `/pro?activity=...` | `ProAnalyticsPage`, `IntervalBreakdownCard`, `ZoneDistributionCard` | токены, карточки, старая функциональность сохранена |
| Тренировки | `/workouts` | `WorkoutsPage`, `RideChart`, `workouts/rides` | заголовок, фильтры, карточки, гид |
| ИИ-тренер | `/coach` | `AiCoachPage`, `AiCoachChat`, `AiCoachSetup` | шапка, ширина, карточка чата, токены |
| Библиотека и наука | `/library` | `MethodologyPage`, `MethodologyCatalogue` | заголовок, карточки шаблонов, таблицы, формы |
| Профиль и настройки | `/settings` | `SettingsIntegrationsPage`, `GarminPanel`, `IntervalsPanel`, `AiCoachSetup`, `ProfileIdentity` | шапка, боковая навигация, карточки, плитки источников, профиль |
| Сообщество и клубы | `/community`, `/clubs` | `CommunityPage`, `SocialClubsPage`, общие компоненты | токены, карточки, вкладки, навигация |
| Публичные страницы | `/tools`, `/workouts/builder`, `/guides/*`, `/widgets`, `/integrations`, `/privacy`, `/ai` | `ToolsPage`, `BuilderPage`, `ResourcePage`, `WidgetsPage`, `IntegrationsPage`, `PrivacyPage`, `AgentsPage` | общая оболочка и токены, шапки |
| Публичный челлендж | `/c/:slug` | `PublicChallengePage` | общая оболочка, токены, карточки и таблицы |
| Витрина тренера | `/coaches/:id/showcase` | `CoachShowcasePage` | общая оболочка, токены, карточки и таблицы |
| Служебные | `/dream`, `/admin` | `AdminPage`, `AdminFeedbackSection` | токены, карточки |
| Гостевой экран | `/` без сессии | `GuestWelcome`, `AuthPanel`, `PublicNavigation` | токены, темы |
| Ошибки | любой маршрут | `ErrorBoundary`, `RouteFallback` | токены |

## Статистика: что именно изменено

- Вкладки вида A «Обзор», B «Тренировки», C «Восстановление» внутри «Итогов»;
  прежние вкладки «Итоги», «Динамика», «Разбор тренировки» и шаринг сохранены.
- `PeriodStatsView` собирает KPI, ритм «План / Факт», выбор дня, разбор занятия,
  список выполненных тренировок, разбивку по спорту, восстановление с дневными
  графиками сна, HRV, пульса покоя и стресса.
- План по дням недели берётся из `/api/v1/calendar/week`, факт — из
  `/api/v1/activities`. Дневные значения восстановления — из нового
  аддитивного поля `days` ответа `/api/v1/state-window/summary`.
- График пульса занятия строится по реальным сэмплам
  `heart_rate_series` из `/api/v1/activities/{id}/performance`; при отсутствии
  замеров показывается честная подпись, без выдуманной кривой.
- Расхождение «4 тренировки, 5 ч 11 мин без дистанции, видов спорта и ключевой
  тренировки» воспроизведено на синтетике: раньше `periodStats.ts` при пустом
  списке тренировок досчитывал сессии из дневного `recorded-volume` как
  «other» без дистанции и без ключевой тренировки. Теперь `recorded-volume`
  остаётся контекстом нагрузки и не подменяет тренировки, нули и виды спорта.
- Пустые состояния честные: «—» вместо нулей, «нет записей за период»,
  «в записи нет замеров пульса», «дневных измерений нет».

## Доступность и адаптив

- Роли `tablist`/`tab`, `aria-selected`, `aria-pressed`, roving tabindex и
  переключение вкладок стрелками/Home/End, подписи кнопок дней,
  `role="img"` и `aria-label` у графиков, управление графиком пульса
  стрелками клавиатуры, видимый фокус, `prefers-reduced-motion`.
- ПК, планшет и телефон: сетка 12 колонок на ПК, одна колонка и 2×2 KPI на
  телефоне, нижняя навигация, отсутствие горизонтального переполнения.
- Светлая и тёмная темы на общих токенах.

## Границы задачи

- `TodayWindowPage`, `WorkoutPurpose`, их тесты и namespace `purpose` в локалях
  не изменялись — отдельный исполнитель.
- Реальные данные, секреты, прод, выкат, пуш и новые доступы не использовались.
