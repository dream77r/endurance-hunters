# Endurance Hunters integrations

The [skills](skills/) work in English and Russian. Only `training-week` and
`race-preparation` offer a diary lookup, and only when the user requests it. The other skills
work from numbers or anonymous rows in chat. For example, “What pace gives
me 50 minutes for 10 km?” should yield 5:00/km without a diary connection.

## Pick an integration

| Task | Start here |
| --- | --- |
| Calculate splits or inspect a local GPX or TCX file | [Browser extension](browser/) |
| Preview the intervals of a cycling workout | [VS Code](vscode/) |
| Compare a week with your plan | [Spreadsheet, Notion, Obsidian, Apple Shortcuts recipe and n8n](community-kit/) |
| Add a calculation to a bot or dashboard you control | [Telegram example](telegram/) or [Home Assistant](home-assistant/) |
| Extend your own self-hosted installation | [Python SDK with an offline example](sdk/) |
| Develop a watch data field | [Connect IQ source preview](connect-iq/) |
| Summarize a training note in Obsidian | [Community plugin](https://community.obsidian.md/plugins/endurance-hunters) |

[English directory](https://endurance-hunters.ru/en/integrations) · [Список интеграций](https://endurance-hunters.ru/integrations) · [Contributing](../docs/community.md)

## Build and check the AI packages

Run from the repository root with Python 3.12 or later. The build reads
only the listed files and uses the standard library. Use a fresh output
directory each time. The commands below neither sign in nor publish.

```sh
python3 -m unittest discover -s integrations -v
out=$(mktemp -d)
python3 integrations/build.py "$out"
```

| Output | Contents | Intended use |
| --- | --- | --- |
| `endurance-hunters-openai.zip` | Eleven skills, 23 local calculations and OAuth MCP configuration | ChatGPT and Codex, shared directory |
| `endurance-hunters-calculators.zip` | Eight standalone skills for calculations, workouts and file migration | Standalone ChatGPT and Codex skills, no MCP |
| `endurance-hunters-claude.zip` | Ten skills, MCP configuration, icon and README | Claude and Claude Code |
| [server.json](server.json) | Streamable HTTP remote with GitHub namespace | Official MCP Registry, outside the ZIPs |

Use the built ZIPs. The source directories contain only the files specific
to each target. The builder adds the shared skills, license and OpenAI icon.
The Claude icon is a 512×512 PNG rendering of [the site's SVG](../apps/web/public/icon.svg).
With the corresponding vendor CLIs installed, run these extra checks.

```sh
python3 -m zipfile -e "$out/endurance-hunters-claude.zip" "$out/claude"
claude plugin validate "$out/claude"
(cd integrations && mcp-publisher validate)
```

## Before sharing any connected package

The MCP endpoint is `https://endurance-hunters.org/api/mcp`. The OpenAI
configuration requests `read:activities` via OAuth with dynamic client
registration. Other clients can request different permissions. Check the
actual consent screen and cancel if it requests unnecessary access.
With only `propose:plan`, proposal responses omit `diff_payload`. Reading
the preview of existing workouts also requires `read:plan`.

Test discovery, PKCE sign-in, scope isolation, revocation and denial on
the deployed service with a dedicated synthetic account. Confirm that
`read:activities` exposes only `get_training_history`. History pages can
include names, tags, effort ratings and out-of-period records even when
the summary omits them. Review data minimization, retention, disclosure
and consent before any public submission. Exclude protected health
information, secrets and real athlete data from review materials. Check
the [privacy policy](https://endurance-hunters.ru/en/privacy) and
[support link](https://endurance-hunters.ru/en/ai#support) on the live site.

### ChatGPT and Codex

The [OpenAI portal](https://platform.openai.com/plugins) accepts the Codex
ZIP layout. The skills-only package has a distinct ID because OpenAI
currently disallows adding MCP to an existing skills-only listing. It
requires publisher eligibility, identity verification, scanning and review.
It does not require an MCP account, video or tool test cases.

The connected package **still needs an approved public terms-of-service URL**
in `interface.termsOfServiceURL` before review. Check the verified developer
identity, domain challenge, OAuth integration, tool scan and annotation
justifications. The manifest contains five positive and three negative
test cases. Seed the previous UTC week with more than 20 synthetic
records including swims and multisport activities. Leave 3–9 January 2000
empty. Run the cases and supply a real demo recording and test access
through the portal. Keep credentials out of the ZIP. The publisher must
confirm regions and policy attestations.

See [OpenAI submission requirements](https://developers.openai.com/plugins/deploy/submission)
and [privacy and safety guidelines](https://developers.openai.com/plugins/plugin-guidelines).

### Claude and Claude Code

Test each exposed tool with MCP Inspector and as a custom Claude connector.
The [Claude portal](https://claude.ai/directory/manage) requires an eligible
paid account. Submit the MCP connector first, then its plugin bundle under
the same organization. Use the same endpoint for both.

The plugin submission reads a GitHub folder. This repository uses
`export-ignore` to exclude private material, which conflicts with the
directory's repository checks. Keep those protections. For submission,
use an approved, separate GitHub source containing just the extracted
Claude ZIP, including its dotfiles. It must be public before listing.
The local ZIP can also be tested directly in Claude or with
`claude --plugin-dir "$out/claude"` in Claude Code.

See [publishing in Claude](https://claude.com/docs/directory/publish),
[plugin validation](https://claude.com/docs/plugins/pre-submission-checklist)
and [connector review](https://claude.com/docs/connectors/building/review-criteria).

### MCP Registry

Use the [remote server format](https://modelcontextprotocol.io/registry/remote-servers).
Check [namespace ownership](https://modelcontextprotocol.io/registry/authentication)
for `io.github.dream77r/endurance-hunters` and use a fresh version for
each release. The [registry workflow](https://modelcontextprotocol.io/registry/quickstart)
requires separate authentication and publication from the directory
containing `server.json`. Registry visibility does not imply approval by
OpenAI or Anthropic.

## Standalone distribution

[Installation instructions](TOOLS.md) cover project-local skills, the Codex CLI marketplace, BB and VS Code. Build the distribution in a fresh directory outside this repository.

```sh
python3 -m unittest discover -s integrations
out=$(mktemp -d)
python3 integrations/export_tools.py "$out/tools"
cd "$out/tools"
npm ci --ignore-scripts
npm test
npm run typecheck
bb plugin build
```

The integrator sources in `bb/` are templates. The export adds the web calculation engine and contains an allowlist of BB source files, the license, eleven skills and two Codex packages. Only the connected Codex package includes an MCP configuration. The BB tools calculate from their arguments locally. They do not use the network, account credentials or diary access. Check the release repository with `bb plugin publish --check` before tagging. The application release and the tool distribution have independent version histories.

## Offline packs for clubs

Run the following from the repository root after installing the web dependencies.
The exporter uses the same standalone HTML and ZWO/MRC files as the site. The
archives also include the license and the source location for this release.

```sh
out=$(mktemp -d)
(cd apps/web && node scripts/club-files.mjs "$out/packs")
for name in club-widgets indoor-rides; do
  (cd "$out/packs/$name" && python3 -m zipfile -c "$out/endurance-hunters-$name.zip" ./*)
done
```
