# Endurance Hunters tools

[English guide](https://endurance-hunters.ru/en/ai) · [Инструкция на русском](https://endurance-hunters.ru/ai) · [Training diary source](https://github.com/dream77r/endurance-hunters) · [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.dream77r%2Fendurance-hunters/versions/latest)

Try “What pace gives me a 50-minute 10 km?” or “Сколько Вт/кг при 240 Вт и 75 кг?” The answers should be 5:00/km and 3.20 W/kg. To check triathlon arithmetic, enter swim, T1, bike, T2 and run times of 30, 3, 75, 2 and 50 minutes. Expect a finish of 2:40:00.

## Skills for OpenCode, Codex, Cursor, GitHub Copilot and Gemini CLI

Run the first command to inspect the available skills. The second installs the local calculators, workout builder and export skills. Replace `opencode` with `codex`, `cursor`, `github-copilot` or `gemini-cli` as appropriate. Review the prompts and keep installation project-local.

```sh
npx skills@1.12.2 add dream77r/endurance-hunters-tools --list
npx skills@1.12.2 add dream77r/endurance-hunters-tools -a opencode --skill sports-tools workout-builder workout-export
```

The other eight skills are `running-pace`, `watts-per-kg`, `triathlon-splits`, `swimming-css`, `training-data-import`, `race-preparation`, `training-week` and `plan-vs-actual`. Use anonymous examples in chat. Only weekly review and race preparation can use an optional diary connection on explicit request.

## Codex CLI marketplace

Choose one package. The calculator package has eight skills and no MCP configuration. The full package adds weekly review, plan comparison and race preparation. It includes an optional connection to the hosted diary.

```sh
codex plugin marketplace add dream77r/endurance-hunters-tools@v0.3.0
codex plugin add endurance-hunters-calculators@endurance-tools
```

For the full package use `codex plugin add endurance-hunters@endurance-tools` instead of the second command. This is a GitHub marketplace maintained by the project. No OpenAI directory approval is implied.

## BB

```sh
bb plugin install git:https://github.com/dream77r/endurance-hunters-tools.git@v0.3.0
```

The BB plugin supplies all eleven skills and 23 local calculation tools. Ask your agent to call `endurance_running_pace`, `endurance_watts_per_kg` or `endurance_triathlon_splits`. No diary login is required. Your AI provider may charge for chat.

## Local calculators for Codex, OpenCode and other MCP clients

The packaged sports-tools skill includes a local CLI. Its scripts and the optional stdio MCP server require Node.js 22.24+ with TypeScript stripping. No npm install, API key, network listener or diary login is needed for these scripts. If your client cannot run scripts, use the [web calculators](https://endurance-hunters.ru/en/tools). Review local code before running it.

From a trusted checkout of this release, inspect the schemas or check swim pace:

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/dream77r/endurance-hunters-tools.git
cd endurance-hunters-tools
node --experimental-strip-types cli.ts --list
printf '%s\n' '{"time400Seconds":400,"time200Seconds":190}' | node --experimental-strip-types cli.ts endurance_swim_css
```

Expect 1:45 per 100 m. To expose all 23 calculators as tools in Codex, optionally run from that directory:

```sh
codex mcp add endurance-calculators -- node --experimental-strip-types "$PWD/mcp.ts"
```

For [OpenCode v2](https://opencode.ai/docs/mcp-servers/) merge this entry into your project configuration and use the absolute path to your checkout. Check the connection with `opencode mcp list`. For other stdio clients use the same executable and arguments.

```json
{"mcp":{"servers":{"endurance-calculators":{"type":"local","command":["node","--experimental-strip-types","/absolute/path/to/endurance-hunters-tools/mcp.ts"]}}}}
```

Choose your chat inputs carefully. Your AI provider receives the conversation. The local tools never access the training diary. They return a calculator link without your inputs. To save a one-hour cycling plan, paste `600@50,2400@80,600@50` in the [workout builder](https://endurance-hunters.ru/en/workouts/builder), review it and download ZWO. For a marathon use the [race plan](https://endurance-hunters.ru/en/tools/race-plan#marathon) and export CSV after setting pauses and start time.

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
