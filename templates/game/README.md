# Game

A Hitch app made with `hitch init`. The server picks a secret number from 1 to 100; the user guesses it, and the fewest guesses rank highest on a leaderboard every user of the app sees.

| Tool | Who calls it | What it does |
|---|---|---|
| `play` | the model | Opens the card with the user's game, starting one if there is none. The card is the only thing it opens. |
| `make_guess` | the card (and the model) | Checks a guess on the server: higher, lower or correct. No card of its own. |
| `new_game` | the card (and the model) | Starts a fresh game, after a win or any time. No card of its own. |
| `get_board` | the card only (`visibility: ["app"]`) | The user's guesses, which the card polls. |
| `get_leaderboard` | the card only (`visibility: ["app"]`) | The shared leaderboard, which the card polls. |

The secret number lives in the user's store (`ctx.user.store`) and never leaves the server, so the model can't read it from `structuredContent`. The model can play too: `make_guess` and `new_game` are open to it, and the card shows what it did. The leaderboard keeps the top 10 in `ctx.app.store`; each user's own best is in their store. `app.widget` sets `preferredDisplayMode: "fullscreen"`, an MCP Apps draft field, not in the 2026-01-26 specification. The option writes two keys: `_meta.ui`, which Claude reads today to open the card in its side panel, and `openai/ui`, which ChatGPT reads to open it full screen, when they can. The card's Maximize/Restore button still works where a host ignores the hint; remove the option for a card that stays in the chat.

```sh
npm install
npm run dev                   # http://127.0.0.1:8787/mcp, for a local inspector
npm run typecheck
npx --no-install hitch login  # once per machine, from the app folder
npm run deploy
```

The leaderboard shows `Player` and six hex characters derived from a hash of the user id, never the id. Your coding agent reads two skills, copied to `.agents/skills/` and `.claude/skills/`: `hitch-app` (how to build the app; start at `SKILL.md`) and `hitch-ci` (how to deploy it from CI).
