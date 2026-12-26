# Game

A Hitch app made with `hitch init`. The server picks a secret number from 1 to 100; the user guesses it, and the fewest guesses rank highest on a leaderboard every user of the app sees.

| Tool | Who calls it | What it does |
|---|---|---|
| `play` | the model | Opens the card with the user's game, starting one if there is none. The card is the only thing it opens. |
| `make_guess` | the card (and the model) | Checks a guess on the server: higher, lower or correct. No card of its own. |
| `new_game` | the card (and the model) | Starts a fresh game, after a win or any time. No card of its own. |
| `get_board` | the card only (`visibility: ["app"]`) | The user's guesses, which the card polls. |
| `get_leaderboard` | the card only (`visibility: ["app"]`) | The shared leaderboard, which the card polls. |

The secret number lives in the user's store (`ctx.user.store`) and never leaves the server, so the model can't read it from `structuredContent`. The model can play too: `make_guess` and `new_game` are open to it, and the card shows what it did. The leaderboard keeps the top 10 in `ctx.app.store`; each user's own best is in their store. `app.widget` sets `displayModes: ["inline", "fullscreen"]` and `preferredDisplayMode: "fullscreen"`, MCP Apps draft fields, not in the 2026-01-26 specification, so the card opens out of the chat: in Claude's side panel and full screen in ChatGPT, when each host can. The card's Restore button brings it back to the chat, and Maximize takes it out again. For a card that stays in the chat in both hosts, remove both options. Out of the chat, the card keeps its bottom 112 px clear for ChatGPT's floating composer (the `[data-maximized]` rules in its CSS).

```sh
npm install
npm run dev                   # http://127.0.0.1:8787/mcp, for a local inspector
npm run typecheck
```

Deploying needs hosting, which opens with production:

```sh
npx --no-install hitch login  # once per machine, from the app folder
npm run deploy
```

The leaderboard shows `Player` and six hex characters derived from a hash of the user id, never the id. Your coding agent reads two skills, copied to `.agents/skills/` and `.claude/skills/`: `hitch-app` (how to build the app; start at `SKILL.md`) and `hitch-ci` (how to deploy it from CI).
