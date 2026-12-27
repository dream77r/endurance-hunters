# Endurance Hunters training journal and splits

[Русский](README.ru.md)

All entries are fictional. The kit runs independently of an Endurance Hunters account. Importing a copy into a hosted service sends it to that service. For local use, keep the workbook on your device or use a local vault.

## Start with one session

- **Excel / Google Sheets** — open `training-log.xlsx` in Excel or import it into a new spreadsheet in Sheets. Replace the sample rows. Enter session, ISO date, planned and actual minutes in A–D and notes in F. Column E computes actual minus plan for rows 2–101. A blank actual leaves the result blank. Zero means a missed session and counts in the difference. Copy the formula down for more rows.
- **Notion** — import `training-log.csv` as a new database. Choose Session as the title, Date ISO as text and minute columns as numbers. The CSV contains static results. For automatic updates, add a formula property with `prop("Actual min") - prop("Plan min")` and use it on completed rows only. A missing number can count as zero.
- **Obsidian** — enable the core Templates plugin. Place `workout.md` in its configured folder. In a new note, insert the template, fill the table and enter the difference manually.
- **Apple Shortcuts** — [build a two-input minute calculator](shortcuts.md).
- **n8n** — import `splits.n8n.json` from file into an empty workflow. In the Splits Code node set distanceMeters and goalSeconds. Run manually and inspect its output. The example produces 22 rows for 21,097.5 m in 7,200 s. Each row contains cumulative meters, seconds for the segment and cumulative seconds. The final segment is 97.5 m. No credentials, network nodes or schedule are included.

## Build from source

From this folder, run `python3 build.py` to create `dist/endurance-hunters-community-kit.zip` and unpacked files. Only the Python standard library is required. Run `python3 test_kit.py` with Node.js available for the embedded JavaScript checks.

[Excel format](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/structure-of-a-spreadsheetml-document) · [Sheets](https://support.google.com/docs/answer/9331167) · [Notion](https://www.notion.com/help/import-data-into-notion) · [Obsidian](https://help.obsidian.md/plugins/templates) · [n8n](https://docs.n8n.io/workflows/export-import/)
