# Form

A Hitch app made with `hitch init`: a feedback form (topic, rating from 1 to 5, a message of up to 500 characters) in a card, with the user's submissions kept per user.

| Tool | Who calls it | What it does |
|---|---|---|
| `open_form` | the model | Opens the card with the form. The card is the only thing it opens. |
| `submit_form` | the card only (`visibility: ["app"]`) | Validates the input with Zod and stores it. The user's input, never the model's. |
| `my_submissions` | the model (read-only) | Lists what the user sent, newest last. No card of its own. |

The card opens out of the chat (Claude's side panel, full screen in ChatGPT, when each host can), and its Restore button brings it back; to keep it in the chat in both hosts, remove both `displayModes` and `preferredDisplayMode` from `app.widget`. Out of the chat, the card keeps its bottom 112 px clear for ChatGPT's floating composer (the `[data-maximized]` rules in its CSS).

The Zod schema in `src/index.ts` is the authority on what a submission may hold. The card's checks in `widgets/form.tsx` repeat those rules so the user sees what to fix before sending; change both together.

Whose data this is: submissions are each user's own, in `ctx.user.store`, newest last, at most the newest 20, so the stored value stays well under the store's size limit. The app's owner can't read them. For feedback the owner must see, keep it in `ctx.app.store` instead, and keep it bounded.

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

Your coding agent reads two skills, copied to `.agents/skills/` and `.claude/skills/`: `hitch-app` (how to build the app; start at `SKILL.md`) and `hitch-ci` (how to deploy it from CI).
