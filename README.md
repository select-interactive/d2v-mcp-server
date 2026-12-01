# d2v-mcp-server

Stdio MCP server for Data-To-Victory county master drafts.

The Data-To-Victory app stays the API. This package reads a master file locally and calls that API. It does not need the app checkout, and it does not open SQL.

The npm org `@select-interactive` does not exist, so this package is unscoped: `d2v-mcp-server`.

Not published to npm.

## Command

```bash
npx -y github:select-interactive/d2v-mcp-server
```

`npx -y d2v-mcp-server` works only after an npm publish. That publish has not been done.

## Environment

Set these on the process. Do not put the secret in the command, the arguments, or git.

| Variable | Required | Meaning |
| --- | --- | --- |
| `COUNTY_MASTER_DRAFT_API_BASE` | no | App origin, no trailing slash. Tools append `/api/v1/...`. Default `http://127.0.0.1:3000`. |
| `COUNTY_MASTER_DRAFT_SECRET` | for API tools | Bearer token. `scan_county_master` does not call the API. Every other tool does. |

Grok Bot runs this process on its cloud computer. `http://127.0.0.1:3000` is the bot's computer, not the Mac where the app is running. Set `COUNTY_MASTER_DRAFT_API_BASE` to an origin that computer can reach.

## Grok Bot

Ask the bot to add a custom stdio MCP server. Keep the secret in the server environment, not in the command.

```text
Add a custom MCP server called d2v-mcp-server that runs: npx -y github:select-interactive/d2v-mcp-server
```

Environment variables to give the bot with that server:

```text
COUNTY_MASTER_DRAFT_API_BASE
COUNTY_MASTER_DRAFT_SECRET
```

This GitHub repo is private. Grok Bot's cloud computer cannot clone it, so that `github:` command fails there until the package is published. After publish, the command is `npx -y d2v-mcp-server`.

## Tools

`list_counties`, `list_district_types`, `list_district_codes`, `list_election_types`, `list_known_elections`, `scan_county_master`, `submit_county_master_draft`, `check_county_master_draft`.

Requires Node.js 20 or newer.
