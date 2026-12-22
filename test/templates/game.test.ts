// T8b of odd/tasks/developer-experience.md (S7): the game template's server, through the real MCP client.
// Run by the server project (workerd), with @hitchapps/sdk/server aliased to src/ (Design: "Standalone public
// repository"). The tool names are T8's to settle (Design); these tests settle them for T8b, following T8a's quiz:
//   play (widget "game")           {}                 -> data { guesses, history: [{ guess, result }], won, version }
//   make_guess (no widget)         { guess: 1..100 }  -> data { result, guesses, history, won, version }
//   new_game (no widget, model and app) {}           -> data { guesses, history, won, version }   (T8b correction, L89)
//   get_board (visibility ["app"])       {}           -> data { guesses, history, won, version }
//   get_leaderboard (visibility ["app"]) {}           -> data { entries: [{ rank, name, guesses, you? }] } (top 10)
// `result` is "higher" (the secret is above the guess), "lower" or "correct". The secret number (1 to 100) lives in
// the user's own store and is never sent. A win records the user's best guess count on the leaderboard in ctx.app.store,
// which every user sees (the top 10; `you: true` marks the caller's own entry); the entry's `name` is "Player " plus
// six hex characters derived from the user id by a hash (the SDK gives no display name), never the user id.
// After a win, make_guess is refused with an error that names `new_game`. The tests read the secret from the test's own
// fake user store (any stored object with a numeric `secret`) and overwrite it, so no test depends on chance.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import game from "../../templates/game/src/index";

const ORIGIN = "http://localhost";
const DEPLOYED = { HITCH_ENVIRONMENT: "staging" };
const UI_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
};

type Space = "user" | "app";
type Call = { method: string; args: unknown[] };
type Result = "higher" | "lower" | "correct";

interface Board {
  guesses: number;
  history: { guess: number; result: Result }[];
  won: boolean;
  version: number;
}
interface Guessed extends Board {
  result: Result;
}
interface Entry {
  rank: number;
  name: string;
  guesses: number;
  you?: boolean;
}

/**
 * A fake of the gateway's storage capability; the gateway binds it to one user, so one fake is one user.
 * Fakes made with the same `app` map share the app space, as every user of one app does.
 */
function fakeStorage(app: Map<string, unknown> = new Map()) {
  const calls: Call[] = [];
  const user = new Map<string, unknown>();
  const spaceOf = (space: Space) => (space === "app" ? app : user);
  return {
    calls,
    app,
    user,
    capability: {
      async get(space: Space, k: string) {
        calls.push({ method: "get", args: [space, k] });
        return spaceOf(space).get(k);
      },
      async set(space: Space, k: string, value: unknown) {
        calls.push({ method: "set", args: [space, k, value] });
        spaceOf(space).set(k, value);
      },
      async delete(space: Space, k: string) {
        calls.push({ method: "delete", args: [space, k] });
        return spaceOf(space).delete(k);
      },
      async list(space: Space, options?: unknown) {
        calls.push({ method: "list", args: [space, options] });
        return { keys: [] };
      },
    },
  };
}

async function connect(
  options: { storage?: ReturnType<typeof fakeStorage>; signedIn?: boolean; userId?: string } = {},
) {
  const storage = options.storage ?? fakeStorage();
  const userId = options.userId ?? "game.u1";
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } }, capabilities: UI_CAPABILITIES },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      game.fetch(new Request(url, init), DEPLOYED, {
        waitUntil() {},
        passThroughOnException() {},
        props: {
          hitch: {
            version: 1,
            requestId: "r_1",
            ...(options.signedIn === false ? {} : { userId }),
            storage: storage.capability,
          },
        },
      } as never),
  });
  await client.connect(transport);
  return { client, storage, userId };
}

const textOf = (result: { content?: unknown }): string =>
  (result.content as { type: string; text: string }[]).map((block) => block.text).join("\n");

const play = (client: Client) => client.callTool({ name: "play", arguments: {} });
const guess = (client: Client, value: number) =>
  client.callTool({ name: "make_guess", arguments: { guess: value } });
const board = async (client: Client) =>
  (await client.callTool({ name: "get_board", arguments: {} })).structuredContent as unknown as
    | Board
    | undefined;
const leaderboard = async (client: Client) =>
  (
    (await client.callTool({ name: "get_leaderboard", arguments: {} })).structuredContent as {
      entries: Entry[];
    }
  ).entries;

/** Plays the open game to the end by halving the range; returns the secret and how many guesses it took. */
async function solve(client: Client, strategy: "binary" | "linear" = "binary") {
  let low = 1;
  let high = 100;
  let next = strategy === "binary" ? 50 : 1;
  for (let count = 1; count <= 100; count++) {
    const data = (await guess(client, next)).structuredContent as unknown as Guessed;
    if (data.result === "correct") {
      return { secret: next, count };
    }
    if (data.result === "higher") {
      low = next + 1;
    } else {
      high = next - 1;
    }
    next = strategy === "binary" ? Math.floor((low + high) / 2) : next + 1;
  }
  throw new Error("the game never said correct");
}

/** The stored game that holds the secret: the one object in the user's store with a numeric `secret`. */
function storedGame(storage: ReturnType<typeof fakeStorage>): [string, { secret: number }] {
  const found = [...storage.user.entries()].filter(
    ([, value]) =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { secret?: unknown }).secret === "number",
  );
  expect(found, "the user's store holds one game with a secret").toHaveLength(1);
  return found[0] as [string, { secret: number }];
}
const secretOf = (storage: ReturnType<typeof fakeStorage>): number => storedGame(storage)[1].secret;
/** Replaces the open game's secret in the test's fake store, so a test knows what to guess. */
function fixSecret(storage: ReturnType<typeof fakeStorage>, secret: number): void {
  const [key, value] = storedGame(storage);
  storage.user.set(key, { ...value, secret });
}
const newGame = (client: Client) => client.callTool({ name: "new_game", arguments: {} });
const setsOf = (storage: ReturnType<typeof fakeStorage>) =>
  storage.calls.filter((c) => c.method === "set");
/** Opens a game whose secret is `secret`. */
async function openGame(
  options: Parameters<typeof connect>[0] = {},
  secret = 37,
): Promise<Awaited<ReturnType<typeof connect>>> {
  const session = await connect(options);
  await play(session.client);
  fixSecret(session.storage, secret);
  return session;
}
/** Wins the open game (secret `secret`) after `misses` wrong guesses from 1 up (never the secret). */
async function winAfter(client: Client, secret: number, misses: number) {
  for (let miss = 1; miss <= misses; miss++) {
    await guess(client, miss === secret ? 99 : miss);
  }
  return guess(client, secret);
}

/** Every key at any depth of a JSON value. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(keysOf);
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
  }
  return [];
}

describe("the game template's server (S7)", () => {
  it("play's structuredContent holds no hidden state, and each tool's text stands alone", async () => {
    const { client, storage, userId } = await connect();

    const opened = await play(client);
    fixSecret(storage, 37);

    // The model sees structuredContent too (S7): the board only, never the secret, at any depth.
    expect(opened.isError).not.toBe(true);
    expect(Object.keys(opened.structuredContent as object).sort()).toEqual([
      "guesses",
      "history",
      "version",
      "won",
    ]);
    expect(opened.structuredContent).toMatchObject({ guesses: 0, history: [], won: false });
    expect(typeof (opened.structuredContent as Board).version).toBe("number");
    expect(
      keysOf(opened.structuredContent).filter((k) => /secret|answer|target|solution|key/i.test(k)),
    ).toEqual([]);
    // For a host without UI, the text alone says how to guess.
    const openedText = textOf(opened);
    expect(openedText).toContain("make_guess");
    expect(openedText).toContain("1");
    expect(openedText).toContain("100");

    // A miss below and a miss above: the text says which way to go, in words that cannot be misread (L89).
    const low = await guess(client, 10);
    const lowData = low.structuredContent as unknown as Guessed;
    expect(Object.keys(lowData).sort()).toEqual(["guesses", "history", "result", "version", "won"]);
    expect(lowData.result).toBe("higher");
    expect(textOf(low)).toContain("10 is too low: the secret number is higher.");
    expect(textOf(low)).toContain("1");
    expect(textOf(low)).not.toMatch(/too high|correct/i);
    const high = await guess(client, 90);
    expect((high.structuredContent as unknown as Guessed).result).toBe("lower");
    expect(textOf(high)).toContain("90 is too high: the secret number is lower.");
    expect(textOf(high)).toContain("2");
    expect(textOf(high)).not.toMatch(/too low|correct/i);
    for (const result of [low, high]) {
      expect(
        keysOf(result.structuredContent).filter((k) =>
          /secret|answer|target|solution|key/i.test(k),
        ),
      ).toEqual([]);
      // The raw user id never reaches the model.
      expect(textOf(result)).not.toContain(userId);
      expect(JSON.stringify(result.structuredContent)).not.toContain(userId);
    }

    // The winning text names the outcome and the count, and says how to start again: new_game, not play.
    const won = await guess(client, 37);
    const wonText = textOf(won);
    expect(wonText).toContain("37 is correct");
    expect(wonText).toContain("3 guesses");
    expect(wonText).toContain("new_game");
    expect(wonText).not.toMatch(/\bplay\b/);
    expect((won.structuredContent as unknown as Guessed).result).toBe("correct");

    // get_board's and get_leaderboard's text stand alone too.
    const state = await client.callTool({ name: "get_board", arguments: {} });
    expect(textOf(state)).toContain("3");
    const filled = await client.callTool({ name: "get_leaderboard", arguments: {} });
    expect(textOf(filled)).toContain("3 guesses");
  });

  it("the empty leaderboard says so on its own", async () => {
    const { client } = await connect();

    const empty = await client.callTool({ name: "get_leaderboard", arguments: {} });

    expect(empty.structuredContent).toEqual({ entries: [] });
    expect(textOf(empty)).toContain("No scores yet");
  });

  it("no tool's text or data ever holds the secret before the game is won", async () => {
    const { client, storage } = await openGame({}, 37);
    expect(secretOf(storage)).toBe(37);
    const texts: string[] = [];
    const json: string[] = [];
    const record = (result: { content?: unknown; structuredContent?: unknown }) => {
      texts.push(textOf(result));
      json.push(JSON.stringify(result.structuredContent) ?? "");
    };

    record(await play(client));
    record(await guess(client, 10));
    record(await guess(client, 90));
    record(await play(client));
    record(await client.callTool({ name: "get_board", arguments: {} }));
    record(await client.callTool({ name: "get_leaderboard", arguments: {} }));
    // A refused guess leaks nothing either.
    record(
      await guess(client, 0).catch((error: Error) => ({
        content: [{ type: "text", text: error.message }],
      })),
    );

    for (const text of texts) {
      expect(text).not.toMatch(/\b37\b/);
    }

    // new_game rolls a fresh secret: its text holds no number but the range.
    const fresh = await newGame(client);
    const numbers = textOf(fresh).match(/\d+/g) ?? [];
    expect(numbers.every((n) => n === "1" || n === "100")).toBe(true);
    for (const data of json) {
      expect(data).not.toMatch(/\b37\b/);
    }
  });

  it("play resumes an open game and its text lists every guess with its direction", async () => {
    const { client, storage } = await openGame();
    await guess(client, 10);
    await guess(client, 90);
    const writes = setsOf(storage).length;

    const resumed = await play(client);

    expect(resumed.structuredContent).toMatchObject({
      guesses: 2,
      history: [
        { guess: 10, result: "higher" },
        { guess: 90, result: "lower" },
      ],
      won: false,
    });
    const text = textOf(resumed);
    expect(text).toContain("10: too low");
    expect(text).toContain("90: too high");
    expect(text).toContain("make_guess");
    expect(text).not.toMatch(/\b37\b/);
    expect(setsOf(storage)).toHaveLength(writes);
  });

  it("the secret is a number from 1 to 100 that the answers lead to, and it never changes during a game", async () => {
    const { client, storage } = await connect();
    await play(client);
    const secret = secretOf(storage);

    const solved = await solve(client);

    expect(Number.isInteger(secret)).toBe(true);
    expect(secret).toBeGreaterThanOrEqual(1);
    expect(secret).toBeLessThanOrEqual(100);
    expect(solved.secret).toBe(secret);
    // Halving 1..100 needs at most seven guesses.
    expect(solved.count).toBeLessThanOrEqual(7);
    const finished = await board(client);
    expect(finished).toMatchObject({ guesses: solved.count, won: true });
    expect(finished?.history).toHaveLength(solved.count);
    expect(finished?.history.at(-1)).toEqual({ guess: secret, result: "correct" });
    for (const { guess: g, result } of finished?.history.slice(0, -1) ?? []) {
      expect(result).toBe(g < secret ? "higher" : "lower");
    }
    expect(secretOf(storage)).toBe(secret);
  });

  it("make_guess counts guesses in the user's own game and bumps the version by one each time", async () => {
    const { client } = await openGame();
    const opened = (await board(client)) as Board;

    const one = (await guess(client, 1)).structuredContent as unknown as Guessed;
    const two = (await guess(client, 100)).structuredContent as unknown as Guessed;

    expect(one.guesses).toBe(1);
    expect(one.version).toBe(opened.version + 1);
    expect(one.history).toEqual([{ guess: 1, result: "higher" }]);
    expect(two.guesses).toBe(2);
    expect(two.version).toBe(one.version + 1);
    expect(two.history.map((h) => h.guess)).toEqual([1, 100]);
    expect(await board(client)).toEqual({
      guesses: 2,
      history: two.history,
      won: false,
      version: two.version,
    });
  });

  it("a game is the user's own: another user starts from nothing, and a guess before play or with a bad value changes nothing", async () => {
    const app = new Map<string, unknown>();
    const { client } = await openGame({ storage: fakeStorage(app) });
    await guess(client, 50);

    const other = await connect({ storage: fakeStorage(app), userId: "game.u2" });
    expect((await board(other.client))?.guesses).toBe(0);

    // A guess before any play is a tool error that names play, and writes nothing.
    const early = await guess(other.client, 50);
    expect(early.isError).toBe(true);
    expect(textOf(early)).toContain("play");
    expect(setsOf(other.storage)).toEqual([]);

    // Out-of-range and non-integer guesses are refused, and the game is untouched.
    await play(other.client);
    const writes = setsOf(other.storage).length;
    for (const bad of [0, 101, 1.5, -3]) {
      const refused = await guess(other.client, bad).then(
        (result) => result.isError === true,
        () => true,
      );
      expect(refused, String(bad)).toBe(true);
    }
    expect(setsOf(other.storage)).toHaveLength(writes);
    expect((await board(other.client))?.guesses).toBe(0);
  });

  it("game state is kept in the user's space only; the app space is written only by a win", async () => {
    const { client, storage } = await openGame({}, 37);
    await guess(client, 10);

    const writesBeforeWin = setsOf(storage);
    expect(writesBeforeWin.length).toBeGreaterThan(0);
    expect(writesBeforeWin.every((c) => c.args[0] === "user")).toBe(true);
    // The secret sits in the user's store (the server's), never in the app's shared one.
    expect(storage.app.size).toBe(0);

    await guess(client, 37);

    expect(storage.calls.some((c) => c.method === "set" && c.args[0] === "app")).toBe(true);
    expect(storage.calls.some((c) => c.method === "delete")).toBe(false);
  });

  it("after a win, make_guess is refused with an error that names new_game and writes nothing", async () => {
    const { client, storage } = await openGame({}, 37);
    await guess(client, 37);
    const sets = setsOf(storage).length;
    const finished = (await board(client)) as Board;

    const refused = await guess(client, 20);

    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("new_game");
    expect(textOf(refused)).not.toMatch(/\bplay\b/);
    expect(setsOf(storage)).toHaveLength(sets);
    expect(await board(client)).toEqual(finished);
  });

  it("a winning guess updates the shared leaderboard every user sees, marking the caller's own entry", async () => {
    const app = new Map<string, unknown>();
    const alice = await openGame({ storage: fakeStorage(app), userId: "game.alice" }, 50);
    const bob = await openGame({ storage: fakeStorage(app), userId: "game.bob" }, 37);
    expect(await leaderboard(bob.client)).toEqual([]);

    // Alice wins at once; Bob needs two guesses.
    await guess(alice.client, 50);
    await winAfter(bob.client, 37, 1);

    for (const viewer of [alice, bob]) {
      const entries = await leaderboard(viewer.client);
      expect(entries.map((e) => e.guesses)).toEqual([1, 2]);
      expect(entries.map((e) => e.rank)).toEqual([1, 2]);
      for (const entry of entries) {
        expect(
          Object.keys(entry)
            .sort()
            .filter((k) => k !== "you"),
        ).toEqual(["guesses", "name", "rank"]);
        expect(entry.name).toMatch(/^Player [0-9a-f]{6}$/);
        expect(entry.name).not.toContain("game.");
      }
      expect(new Set(entries.map((e) => e.name)).size).toBe(2);
      // Only the caller's own entry is marked.
      const mine = entries.find((e) => e.you === true);
      expect(entries.filter((e) => e.you === true)).toHaveLength(1);
      expect(mine?.guesses).toBe(viewer === alice ? 1 : 2);
    }
    // The name is stable: both viewers see the same names.
    expect((await leaderboard(alice.client)).map((e) => e.name)).toEqual(
      (await leaderboard(bob.client)).map((e) => e.name),
    );
    // The text lists each entry, and never the raw user id.
    const text = textOf(await bob.client.callTool({ name: "get_leaderboard", arguments: {} }));
    for (const entry of await leaderboard(bob.client)) {
      expect(text).toContain(entry.name);
      expect(text).toContain(String(entry.guesses));
    }
    expect(text).not.toMatch(/game\.(alice|bob)/);
    expect(JSON.stringify([...app.values()])).not.toMatch(/game\.(alice|bob)/);
    expect(JSON.stringify([...alice.storage.app.values()])).not.toMatch(/game\.(alice|bob)/);
  });

  it("the leaderboard keeps the top 10: a worse eleventh stays off, a better twelfth pushes the worst out", async () => {
    const app = new Map<string, unknown>();
    const players: Awaited<ReturnType<typeof openGame>>[] = [];
    // Player k wins after k wrong guesses: k + 1 guesses.
    for (let k = 0; k <= 10; k++) {
      const player = await openGame({ storage: fakeStorage(app), userId: `game.p${k}` }, 37);
      await winAfter(player.client, 37, k);
      players.push(player);
    }
    const viewer = players[0] as (typeof players)[number];

    const top = await leaderboard(viewer.client);

    expect(top).toHaveLength(10);
    expect(top.map((e) => e.guesses)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(top.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // The eleventh player (11 guesses) is not on the board that the others see.
    const worstSeen = await leaderboard((players[10] as (typeof players)[number]).client);
    expect(worstSeen).toHaveLength(10);
    expect(worstSeen.every((e) => e.guesses <= 10)).toBe(true);

    // A twelfth player wins at once: the 10-guess entry is evicted.
    const twelfth = await openGame({ storage: fakeStorage(app), userId: "game.p11" }, 37);
    await winAfter(twelfth.client, 37, 0);
    const after = await leaderboard(twelfth.client);
    expect(after).toHaveLength(10);
    expect(after.map((e) => e.guesses)).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(after.filter((e) => e.you === true)).toHaveLength(1);
    expect(JSON.stringify([...app.values()]).length).toBeLessThan(2000);
  });

  it("play after a win shows the finished game and points to new_game, without starting another", async () => {
    const { client, storage } = await openGame({}, 37);
    await winAfter(client, 37, 2);
    const writes = setsOf(storage).length;

    const again = await play(client);

    expect(again.structuredContent).toMatchObject({ won: true, guesses: 3 });
    expect(textOf(again)).toContain("new_game");
    expect(setsOf(storage)).toHaveLength(writes);
  });

  it("new_game starts a fresh game and bumps the version; a user keeps only their best score", async () => {
    const app = new Map<string, unknown>();
    const session = await openGame({ storage: fakeStorage(app) }, 37);
    const { client, storage } = session;
    await winAfter(client, 37, 1); // two guesses
    const finished = (await board(client)) as Board;
    expect(finished.won).toBe(true);
    expect((await leaderboard(client)).map((e) => e.guesses)).toEqual([2]);

    const fresh = await newGame(client);

    // A new game: no guesses, not won; the version only goes up, so a card never reads it as older.
    expect(fresh.isError).not.toBe(true);
    expect(Object.keys(fresh.structuredContent as object).sort()).toEqual([
      "guesses",
      "history",
      "version",
      "won",
    ]);
    expect(fresh.structuredContent).toMatchObject({ guesses: 0, history: [], won: false });
    expect((fresh.structuredContent as Board).version).toBeGreaterThan(finished.version);
    expect(textOf(fresh)).toContain("make_guess");
    expect(textOf(fresh)).toContain("100");
    expect(await board(client)).toEqual(fresh.structuredContent);

    // A deliberately worse second game (five guesses) leaves the better score alone.
    fixSecret(storage, 37);
    await winAfter(client, 37, 4);
    expect((await leaderboard(client)).map((e) => e.guesses)).toEqual([2]);
    // A better third game (one guess) replaces it.
    await newGame(client);
    fixSecret(storage, 37);
    await guess(client, 37);
    const entries = await leaderboard(client);
    expect(entries.map((e) => e.guesses)).toEqual([1]);
    expect(entries).toHaveLength(1);
  });

  it("new_game also restarts an unfinished game, and works before any game", async () => {
    const { client } = await connect();

    const first = await newGame(client);
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({ guesses: 0, history: [], won: false });

    await guess(client, 10);
    await guess(client, 20);
    const restarted = await newGame(client);

    expect(restarted.structuredContent).toMatchObject({ guesses: 0, history: [], won: false });
    expect((restarted.structuredContent as Board).version).toBeGreaterThan(2);
    expect((await board(client))?.guesses).toBe(0);
  });

  it("play opens the card, make_guess and new_game have no widget, and get_board and get_leaderboard are for the card only", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    const ui = (name: string) =>
      (byName[name]?._meta as { ui?: { resourceUri?: string; visibility?: string[] } } | undefined)
        ?.ui;

    expect(ui("play")?.resourceUri).toBe("ui://game/game");
    expect(ui("make_guess")?.resourceUri).toBeUndefined();
    expect(ui("new_game")?.resourceUri).toBeUndefined();
    // new_game is for the model and the card alike: no app-only visibility.
    expect(ui("new_game")?.visibility ?? ["model", "app"]).toContain("model");
    expect(ui("get_board")?.visibility).toEqual(["app"]);
    expect(ui("get_leaderboard")?.visibility).toEqual(["app"]);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_board",
      "get_leaderboard",
      "make_guess",
      "new_game",
      "play",
    ]);
    // The card can call its app-only tools.
    expect((await client.callTool({ name: "get_board", arguments: {} })).isError).not.toBe(true);
    expect((await client.callTool({ name: "get_leaderboard", arguments: {} })).isError).not.toBe(
      true,
    );
  });

  it("new_game changes state without destroying anything: annotated for that, and its description says it updates the open card", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "new_game");

    expect(tool?.annotations?.readOnlyHint).toBe(false);
    expect(tool?.annotations?.destructiveHint).toBe(false);
    expect(tool?.description).toMatch(/updates the open card/i);
    expect(tool?.title).toBeTruthy();
  });

  it("make_guess's input is described with its range, and the descriptions point to new_game rather than a second card", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "make_guess");
    const properties = tool?.inputSchema.properties as
      | Record<string, { description?: string; type?: string; minimum?: number; maximum?: number }>
      | undefined;

    expect(properties?.guess?.description).toBeTruthy();
    expect(properties?.guess?.type).toBe("integer");
    expect(properties?.guess?.minimum).toBe(1);
    expect(properties?.guess?.maximum).toBe(100);
    expect(tool?.description).toMatch(/updates the open card/i);
    expect(tool?.description).toContain("new_game");
    expect(tool?.description).not.toMatch(/call `?play`? for a new one/i);
    const playTool = tools.find((t) => t.name === "play");
    expect(playTool?.description).toMatch(/only once/i);
    expect(playTool?.description).toContain("new_game");
  });

  it("the game widget hints fullscreen: Claude's and ChatGPT's keys on the read content item, neither on the list entry", async () => {
    const { client } = await connect();

    const { contents } = await client.readResource({ uri: "ui://game/game" });
    const { resources } = await client.listResources();

    expect(contents[0]?._meta).toEqual({
      ui: {
        prefersBorder: false,
        availableDisplayModes: ["inline", "fullscreen"],
        preferredDisplayMode: "fullscreen",
      },
      "openai/ui": {
        availableDisplayModes: ["inline", "fullscreen"],
        preferredDisplayMode: "fullscreen",
      },
    });
    const entry = resources.find((r) => r.uri === "ui://game/game");
    expect(entry?._meta).toEqual({ ui: { prefersBorder: false } });
  });

  it("without ctx.user, play, make_guess, new_game and get_board throw the same configuration error", async () => {
    const { client } = await connect({ signedIn: false });

    const results = [
      await play(client),
      await guess(client, 50),
      await newGame(client),
      await client.callTool({ name: "get_board", arguments: {} }),
    ];

    for (const result of results) {
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(textOf(results[0] as { content?: unknown }));
    }
    expect(textOf(results[0] as { content?: unknown })).toContain('"auth": "hitch"');
  });
});
