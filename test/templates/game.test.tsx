// T8b of odd/tasks/developer-experience.md (S7): the game template's card, rendered under WidgetProvider against a
// real AppBridge (test/widget-host.ts), with @hitchapps/sdk and /react aliased to src/ (Design: "Standalone public
// repository"). The card is the named export `Game` of widgets/game.tsx (no provider: the entry's root wraps it in
// WidgetProvider); `Root` is the entry's root with a test-only `transport` prop. It shows the tool result of `play`
// sent by the host, guesses through the `make_guess` tool, and polls the app-only `get_board` and `get_leaderboard`
// tools. Its controls: a number field named "Your guess", a submit button named "Guess", a list named "Your guesses"
// (one item per guess, "10: too low") and an ordered list named "Leaderboard" (one item per entry, "(you)" on the
// caller's own, "No scores yet" when empty). One role="status" region carries the news ("Guesses: N", "10 is too low.
// Go higher.", "You won in N guesses"). The rules are T8a's card rules (L81-L86) with T8b's correction (L89): one guess
// at a time; after a win the field is readOnly and Guess aria-disabled (never `disabled`, so focus is never lost), and a
// "New game" button calls `new_game`; focus moves to it only after the user's own winning submit, never from a poll.

import type { CallToolResult } from "@modelcontextprotocol/client";
import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WidgetProvider } from "../../src/react/index";
import { Game, Root } from "../../templates/game/widgets/game";
import { createTestHost, serveDisplayModes, type TestHost } from "../widget-host";

/** The number the test host's server holds. */
const SECRET = 42;

type Result = "higher" | "lower" | "correct";
interface Board {
  guesses: number;
  history: { guess: number; result: Result }[];
  won: boolean;
  version: number;
}
interface Entry {
  rank: number;
  name: string;
  guesses: number;
  you?: boolean;
}

const EMPTY: Board = { guesses: 0, history: [], won: false, version: 1 };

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

interface Scenario {
  host: TestHost;
  /** What the next get_board poll answers (the server's board). */
  board: Board;
  /** What the next get_leaderboard poll answers. */
  entries: Entry[];
  displayModes: string[];
  modelContexts: { content?: { type: string; text?: string }[]; structuredContent?: unknown }[];
  /** Resolves the display-mode request the host is holding, when `holdDisplayMode` was set. */
  release(): void;
  /**
   * Settles the make_guess call the host is holding, when `holdGuess` was set. "stale" answers with a board
   * of version 2 (what the server held when the guess ran) without touching the scenario's board.
   */
  settleGuess(outcome: "saved" | "failed" | "stale"): void;
  /** Answers the new_game call the host is holding, when `holdNewGame` was set, with a fresh board of `version`. */
  settleNewGame(version: number): void;
}

async function mount(
  options: {
    holdDisplayMode?: boolean;
    holdGuess?: boolean;
    holdNewGame?: boolean;
    sendResult?: boolean;
    modes?: McpUiDisplayMode[];
    displayMode?: McpUiDisplayMode;
  } = {},
) {
  const scenario = {
    board: { ...EMPTY } as Board,
    entries: [] as Entry[],
  };
  const displayModes: string[] = [];
  const modelContexts: Scenario["modelContexts"] = [];
  let settleGuess: (outcome: "saved" | "failed" | "stale") => void = () => {};
  let settleNewGame: (version: number) => void = () => {};
  const host = await createTestHost({
    hostContext: {
      displayMode: options.displayMode ?? "inline",
      availableDisplayModes: options.modes ?? ["inline", "fullscreen"],
    },
    callTool: (params) => {
      if (params.name === "get_board") {
        return textResult(`Guesses: ${scenario.board.guesses}`, { ...scenario.board });
      }
      if (params.name === "get_leaderboard") {
        return textResult(`${scenario.entries.length} scores`, { entries: scenario.entries });
      }
      if (params.name === "make_guess") {
        const { guess } = params.arguments as { guess: number };
        const run = (outcome: "saved" | "failed" | "stale"): CallToolResult => {
          if (outcome === "failed") {
            return { isError: true, content: [{ type: "text", text: "Could not save" }] };
          }
          const result: Result = guess === SECRET ? "correct" : guess < SECRET ? "higher" : "lower";
          const text =
            result === "correct"
              ? `${guess} is correct, won in 1 guess. Call new_game for a new game.`
              : `${guess} is too ${result === "higher" ? "low" : "high"}: the secret number is ${result}.`;
          if (outcome === "stale") {
            return textResult(text, {
              result,
              guesses: 1,
              history: [{ guess, result }],
              won: result === "correct",
              version: 2,
            });
          }
          const history = [...scenario.board.history, { guess, result }];
          scenario.board = {
            guesses: history.length,
            history,
            won: result === "correct",
            version: scenario.board.version + 1,
          };
          if (result === "correct") {
            scenario.entries = [
              { rank: 1, name: "Player a1b2c3", guesses: history.length, you: true },
            ];
          }
          return textResult(text, { result, ...scenario.board });
        };
        if (options.holdGuess) {
          return new Promise<CallToolResult>((resolve) => {
            settleGuess = (outcome) => resolve(run(outcome));
          });
        }
        return run("saved");
      }
      if (params.name === "new_game" && options.holdNewGame) {
        return new Promise((resolve) => {
          settleNewGame = (version) =>
            resolve(
              textResult("New game: guess a number from 1 to 100.", {
                guesses: 0,
                history: [],
                won: false,
                version,
              }),
            );
        });
      }
      if (params.name === "new_game") {
        scenario.board = {
          guesses: 0,
          history: [],
          won: false,
          version: scenario.board.version + 1,
        };
        return textResult("New game: guess a number from 1 to 100.", { ...scenario.board });
      }
      return { isError: true, content: [{ type: "text", text: `${params.name}?` }] };
    },
  });
  host.bridge.onupdatemodelcontext = async (params) => {
    modelContexts.push(params as Scenario["modelContexts"][number]);
    return {};
  };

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
    createElement(WidgetProvider, { name: "game", transport: host.transport }, createElement(Game)),
  );
  await host.initialized;
  if (options.sendResult !== false) {
    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Game opened" }],
      structuredContent: { ...EMPTY },
    });
  }
  const handle = {
    host,
    displayModes,
    modelContexts,
    release: () => release(),
    settleGuess: (outcome: "saved" | "failed" | "stale") => settleGuess(outcome),
    settleNewGame: (version: number) => settleNewGame(version),
    // The scenario's server state is read and replaced through these, so a test sets what the next poll answers.
    get board() {
      return scenario.board;
    },
    set board(value: Board) {
      scenario.board = value;
    },
    get entries() {
      return scenario.entries;
    },
    set entries(value: Entry[]) {
      scenario.entries = value;
    },
  };
  return handle as Scenario;
}

const field = (): HTMLInputElement =>
  screen.getByRole("spinbutton", { name: "Your guess" }) as HTMLInputElement;
const submit = (): HTMLElement => screen.getByRole("button", { name: "Guess" });

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Types a guess and submits it, as a user does. */
async function makeGuess(value: number): Promise<void> {
  await act(async () => {
    fireEvent.change(field(), { target: { value: String(value) } });
  });
  await act(async () => {
    fireEvent.click(submit());
  });
}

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

const newGameButton = () => screen.queryByRole("button", { name: "New game" });
const callsTo = (scenario: Scenario, name: string) =>
  scenario.host.calls.filter((c) => c.name === name);
const ready = () => waitFor(() => expect(field()).toBeDefined());
const guessItems = (): string[] =>
  within(screen.getByRole("list", { name: "Your guesses" }))
    .queryAllByRole("listitem")
    .map((item) => item.textContent ?? "");

describe("the game card (S7)", () => {
  it("the game card's controls have roles and names, and a poll update lands in a status region without moving focus", async () => {
    const scenario = await mount();
    await ready();

    // The number field is labelled, takes 1 to 100, and the submit button has a name.
    expect(field().type).toBe("number");
    expect(field().min).toBe("1");
    expect(field().max).toBe("100");
    expect(submit().tagName).toBe("BUTTON");
    expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined();
    expect(screen.getByRole("list", { name: "Your guesses" })).toBeDefined();
    expect(screen.getByRole("list", { name: "Leaderboard" }).tagName).toBe("OL");
    // Nobody has won yet: the leaderboard says so, and there is no New game button.
    expect(screen.getByText("No scores yet")).toBeDefined();
    expect(newGameButton()).toBeNull();
    // One live region carries the news.
    expect(screen.getAllByRole("status")).toHaveLength(1);
    const status = screen.getByRole("status");

    // The reader is typing in the field when polls answer.
    field().focus();
    expect(document.activeElement).toBe(field());
    scenario.board = {
      guesses: 1,
      history: [{ guess: 10, result: "higher" }],
      won: false,
      version: 2,
    };
    scenario.entries = [
      { rank: 1, name: "Player 3f2a9c", guesses: 4 },
      { rank: 2, name: "Player 77d0e1", guesses: 6, you: true },
    ];
    await pollUntil("Guesses: 1");
    scenario.board = {
      guesses: 2,
      history: [
        { guess: 10, result: "higher" },
        { guess: 90, result: "lower" },
      ],
      won: false,
      version: 3,
    };
    await pollUntil("Guesses: 2");

    // The same live region, updated in place; focus never moved; the leaderboard poll landed in its list.
    expect(screen.getByRole("status")).toBe(status);
    expect(document.activeElement).toBe(field());
    expect(scenario.host.calls.some((c) => c.name === "get_board")).toBe(true);
    expect(scenario.host.calls.some((c) => c.name === "get_leaderboard")).toBe(true);
    const entries = within(screen.getByRole("list", { name: "Leaderboard" })).getAllByRole(
      "listitem",
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]?.textContent).toContain("Player 3f2a9c");
    expect(entries[0]?.textContent).toContain("4");
    expect(entries[0]?.textContent).not.toContain("(you)");
    // The caller's own entry is marked.
    expect(entries[1]?.textContent).toContain("Player 77d0e1");
    expect(entries[1]?.textContent).toContain("(you)");
    expect(screen.queryByText("No scores yet")).toBeNull();
    const items = guessItems();
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("10: too low");
    expect(items[1]).toContain("90: too high");
  });

  it("submitting a guess calls make_guess with the number, and its result lands in the status region and the list", async () => {
    const scenario = await mount();
    await ready();

    await makeGuess(10);
    await advance(0);

    await waitFor(() =>
      // ext-apps' callServerTool always sets onprogress, so the client adds _meta.progressToken:
      // compare the name and arguments exactly, ignoring that transport field.
      expect(
        scenario.host.calls
          .filter((c) => c.name === "make_guess")
          .map((c) => ({ name: c.name, arguments: c.arguments })),
      ).toEqual([{ name: "make_guess", arguments: { guess: 10 } }]),
    );
    // The status says which way to go, in words that cannot be misread (L89).
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("10 is too low. Go higher."),
    );
    expect(screen.getByRole("status").textContent).toContain("Guesses: 1");
    expect(guessItems()).toEqual(["10: too low"]);
    // A saved guess clears the field.
    expect(field().value).toBe("");
  });

  it("a guess above the secret says it is too high and to go lower", async () => {
    await mount();
    await ready();

    await makeGuess(60);
    await advance(50);

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("60 is too high. Go lower."),
    );
    expect(guessItems()).toEqual(["60: too high"]);
  });

  it("a winning guess says so, makes the field readOnly and Guess aria-disabled (never disabled), and moves focus to New game", async () => {
    const scenario = await mount();
    await ready();
    field().focus();

    await makeGuess(SECRET);
    await advance(50);

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/you won in 1 guess/i),
    );
    // Nothing that may hold focus is disabled; the form is closed in other ways.
    expect(field().disabled).toBe(false);
    expect(field().readOnly).toBe(true);
    const guessButton = submit() as HTMLButtonElement;
    expect(guessButton.disabled).toBe(false);
    expect(guessButton.getAttribute("aria-disabled")).toBe("true");
    // After the user's own win, focus moves to the button that starts again.
    const again = await screen.findByRole("button", { name: "New game" });
    expect(document.activeElement).toBe(again);
    // The guard: Guess does nothing after a win.
    await act(async () => {
      fireEvent.change(field(), { target: { value: "20" } });
      fireEvent.click(guessButton);
      fireEvent.submit(guessButton.closest("form") as HTMLFormElement);
    });
    await advance(50);
    expect(callsTo(scenario, "make_guess")).toHaveLength(1);
  });

  it("a poll that delivers a win leaves focus where it was and the field not disabled", async () => {
    const scenario = await mount();
    await ready();
    field().focus();
    expect(document.activeElement).toBe(field());

    scenario.board = {
      guesses: 1,
      history: [{ guess: SECRET, result: "correct" }],
      won: true,
      version: 2,
    };
    await pollUntil("You won in 1 guess");

    expect(document.activeElement).toBe(field());
    expect(field().disabled).toBe(false);
    expect(field().readOnly).toBe(true);
    expect((submit() as HTMLButtonElement).disabled).toBe(false);
    expect(submit().getAttribute("aria-disabled")).toBe("true");
    // The way to start again is offered, but focus did not go to it.
    expect(newGameButton()).not.toBeNull();
    expect(document.activeElement).not.toBe(newGameButton());
  });

  it("New game calls new_game, shows the fresh board and leaves the field ready to type", async () => {
    const scenario = await mount();
    await ready();
    await makeGuess(SECRET);
    await advance(50);
    const again = await screen.findByRole("button", { name: "New game" });

    await act(async () => {
      fireEvent.click(again);
    });
    await advance(50);

    await waitFor(() =>
      expect(
        callsTo(scenario, "new_game").map((c) => ({ name: c.name, arguments: c.arguments })),
      ).toEqual([{ name: "new_game", arguments: {} }]),
    );
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Guesses: 0"));
    expect(guessItems()).toEqual([]);
    expect(newGameButton()).toBeNull();
    expect(field().readOnly).toBe(false);
    expect(submit().getAttribute("aria-disabled")).not.toBe("true");
    // The win stays on the leaderboard, marked as the caller's own.
    expect(screen.getByRole("list", { name: "Leaderboard" }).textContent).toContain("(you)");
  });

  it("New game tells the model the fresh board", async () => {
    const scenario = await mount();
    await ready();
    await makeGuess(SECRET);
    await advance(50);
    const again = await screen.findByRole("button", { name: "New game" });

    await act(async () => {
      fireEvent.click(again);
    });
    await advance(50);

    await waitFor(() =>
      expect(scenario.modelContexts.at(-1)?.structuredContent).toMatchObject({
        guesses: 0,
        won: false,
      }),
    );
    expect(
      scenario.modelContexts.at(-1)?.content?.find((block) => block.type === "text")?.text,
    ).toMatch(/0 guesses/);
  });

  it("a New game response older than the board a poll already delivered tells the model nothing", async () => {
    const scenario = await mount({ holdNewGame: true });
    await ready();
    await makeGuess(SECRET);
    await advance(50);
    const again = await screen.findByRole("button", { name: "New game" });
    await act(async () => {
      fireEvent.click(again);
    });
    // While new_game is out, the model restarted and guessed: a poll delivers version 4 with one guess.
    scenario.board = {
      guesses: 1,
      history: [{ guess: 10, result: "higher" }],
      won: false,
      version: 4,
    };
    await pollUntil("Guesses: 1");
    const told = scenario.modelContexts.length;

    await act(async () => {
      scenario.settleNewGame(3);
    });
    await advance(50);

    expect(screen.getByRole("status").textContent).toContain("Guesses: 1");
    expect(scenario.modelContexts.slice(told)).toEqual([]);
  });

  it("a poll that starts a new game while New game has focus moves focus to the field, not the page", async () => {
    const scenario = await mount();
    await ready();
    await makeGuess(SECRET);
    await advance(50);
    const again = await screen.findByRole("button", { name: "New game" });
    expect(document.activeElement).toBe(again);

    // The model starts a new game elsewhere: the next poll removes the focused button.
    scenario.board = { guesses: 0, history: [], won: false, version: 99 };
    await pollUntil("Guesses: 0");

    expect(newGameButton()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("the leaderboard refreshes right after a winning guess, without waiting for a poll", async () => {
    const scenario = await mount();
    await ready();
    await advance(1000);
    const before = callsTo(scenario, "get_leaderboard").length;
    expect(screen.getByText("No scores yet")).toBeDefined();

    await makeGuess(SECRET);
    await advance(50);

    await waitFor(() =>
      expect(callsTo(scenario, "get_leaderboard").length).toBeGreaterThan(before),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Leaderboard" })).getAllByRole("listitem"),
      ).toHaveLength(1),
    );
    expect(screen.getByRole("list", { name: "Leaderboard" }).textContent).toContain(
      "Player a1b2c3",
    );
    expect(screen.queryByText("No scores yet")).toBeNull();
  });

  it("sends one guess at a time: a second submit while one is pending sends nothing", async () => {
    const scenario = await mount({ holdGuess: true });
    await ready();

    await makeGuess(10);
    await advance(50);
    // Pending: the button says so without being disabled, and a second submit, by click or by Enter, is a no-op.
    expect(submit().getAttribute("aria-disabled")).toBe("true");
    expect((submit() as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.change(field(), { target: { value: "60" } });
      fireEvent.click(submit());
      fireEvent.submit(submit().closest("form") as HTMLFormElement);
    });
    await advance(50);
    expect(callsTo(scenario, "make_guess")).toHaveLength(1);
    expect(guessItems()).toHaveLength(1);

    await act(async () => {
      scenario.settleGuess("saved");
    });
    await advance(50);

    // Settled: the button is live again and the next guess goes out.
    await waitFor(() => expect(submit().getAttribute("aria-disabled")).not.toBe("true"));
    await makeGuess(60);
    await advance(50);
    expect(callsTo(scenario, "make_guess").map((c) => c.arguments)).toEqual([
      { guess: 10 },
      { guess: 60 },
    ]);
  });

  it("a response older than the board a poll already delivered changes nothing", async () => {
    const scenario = await mount({ holdGuess: true });
    await ready();

    await makeGuess(10);
    await advance(50);
    // While the guess is out, the model guessed twice: a poll delivers version 3 with both guesses.
    scenario.board = {
      guesses: 2,
      history: [
        { guess: 10, result: "higher" },
        { guess: 60, result: "lower" },
      ],
      won: false,
      version: 3,
    };
    await pollUntil("Guesses: 2");
    // While the guess is still pending, the poll's board already holds it: it is listed once.
    expect(guessItems()).toEqual(["10: too low", "60: too high"]);
    await act(async () => {
      scenario.settleGuess("stale");
    });
    await advance(50);

    // The pending guess the poll already holds is not listed twice, and the older response does not roll the board back.
    expect(guessItems()).toEqual(["10: too low", "60: too high"]);
    expect(screen.getByRole("status").textContent).toContain("Guesses: 2");
    // Nor is the model told the older state.
    expect(
      scenario.modelContexts.map((c) => (c.structuredContent as { version: number }).version),
    ).not.toContain(2);
  });

  it("an out-of-range guess is flagged on the field and sends nothing", async () => {
    const scenario = await mount();
    await ready();

    await makeGuess(150);
    await advance(50);

    expect(callsTo(scenario, "make_guess")).toEqual([]);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    const described = field().getAttribute("aria-describedby");
    expect(described).toBeTruthy();
    expect(document.getElementById(described as string)?.textContent).toContain(
      "whole number from 1 to 100",
    );
    // The value stays so it can be fixed, and a valid one clears the flag.
    expect(field().value).toBe("150");
    await makeGuess(10);
    await advance(50);
    await waitFor(() => expect(field().getAttribute("aria-invalid")).not.toBe("true"));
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
    await ready();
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
    await ready();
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

  it("the host moves the card to fullscreen after start: Maximize becomes Restore with no request", async () => {
    const scenario = await mount();
    await ready();
    expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined();

    await act(async () => {
      scenario.host.setHostContext({
        displayMode: "fullscreen",
        availableDisplayModes: ["inline", "fullscreen"],
      });
    });
    await advance(50);

    await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeDefined());
    expect(screen.queryByRole("button", { name: "Maximize" })).toBeNull();
    expect(scenario.displayModes).toEqual([]);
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

    expect(scenario.displayModes).toEqual(["fullscreen"]);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(button);

    await act(async () => {
      scenario.release();
    });
    await advance(50);
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeDefined());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Restore" }));
  });

  it("shows no Maximize button when the host doesn't offer fullscreen", async () => {
    await mount({ modes: ["inline"] });
    await ready();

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
      content: [{ type: "text", text: "Game opened" }],
      structuredContent: { ...EMPTY },
    });

    await ready();
    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
  });

  it("says it is loading until the tool result arrives", async () => {
    await mount({ sendResult: false });

    expect(screen.getByRole("status").textContent).toContain("Loading the game…");
  });

  it("shows the server's board: it comes from the newest version, and a board older than the one shown is ignored", async () => {
    const scenario = await mount();
    await ready();

    await makeGuess(10);
    await advance(0);
    await waitFor(() => expect(guessItems()).toHaveLength(1));
    await pollUntil("Guesses: 1");

    // A poll that left the server before the guess arrives late, with an older version: ignored.
    scenario.board = { ...EMPTY };
    await advance(20_000);
    expect(screen.getByRole("status").textContent).toContain("Guesses: 1");
    expect(guessItems()).toHaveLength(1);

    // A newer board, from another card or the model, replaces what is shown.
    scenario.board = {
      guesses: 3,
      history: [
        { guess: 10, result: "higher" },
        { guess: 60, result: "lower" },
        { guess: 30, result: "higher" },
      ],
      won: false,
      version: 9,
    };
    await pollUntil("Guesses: 3");
    expect(guessItems()).toHaveLength(3);
  });

  it("shows a submitted guess at once as pending and reverts it when the call fails", async () => {
    const scenario = await mount({ holdGuess: true });
    await ready();

    await makeGuess(10);
    await advance(50);

    // Pending: the guess is in the list before the server answers.
    expect(guessItems()).toHaveLength(1);
    expect(guessItems()[0]).toContain("10");

    await act(async () => {
      scenario.settleGuess("failed");
    });
    await advance(50);

    await waitFor(() => expect(guessItems()).toHaveLength(0));
    expect(screen.getByRole("status").textContent).not.toMatch(/too low|too high|correct|Go /i);
    // The failed guess is not lost: the field still holds it, and the notice says to try again.
    expect(field().value).toBe("10");
    expect(screen.getByRole("status").textContent).toMatch(/try .*again/i);

    // The notice goes when the board changes (a poll brings news).
    scenario.board = {
      guesses: 1,
      history: [{ guess: 60, result: "lower" }],
      won: false,
      version: 5,
    };
    await pollUntil("Guesses: 1");
    expect(screen.getByRole("status").textContent).not.toMatch(/try .*again/i);
  });

  it("keeps a saved pending guess in the list once the call settles", async () => {
    const scenario = await mount({ holdGuess: true });
    await ready();

    await makeGuess(10);
    await advance(50);
    await act(async () => {
      scenario.settleGuess("saved");
    });
    await advance(50);

    await waitFor(() => expect(guessItems()[0]).toBe("10: too low"));
    expect(guessItems()).toHaveLength(1);
  });

  it("tells the model what the card shows: the board with a text block too, and never the secret", async () => {
    const scenario = await mount();
    await ready();

    await makeGuess(10);
    await advance(50);

    await waitFor(() => expect(scenario.modelContexts).toHaveLength(1));
    const context = scenario.modelContexts[0];
    const text = context?.content?.find((block) => block.type === "text");
    // Claude reads text blocks first, so the text names each guess with its result.
    expect(text?.text).toContain("10 (too low)");
    expect(context?.structuredContent).toMatchObject({
      guesses: 1,
      history: [{ guess: 10, result: "higher" }],
      won: false,
      version: 2,
    });
    expect(JSON.stringify(context)).not.toContain(String(SECRET));
  });

  it("out of inline, the card's root keeps a bottom clearance for a floating composer, and inline it keeps none", async () => {
    const scenario = await mount();
    await ready();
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

    expect(css).toContain('[data-theme="dark"]');
    expect(css).not.toContain("prefers-color-scheme");
  });
});
