// T8a of odd/tasks/developer-experience.md (S7): the quiz template's card, rendered under WidgetProvider against a
// real AppBridge (test/widget-host.ts), with @hitchapps/sdk and /react aliased to src/ (Design: "Standalone public
// repository"). The card is the named export `Quiz` of widgets/quiz.tsx (no provider: the entry's root wraps it in
// WidgetProvider). It shows the tool result of start_quiz sent by the host, answers through the `answer_question` tool, and
// polls the app-only `get_quiz_state` tool into a role="status" region (ADR 0041 and the hitch-app skill's rules).

import type { CallToolResult } from "@modelcontextprotocol/client";
import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WidgetProvider } from "../../src/react/index";
import { Quiz, Root } from "../../templates/quiz/widgets/quiz";
import {
  createTestHost,
  nextMacrotask,
  serveDisplayModes,
  type TestHost,
  trackUnhandledRejections,
} from "../widget-host";

const QUESTIONS = [
  { id: "q1", prompt: "What is the capital of Germany?", choices: ["Berlin", "Madrid", "Paris"] },
  { id: "q2", prompt: "How many legs has a spider?", choices: ["Six", "Eight"] },
];

const textResult = (text: string, structuredContent: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text }],
  structuredContent,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
});

/** Removers of the served display-modes elements a test planted. */
const served: (() => void)[] = [];

afterEach(() => {
  cleanup();
  for (const unserve of served.splice(0)) {
    unserve();
  }
  vi.useRealTimers();
});

interface QuizState {
  score: number;
  answered: number;
  answers: Record<string, string>;
  version: number;
}

interface Scenario {
  host: TestHost;
  /** What the next get_quiz_state poll answers (the server's state; `total` is added). */
  state: QuizState;
  /** Every display-mode request the host received. */
  displayModes: string[];
  /** Every ui/update-model-context the host received. */
  modelContexts: { content?: { type: string; text?: string }[]; structuredContent?: unknown }[];
  /** The params of every ui/message the host received (T12). */
  messages: unknown[];
  /** Resolves the display-mode request the host is holding, when `holdDisplayMode` was set. */
  release(): void;
  /** Settles the answer_question call the host is holding, when `holdAnswer` was set. */
  settleAnswer(outcome: "saved" | "failed"): void;
  /** Delivers the n-th answer_question response the server already ran, when `delayAnswers` was set. */
  releaseAnswer(index: number): void;
}

/** The keys of the template's questions, as the test host's server knows them. */
const KEY: Record<string, string> = { q1: "Berlin", q2: "Eight" };

async function mount(
  options: {
    holdDisplayMode?: boolean;
    holdAnswer?: boolean;
    /** The server runs each answer at once but its response waits for `releaseAnswer`. */
    delayAnswers?: boolean;
    sendResult?: boolean;
    modes?: McpUiDisplayMode[];
    displayMode?: McpUiDisplayMode;
    /**
     * T12: the host declares `message` and answers each ui/message: accepted ({}), isError, a JSON-RPC
     * error, or never (silent). Without it the host declares no `message`.
     */
    ask?: "accepted" | "isError" | "error" | "silent";
    /** S6: the `message` capability the host declares when `ask` is set; `{ text: {} }` without it. */
    messageCapability?: { text?: Record<string, never>; image?: Record<string, never> };
  } = {},
) {
  const state: QuizState = { score: 0, answered: 0, answers: {}, version: 0 };
  const displayModes: string[] = [];
  const modelContexts: Scenario["modelContexts"] = [];
  const snapshot = () => ({ ...state, answers: { ...state.answers }, total: QUESTIONS.length });
  let settleAnswer: (outcome: "saved" | "failed") => void = () => {};
  const delayed: (() => void)[] = [];
  const messages: unknown[] = [];
  const host = await createTestHost({
    ...(options.ask
      ? {
          capabilities: {
            serverTools: {},
            message: options.messageCapability ?? { text: {} },
          },
        }
      : {}),
    hostContext: {
      displayMode: options.displayMode ?? "inline",
      availableDisplayModes: options.modes ?? ["inline", "fullscreen"],
    },
    callTool: (params) => {
      if (params.name === "get_quiz_state") {
        return textResult(`Score ${state.score} of ${QUESTIONS.length}`, snapshot());
      }
      if (params.name === "answer_question") {
        const { questionId, choice: picked } = params.arguments as {
          questionId: string;
          choice: string;
        };
        const run = (outcome: "saved" | "failed"): CallToolResult => {
          if (outcome === "failed") {
            return { isError: true, content: [{ type: "text", text: "Could not save" }] };
          }
          state.answers = { ...state.answers, [questionId]: picked };
          state.answered = Object.keys(state.answers).length;
          state.score = Object.entries(state.answers).filter(([id, c]) => KEY[id] === c).length;
          state.version += 1;
          return textResult(`Score ${state.score} of ${QUESTIONS.length}`, {
            correct: KEY[questionId] === picked,
            ...snapshot(),
          });
        };
        if (options.delayAnswers) {
          const response = run("saved");
          return new Promise<CallToolResult>((resolve) => {
            delayed.push(() => resolve(response));
          });
        }
        if (options.holdAnswer) {
          return new Promise<CallToolResult>((resolve) => {
            settleAnswer = (outcome) => resolve(run(outcome));
          });
        }
        return run("saved");
      }
      return { isError: true, content: [{ type: "text", text: `${params.name}?` }] };
    },
  });
  host.bridge.onupdatemodelcontext = async (params) => {
    modelContexts.push(params as Scenario["modelContexts"][number]);
    return {};
  };

  if (options.ask) {
    const ask = options.ask;
    host.bridge.onmessage = async (params) => {
      messages.push(params);
      if (ask === "isError") {
        return { isError: true };
      }
      if (ask === "error") {
        throw new Error("the host refused the message");
      }
      if (ask === "silent") {
        return new Promise<never>(() => {});
      }
      return {};
    };
  }

  let release: () => void = () => {};
  const grant = host.bridge.onrequestdisplaymode;
  host.bridge.onrequestdisplaymode = async (params, extra) => {
    displayModes.push(params.mode);
    if (options.holdDisplayMode) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    if (!grant) {
      throw new Error("the test host has no display-mode handler");
    }
    return grant(params, extra);
  };

  served.push(serveDisplayModes(["inline", "fullscreen"]));

  render(
    createElement(WidgetProvider, { name: "quiz", transport: host.transport }, createElement(Quiz)),
  );
  await host.initialized;
  if (options.sendResult !== false) {
    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Quiz started" }],
      structuredContent: { questions: QUESTIONS },
    });
  }
  const scenario: Scenario = {
    host,
    state,
    displayModes,
    modelContexts,
    messages,
    release: () => release(),
    settleAnswer: (outcome) => settleAnswer(outcome),
    releaseAnswer: (index) => delayed[index]?.(),
  };
  return scenario;
}

/** A choice is a button or a radio, found by its name. */
const choice = (name: string): HTMLElement =>
  screen.queryByRole("radio", { name }) ?? screen.getByRole("button", { name });

/** Lets polls run, a second at a time, until the status region shows `text`. */
async function pollUntil(text: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    if (screen.getByRole("status").textContent?.includes(text)) {
      return;
    }
    await advance(1000);
  }
  expect(screen.getByRole("status").textContent).toContain(text);
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("the quiz card (S7)", () => {
  it("the quiz card's controls have roles and names, and a poll update lands in a status region without moving focus", async () => {
    const scenario = await mount();

    // Each question and each choice is found by role and name.
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());
    for (const question of QUESTIONS) {
      expect(screen.getByText(question.prompt)).toBeDefined();
      for (const name of question.choices) {
        expect(choice(name).tagName).toMatch(/BUTTON|INPUT/);
      }
    }
    // The mode button is labelled for what it does (ADR 0041: Maximize, then Restore).
    expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined();
    // One live region carries the poll's news.
    const status = screen.getByRole("status");

    // The reader is on a choice when a poll answer arrives.
    const focused = choice("Madrid");
    focused.focus();
    expect(document.activeElement).toBe(focused);
    // A poll answers with the server's state: the region shows it, and a later poll changes it again.
    scenario.state = Object.assign(scenario.state, {
      score: 1,
      answered: 1,
      answers: { q1: "Berlin" },
      version: 1,
    });
    await pollUntil("Score 1 of 2");
    scenario.state = Object.assign(scenario.state, {
      score: 2,
      answered: 2,
      answers: { q1: "Berlin", q2: "Eight" },
      version: 2,
    });
    await pollUntil("Score 2 of 2");

    // The same live region, updated in place; focus never moved.
    expect(screen.getByRole("status")).toBe(status);
    expect(document.activeElement).toBe(focused);
    expect(scenario.host.calls.some((c) => c.name === "get_quiz_state")).toBe(true);
  });

  it("clicking a choice calls the answer tool with the question and the choice, and the outcome lands in the status region", async () => {
    const scenario = await mount();
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    await act(async () => {
      fireEvent.click(choice("Berlin"));
    });
    await advance(0);

    await waitFor(() =>
      // ext-apps' callServerTool always sets onprogress, so the client adds _meta.progressToken:
      // compare the name and arguments exactly, ignoring that transport field.
      expect(
        scenario.host.calls
          .filter((c) => c.name === "answer_question")
          .map((c) => ({ name: c.name, arguments: c.arguments })),
      ).toEqual([{ name: "answer_question", arguments: { questionId: "q1", choice: "Berlin" } }]),
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/correct/i));
  });

  it("the card declares the served display modes inline and fullscreen on connect, with no displayModes prop", async () => {
    const declared = async () => {
      const host = await createTestHost({
        hostContext: { displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"] },
      });
      render(createElement(Root, { transport: host.transport }));
      await host.initialized;
      return host.bridge.getAppCapabilities()?.availableDisplayModes;
    };

    const unserve = serveDisplayModes(["inline", "fullscreen"]);
    served.push(unserve);
    expect(await declared()).toEqual(["inline", "fullscreen"]);

    // With no served list the card's root declares none of its own: it passes no displayModes prop.
    cleanup();
    unserve();
    expect(await declared()).toBeUndefined();
  });

  it("requests no display mode on start, and Maximize requests fullscreen from its click, then becomes Restore", async () => {
    const scenario = await mount();
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());
    await advance(5000);
    expect(scenario.displayModes).toEqual([]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
    });
    await advance(50);

    expect(scenario.displayModes).toEqual(["fullscreen"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeDefined());
    expect(screen.queryByRole("button", { name: "Maximize" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    });
    await advance(50);
    expect(scenario.displayModes).toEqual(["fullscreen", "inline"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined());
  });

  it("opened full screen by the host, the card shows Restore, requests no display mode, and Restore requests inline", async () => {
    const scenario = await mount({ displayMode: "fullscreen" });
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());
    await advance(5000);

    expect(screen.getByRole("button", { name: "Restore" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Maximize" })).toBeNull();
    expect(scenario.displayModes).toEqual([]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    });
    await advance(50);

    expect(scenario.displayModes).toEqual(["inline"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined());
  });

  it("the Maximize button keeps focus and stays enabled while its request is pending (L76)", async () => {
    const scenario = await mount({ holdDisplayMode: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined());
    const button = screen.getByRole("button", { name: "Maximize" });
    button.focus();

    await act(async () => {
      fireEvent.click(button);
    });
    await advance(50);

    // Pending: the request is with the host and nothing answered it.
    expect(scenario.displayModes).toEqual(["fullscreen"]);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(button);

    await act(async () => {
      scenario.release();
    });
    await advance(50);
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeDefined());
    // The same control, relabelled in place: focus is still on it.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Restore" }));
  });

  it("shows no Maximize button when the host doesn't offer fullscreen", async () => {
    await mount({ modes: ["inline"] });
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    expect(screen.queryByRole("button", { name: "Maximize" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("the root renders inside WidgetProvider: Root connects to the host and renders the card, and importing the module with no #root mounts nothing", async () => {
    // Importing the module (above) with no #root element in the document mounted nothing.
    expect(document.getElementById("root")).toBeNull();
    expect(document.body.textContent).toBe("");

    const host = await createTestHost({
      hostContext: { displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"] },
    });
    // Root takes the test host's transport as an optional `transport` prop and passes it to WidgetProvider.
    // The server serves the list (app.widget's displayModes); Root passes no displayModes prop of its own (S8).
    served.push(serveDisplayModes(["inline", "fullscreen"]));
    render(createElement(Root, { transport: host.transport }));
    await host.initialized;
    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Quiz started" }],
      structuredContent: { questions: QUESTIONS },
    });

    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());
    // The root declares the display modes the card uses.
    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
  });

  it("says it is loading until the tool result arrives", async () => {
    await mount({ sendResult: false });

    expect(screen.getByRole("status").textContent).toContain("Loading questions…");
  });

  it("shows the server's state: pressed choices come from the newest version, and a summary older than the one shown is ignored", async () => {
    const scenario = await mount();
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    // The user answers here: the answer's state (version 1) is what the card shows.
    await act(async () => {
      fireEvent.click(choice("Berlin"));
    });
    await advance(0);
    await waitFor(() => expect(choice("Berlin").getAttribute("aria-pressed")).toBe("true"));
    await pollUntil("Score 1 of 2");

    // A poll that left the server before the answer arrives late, with an older version: ignored.
    scenario.state.version = 0;
    scenario.state.score = 0;
    scenario.state.answered = 0;
    scenario.state.answers = {};
    await advance(20_000);
    expect(screen.getByRole("status").textContent).toContain("Score 1 of 2");
    expect(choice("Berlin").getAttribute("aria-pressed")).toBe("true");

    // A newer state, from another card or the model, replaces what is pressed.
    scenario.state.version = 5;
    scenario.state.score = 1;
    scenario.state.answered = 2;
    scenario.state.answers = { q1: "Berlin", q2: "Six" };
    // The status already reads "Score 1 of 2", so step fake time until the next poll presses "Six".
    for (let i = 0; i < 30 && choice("Six").getAttribute("aria-pressed") !== "true"; i++) {
      await advance(1000);
    }
    expect(choice("Six").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toContain("Score 1 of 2");
    expect(choice("Eight").getAttribute("aria-pressed")).toBe("false");
  });

  it("presses a clicked choice at once and reverts it when the call fails", async () => {
    const scenario = await mount({ holdAnswer: true });
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    await act(async () => {
      fireEvent.click(choice("Madrid"));
    });
    await advance(50);

    // Pending: the choice shows pressed before the server answers.
    expect(choice("Madrid").getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      scenario.settleAnswer("failed");
    });
    await advance(50);

    await waitFor(() => expect(choice("Madrid").getAttribute("aria-pressed")).toBe("false"));
    expect(screen.getByRole("status").textContent).not.toMatch(/\bcorrect\b/i);
  });

  it("keeps a saved pending click pressed once the call settles", async () => {
    const scenario = await mount({ holdAnswer: true });
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    await act(async () => {
      fireEvent.click(choice("Berlin"));
    });
    await advance(50);
    await act(async () => {
      scenario.settleAnswer("saved");
    });
    await advance(50);

    await waitFor(() => expect(choice("Berlin").getAttribute("aria-pressed")).toBe("true"));
  });

  it("tells the model what the card shows: the state with a text block too", async () => {
    const scenario = await mount();
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    await act(async () => {
      fireEvent.click(choice("Berlin"));
    });
    await advance(50);

    await waitFor(() => expect(scenario.modelContexts).toHaveLength(1));
    const context = scenario.modelContexts[0];
    const text = context?.content?.find((block) => block.type === "text");
    // Claude reads text blocks first, so the text names each answer, not only the counts.
    expect(text?.text).toContain("q1: Berlin");
    expect(text?.text).toContain("score 1");
    expect(context?.structuredContent).toMatchObject({
      score: 1,
      answered: 1,
      answers: { q1: "Berlin" },
      version: 1,
    });
  });

  it("tells the model the newest state when two answers' responses arrive out of order", async () => {
    const scenario = await mount({ delayAnswers: true });
    await waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    // The server saves Berlin (version 1), then Eight (version 2); the responses come back in reverse.
    await act(async () => {
      fireEvent.click(choice("Berlin"));
    });
    await act(async () => {
      fireEvent.click(choice("Eight"));
    });
    await advance(50);
    await act(async () => {
      scenario.releaseAnswer(1);
    });
    await advance(50);
    await act(async () => {
      scenario.releaseAnswer(0);
    });
    await advance(50);

    await waitFor(() => expect(choice("Eight").getAttribute("aria-pressed")).toBe("true"));
    expect(choice("Berlin").getAttribute("aria-pressed")).toBe("true");
    const last = scenario.modelContexts.at(-1);
    expect(last?.structuredContent).toMatchObject({
      answered: 2,
      answers: { q1: "Berlin", q2: "Eight" },
      version: 2,
    });
    expect(last?.content?.find((block) => block.type === "text")?.text).toContain("q2: Eight");
  });

  it("out of inline, the card's root keeps a bottom clearance for a floating composer, and inline it keeps none", async () => {
    const scenario = await mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined());
    const root = () => document.querySelector("main") as HTMLElement;
    const paddingBottom = () => getComputedStyle(root()).paddingBottom;
    const move = async (displayMode: McpUiDisplayMode) => {
      await act(async () => {
        scenario.host.setHostContext({
          displayMode,
          availableDisplayModes: ["inline", "fullscreen", "pip"],
        });
      });
      await advance(50);
    };
    const expectNoClearance = () => {
      expect(root().hasAttribute("data-maximized")).toBe(false);
      expect(paddingBottom()).toBe("calc(16px + 0px)");
    };

    expectNoClearance();

    for (const mode of ["fullscreen", "pip"] as const) {
      await move(mode);
      expect(root().hasAttribute("data-maximized"), mode).toBe(true);
      expect(paddingBottom(), mode).toContain("112px");
    }

    await move("inline");
    expectNoClearance();

    // The stylesheet's clearance rules, and only under data-maximized, so inline nothing changes.
    const css = [...document.querySelectorAll("style")].map((el) => el.textContent).join("\n");
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
      ([, selector = "", body = ""]) => ({
        selector: selector.trim(),
        body: body.replace(/\s+/g, ""),
      }),
    );
    const rootRules = rules.filter((rule) =>
      rule.body.includes("padding-bottom:calc(16px+max(var(--hitch-safe-bottom,0px),112px))"),
    );
    const pageRules = rules.filter((rule) => rule.body.includes("scroll-padding-bottom:112px"));
    expect(rootRules.map((rule) => rule.selector)).toEqual([
      expect.stringContaining("[data-maximized]"),
    ]);
    // happy-dom keeps a stale answer for :has(), so the page rule is checked by its selector: the page,
    // while it has a maximized root (the attribute is on <main>, so html[data-maximized] never matches).
    expect(pageRules.map((rule) => rule.selector)).toEqual([
      expect.stringMatching(/^(html|:root):has\(\[data-maximized\]\)$/),
    ]);
  });

  it("its dark fallbacks follow the host's data-theme, not the OS's color scheme", async () => {
    await mount();

    const css = [...document.querySelectorAll("style")].map((el) => el.textContent).join("\n");

    // happy-dom computes no cascade, so the rules themselves are what can be checked.
    expect(css).toContain('[data-theme="dark"]');
    expect(css).not.toContain("prefers-color-scheme");
  });

  describe("the Ask about this question button (T12, S7, S10)", () => {
    const ASK = "Ask about this question";
    const FIRST_MESSAGE = {
      role: "user",
      content: [
        {
          type: "text",
          text: 'Help me think through this quiz question without telling me the answer: "What is the capital of Germany?" Choices: Berlin / Madrid / Paris.',
        },
      ],
    };
    const acceptedText = (prompt: string) =>
      `The chat took your question about "${prompt}". You may need to allow it or send it from your message box.`;
    const NOT_ACCEPTED = "The chat didn't accept your question. You can try again in a moment.";
    const UNCONFIRMED = "Your question couldn't be confirmed. Check the chat before you ask again.";

    const askButtons = () => screen.queryAllByRole("button", { name: ASK });
    const ready = () =>
      waitFor(() => expect(screen.getByText(QUESTIONS[0]?.prompt as string)).toBeDefined());

    it("each question has an Ask about this question button when the host supports messages, and none when it doesn't", async () => {
      await mount({ ask: "accepted" });
      await ready();

      const buttons = askButtons();
      expect(buttons).toHaveLength(QUESTIONS.length);
      buttons.forEach((button, i) => {
        const question = QUESTIONS[i];
        expect(button.tagName).toBe("BUTTON");
        expect(button.getAttribute("type")).toBe("button");
        expect(button.textContent).toBe(ASK);
        // After the question's choices, never among them, and described by the question's heading.
        const section = button.closest("section");
        expect(section?.querySelector("ul")?.contains(button)).toBe(false);
        const describedBy = button.getAttribute("aria-describedby") as string;
        expect(describedBy).toBe(`q-${question?.id}`);
        expect(document.getElementById(describedBy)?.textContent).toBe(question?.prompt);
      });

      cleanup();
      await mount();
      await ready();
      expect(askButtons()).toHaveLength(0);
    });

    it("shows no Ask about this question button when the host's message capability has no text", async () => {
      await mount({ ask: "accepted", messageCapability: { image: {} } });
      await ready();

      expect(askButtons()).toHaveLength(0);
    });

    it("Ask about this question sends one user message from its click, naming the question and its choices and no answer, and nothing is sent on start or by a poll", async () => {
      const scenario = await mount({ ask: "accepted" });
      await ready();
      await advance(20_000);
      expect(scenario.messages).toEqual([]);

      await act(async () => {
        fireEvent.click(askButtons()[0] as HTMLElement);
      });
      await advance(50);

      expect(scenario.messages).toEqual([FIRST_MESSAGE]);
      expect(JSON.stringify(scenario.messages)).not.toContain("Berlin / Madrid / Paris. Berlin");

      // A later poll sends nothing more.
      await advance(20_000);
      expect(scenario.messages).toHaveLength(1);
    });

    it("an accepted message is announced in the status region without moving focus, and the button stays enabled", async () => {
      await mount({ ask: "accepted" });
      await ready();
      const status = screen.getByRole("status");
      const button = askButtons()[0] as HTMLButtonElement;
      button.focus();

      fireEvent.click(button);
      expect(screen.getByRole("status").textContent).toContain("Asking the chat…");

      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toContain(
          acceptedText(QUESTIONS[0]?.prompt as string),
        ),
      );
      expect(screen.getByRole("status")).toBe(status);
      expect(document.activeElement).toBe(button);
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
    });

    it("an Ask outcome shows beside the score, never instead of it", async () => {
      await mount({ ask: "accepted" });
      await ready();
      await act(async () => {
        fireEvent.click(choice("Berlin"));
      });
      await advance(0);
      await pollUntil("Score 1 of 2.");

      await act(async () => {
        fireEvent.click(askButtons()[0] as HTMLElement);
      });
      await advance(50);

      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toContain(
          acceptedText(QUESTIONS[0]?.prompt as string),
        ),
      );
      expect(screen.getByRole("status").textContent).toContain("Score 1 of 2.");
    });

    it("an isError result says the chat didn't accept the question, and the button stays enabled", async () => {
      await mount({ ask: "isError" });
      await ready();
      const button = askButtons()[0] as HTMLButtonElement;
      button.focus();

      await act(async () => {
        fireEvent.click(button);
      });
      await advance(50);

      await waitFor(() => expect(screen.getByRole("status").textContent).toContain(NOT_ACCEPTED));
      expect(screen.getByRole("status").textContent).not.toContain("The chat took your question");
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
      expect(document.activeElement).toBe(button);
    });

    it("a rejected request, a host error or a timeout, says the question couldn't be confirmed, never that it wasn't sent", async () => {
      const tracker = trackUnhandledRejections();
      try {
        for (const ask of ["error", "silent"] as const) {
          cleanup();
          await mount({ ask });
          await ready();
          const button = askButtons()[0] as HTMLButtonElement;

          await act(async () => {
            fireEvent.click(button);
          });
          await advance(120_001);

          await waitFor(() =>
            expect(screen.getByRole("status").textContent).toContain(UNCONFIRMED),
          );
          const text = screen.getByRole("status").textContent ?? "";
          expect(text).not.toMatch(/wasn't sent|not sent/i);
          expect(button.disabled).toBe(false);
        }
        await nextMacrotask();
        expect(tracker.reasons).toEqual([]);
      } finally {
        tracker.stop();
      }
    });

    it("the Ask waits 120 s, not the SDK's 60 s default, before saying it couldn't be confirmed", async () => {
      await mount({ ask: "silent" });
      await ready();

      await act(async () => {
        fireEvent.click(askButtons()[0] as HTMLElement);
      });
      await advance(60_001);

      const text = screen.getByRole("status").textContent ?? "";
      expect(text).toContain("Asking the chat…");
      expect(text).not.toContain("couldn't be confirmed");
      expect(text).not.toContain("The chat took your question");
      expect(text).not.toContain("didn't accept");

      await advance(120_000 - 60_001);
      await waitFor(() => expect(screen.getByRole("status").textContent).toContain(UNCONFIRMED));
    });

    it("an Ask after a failed answer is announced", async () => {
      const scenario = await mount({ ask: "accepted", holdAnswer: true });
      await ready();
      await act(async () => {
        fireEvent.click(choice("Madrid"));
      });
      await advance(50);
      await act(async () => {
        scenario.settleAnswer("failed");
      });
      await advance(50);
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toContain("That answer wasn't saved"),
      );

      fireEvent.click(askButtons()[0] as HTMLElement);
      expect(screen.getByRole("status").textContent).toContain("Asking the chat…");
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toContain(
          acceptedText(QUESTIONS[0]?.prompt as string),
        ),
      );
      expect(screen.getByRole("status").textContent).not.toContain("That answer wasn't saved");
    });

    it("an older Ask that settles late never replaces a newer Ask's status, and each click sends its own message", async () => {
      const scenario = await mount({ ask: "accepted" });
      await ready();
      const received: unknown[] = [];
      const rejectors: ((reason: Error) => void)[] = [];
      scenario.host.bridge.onmessage = async (params) => {
        received.push(params);
        if (received.length === 1) {
          return new Promise<never>((_resolve, reject) => {
            rejectors.push(reject);
          });
        }
        return {};
      };

      await act(async () => {
        fireEvent.click(askButtons()[0] as HTMLElement);
      });
      await advance(50);
      await act(async () => {
        fireEvent.click(askButtons()[1] as HTMLElement);
      });
      await advance(50);
      const second = acceptedText(QUESTIONS[1]?.prompt as string);
      await waitFor(() => expect(screen.getByRole("status").textContent).toContain(second));

      await act(async () => {
        rejectors[0]?.(new Error("the host gave up"));
      });
      await advance(50);

      expect(received).toHaveLength(2);
      expect(screen.getByRole("status").textContent).toContain(second);
      expect(screen.getByRole("status").textContent).not.toContain("couldn't be confirmed");
    });

    it("an older Ask that succeeds late never replaces a newer Ask's status, and each click sends its own message", async () => {
      const scenario = await mount({ ask: "accepted" });
      await ready();
      const received: unknown[] = [];
      const resolvers: (() => void)[] = [];
      scenario.host.bridge.onmessage = async (params) => {
        received.push(params);
        if (received.length === 1) {
          return new Promise<Record<string, never>>((resolve) => {
            resolvers.push(() => resolve({}));
          });
        }
        return {};
      };

      await act(async () => {
        fireEvent.click(askButtons()[0] as HTMLElement);
      });
      await advance(50);
      await act(async () => {
        fireEvent.click(askButtons()[1] as HTMLElement);
      });
      await advance(50);
      const second = acceptedText(QUESTIONS[1]?.prompt as string);
      await waitFor(() => expect(screen.getByRole("status").textContent).toContain(second));
      const shown = screen.getByRole("status").textContent;

      await act(async () => {
        resolvers[0]?.();
      });
      await advance(50);

      expect(received).toEqual([
        FIRST_MESSAGE,
        {
          role: "user",
          content: [
            {
              type: "text",
              text: 'Help me think through this quiz question without telling me the answer: "How many legs has a spider?" Choices: Six / Eight.',
            },
          ],
        },
      ]);
      expect(screen.getByRole("status").textContent).toBe(shown);
      expect(screen.getByRole("status").textContent).not.toContain(
        acceptedText(QUESTIONS[0]?.prompt as string),
      );
    });

    it("the button stays enabled while its request is pending", async () => {
      await mount({ ask: "silent" });
      await ready();
      const button = askButtons()[0] as HTMLButtonElement;

      await act(async () => {
        fireEvent.click(button);
      });
      await advance(50);

      expect(screen.getByRole("status").textContent).toContain("Asking the chat…");
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
    });

    it("an answer after an Ask shows the answer's own outcome, without the Ask text", async () => {
      await mount({ ask: "accepted" });
      await ready();
      await act(async () => {
        fireEvent.click(askButtons()[0] as HTMLElement);
      });
      await advance(50);
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toContain(
          acceptedText(QUESTIONS[0]?.prompt as string),
        ),
      );

      await act(async () => {
        fireEvent.click(choice("Berlin"));
      });
      await advance(50);

      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe("Correct. Score 1 of 2."),
      );
    });
  });
});
