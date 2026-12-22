import { createApp, ToolError, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "game" });

const MIN = 1;
const MAX = 100;
const TOP = 10;

type Result = "higher" | "lower" | "correct";

/**
 * What a user's store holds. The secret stays on the server: a tool's `data` becomes `structuredContent`,
 * which the model may see, so no tool sends it. `version` counts every change and never goes down, so a
 * card repaints only on a newer one.
 */
// A `type`, not an `interface`: the store takes JSON, and only a type alias has the implicit index signature.
type Game = {
  secret: number;
  history: { guess: number; result: Result }[];
  won: boolean;
  version: number;
};

/** The shared leaderboard (the app's store): the best TOP games, each user once, by a hash of their id. */
type Top = { id: string; guesses: number }[];

const GAME_KEY = "game";
const BEST_KEY = "best"; // the user's own best guess count
const TOP_KEY = "top";
// The same message from every tool. A ToolError, so the text reaches the model and names the fix, not the tool.
const NEEDS_USER = 'This app needs "auth": "hitch" in hitch.json to keep a game per user.';
const NEEDS_PLAY = "There is no open game. Call `play` to start one, then `make_guess`.";
const GAME_OVER = "The game is over. Call `new_game` to start another one.";
const HOW_TO_GUESS = `To guess for the user, call \`make_guess\` with a whole number from ${MIN} to ${MAX}.`;

/** What the tools return of a game: the board, never the secret. */
function boardOf({ history, won, version }: Game) {
  return { guesses: history.length, history, won, version };
}

const plural = (count: number) => `${count} ${count === 1 ? "guess" : "guesses"}`;

/** "too low" means the secret is higher; the words say which way to go, so they can't be misread. */
const wording = (result: Result) =>
  result === "correct" ? "correct" : result === "higher" ? "too low" : "too high";

/** Every guess with its direction, for a text that stands alone. */
const listGuesses = (history: Game["history"]) =>
  history.length
    ? history.map(({ guess, result }) => `${guess}: ${wording(result)}`).join(", ")
    : "none yet";

/** A random whole number from MIN to MAX. A guessing game needs no cryptographic randomness. */
function randomSecret(): number {
  return MIN + Math.floor(Math.random() * (MAX - MIN + 1));
}

/**
 * A stable hex hash of the user id (32-bit FNV-1a): its first six characters name the player, all
 * eight key the score. Not a secret: it only keeps the raw user id off the shared leaderboard.
 */
function hashOf(userId: string): string {
  let hash = 0x811c9dc5;
  for (const char of `game:${userId}`) {
    hash ^= char.codePointAt(0) as number;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const nameOf = (id: string) => `Player ${id.slice(0, 6)}`;

function freshGame(before: Game | undefined): Game {
  return { secret: randomSecret(), history: [], won: false, version: (before?.version ?? 0) + 1 };
}

// The card is the only thing that opens a widget.
// The card opens out of the chat in Claude and ChatGPT, when they can; its Restore button brings it
// back. `displayModes` and `preferredDisplayMode` are MCP Apps draft fields, not in the 2026-01-26
// spec. To keep the card in the chat in both hosts, remove both options: removing only
// `preferredDisplayMode` keeps it inline in Claude, not in ChatGPT.
app.widget("game", {
  entry: "widgets/game.tsx",
  prefersBorder: false,
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "fullscreen",
});

// 1. The ONE tool with a widget: opens the card.
export const play = app.tool(
  "play",
  {
    title: "Play",
    description:
      "Opens the game card: the user guesses a secret number from 1 to 100. Call ONLY ONCE per " +
      "conversation: the card updates itself as the user guesses, and `make_guess` records a guess " +
      "without opening another card. Opening again resumes the open game; to start another after a win " +
      "call `new_game`, which updates the open card too.",
    input: z.object({}),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, // may write the user's own game
    widget: "game",
  },
  async (_input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    let game = await ctx.user.store.get<Game>(GAME_KEY);
    if (!game) {
      game = freshGame(undefined);
      await ctx.user.store.set(GAME_KEY, game);
    }
    const board = boardOf(game);
    // `text` stands alone: a host without MCP Apps shows only this, and the model plays from it.
    const text = game.won
      ? `Game over, won in ${plural(board.guesses)}. Guesses: ${listGuesses(game.history)}. Call \`new_game\` to start another one.`
      : `Game open: a secret number from ${MIN} to ${MAX}, ${plural(board.guesses)} so far. Guesses: ${listGuesses(game.history)}. ${HOW_TO_GUESS}`;
    return { text, data: board };
  },
);

// 2. Tools that change state: NO widget, so no new card. The open card picks the change up.
export const makeGuess = app.tool(
  "make_guess",
  {
    title: "Make a guess",
    description:
      "Guesses the secret number of the open game and says whether it is higher, lower or correct. " +
      "Updates the open card, which refreshes by itself; does not open another. A win ends the game " +
      "and ranks it on the leaderboard; call `new_game` for another one.",
    input: z.object({
      guess: z.number().int().min(MIN).max(MAX).describe(`A whole number from ${MIN} to ${MAX}.`),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, // writes the user's game and, on a win, their own best score
  },
  async ({ guess }, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const before = await ctx.user.store.get<Game>(GAME_KEY);
    if (!before) {
      throw new ToolError(NEEDS_PLAY);
    }
    if (before.won) {
      throw new ToolError(GAME_OVER);
    }
    const result: Result =
      guess === before.secret ? "correct" : guess < before.secret ? "higher" : "lower";
    const after: Game = {
      ...before,
      history: [...before.history, { guess, result }],
      won: result === "correct",
      version: before.version + 1,
    };
    await ctx.user.store.set(GAME_KEY, after);
    const guesses = after.history.length;
    if (after.won) {
      // Read, then write: two wins at the very same moment may lose one. Fine for a leaderboard.
      const best = await ctx.user.store.get<number>(BEST_KEY);
      if (best === undefined || guesses < best) {
        await ctx.user.store.set(BEST_KEY, guesses);
        const id = hashOf(ctx.user.id);
        const others = ((await ctx.app.store.get<Top>(TOP_KEY)) ?? []).filter(
          (entry) => entry.id !== id,
        );
        // Insert before the first entry that is worse, so an earlier win ranks above a later tie.
        const at = others.findIndex((entry) => entry.guesses > guesses);
        others.splice(at === -1 ? others.length : at, 0, { id, guesses });
        await ctx.app.store.set(TOP_KEY, others.slice(0, TOP));
      }
    }
    const board = boardOf(after);
    const text =
      result === "correct"
        ? `${guess} is correct, won in ${plural(guesses)}. Call \`new_game\` to start another one.`
        : `${guess} is ${wording(result)}: the secret number is ${result}. ${plural(guesses)} so far.`;
    return { text, data: { result, ...board } };
  },
);

export const newGame = app.tool(
  "new_game",
  {
    title: "New game",
    description:
      "Starts a new game with another secret number, replacing the open one, finished or not. " +
      "Updates the open card, which refreshes by itself; does not open another.",
    input: z.object({}),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, // replaces only the user's own game; scores stay
  },
  async (_input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const game = freshGame(await ctx.user.store.get<Game>(GAME_KEY));
    await ctx.user.store.set(GAME_KEY, game);
    return {
      text: `New game: a secret number from ${MIN} to ${MAX}. ${HOW_TO_GUESS}`,
      data: boardOf(game),
    };
  },
);

// 3. App-only tools: hidden from the model; the card polls them.
export const getBoard = app.tool(
  "get_board",
  {
    title: "Get board",
    description: "Returns the user's guesses of the open game. The card polls it.",
    input: z.strictObject({}),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    visibility: ["app"],
  },
  async (_input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const game = await ctx.user.store.get<Game>(GAME_KEY);
    const board = game ? boardOf(game) : { guesses: 0, history: [], won: false, version: 0 };
    return { text: `${plural(board.guesses)}${board.won ? ", won" : ""}.`, data: board };
  },
);

export const getLeaderboard = app.tool(
  "get_leaderboard",
  {
    title: "Get leaderboard",
    description:
      "Returns the leaderboard every user sees, the top 10 with the fewest guesses first, and marks the user's own entry. The card polls it.",
    input: z.strictObject({}),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    visibility: ["app"],
  },
  async (_input, ctx) => {
    const mine = ctx.user ? hashOf(ctx.user.id) : undefined;
    const top = (await ctx.app.store.get<Top>(TOP_KEY)) ?? [];
    const entries = top.map(({ id, guesses }, index) => ({
      rank: index + 1,
      name: nameOf(id),
      guesses,
      ...(id === mine && { you: true }),
    }));
    return {
      text: entries.length
        ? entries
            .map(
              (entry) =>
                `${entry.rank}. ${entry.name}: ${plural(entry.guesses)}${"you" in entry ? " (you)" : ""}`,
            )
            .join("\n")
        : "No scores yet.",
      data: { entries },
    };
  },
);

export default app;
