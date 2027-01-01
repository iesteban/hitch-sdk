# @hitchapps/sdk

The SDK for building an MCP App, a connector with tools and interactive widgets that works in Claude, ChatGPT and other hosts that support MCP Apps, and hosting it on [Hitch](https://hitchhub.org). It comes with per-user storage and the `hitch` CLI that builds and deploys the app.

You write an MCP server with tools, and React widgets that the tools show as interactive cards in the chat. `hitch deploy` builds both and prints the URL of a connector ready to add to Claude, ChatGPT or another host. Hitch runs the app on Cloudflare and, unless the app sets `"auth": "none"`, gives each end user an anonymous identity and their own storage.

> **Prerelease.** The SDK is a prerelease. The local commands, such as `hitch init`, `hitch dev` and `hitch build`, work today, on your machine. Hosting (`hitch login`, `hitch deploy`) is coming: it opens to every developer when production goes live.

## Try it locally

This works today. Create an app from a template (`quiz`, `game` or `form`) and run it on your machine:

```sh
npx @hitchapps/sdk@next init my-app --template quiz
cd my-app
npm install
npx --no-install hitch dev
```

`hitch dev` prints the app's local URL, `http://127.0.0.1:8787/mcp`. Connect a local MCP host such as MCPJam (`npx @mcpjam/inspector@latest`) to it over Streamable HTTP, call the tools and see their widgets. Claude and ChatGPT can't reach a local URL: see [`hitch dev`](#hitch-dev).

## Deploy

This needs hosting, which opens when production goes live; until then, `hitch login` can't sign you in. From the app folder, sign in and deploy:

```sh
npx --no-install hitch login
npx --no-install hitch deploy
```

`hitch deploy` prints the app's connector URL, ending in `/mcp`. Add it to Claude, ChatGPT or any other host that supports MCP Apps; in Claude, as a custom connector (**Customize → Connectors → Add → Add custom connector**).

## Install

To add the SDK to an existing project instead:

```sh
npm install @hitchapps/sdk@next
```

It needs Node 24 or later. If your `tsconfig.json` sets `skipLibCheck: false`, also install `@types/node`: the MCP SDK's declarations name Node types, even in widget code.

## Entry points

The widget and server entry points mirror [`@modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) (its root, `/react` and `/server`); `/contract` is Hitch's own. A widget is what the MCP Apps specification calls a View.

| Import | Runs in | For |
|---|---|---|
| `@hitchapps/sdk/server` | the app's Worker | `createApp`, `app.tool`, `app.widget`, `ctx`, `z`, `ToolError` |
| `@hitchapps/sdk/react` | the widget | `WidgetProvider` and the hooks (`useToolResult`, `useCallTool`, …) |
| `@hitchapps/sdk` | the widget | `createWidget`, for widgets without React |
| `@hitchapps/sdk/contract`, `/contract/api` | anywhere | the names, limits and types the platform and the SDK share; the deploy API's endpoints |

Widget code imports the server only with `import type`, to type a tool's result from its handle.

## Display modes

Declare on `app.widget` how a widget can be shown:

```ts
app.widget("game", {
  entry: "widgets/game.tsx",
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "fullscreen",
});
```

- `displayModes` lists the modes the widget supports (`"inline"`, `"fullscreen"`, `"pip"`). The host gets the list, and so does the widget, which declares the same one. The served list wins over the `displayModes` prop of `WidgetProvider`, and a prop that disagrees logs a warning.
- `preferredDisplayMode: "fullscreen"` asks the host to open the card out of the chat with no click: Claude's side panel, full screen in ChatGPT. Hosts may ignore it.
- The templates set both, so their cards open out of the chat. To stay inline in both hosts, set neither option: ChatGPT opens full screen a widget that lists both `inline` and `fullscreen` with no preference.

Both are fields of the MCP Apps draft, not of the 2026-01-26 specification. Request a mode from widget code only on a click, and render a Maximize/Restore button as the way out and back.

## The `hitch` CLI

The package installs `hitch` into `node_modules/.bin`: run it as `npx --no-install hitch <command>` or from an npm script, in the app folder (the one with `hitch.json`); without `--no-install`, npx fetches the unrelated npm package `hitch` when the local one is missing, and runs it, without asking when there is no terminal.

- `hitch init <folder> --template <quiz|game|form>` creates an app from a template. It is the one command run from the parent folder (or with `.` inside an empty folder); before the SDK is installed, run it as `npx @hitchapps/sdk@next init <folder> --template <quiz|game|form>`. On a terminal it asks for a missing folder or template.
- `hitch login` signs in with GitHub (needs hosting, which opens with production); `hitch logout` signs out.
- `hitch build [--out-dir <dir>]` builds the app into one Worker module.
- `hitch dev [--port <port>]` runs the app on this machine (see below).
- `hitch deploy` builds and deploys the app, and prints the connector URL as its last line; warnings, such as a quota pause, go to stderr. It needs hosting, which opens with production.
- `hitch rollback [deploymentId]` goes back to an earlier deployment. The ID is on the Hitch dashboard's Deployments page; without one, it goes back to the version that was live before the current one. It needs hosting, which opens with production.
- `hitch secret <put|list|delete>` manages a deployed app's secrets. `put` reads the value from a hidden prompt or stdin, never from an argument. It needs hosting, which opens with production; `hitch dev` reads local secrets from a file instead (see below).
- `hitch skills sync` replaces `.agents/skills/<name>` and `.claude/skills/<name>` in the current folder with this version's skills; local edits to those folders are lost.
- `hitch --help` prints the help; `hitch --version` prints the version of `@hitchapps/sdk`.

### `hitch dev`

`hitch dev` builds the app and runs it on `workerd`, the runtime Hitch runs apps on, through [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/). It prints the URL as its last line, `http://127.0.0.1:8787/mcp` by default (`--port` changes it), and runs until you press Ctrl-C.

- **Install Miniflare** first; it is an optional dependency, because its binary is large and `hitch deploy` doesn't need it: `npm install --save-dev miniflare@5.20261208.1` (the oldest version that supports `hitch dev`; `hitch dev` prints the line if it is missing or outdated). Any newer 5.x Miniflare works too, and the optional peer dependency accepts `^5.20261208.1`.
- **Rebuilds on change.** It watches the app folder (not `.hitch/`, `node_modules/` or `.git/`) and, a moment after you save, rebuilds and reloads the server, then prints `Rebuilt <time>` on stderr. A build that fails prints its error and keeps serving the last good build; a build that builds but fails to load prints the error and goes back to the last good one. Each rebuild restarts `workerd`, so in-memory stores start empty again. It also warns on stderr when the project's `hitch-app` skill is for another SDK version (`hitch skills sync` updates it). After `Rebuilt`, list the tools again in your inspector and run the tool again to see new tools and widget HTML; a request sent during the reload fails. `.dev.vars` and `hitch.json` are read once, when `hitch dev` starts: restart it after changing them.
- **Connect** a local MCP host such as MCPJam (`npx @mcpjam/inspector@latest`) to that URL (Streamable HTTP). MCPJam connects by default. The MCP Inspector needs Protocol Era `auto` or `modern` (Server Settings, or `--protocol-era modern`); its default, `legacy`, gets `Unsupported protocol version`.
- **Loopback only.** The server binds `127.0.0.1` and answers requests whose `Host` is loopback; a tunnel gets `403`, so Claude and ChatGPT can't reach it. To try the app in them, deploy it under a second app name, once hosting opens. Never make a tunnel rewrite `Host` (ngrok `--host-header=rewrite`, cloudflared `--http-host-header`): that would publish the app as `dev-user`, with your secrets-file values. In-process tests (`app.fetch`) address the app as `http://localhost/mcp`: in development mode any other host gets `403`.
- **Anyone on localhost is `dev-user`.** Every request is the user `dev-user`, and only pages served from `localhost` or `127.0.0.1` (another local dev server) and processes on this machine can call the local app, with the values of `.dev.vars`. Don't run `hitch dev` with secrets you wouldn't hand to those.
- **Secrets** come from a `.dev.vars` file in the app folder (`NAME=value`, never committed; add it to `.gitignore`). Names starting with `HITCH_` are refused. `ctx.log` and your own `console.debug`, `log`, `info`, `warn`, `error`, `trace` and `assert` replace these values with `[REDACTED]`: every `ctx.env` string of 6 or more characters and, in a deployed app, every secret listed at its last deploy, whatever its length. A value that is a URL is also replaced in its normalised form.
  - `console.*` receives a redacted copy of each argument: strings, object keys and values, `Error`s (name, message, stack, cause and other properties) and `Symbol` descriptions. As with `JSON.stringify`, a value with a `toJSON` method (a `Date`, a `URL`) is written as its result; a `URL` whose percent-decoded form holds a secret is written decoded and redacted; typed arrays, `ArrayBuffer`s and `DataView`s are written as a placeholder such as `"[Uint8Array(16)]"`; other objects are copied over their own enumerable properties, so a `Map`, a `Set`, a `RegExp` or `Headers` is written as `{}`; a cycle is written as `"[Circular]"` and what can't be read as `"[unserializable]"`. A string that reads as one of the SDK's own lines is written with an `[app] ` prefix.
  - Not covered: other `console` methods (such as `console.dir`, `console.table`, `console.group` and `console.timeLog`), lines written at module scope before the first request, a `console` method saved in a variable before the first request, the runtime's own records of uncaught exceptions, numbers, a `console` method that can't be assigned (it stays unwrapped), and transformed values (split, cut or encoded, as in a percent-encoded URL kept in a string). Never log secrets or personal data.
- **What a local run doesn't reproduce:** the gateway's sign-in (`ctx.user` is `dev-user`, also for an `"auth": "none"` app), per-user storage (stores are in memory and start empty each run), quotas, and these: everyone is `dev-user`, so per-user and shared stores look alike; CPU, memory and subrequest limits aren't enforced; `fetch` reaches `localhost` and private addresses (a deployed Worker can't fetch IP addresses directly); and `request.cf` holds placeholder values.

Once hosting is open, set `HITCH_TOKEN` in CI to a CI token from the dashboard's Account page instead of running `hitch login`. Store it as an encrypted CI secret (in GitHub Actions, a repository secret), never in a file or a workflow. Leave `HITCH_API_URL` unset: it points the CLI at another Hitch deployment, for the Hitch team's own testing, and the CLI sends your token there.

## Skills for coding agents

The package ships [Agent Skills](https://agentskills.io) that teach a coding agent how to build on Hitch:

- [`hitch-app`](skills/hitch-app/SKILL.md): tools, widgets, storage, secrets, accessibility and `hitch.json`;
- [`hitch-ci`](skills/hitch-ci/SKILL.md): deploying from GitHub Actions with a CI token, once hosting is open.

`hitch init` copies them into `.agents/skills/` and `.claude/skills/`. After you upgrade the SDK, run `hitch skills sync` to update them. Each skill records the SDK version it was written for.

In Claude Code you can install them as a plugin instead:

```
/plugin marketplace add iesteban/hitch-sdk
/plugin install hitch@hitch
```

## Versions

Releases are published under the `next` tag while the SDK is a prerelease. `0.0.0` on `latest` is a deprecated placeholder: install `@next`.

## Contributing

This repository is a mirror: the SDK is developed in Hitch's private repository, and each release is exported here. Issues are welcome. A pull request is applied by hand in the private repository and arrives here with the next snapshot, so it isn't merged on GitHub.

To build the package, run `pnpm install` and `pnpm build`. Pack it with `pnpm pack`, never `npm pack`: only pnpm applies the `publishConfig` that points the package at `dist/`.

## License

[MIT](LICENSE)
