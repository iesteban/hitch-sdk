---
name: hitch-app
description: Build an MCP App to host on Hitch with @hitchapps/sdk - tools, widgets (interactive cards inside Claude, ChatGPT and other hosts that support MCP Apps), per-user storage, secrets, widget accessibility and the hitch.json manifest. Use when creating, extending or reviewing an app for Hitch, writing the platform's templates or examples, or answering how to do something with @hitchapps/sdk (createApp, app.tool, app.widget, ctx, WidgetProvider, useToolResult, useCallTool). Also use when asked to build an MCP App, a connector with a UI, an interactive card for Claude, ChatGPT or another host that supports MCP Apps, or an app that must work in more than one AI host.
metadata:
  hitch-sdk-version: "0.1.0-alpha.4"
---

# Building an app on Hitch

> **Prerelease.** `@hitchapps/sdk` is in its first prereleases and still being implemented. The server side (`createApp`, tools, widget registration with `app.widget`, served as `ui://` resources, and `ctx` with its stores) and the `hitch` CLI work on the developer's machine: the local commands, such as `hitch init`, `hitch dev` and `hitch build`. Hosting (`hitch login`, `hitch deploy` and the commands that manage a deployed app) opens with production. If the developer can't sign in (`hitch login` says "Couldn't reach the Hitch API at https://app.hitchhub.org/api"), say so plainly: hosting isn't open yet; don't set `HITCH_API_URL` to work around it. Then run and test the app locally with `hitch dev` and a local inspector, and never suggest a tunnel that rewrites `Host`. Don't use ext-apps' `useApp`: it opens a second connection to the host, and `useWidget().app` is the one `App`. Check the installed package's types before relying on a feature, and say so when you use something that isn't built yet. For the protocol underneath, see the [MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx) and [Claude's MCP Apps docs](https://claude.com/docs/connectors/building/mcp-apps/getting-started).

A Hitch app is an MCP server whose tools can show an interactive **widget** (a card) inside the chat. The developer writes the server with `@hitchapps/sdk/server` and the widgets with `@hitchapps/sdk/react`. The `hitch` CLI builds and deploys it; the platform runs it on Cloudflare, gives each end user an anonymous identity and storage, and returns a connector URL to add in Claude, ChatGPT or another host that supports MCP Apps.

## Starting a new app

Create the project with `hitch init` in a new folder, from its parent folder, and give both arguments: you have no terminal to answer its questions. For example:

```sh
npx @hitchapps/sdk@next init my-quiz --template quiz
```

The template is one of `quiz`, `game` or `form`. `.` works only inside a folder that is completely empty (not even `.git` or an agent instructions file), which your working folder rarely is: create a new folder instead.

Pick the template closest to the request: `quiz` keeps each user's progress, `game` keeps a leaderboard shared by every user, and `form` takes input through a tool only the app can call (`["app"]`). All three open out of the chat without a click (for a card that stays in the chat, remove both `displayModes` and `preferredDisplayMode` from its `app.widget` in `src/index.ts`). The folder's name becomes the app's name. Then run `npm install` in the new folder, and run every later command from that folder, as an npm script (`npm run dev`, `npm run deploy`) or as `npx --no-install hitch <command>`. Without `--no-install`, npx fetches the unrelated npm package `hitch` whenever the project's own bin is missing (a wrong folder, a failed install); never run `hitch` through npx without it.

## Project layout

```
hitch.json          manifest
src/index.ts           server: createApp, tools, widgets (export default app)
widgets/lesson.tsx     one file per widget (React)
```

```json
{
  "name": "lingo",
  "entry": "src/index.ts",
  "secrets": ["ANTHROPIC_API_KEY"]
}
```

- `name` becomes the subdomain (`lingo.<platform domain>/mcp`) and must equal `createApp({ name })`. Hitch refuses reserved names (such as `app`, `auth`, `www`, `api`) and names with `--` in the third and fourth characters.
- `secrets` lists **names only**. For `hitch dev`, put the values in `.dev.vars`; once hosting is open, set them with `hitch secret put NAME`. Never put them in the repo, code, tests or logs.
- There is no `build` field: `hitch build` does the whole build. It bundles the server and the widgets and generates the widgets' asset map, so the app writes no map and no bundler config (a `vite.config.ts` in the app folder isn't read). Vite still reads `postcss.config.*` and `.env*` files in the app folder, and inlines `VITE_*` variables into the widget HTML, which anyone can read: never put a secret in a `VITE_*` variable. The build writes to `.hitch/build/`; add `.hitch/` to `.gitignore`. Run any extra step yourself before `hitch deploy` (for example an npm `predeploy` script).
- There is no static-assets folder: each widget declared with `app.widget` becomes one self-contained HTML file inside the Worker. Lazy `import()` chunks, web workers and WebAssembly don't fit in one file, so the CLI rejects them. No `public/` folder is served, so a widget's CSS or HTML that points at a file in it with a root-absolute URL (`url(/logo.png)`, `src="/logo.png"`) is refused; refer to assets with relative paths so they are inlined. The build doesn't check a script widget's JSX `src="/…"`, so import assets instead.

## Entry points: which side am I on?

| Import | Runs in | Use for |
|---|---|---|
| `@hitchapps/sdk/server` | the app's Worker | `createApp`, `app.tool`, `app.widget`, `ctx`, `z`, `ToolError` |
| `@hitchapps/sdk/react` | the widget iframe | `WidgetProvider` and hooks |
| `@hitchapps/sdk` | the widget iframe | framework-agnostic widget client (`createWidget`), for widgets without React |

Never import `@hitchapps/sdk/server` into widget code except with `import type` (to type results from a tool handle).

## Server

```ts
import { createApp, ToolError, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "lingo" });

app.widget("lesson", { entry: "widgets/lesson.tsx", prefersBorder: false });

// 1. The ONE tool with a widget: opens the card.
type Lesson = { language: string; level: number; version: number };

export const openLesson = app.tool("open_lesson", {
  title: "Open lesson",
  description:
    "Opens the lesson card. Call ONLY ONCE per conversation. If the card is already open, " +
    "use `set_language` instead: it updates the open card.",
  input: z.object({ language: z.string() }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, // writes only the user's own store
  widget: "lesson",
}, async ({ language }, ctx) => {
  if (!ctx.user) throw new Error("This tool needs \"auth\": \"hitch\" in hitch.json"); // a configuration error
  const progress = (await ctx.user.store.get<{ level: number; version: number }>("progress")) ?? {
    level: 1,
    version: 1,
  };
  const lesson: Lesson = { language, ...progress };
  await ctx.user.store.set("lesson", lesson);
  return {
    text: `Opened a level ${lesson.level} ${language} lesson.`, // what the model reads
    data: lesson,                                                // what the widget renders
  };
});

// 2. Mutation tools: NO widget, so no new card. They change state the card will pick up.
app.tool("set_language", {
  title: "Set lesson language",
  description: "Changes the language of the lesson card that is already open; it refreshes by itself.",
  input: z.object({ language: z.string() }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}, async ({ language }, ctx) => {
  if (!ctx.user) throw new Error("This tool needs \"auth\": \"hitch\" in hitch.json"); // a configuration error
  const lesson = await ctx.user.store.get<Lesson>("lesson");
  if (!lesson) throw new ToolError("No lesson card is open. Call `open_lesson` first.");
  await ctx.user.store.set("lesson", { ...lesson, language, version: lesson.version + 1 });
  return { text: `The open card now uses ${language}.` };
});

// 3. App-only tools: hidden from the model; the widget calls them.
export const getLesson = app.tool("get_lesson", {
  title: "Get lesson",
  description: "Returns the current state of the lesson card.",
  input: z.strictObject({}),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  visibility: ["app"],
}, async (_input, ctx) => {
  const lesson = await ctx.user?.store.get<Lesson>("lesson");
  return lesson ? { text: "ok", data: lesson } : { text: "No lesson is open.", data: { open: false } };
});

export default app;
```

Rules for `app.tool`:
- `text` must make sense alone: hosts without MCP Apps support show only the text.
- `data` is for the widget and travels as `structuredContent`, which the model can also see (ChatGPT and Claude Code show it). Keep it compact and never put anything there the model must not read. Data the model must not see goes in a separate tool with `visibility: ["app"]` that the widget calls (`useCallTool`).
- **Export the handle** of every tool a widget reads or calls; widgets get their types from it.
- Call `app.widget(name, …)` before any `app.tool` that uses it: `createApp` throws at load when a tool names a widget that isn't registered yet.
- Tool and widget names are 1-128 characters of `A-Z a-z 0-9 _ - .` (the MCP rule); any other name throws at load.
- The app name in `createApp({ name })` is a lowercase DNS label (`a-z 0-9 -`, 1-63 characters, no `--` as its third and fourth characters) and equals `name` in `hitch.json`.
- `visibility`: `["model", "app"]` (default), `["model"]`, or `["app"]` for widget-only tools.
- Give every tool a `title` and all three hints in `annotations`: `readOnlyHint`, `destructiveHint` and `openWorldHint`. MCP defaults `destructiveHint` and `openWorldHint` to true, ChatGPT asks for all three, and hosts use them to decide whether to confirm a call. A tool that only reads its own app's data is `{ readOnlyHint: true, destructiveHint: false, openWorldHint: false }`.
- Throw `ToolError("message")` for errors the model should read and act on. `StorageQuotaExceededError` is the one other error whose message reaches the model (see the stores section below). Any other error reaches the model as a generic failure and is logged in full (with secrets redacted).

`app.widget(name, options)`:
- Write the name and `entry` as string literals: the CLI finds widgets by reading the source, and fails the build otherwise.
- `entry`: the widget file, relative to the project root. A script (`.tsx`, `.ts`) is mounted into a generated page with `<div id="root">`; an `.html` file is used as it is.
- `csp`: extra origins the widget needs (`connectDomains` for `fetch`, `resourceDomains` for images/fonts, `frameDomains`, `baseUriDomains`). The widget's own bundled code always runs; anything external is blocked unless listed. Prefer calling your own server tools over fetching external APIs from the widget. Don't inline fonts as `data:` URLs: hosts block them; use the host's fonts (`var(--font-sans, system-ui)`) or a font origin in `resourceDomains`.
- `permissions`: `camera`, `microphone`, `geolocation`, `clipboardWrite`. The host may refuse; feature-detect.
- `prefersBorder`: set it explicitly; host defaults vary.
- `displayModes`: the modes the widget supports, any of `"inline"`, `"fullscreen"` and `"pip"`, each at most once. Declare it here, on the widget you write. The server sends the list to the host (`_meta.ui.availableDisplayModes` and `openai/ui`) and to the widget, which declares the same one when it connects; it wins over the `displayModes` prop of `WidgetProvider`, and a prop that disagrees logs a warning. ChatGPT opens full screen a widget that lists both `"inline"` and `"fullscreen"` and sets no `preferredDisplayMode`, so to stay in the chat in both hosts set neither option here (the `WidgetProvider` prop can still narrow the widget's modes).
- `preferredDisplayMode: "fullscreen"`: a hint a host may ignore. Claude opens its side panel and ChatGPT opens full screen when a tool opens the widget, with no click. With `displayModes` set, the list must include `"fullscreen"`. Both options are fields of the MCP Apps draft, not of the 2026-01-26 specification.

`ctx` in every handler:

| | |
|---|---|
| `ctx.user.id` | stable anonymous ID of the end user, scoped to this app. Never an email or name. `ctx.user` is `undefined` for apps with `"auth": "app"` or `"none"`, so use `ctx.user?.id`. |
| `ctx.user.store` (`ctx.user` is optional: check it or use `ctx.user?.store`) | private key-value storage for this user: `get`, `set`, `delete`, `list`. JSON values. |
| `ctx.app.store` | key-value storage shared by all users of the app (leaderboards, shared content). |
| `ctx.env` | the Worker's env: the secrets (`ctx.env.OPENAI_API_KEY`), frozen. Hitch's internal `HITCH_*` bindings are hidden. |
| `ctx.log` | `debug`/`info`/`warn`/`error(message, fields?)`; one JSON line per call. A deployed app redacts every secret listed at its last deploy, whatever its length; any `ctx.env` string of 6+ characters is always replaced with `[REDACTED]` too (in development, only that rule). A value that is a URL is also replaced in its normalised form. Transformed values, numbers and object keys are not redacted, so never log secrets or personal data. Your own `console.*` calls are redacted too (below). |

`console.debug`, `log`, `info`, `warn`, `error`, `trace` and `assert` (the arguments after its condition) use the same secret list and length rule as `ctx.log` (above). They receive a redacted copy of each argument, never your own object: strings, object keys and values, `Error`s (name, message, stack, cause and other properties) and `Symbol` descriptions. As with `JSON.stringify`, a value with a `toJSON` method (a `Date`, a `URL`) is written as its result; a `URL` whose percent-decoded form holds a secret is written decoded and redacted; typed arrays, `ArrayBuffer`s and `DataView`s are written as a placeholder such as `"[Uint8Array(16)]"`; other objects are copied over their own enumerable properties, so a `Map`, a `Set`, a `RegExp` or `Headers` is written as `{}` (log `[...map]` instead); a cycle is written as `"[Circular]"` and what can't be read as `"[unserializable]"`. A string that reads as one of the SDK's own lines is written with an `[app] ` prefix.

Not covered: other `console` methods (such as `console.dir`, `console.table`, `console.group` and `console.timeLog`), lines written at module scope before the first request, a `console` method saved in a variable before the first request, the runtime's own records of uncaught exceptions, numbers, a `console` method that can't be assigned (it stays unwrapped), and transformed values (split, cut or encoded, as in a percent-encoded URL kept in a string). Never log secrets or personal data.

The SDK also writes one `tool_call` line for each tool call that reaches your handler, the source of the app's tool history: tool, duration, status (`ok`, `tool_error`, `quota`, `error`) and anonymous user, never arguments or results. You don't write it. Calls a widget makes with `callServerTool`, app-only tools included, are recorded too; the line doesn't say whether the model or a widget made the call. The duration counts the time spent waiting on I/O (stores, `fetch`), because the Workers clock doesn't move during computation. A call with invalid input, or to an unknown tool, never reaches your handler and isn't recorded. It is written with `console.info` (`console.error` for `error`), so it shows up in `hitch dev`; a test that counts `ctx.log` lines should filter on `"type":"log"`.

State lives in the stores, never in module-level variables: Workers don't keep memory between requests. When storage is full, a `store.set` that grows a store (a new key, or a longer value) throws `StorageQuotaExceededError` (import it from `@hitchapps/sdk/server`). Let it through and the model sees "Storage limit reached for this app", or catch it and throw a `ToolError` with your own message: a normal result would tell the host and the widget that the data was saved. Reads, `delete` and a `set` that doesn't grow a store always work, so let users delete their own data. Storage fills in two ways: the account's, across all its apps (500 MB on the free plan), which takes new data again a few minutes after it is below 90% of the limit (so don't delete and retry in the same call), and until then a user who has nothing stored can't save a first value; and one user's share (25 MB on the free plan), which stops only that user.

## Widgets

```tsx
// widgets/lesson.tsx
import { createRoot } from "react-dom/client";
import type { getLesson, openLesson } from "../src/index";
import {
  WidgetProvider, useCallTool, useDisplayMode, useModelContext, useSafeArea, useToolResult,
} from "@hitchapps/sdk/react";

function Lesson() {
  const opened = useToolResult<typeof openLesson>();   // typed data from the tool that opened the card
  const live = useCallTool<typeof getLesson>("get_lesson", { refetchInterval: 2000 });
  // get_lesson answers { open: false } when no lesson exists; check that explicitly
  const lesson = live.data && "language" in live.data ? live.data : opened;
  // ...render, call useModelContext after interactions, see the rules below
}

// The modes come from app.widget("lesson", { displayModes }) on the server.
createRoot(document.getElementById("root")!).render(
  <WidgetProvider name="lesson">
    <Lesson />
  </WidgetProvider>,
);
```

Widgets only ever `import type` from the server: a value import would pull server code into the widget bundle. So hooks that call a tool take its **name**, typed through the handle. The handle only types the call: `useCallTool<typeof getLesson>("get_lesson")` rejects a misspelled name. `call()` never rejects: it resolves `{ data, error }`, so a submit handler knows whether its own call failed. Outside React, `widget.callTool(name, input)` takes the name and the input as two arguments.

| Hook | Gives you |
|---|---|
| `useToolInput()` | `{ partial, input }`: the tool's arguments; narrow on `partial` for the full input, since while partial any field may be missing |
| `useToolResult<typeof tool>()` | the tool's `data`, typed |
| `useCallTool<typeof tool>("tool_name", { input?, refetchInterval? })` | `call`, `data`, `error`, `loading` |
| `useHostContext()`, `useHostCapabilities()` | theme, locale, platform, display mode, sizes; what the host supports |
| `useDisplayMode()` | `{ mode, available, request }`; `request` takes a mode or a list (the first one the host offers) and resolves with the mode the host returned, which can differ; `mode` follows the host's context |
| `useSafeArea()` | insets in px, including the mobile top gap; the same values are the CSS variables `--hitch-safe-top`, `--hitch-safe-right`, `--hitch-safe-bottom`, `--hitch-safe-left` |
| `useSendMessage()`, `useModelContext()`, `useSampling()`, `useOpenLink()`, `useDownloadFile()` | the function plus `supported` |

`WidgetProvider` applies the host's theme, colours and fonts and reports size changes automatically. In CSS, use host variables with fallbacks (`var(--color-background-primary, #fff)`, `var(--font-sans, system-ui)`) and keep `body { background: transparent }`.

## Default architecture (apply unless told otherwise)

These come from what works in Claude today. Tell the user why when you apply them.

1. **One card per conversation.** Every call to a tool with a widget creates a **new** card. So: exactly one model-visible tool with a widget (opens the card, description says "call only once"); mutation tools without a widget ("updates the open card"); widget helpers with `visibility: ["app"]`.
2. **The card refreshes itself.** The server can't push into an open card. Poll an app-only state tool with `useCallTool<typeof getState>("get_state", { refetchInterval: 2000 })` (paused while the tab is hidden, one call at a time, the interval counted from each answer, stopped when the host tears the card down; `loading` is true only until the first answer, and `input` is needed to poll a tool with a required field). The interval must be at least 1000 ms, and `refetchInterval: 0` means no polling. Every poll is a real tool call: one card at 2000 ms is 43,200 calls a day, so prefer about 5000 ms for state that changes rarely. Keep a `version` counter in the stored state, and repaint only when it changes.
3. **Tell the model what the card shows.** After every user interaction in the card, call `useModelContext()` with the **full** current state. It doesn't trigger a reply; it's sent with the user's next message, and each call replaces the previous one.
4. **Leave the chat on a click, or open out of it.** Never request a mode on start or from a timer: Claude refuses it, and VS Code opens an editor tab for each request. Render a labelled **Maximize** button in the top-right corner when `useDisplayMode().available` holds `fullscreen`, and request it from the button's click or key handler; don't cancel `mousedown` on it, since Claude also needs the view focused. Outside `inline` it becomes **Restore**, which requests `inline`. To keep the card in the chat until that click, in both hosts, set neither option on `app.widget` (ChatGPT opens full screen a widget that lists both modes with no preference) and pass `displayModes={["inline", "fullscreen"]}` to `WidgetProvider`. To open out of the chat with no click, as the templates do, set `displayModes: ["inline", "fullscreen"]` and `preferredDisplayMode: "fullscreen"` on `app.widget`; Restore is then the way back.
5. **Respect the safe area.** Use the `--hitch-safe-*` CSS variables (`padding-top: var(--hitch-safe-top, 0px)`) or `useSafeArea()` for padding and for anything `position: fixed`; on Claude mobile a fullscreen card sits under the host's header. Out of `inline`, also keep about 112 px clear at the bottom for ChatGPT's floating composer, as the templates do (`[data-maximized]` bottom padding plus `scroll-padding-bottom`).

## Accessibility

End users reach the card with a keyboard, a screen reader, a phone or high zoom, so every widget targets **WCAG 2.2 AA**. These rules are the ones specific to a card in a chat host; for the full audit, read [references/accessibility.md](references/accessibility.md) whenever you build or review a widget's UI.

- **Contrast in both themes.** The host decides light or dark. Take text and background colors from the same source (`--color-text-primary` with `--color-background-primary`), and make your fallbacks pass 4.5:1 for text and 3:1 for controls in both themes.
- **Keyboard inside the iframe.** Every action works with Tab, Enter, Space and Escape, in a logical order, with a visible focus ring, in every display mode. Use real `<button>`, `<input>` and `<label>` elements.
- **Polling never steals focus.** Repaint by updating elements in place (stable React `key`s), never call `focus()` from a poll, and announce meaningful changes once through a `role="status"` live region.
- **Small screens.** Targets at least 24 × 24 px (44 × 44 on touch), the layout works at 320 px wide, and nothing focusable hides under the safe area.
- **Never color alone.** Status and errors also have text; errors say how to fix them.
- `<html lang>` follows the host's locale, and animations respect `prefers-reduced-motion`.

## Host capabilities: check, don't assume

- **Sampling (`useSampling`) is not supported by Claude.** If the card needs model-generated text, call a model **from the server** in an app-only tool, with the API key in `ctx.env`, and reach it with `useCallTool`.
- `useSendMessage` asks the host to add a user message to the conversation. Its `supported` is true only when the host's `message` capability declares `text`. The protocol lets the host send it at once or ask the user first, so the outcome differs by host: ChatGPT sends it, Claude asks the user to allow it or puts it in the message box unless the user already agreed to the app's messages, and VS Code puts it in the chat input. A result without `isError` means the host took the request, not that the message was sent or read. Call it only from a click or key press, once per action, never on load, from a timer or in a retry loop. Label the button for what the user wants ("Ask about this lesson"), not "Send" or "Draft". Treat `isError` as "not accepted". A rejected promise can mean the SDK stopped waiting (60 s by default), not that the host refused: say the request couldn't be confirmed, not that it wasn't sent. Keep the button enabled so the user can try again.
- `useOpenLink` and `useDownloadFile` vary by host: use `supported` and hide what isn't available. For display modes, use `useDisplayMode().available` (it is empty before the handshake).
- `useModelContext` is called regardless of `supported`, and its error swallowed: `const ctx = useModelContext(); ctx.call({ structuredContent: state }).catch(() => {})`.
- `useDownloadFile` and `useSendMessage` can outlast ext-apps' default 60 s timeout while Claude's dialog is open: pass `{ timeout }` as the second argument.
- Outside React, `widget.requestDisplayMode(mode)` takes a bare mode (or a list), not ext-apps' `{ mode }`, and the methods of `widget.actions` can be destructured.

## Develop, test, deploy

- `hitch dev`: runs the app locally at `http://127.0.0.1:8787/mcp`, as the development user `dev-user`, with in-memory stores that start empty on every rebuild. Claude's and ChatGPT's custom connectors can't reach `127.0.0.1`, and `hitch dev` refuses requests that arrive through a tunnel (a `Host` that isn't loopback): connect a local inspector such as MCPJam (`npx @mcpjam/inspector@latest`, Streamable HTTP, that URL; it connects by default). The MCP Inspector needs Protocol Era `auto` or `modern` (`--protocol-era modern`): its default `legacy` gets `Unsupported protocol version`. Never make a tunnel rewrite `Host` (ngrok `--host-header=rewrite`, cloudflared `--http-host-header`): that would publish the app as `dev-user` with your secrets-file values. To test in a real host, deploy a second app under another name, once hosting is open. In-process tests (`app.fetch`) address the app as `http://localhost/mcp`: in development mode any other host gets `403`. Only pages served from `localhost`/`127.0.0.1` (another local dev server) and processes on this machine can call the app, as `dev-user`. A local run doesn't reproduce: per-user vs shared stores (everyone is `dev-user`), CPU/memory/subrequest limits, the deployed Worker's ban on fetching IP addresses directly (`fetch` reaches `localhost` and private addresses), or real `request.cf` values (placeholders). `hitch dev` needs the `miniflare` package (`npm install --save-dev miniflare@<version>`; the command prints the exact line), and takes `--port <port>`. Secrets for local runs go in `.dev.vars` (`NAME=value`, never committed); names starting with `HITCH_` are refused.
- `hitch init`, once, to create the project: see "Starting a new app" above.
- `hitch login`, once per machine: it shows a code to enter at `github.com/login/device`, and sends the machine's hostname, which shows in the dashboard's session list. `hitch logout` revokes the stored token for the current API URL. In CI, set `HITCH_TOKEN` instead of logging in; create it on the dashboard's Account page (one token, one app), and revoke it there; the `hitch-ci` skill sets up the workflow. Leave `HITCH_API_URL` unset: it points the CLI at another Hitch deployment, for the Hitch team's own testing, and the CLI sends your token there.
- `hitch deploy`, in the app folder: builds the app, uploads it and prints the connector URL (`https://<name>.<platform domain>/mcp`) as its last line. If you change `auth` on a live app, it also warns on stderr that every user has to reconnect: they remove the connector in their host (Claude, ChatGPT or another) and add it again. If the app still holds secrets that `hitch.json` no longer declares, it also notes their names on stderr. If the app's code no longer reads one, remove it with `hitch secret delete NAME`: the change goes live without a redeploy or the check, and Hitch keeps no copy of the value. `hitch deploy` also warns on stderr while a plan quota has the account's apps paused, and when the deploy pauses another of your apps that has used its share of this month's requests (with two or more live apps, each app may use 80% of the account's monthly requests). Deleting the app you just deployed doesn't lift that pause: the warning says when it ends, and the app comes back on its own then. Hitch checks each new version before it goes live. If the check fails, the previous version keeps running and the command says what to fix. The first deploy of a name claims it for your account. Inside a git repository it also sends the commit, the branch (when on one) and whether the folder has uncommitted changes, for the dashboard's history.
- `hitch rollback [deploymentId]`, in the app folder: goes back to an earlier deployment. The ID comes from the dashboard's Deployments page; with no ID it goes back to the version that was live before the current one. Hitch checks it again before it goes live, and warns about a changed `auth` the same way.
- `hitch secret put NAME` sets a secret declared in `hitch.json`, reading the value from a hidden prompt or stdin, never from an argument. `hitch secret list` shows the names, and `hitch secret delete NAME` removes one, even a name you no longer declare. Prefer `hitch secret put NAME < file` or the hidden prompt. `printf %s "$KEY" | hitch secret put NAME` works only if `$KEY` is already set in the shell; never write a literal value in a command, and never paste a secret into one. The value is one line at the prompt; a multi-line value (a PEM key, a JSON file) must be piped. A value under 4 characters is set, with a warning on stderr: Hitch replaces secret values with [REDACTED] in your app's logs, so a value that short makes every log line that contains it hard to read. Deploy once before setting secrets. A secret change applies without a redeploy, but the command returns before the running app sees it, and Cloudflare documents no bound: a new value has taken over 20 seconds to arrive, so wait at least half a minute before testing it, and retry before concluding the `put` failed.
- `"auth"` in `hitch.json`: `"hitch"` (the default) or `"none"`. `"app"` isn't accepted yet.
- Add the connector in Claude: **Customize → Connectors → Add → Add custom connector**, with the URL ending in `/mcp`; for an `"auth": "none"` app, choose the Authentication option **No sign-in**. In ChatGPT: **Plugins → + → Add custom MCP server**, with the same URL (for `"none"`, choose **No authentication**); create it as a plugin and install it. Full MCP connectors need a Business, Enterprise or Edu workspace, where an admin may have to add it; [OpenAI's help article](https://help.openai.com/en/articles/12584461) has the current plan rules. Hosts rename these menus now and then, so follow their current docs if a label differs.
- There are no preview deployments: to try another branch, deploy it under a second app name, once hosting is open.

## Gotchas

Where agents most often go wrong on a Hitch app. Each one is explained in its section above.

- **A widget on more than one tool.** Every call to a tool with a widget opens a new card, so a mutation tool with `widget:` stacks cards in the chat. Only the one tool that opens the card has a widget.
- **A value import from the server in a widget.** `import { openLesson } from "../src/index"` pulls server code into the widget bundle. Write `import type`.
- **State in a module variable.** Workers keep no memory between requests, so a `let` counter resets at random. Use `ctx.user?.store` or `ctx.app.store`.
- **`ctx.user` taken for granted.** It is `undefined` when `hitch.json` has `"auth": "none"`. Check it or use `ctx.user?.store`.
- **Private data in `data`.** It travels as `structuredContent`, which hosts may give to the model (ChatGPT and Claude Code do). Put it behind a `visibility: ["app"]` tool.
- **A secret in a `VITE_*` variable.** Vite inlines it into the widget HTML, which anyone can read. Secrets go in `ctx.env`.
- **A computed widget name or `entry`, or a widget registered after its tool.** The CLI finds widgets by reading the source, and `createApp` throws when a tool names a widget that isn't registered yet.
- **Root-absolute asset URLs.** `url(/logo.png)` and `src="/logo.png"` are refused: no `public/` folder is served. Import the asset or use a relative path.
- **Counting on `useSendMessage` or `useSampling`.** In Claude the first only drafts the message (label the button "Prepare message") and the second isn't supported (check `supported`).
- **Reading `useDisplayMode().available` too early.** It is empty before the handshake with the host. Pick the start mode once it is filled.
- **Trying `hitch dev` in Claude or ChatGPT.** They can't reach `127.0.0.1`, and `hitch dev` refuses tunnels. Use a local inspector, or, once hosting is open, deploy a second app under another name.
- **The MCP Inspector's default protocol era.** `legacy` gets `Unsupported protocol version`. Use `--protocol-era modern`.
- **Testing a secret right after `hitch secret put`.** The command returns before the running app sees the value. Wait at least half a minute before deciding it failed.

## Checklist before handing over

- [ ] `hitch.json` name matches `createApp`; secrets declared by name only; no `build` field.
- [ ] Every `app.widget` call has a literal name and `entry`.
- [ ] Exactly one model-visible tool with a widget; mutations have no widget; widget helpers are `visibility: ["app"]`.
- [ ] Tool handles used by widgets are exported; widgets import them with `import type`.
- [ ] Every `text` makes sense without the widget.
- [ ] State is in `ctx.user.store` / `ctx.app.store`, with a `version` counter; the card polls and repaints on change.
- [ ] `useModelContext` gets the full state after each interaction.
- [ ] Never requests a display mode on start; a labelled Maximize/Restore button, shown only when the host offers `fullscreen`, requests it on click; safe area applied, and the bottom kept clear out of inline.
- [ ] No reliance on sampling; `useSendMessage` is called only from a click or key press, and its button is labelled for what the user wants; optional features check `supported`.
- [ ] Widget passes the keyboard-only and both-themes checks in [references/accessibility.md](references/accessibility.md); updates are announced in a live region without moving focus.
- [ ] CSP lists every external origin the widget uses; nothing else.
- [ ] No secrets or personal data in code, logs or `data`.
