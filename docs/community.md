# Join Endurance Hunters

[Русская версия](ru/community.md) · [Contributors on GitHub](https://github.com/dream77r/endurance-hunters/graphs/contributors) · [Issues](https://github.com/dream77r/endurance-hunters/issues)

## People and projects

The contributor graph above lists people credited by GitHub. You can also contribute by testing a club handout, translating a workflow or documenting an import. Check existing issues and pull requests before picking a task. The numbers below identify ideas on this page, not GitHub issues.

Read [Contributing](../CONTRIBUTING.md) and the [CLA](../CLA.md). Use synthetic examples throughout. For code changes, reproduce the problem with a failing test first, add both English and Russian interface text and run `./scripts/verify.sh` from the repository root. In the pull request describe what you tried and what you expected.

## Two integrations to try

- **Club website.** Open [the widget builder](https://endurance-hunters.ru/en/widgets), copy the pace widget into a local HTML page and enter 8 km in 36:00. Expect 4:30/km. The calculator runs in its own frame. Test it before putting it on a club site.
- **Coach’s notebook.** In [Obsidian](https://github.com/dream77r/endurance-hunters-obsidian), select two lines containing `run;20;4` and `run;25;5`. Preview the summary. It should show two runs, 45 minutes and 9 km. Cancel to leave the note untouched.

## Proposed roadmap

First cover data loss and ambiguous totals in imports. Then improve accessibility and bilingual feedback. Finally check that a workout or calculation gives the same result across tools. Each row below can be tackled independently.

### Imports and history

| Idea | Start in | Acceptance check |
| --- | --- | --- |
| 1. Mixed GPS quality | [GPX tests](../apps/web/src/tests/tools.test.ts) | Put an invalid latitude between two valid points. Both valid points survive in order and the bad one disappears. |
| 2. Indoor TCX feedback | [Converter](../apps/web/src/tools/gpx.ts) | A valid ride with no coordinates explains why a track cannot be made. Broken XML has a different message. Neither offers a download. |
| 3. Nested archive folders | [Archive tests](../apps/api/tests/test_activity_archives.py) | Put one activity directly under activities and a second inside activities/photos. Expect one import and one skip. |
| 4. Repair a partial import | [Archive tests](../apps/api/tests/test_activity_archives.py) | Replay a two-file ZIP after replacing its broken file with a distinct valid session. Expect one match, one addition and two sessions overall. |
| 5. MCP page boundaries | [Gateway tests](../apps/api/tests/test_mcp_and_scoped_tokens.py) | Fetch three dated rides with limit 2 and offsets 0 and 2. IDs never repeat and the second page totals cover only the oldest ride. |

### Usability and translation

| Idea | Start in | Acceptance check |
| --- | --- | --- |
| 6. Translation variables | [Locale tests](../apps/web/src/tests/locales-parity.test.ts) | Compare sets of interpolation names per key. Swapping variable order passes. Dropping a name reports its key. |
| 7. Private browsing theme | [Theme tests](../apps/web/src/tests/theme.test.tsx) | Mock storage reads throwing an error. Follow the device theme on load and allow a manual switch in that tab. |
| 8. Narrow screens | [Browser tests](../apps/web/e2e/smoke.spec.ts) | At 320 CSS pixels open both languages of the Docker guide. Its longest command wraps without horizontal page scroll. |
| 9. Guide navigation | [Guide page](../apps/web/src/guides/GuidesPage.tsx) | Add a link to the next article at the end. Keep the selected language and return to the index after the last article. |
| 10. Long upload reports | [Import screen](../apps/web/src/pages/SettingsIntegrationsPage.tsx) | With 12 failures, show the count and first three names. A keyboard user can reveal the rest and collapse the list. |

### Interoperability

| Idea | Start in | Acceptance check |
| --- | --- | --- |
| 11. Time across midnight | [Workout exports](../apps/web/src/workouts/rides.ts) | For a 25-minute ride starting at 23:50 UTC on 31 December, parse the calendar export and verify an end at 00:15 UTC on 1 January. |
| 12. Printable interval sheet | [Workout library](../apps/web/src/pages/WorkoutsPage.tsx) | In print preview, show each step of Canal path with minutes and FTP percentage, hide download buttons and avoid clipping text on A4. |
| 13. Two widgets on one page | [Widget tests](../apps/web/src/tests/widgets.test.ts) | Add a browser fixture with two pace frames. Edit the first to 8 km in 36 minutes. The second still shows 5:00/km. |
| 14. Power comparison | [Home Assistant](../integrations/home-assistant/README.md) | Document a worked comparison with the web calculator using 225 W and 62.5 kg. Both should give 3.60 W/kg after rounding. |
| 15. Shareable notebook example | [Obsidian](https://github.com/dream77r/endurance-hunters-obsidian) | Add a bilingual indoor cycling example with two timed rides and one missing distance. Show the total minutes and a dash for distance, then restore the missing value and recalculate. |

## Club field test

Coaches and race organizers can try the [race day guide](https://endurance-hunters.ru/en/guides/race-day) with their club. Choose an example, check one arrival time by hand and look at the printed card on a phone. Note any missing details. Cycling groups can also try an [indoor ride](https://endurance-hunters.ru/en/workouts) in a training app and compare the duration and interval count.

[Share a finding on GitHub](https://github.com/dream77r/endurance-hunters/issues/new) with a sample, app version, expected result and actual result. Include your preferred credit if you wish. Leave out real activity files, coordinates, private account screenshots and health information. Public posts and endorsements are optional.

## Build an integration

Start with the [Python example](../integrations/sdk/README.md) on a synthetic week. Try the [templates](../integrations/community-kit/README.md) for calculations without a diary. If a tool needs your own training history, grant only the dedicated read scope. Document which fields the tool uses, where they are stored and what happens when access is denied.
