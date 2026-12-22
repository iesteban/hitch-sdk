// T8a of odd/tasks/developer-experience.md (S7): the quiz template's server, through the real MCP client.
// Run by the server project (workerd), with @hitchapps/sdk/server aliased to src/ (Design: "Standalone public
// repository"). The tool names are T8's to settle (Design); these tests settle them for T8a:
//   start_quiz  (widget "quiz")   {}                                   -> data { questions: [{ id, prompt, choices }] }
//   answer_question (no widget)       { questionId, choice }               -> data { correct, score, answered, total, answers, version }
//   get_quiz_state (visibility ["app"]) {}                                -> data { score, answered, total, answers, version }
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import quiz from "../../templates/quiz/src/index";

const ORIGIN = "http://localhost";
const DEPLOYED = { HITCH_ENVIRONMENT: "staging" };
const UI_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
};

type Space = "user" | "app";
type Call = { method: string; args: unknown[] };

/** A fake of the gateway's storage capability; the gateway binds it to one user, so one fake is one user. */
function fakeStorage() {
  const calls: Call[] = [];
  const data = new Map<string, unknown>();
  const key = (space: Space, k: string) => `${space}:${k}`;
  return {
    calls,
    capability: {
      async get(space: Space, k: string) {
        calls.push({ method: "get", args: [space, k] });
        return data.get(key(space, k));
      },
      async set(space: Space, k: string, value: unknown) {
        calls.push({ method: "set", args: [space, k, value] });
        data.set(key(space, k), value);
      },
      async delete(space: Space, k: string) {
        calls.push({ method: "delete", args: [space, k] });
        return data.delete(key(space, k));
      },
      async list(space: Space, options?: unknown) {
        calls.push({ method: "list", args: [space, options] });
        return { keys: [] };
      },
    },
  };
}

async function connect(
  options: { storage?: ReturnType<typeof fakeStorage>; signedIn?: boolean } = {},
) {
  const storage = options.storage ?? fakeStorage();
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } }, capabilities: UI_CAPABILITIES },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      quiz.fetch(new Request(url, init), DEPLOYED, {
        waitUntil() {},
        passThroughOnException() {},
        props: {
          hitch: {
            version: 1,
            requestId: "r_1",
            ...(options.signedIn === false ? {} : { userId: "quiz.u1" }),
            storage: storage.capability,
          },
        },
      } as never),
  });
  await client.connect(transport);
  return { client, storage };
}

interface Question {
  id: string;
  prompt: string;
  choices: string[];
}
interface Answered {
  correct: boolean;
  score: number;
  answered: number;
  total: number;
}

const textOf = (result: { content?: unknown }): string =>
  (result.content as { type: string; text: string }[]).map((block) => block.text).join("\n");

async function start(client: Client) {
  const result = await client.callTool({ name: "start_quiz", arguments: {} });
  return {
    result,
    questions: (result.structuredContent as { questions: Question[] }).questions,
  };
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

describe("the quiz template's server (S7)", () => {
  it("start_quiz's structuredContent holds no answer key, and each tool's text stands alone", async () => {
    const { client } = await connect();

    const { result, questions } = await start(client);

    // The model sees structuredContent too (S7): questions and choices only, no answer key.
    expect(result.isError).not.toBe(true);
    expect(Object.keys(result.structuredContent as object)).toEqual(["questions"]);
    expect(questions.length).toBeGreaterThan(0);
    for (const question of questions) {
      expect(Object.keys(question).sort()).toEqual(["choices", "id", "prompt"]);
      expect(question.choices.length).toBeGreaterThanOrEqual(2);
    }
    expect(
      keysOf(result.structuredContent).filter((k) => /correct|answer|solution|key/i.test(k)),
    ).toEqual([]);
    // Neither the structured data nor the text says which choice is right, so the answer is checked on the server.
    // For a host without UI, the text carries every question and its choices.
    const text = textOf(result);
    for (const [index, question] of questions.entries()) {
      expect(text).toContain(question.prompt);
      // Each question's line starts with its number and id, which `answer_question` takes (L81): `1. [capital] ...`.
      expect(text).toContain(`${index + 1}. [${question.id}] ${question.prompt}`);
      for (const choice of question.choices) {
        // Each choice appears once in the whole text.
        expect(text.split(choice).length - 1, choice).toBe(1);
      }
    }
    // One line says how to answer.
    expect(text).toContain("answer_question");
    expect(text).not.toMatch(/correct answer|the answer is/i);

    // answer's text names the outcome and the score on its own, whichever way it went.
    const first = questions[0] as Question;
    const outcomes: Answered[] = [];
    for (const choice of first.choices) {
      const { client: fresh } = await connect();
      const answered = await fresh.callTool({
        name: "answer_question",
        arguments: { questionId: first.id, choice },
      });
      expect(answered.isError).not.toBe(true);
      const data = answered.structuredContent as unknown as Answered;
      outcomes.push(data);
      const answerText = textOf(answered);
      expect(answerText).toMatch(
        data.correct ? /\bcorrect\b/i : /\b(incorrect|not correct|wrong)\b/i,
      );
      if (data.correct) {
        expect(answerText).not.toMatch(/\b(incorrect|not correct|wrong)\b/i);
      }
      expect(answerText).toContain(String(data.score));
      expect(answerText).toContain(String(data.total));
    }
    // Exactly one choice of the question is right, and the server is the one that knows.
    expect(outcomes.filter((o) => o.correct)).toHaveLength(1);

    // get_quiz_state's text stands alone too.
    const state = await client.callTool({ name: "get_quiz_state", arguments: {} });
    const data = state.structuredContent as unknown as {
      score: number;
      answered: number;
      total: number;
    };
    expect(textOf(state)).toContain(String(data.score));
    expect(textOf(state)).toContain(String(data.total));
  });

  it("answer changes the score, counted per user in ctx.user.store and nowhere else", async () => {
    const { client, storage } = await connect();
    const { questions } = await start(client);
    const first = questions[0] as Question;
    expect(
      (await client.callTool({ name: "get_quiz_state", arguments: {} })).structuredContent,
    ).toMatchObject({
      score: 0,
      answered: 0,
    });

    // Find the right choice by answering on throwaway users; then answer it for this one.
    let right: string | undefined;
    for (const choice of first.choices) {
      const { client: other } = await connect();
      const probe = await other.callTool({
        name: "answer_question",
        arguments: { questionId: first.id, choice },
      });
      if ((probe.structuredContent as unknown as Answered).correct) {
        right = choice;
      }
    }
    expect(right).toBeDefined();

    const answered = await client.callTool({
      name: "answer_question",
      arguments: { questionId: first.id, choice: right as string },
    });
    expect(answered.structuredContent).toMatchObject({ correct: true, score: 1, answered: 1 });

    const state = await client.callTool({ name: "get_quiz_state", arguments: {} });
    expect(state.structuredContent).toMatchObject({
      score: 1,
      answered: 1,
      total: questions.length,
    });

    // Every storage call went to the user's space.
    const writes = storage.calls.filter((c) => c.method === "set");
    expect(writes.length).toBeGreaterThan(0);
    expect(storage.calls.every((c) => c.args[0] === "user")).toBe(true);
  });

  it("answer refuses an unknown question as a tool error the model can read, and changes nothing", async () => {
    const { client, storage } = await connect();

    const result = await client.callTool({
      name: "answer_question",
      arguments: { questionId: "no-such-question", choice: "x" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("no-such-question");
    expect(storage.calls.filter((c) => c.method === "set")).toEqual([]);
  });

  it("start_quiz opens the card, answer_question has no widget, and get_quiz_state is for the card only", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    const ui = (name: string) =>
      (byName[name]?._meta as { ui?: { resourceUri?: string; visibility?: string[] } } | undefined)
        ?.ui;

    expect(ui("start_quiz")?.resourceUri).toBe("ui://quiz/quiz");
    expect(ui("answer_question")?.resourceUri).toBeUndefined();
    expect(ui("get_quiz_state")?.visibility).toEqual(["app"]);
    // An app-only tool never reaches the model's list when the host cannot show widgets, but the card can call it.
    const state = await client.callTool({ name: "get_quiz_state", arguments: {} });
    expect(state.isError).not.toBe(true);
  });

  it("the read item asks hosts to open the card out of the chat: displayModes inline and fullscreen and preferredDisplayMode fullscreen in _meta.ui and openai/ui, and the list entry carries neither", async () => {
    const { client } = await connect();

    const { contents } = await client.readResource({ uri: "ui://quiz/quiz" });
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
    const entry = resources.find((r) => r.uri === "ui://quiz/quiz");
    expect(entry?._meta).toEqual({ ui: { prefersBorder: false } });
  });

  it("answer_question and get_quiz_state return the user's own answers and a version that counts each change, never the key", async () => {
    const { client, storage } = await connect();
    const { questions } = await start(client);
    const [first, second] = questions as [Question, Question];
    const state = async () =>
      (await client.callTool({ name: "get_quiz_state", arguments: {} }))
        .structuredContent as Record<string, unknown>;

    expect(await state()).toEqual({
      score: 0,
      answered: 0,
      total: questions.length,
      answers: {},
      version: 0,
    });

    const one = await client.callTool({
      name: "answer_question",
      arguments: { questionId: first.id, choice: first.choices[0] as string },
    });
    const oneData = one.structuredContent as Record<string, unknown>;
    expect(typeof oneData.correct).toBe("boolean");
    expect(oneData).toMatchObject({
      answered: 1,
      total: questions.length,
      answers: { [first.id]: first.choices[0] },
      version: 1,
    });
    // get_quiz_state has no `correct`: it answers no question.
    expect(await state()).toEqual({
      score: oneData.score,
      answered: 1,
      total: questions.length,
      answers: { [first.id]: first.choices[0] },
      version: 1,
    });

    // Re-answering replaces the choice and counts as a change; another question adds one.
    await client.callTool({
      name: "answer_question",
      arguments: { questionId: first.id, choice: first.choices[1] as string },
    });
    const three = await client.callTool({
      name: "answer_question",
      arguments: { questionId: second.id, choice: second.choices[0] as string },
    });
    expect(three.structuredContent).toMatchObject({
      answered: 2,
      answers: { [first.id]: first.choices[1], [second.id]: second.choices[0] },
      version: 3,
    });

    // The stored state is what the tools return: the user's choices and the version, in the user's space.
    const stored = storage.calls.filter((c) => c.method === "set").map((c) => c.args[2]);
    expect(stored.at(-1)).toEqual({
      answers: { [first.id]: first.choices[1], [second.id]: second.choices[0] },
      version: 3,
    });
    expect(keysOf(await state()).filter((k) => /correct|solution|key/i.test(k))).toEqual([]);
  });

  it("answer_question's inputs are described and name the question ids, and its description says it updates the open card", async () => {
    const { client } = await connect();
    const { questions } = await start(client);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "answer_question");
    const properties = tool?.inputSchema.properties as
      | Record<string, { description?: string }>
      | undefined;

    expect(properties?.questionId?.description).toBeTruthy();
    expect(properties?.choice?.description).toBeTruthy();
    for (const question of questions) {
      expect(properties?.questionId?.description).toContain(question.id);
    }
    expect(tool?.description).toMatch(/updates the open card/i);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "answer_question",
      "get_quiz_state",
      "start_quiz",
    ]);
  });

  it("an unknown question's error lists the valid ids and does not send the model back to start_quiz", async () => {
    const { client } = await connect();
    const { questions } = await start(client);

    const result = await client.callTool({
      name: "answer_question",
      arguments: { questionId: "no-such-question", choice: "x" },
    });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    for (const question of questions) {
      expect(text).toContain(question.id);
    }
    expect(text).not.toContain("start_quiz");
  });

  it("get_quiz_state without ctx.user throws the same configuration error as answer_question", async () => {
    const { client } = await connect({ signedIn: false });
    const { questions } = await start(client);
    const first = questions[0] as Question;

    const answered = await client.callTool({
      name: "answer_question",
      arguments: { questionId: first.id, choice: first.choices[0] as string },
    });
    const state = await client.callTool({ name: "get_quiz_state", arguments: {} });

    expect(answered.isError).toBe(true);
    expect(state.isError).toBe(true);
    expect(textOf(state)).toBe(textOf(answered));
  });
});
