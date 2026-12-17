# This Hitch app

A number-guessing game on [Hitch](https://github.com/iesteban/hitch-sdk): an MCP App with a card that shows in Claude and ChatGPT.

Before you change anything, read the `hitch-app` skill in `.agents/skills/hitch-app/SKILL.md` (Claude Code reads the copy in `.claude/skills/`). The `hitch-ci` skill beside it sets up deploying from CI. It holds the rules this template follows: one tool opens the card, other tools change state, the card polls app-only tools, and the card meets WCAG 2.2 AA.

- `hitch.json` names the app; it must equal `createApp({ name })` in `src/index.ts`.
- `src/index.ts` is the server (tools), `widgets/game.tsx` is the card.
- `npm run typecheck` checks both sides; `npm run dev` runs the app locally; `npm run deploy` publishes it.
- Never commit `.dev.vars` or `.env*`.
