# Endurance Hunters tools

[English guide](https://endurance-hunters.ru/en/ai) · [Инструкция на русском](https://endurance-hunters.ru/ai) · [Training diary source](https://github.com/dream77r/endurance-hunters) · [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.dream77r%2Fendurance-hunters/versions/latest)

Try “What pace gives me a 50-minute 10 km?” or “Сколько Вт/кг при 240 Вт и 75 кг?” The answers should be 5:00/km and 3.20 W/kg. To check triathlon arithmetic, enter swim, T1, bike, T2 and run times of 30, 3, 75, 2 and 50 minutes. Expect a finish of 2:40:00.

## Skills for OpenCode, Codex, Cursor, GitHub Copilot and Gemini CLI

Run the first command to inspect the available skills. The second installs only the calculators. Replace `opencode` with `codex`, `cursor`, `github-copilot` or `gemini-cli` as appropriate. Review the prompts and keep installation project-local.

```sh
npx skills@1.12.2 add dream77r/endurance-hunters --list
npx skills@1.12.2 add dream77r/endurance-hunters -a opencode --skill running-pace watts-per-kg triathlon-splits
```

Two further diary skills and five extra standalone skills are available: `swimming-css`, `workout-builder`, `workout-export`, `training-data-import`, `race-preparation`, `training-week` and `plan-vs-actual` (10 skills total). Supply anonymous rows in chat; only the weekly review and race-preparation skills optionally support a connected diary on explicit request.

## Codex CLI marketplace

Choose one package. The calculator package has no MCP configuration. The full package also includes the two diary skills and offers a connection to the hosted server.

```sh
codex plugin marketplace add dream77r/endurance-hunters-tools@v0.1.0
codex plugin add endurance-hunters-calculators@endurance-tools
```

For the full package use `codex plugin add endurance-hunters@endurance-tools` instead of the second command. This is a GitHub marketplace maintained by the project. No OpenAI directory approval is implied.

## BB

```sh
bb plugin install git:https://github.com/dream77r/endurance-hunters-tools.git@v0.1.0
```

The BB plugin supplies the five skills and three local calculation tools. Ask your agent to call `endurance_running_pace`, `endurance_watts_per_kg` or `endurance_triathlon_splits`. No diary login is required. Your AI provider may charge for chat.

## Optional hosted diary

Use a client supporting Streamable HTTP with OAuth. For VS Code with GitHub Copilot, merge this entry into your workspace MCP configuration. Keep any other servers.

```json
{
  "servers": {
    "endurance-hunters": {
      "type": "http",
      "url": "https://endurance-hunters.org/api/mcp"
    }
  }
}
```

Self-hosters should use their own diary address. Review the OAuth permissions before connecting. History alone requires `read:activities`. The assistant may receive entries outside the requested date range. Never paste credentials or upload private workouts in [public issues](https://github.com/dream77r/endurance-hunters/issues).

## Build and test

Use Node.js 22.24 or later and BB with a compatible plugin SDK. Run `npm ci --ignore-scripts`, `npm test`, `npm run typecheck` and `bb plugin build` in the exported tools repository. [Build from source](https://github.com/dream77r/endurance-hunters/tree/main/integrations). License AGPL-3.0-only.
