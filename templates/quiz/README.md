# Quiz

A Hitch app made with `hitch init`. It teaches the pattern the `hitch-app` skill recommends:

| Tool | Who calls it | What it does |
|---|---|---|
| `start_quiz` | the model | Opens the card with the questions. The card is the only thing it opens. |
| `answer_question` | the card (and the model) | Checks a choice on the server and changes the user's score. No card of its own. |
| `get_quiz_state` | the card only (`visibility: ["app"]`) | The user's answers and score, which the card polls. |

The answer key lives in `src/index.ts` and never leaves the server, so the model can't read them from `structuredContent`.

```sh
npm install
npm run dev                   # http://127.0.0.1:8787/mcp, for a local inspector
npm run typecheck
npx --no-install hitch login  # once per machine, from the app folder
npm run deploy
```

Per-user state is in `ctx.user.store`. Your coding agent reads two skills, copied to `.agents/skills/` and `.claude/skills/`: `hitch-app` (how to build the app; start at `SKILL.md`) and `hitch-ci` (how to deploy it from CI).
