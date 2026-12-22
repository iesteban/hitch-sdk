// T8c of odd/tasks/developer-experience.md (S7): the form template's server, through the real MCP client.
// Run by the server project (workerd), with @hitchapps/sdk/server aliased to src/ (Design: "Standalone public
// repository"). The tool names are T8's to settle (Design, L95); these tests settle the shapes, following the game's:
//   open_form (widget "form")         {}                                 -> data { count, version }
//   submit_form (visibility ["app"])  { topic, rating, message }         -> data { saved, count, version }
//   my_submissions (no widget)        {}                                 -> data { submissions, version }
// A submission is { id, topic, rating, message, submittedAt }: `topic` is "bug", "idea" or "question", `rating` an integer
// 1-5, `message` 1-500 characters after trimming (stored trimmed), `id` a unique non-empty string and `submittedAt` an ISO
// time. They are kept per user in ctx.user.store, newest last, at most the newest 20; `version` counts every save.
// How the SDK reports an input that fails the tool's Zod schema (observed through the real client): the call resolves
// with `isError: true` and a text "Input validation error: Invalid arguments for tool <name>: <field>: <issue>", it
// does not throw. A refusal is pinned that way: `isError` (a thrown error also counts) and a text that names the field.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import form from "../../templates/form/src/index";

const ORIGIN = "http://localhost";
const DEPLOYED = { HITCH_ENVIRONMENT: "staging" };
const UI_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
};
/** The store's value cap (ADR 0039's store), which the 20-submission cap keeps the value far under. */
const STORE_VALUE_CAP = 131072;

type Space = "user" | "app";
type Call = { method: string; args: unknown[] };
type Topic = "bug" | "idea" | "question";

interface Submission {
  id: string;
  topic: Topic;
  rating: number;
  message: string;
  submittedAt: string;
}
interface Saved {
  saved: Submission;
  count: number;
  version: number;
}
interface Listed {
  submissions: Submission[];
  version: number;
}

/** A fake of the gateway's storage capability; the gateway binds it to one user, so one fake is one user. */
function fakeStorage(app: Map<string, unknown> = new Map()) {
  const calls: Call[] = [];
  const user = new Map<string, unknown>();
  const spaceOf = (space: Space) => (space === "app" ? app : user);
  return {
    calls,
    app,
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
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } }, capabilities: UI_CAPABILITIES },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      form.fetch(new Request(url, init), DEPLOYED, {
        waitUntil() {},
        passThroughOnException() {},
        props: {
          hitch: {
            version: 1,
            requestId: "r_1",
            ...(options.signedIn === false ? {} : { userId: options.userId ?? "form.u1" }),
            storage: storage.capability,
          },
        },
      } as never),
  });
  await client.connect(transport);
  return { client, storage };
}

const textOf = (result: { content?: unknown }): string =>
  (result.content as { type: string; text: string }[]).map((block) => block.text).join("\n");

type Input = Record<string, unknown>;
const OK: Input = { topic: "bug", rating: 4, message: "The export button does nothing." };
const open = (client: Client) => client.callTool({ name: "open_form", arguments: {} });
const submit = (client: Client, input: Input = OK) =>
  client.callTool({ name: "submit_form", arguments: input });
const listed = async (client: Client) =>
  (await client.callTool({ name: "my_submissions", arguments: {} }))
    .structuredContent as unknown as Listed;
const setsOf = (storage: ReturnType<typeof fakeStorage>) =>
  storage.calls.filter((c) => c.method === "set");
/** Whether a call was refused: a result with isError, or an error thrown by the client. */
const refused = (client: Client, input: Input) =>
  submit(client, input).then(
    (result) => ({ refused: result.isError === true, text: textOf(result) }),
    (error: Error) => ({ refused: true, text: error.message }),
  );

describe("the form template's server (S7)", () => {
  it("submit_form refuses an invalid field and stores a valid submission for the user", async () => {
    const { client, storage } = await connect();
    const before = Date.now();

    // Valid: the result and the text name what was saved.
    const saved = await submit(client);

    expect(saved.isError).not.toBe(true);
    const data = saved.structuredContent as unknown as Saved;
    expect(Object.keys(data).sort()).toEqual(["count", "saved", "version"]);
    expect(Object.keys(data.saved).sort()).toEqual([
      "id",
      "message",
      "rating",
      "submittedAt",
      "topic",
    ]);
    expect(data.saved).toMatchObject({
      topic: "bug",
      rating: 4,
      message: "The export button does nothing.",
    });
    expect(data.saved.id).toBeTruthy();
    expect(data.count).toBe(1);
    expect(data.version).toBe(1);
    const at = Date.parse(data.saved.submittedAt);
    expect(Number.isNaN(at)).toBe(false);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 1000);
    const text = textOf(saved);
    expect(text).toContain("bug");
    expect(text).toContain("4");
    expect(text).toContain("The export button does nothing.");
    // Stored in the user's space only, as what the tool returned.
    const writes = setsOf(storage);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((c) => c.args[0] === "user")).toBe(true);
    expect(JSON.stringify(writes.at(-1)?.args[2])).toContain("The export button does nothing.");
    expect(await listed(client)).toMatchObject({ submissions: [data.saved], version: 1 });

    // Invalid: each refusal names its field and writes nothing.
    const writesBefore = setsOf(storage).length;
    const cases: [string, Input, string][] = [
      ["an unknown topic", { ...OK, topic: "feature" }, "topic"],
      ["a missing topic", { rating: 4, message: "x" }, "topic"],
      ["a rating of 0", { ...OK, rating: 0 }, "rating"],
      ["a rating of 6", { ...OK, rating: 6 }, "rating"],
      ["a fractional rating", { ...OK, rating: 3.5 }, "rating"],
      ["a missing rating", { topic: "bug", message: "x" }, "rating"],
      ["an empty message", { ...OK, message: "" }, "message"],
      ["a whitespace-only message", { ...OK, message: " \n\t  " }, "message"],
      ["a message of 501 characters", { ...OK, message: "a".repeat(501) }, "message"],
      ["a missing message", { topic: "bug", rating: 4 }, "message"],
    ];
    for (const [label, input, field] of cases) {
      const outcome = await refused(client, input);
      expect(outcome.refused, label).toBe(true);
      expect(outcome.text, label).toContain(field);
    }
    expect(setsOf(storage)).toHaveLength(writesBefore);
    expect((await listed(client)).submissions).toHaveLength(1);
  });

  it("a message is valid at 500 characters after trimming, and is stored trimmed", async () => {
    const { client } = await connect();

    const longest = await submit(client, { ...OK, message: "a".repeat(500) });
    const padded = await submit(client, { ...OK, message: `  \n${"b".repeat(500)}\t  ` });
    const spaced = await submit(client, { ...OK, message: "  hello  " });

    for (const result of [longest, padded, spaced]) {
      expect(result.isError).not.toBe(true);
    }
    const { submissions } = await listed(client);
    expect(submissions.map((s) => s.message)).toEqual(["a".repeat(500), "b".repeat(500), "hello"]);
  });

  it("every topic and every rating from 1 to 5 is accepted", async () => {
    const { client } = await connect();

    for (const topic of ["bug", "idea", "question"] as const) {
      for (const rating of [1, 5]) {
        const result = await submit(client, { topic, rating, message: `${topic} ${rating}` });
        expect(result.isError, `${topic} ${rating}`).not.toBe(true);
      }
    }
    expect((await listed(client)).submissions).toHaveLength(6);
  });

  it("each save bumps the version by one and gets its own id; open_form reports them without writing", async () => {
    const { client, storage } = await connect();
    const empty = await open(client);
    expect(empty.isError).not.toBe(true);
    expect(Object.keys(empty.structuredContent as object).sort()).toEqual(["count", "version"]);
    expect(empty.structuredContent).toEqual({ count: 0, version: 0 });
    expect(setsOf(storage)).toEqual([]);

    const one = (await submit(client)).structuredContent as unknown as Saved;
    const two = (await submit(client, { ...OK, message: "another" }))
      .structuredContent as unknown as Saved;

    expect(one.version).toBe(1);
    expect(two.version).toBe(2);
    expect(two.count).toBe(2);
    expect(two.saved.id).not.toBe(one.saved.id);
    const writes = setsOf(storage).length;
    expect((await open(client)).structuredContent).toEqual({ count: 2, version: 2 });
    expect(setsOf(storage)).toHaveLength(writes);
  });

  it("open_form's text stands alone for a host with the card and for one without, and its description doesn't promise live updates", async () => {
    const { client } = await connect();

    const empty = textOf(await open(client));
    await submit(client);
    await submit(client, { ...OK, message: "another" });
    const two = textOf(await open(client));

    for (const text of [empty, two]) {
      // With a card: it opens as a card where the user fills it in and sends it.
      expect(text).toMatch(/opens? (as|in) a card/i);
      expect(text).toMatch(/fill/i);
      // Without one: it says so, and that feedback can't be sent from here.
      expect(text).toMatch(/no card/i);
      expect(text).toMatch(/can(no|')t/i);
      expect(text).toContain("my_submissions");
      // The form is not claimed to be open, because on a host with no card nothing is.
      expect(text).not.toMatch(/\bis open\b/i);
      // The model never sends a submission itself: the submit tool is not offered to it.
      expect(text).not.toContain("submit_form");
    }
    // The count is in the text.
    expect(empty).toContain("0");
    expect(two).toContain("2");
    const { tools } = await client.listTools();
    const description = tools.find((t) => t.name === "open_form")?.description ?? "";
    expect(description).not.toMatch(/up to date/i);
    expect(description).toContain("my_submissions");
  });

  it("my_submissions's text stands alone: each submission on its own line, newest last", async () => {
    const { client } = await connect();
    const none = await client.callTool({ name: "my_submissions", arguments: {} });
    expect(none.structuredContent).toEqual({ submissions: [], version: 0 });
    expect(textOf(none)).toContain("No submissions yet");

    await submit(client, { topic: "bug", rating: 2, message: "first one" });
    await submit(client, { topic: "idea", rating: 5, message: "second one" });
    const result = await client.callTool({ name: "my_submissions", arguments: {} });

    const lines = textOf(result)
      .split("\n")
      .filter((line) => line.trim() !== "");
    const first = lines.findIndex((line) => line.includes("first one"));
    const second = lines.findIndex((line) => line.includes("second one"));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(lines[first]).toContain("bug");
    expect(lines[first]).toContain("2");
    expect(lines[second]).toContain("idea");
    expect(lines[second]).toContain("5");
    // Only the newest 20 are kept, and the text says so.
    expect(textOf(result)).toContain("newest 20");
    expect(Object.keys(result.structuredContent as object).sort()).toEqual([
      "submissions",
      "version",
    ]);
  });

  it("only the newest 20 submissions are kept, oldest dropped, and the stored value stays far under the store's cap", async () => {
    const { client, storage } = await connect();
    const big = "x".repeat(480);

    const DROPPED = "Only the newest 20 are kept, so the oldest was removed.";
    for (let n = 1; n <= 25; n++) {
      const result = await submit(client, {
        ...OK,
        message: `${String(n).padStart(2, "0")} ${big}`,
      });
      expect(result.isError, String(n)).not.toBe(true);
      // Nothing is dropped up to the 20th save; from the 21st each save says the oldest was removed.
      if (n <= 20) {
        expect(textOf(result), String(n)).not.toContain(DROPPED);
      } else {
        expect(textOf(result), String(n)).toContain(DROPPED);
      }
    }

    const { submissions, version } = await listed(client);
    expect(submissions).toHaveLength(20);
    expect(submissions.map((s) => s.message.slice(0, 2))).toEqual(
      Array.from({ length: 20 }, (_, i) => String(i + 6).padStart(2, "0")),
    );
    // The version counts every save, not what is kept.
    expect(version).toBe(25);
    const last = JSON.stringify(setsOf(storage).at(-1)?.args[2]);
    expect(last.length).toBeLessThan(STORE_VALUE_CAP / 4);
    // The result of the 25th save counts what is kept.
    expect(((await submit(client)).structuredContent as unknown as Saved).count).toBe(20);
  });

  it("a user's submissions are their own", async () => {
    // One app, two users: they share the app space and nothing else.
    const app = new Map<string, unknown>();
    const mine = await connect({ userId: "form.alice", storage: fakeStorage(app) });
    const theirs = await connect({ userId: "form.bob", storage: fakeStorage(app) });

    await submit(mine.client, { ...OK, message: "from alice" });

    expect((await listed(mine.client)).submissions).toHaveLength(1);
    expect((await listed(theirs.client)).submissions).toEqual([]);
    expect(setsOf(theirs.storage)).toEqual([]);
    expect(setsOf(mine.storage).every((c) => c.args[0] === "user")).toBe(true);
    expect(app.size).toBe(0);
    expect(
      textOf(await theirs.client.callTool({ name: "my_submissions", arguments: {} })),
    ).not.toContain("from alice");
  });

  it("open_form opens the card, submit_form is for the card only, and my_submissions is read-only for the model and the card", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    const ui = (name: string) =>
      (byName[name]?._meta as { ui?: { resourceUri?: string; visibility?: string[] } } | undefined)
        ?.ui;

    expect(tools.map((t) => t.name).sort()).toEqual(["my_submissions", "open_form", "submit_form"]);
    expect(ui("open_form")?.resourceUri).toBe("ui://form/form");
    expect(ui("submit_form")?.resourceUri).toBeUndefined();
    expect(ui("submit_form")?.visibility).toEqual(["app"]);
    expect(ui("my_submissions")?.resourceUri).toBeUndefined();
    expect(ui("my_submissions")?.visibility ?? ["model", "app"]).toContain("model");
    expect(byName.my_submissions?.annotations?.readOnlyHint).toBe(true);
    expect(byName.submit_form?.annotations?.readOnlyHint).toBe(false);
    expect(byName.submit_form?.annotations?.destructiveHint).toBe(false);
    expect(byName.submit_form?.annotations?.openWorldHint).toBe(false);
    expect(byName.my_submissions?.description).toContain("newest 20");
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description, tool.name).toBeTruthy();
    }
    expect(byName.open_form?.description).toMatch(/only once/i);
    // The card can call its app-only tool.
    expect((await submit(client)).isError).not.toBe(true);
  });

  it("submit_form's inputs are described and carry the rules: three topics, a rating from 1 to 5, a message of at most 500", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "submit_form");
    const properties = tool?.inputSchema.properties as
      | Record<
          string,
          {
            description?: string;
            type?: string;
            enum?: string[];
            minimum?: number;
            maximum?: number;
            maxLength?: number;
          }
        >
      | undefined;

    for (const name of ["topic", "rating", "message"]) {
      expect(properties?.[name]?.description, name).toBeTruthy();
    }
    expect(properties?.topic?.enum).toEqual(["bug", "idea", "question"]);
    expect(properties?.rating?.type).toBe("integer");
    expect(properties?.rating?.minimum).toBe(1);
    expect(properties?.rating?.maximum).toBe(5);
    expect(properties?.message?.type).toBe("string");
    expect(properties?.message?.maxLength).toBe(500);
    expect([...((tool?.inputSchema.required as string[] | undefined) ?? [])].sort()).toEqual([
      "message",
      "rating",
      "topic",
    ]);
  });

  it("the read item asks hosts to open the card out of the chat: displayModes inline and fullscreen and preferredDisplayMode fullscreen in _meta.ui and openai/ui, and the list entry carries neither", async () => {
    const { client } = await connect();

    const { contents } = await client.readResource({ uri: "ui://form/form" });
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
    const entry = resources.find((r) => r.uri === "ui://form/form");
    expect(entry?._meta).toEqual({ ui: { prefersBorder: false } });
  });

  it("without ctx.user, open_form, submit_form and my_submissions throw the same configuration error", async () => {
    const { client, storage } = await connect({ signedIn: false });

    const results = [
      await open(client),
      await submit(client),
      await client.callTool({ name: "my_submissions", arguments: {} }),
    ];

    for (const result of results) {
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(textOf(results[0] as { content?: unknown }));
    }
    expect(textOf(results[0] as { content?: unknown })).toContain('"auth": "hitch"');
    expect(setsOf(storage)).toEqual([]);
  });
});
