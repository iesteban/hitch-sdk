import {
  useCallTool,
  useDisplayMode,
  useModelContext,
  useToolResult,
  WidgetProvider,
} from "@hitchapps/sdk/react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
// Widgets only ever `import type` from the server: a value import would pull server code into the bundle.
import type { getBoard, getLeaderboard, makeGuess, newGame, play } from "../src/index";

// Every poll is a real tool call. The board changes only when this user guesses, and the leaderboard when
// anyone wins, so poll rarely.
const POLL_MS = 15_000;

// A type, not an interface: model context takes a JSON object, which an interface is not.
type Board = {
  guesses: number;
  history: { guess: number; result: "higher" | "lower" | "correct" }[];
  won: boolean;
  version: number;
};

// Host colors with fallbacks that pass 4.5:1 for text and 3:1 for controls in both themes. Text and
// background come from the same source. `--hitch-safe-*` keep the card out from under the host's header.
const CSS = `
html, body { background: transparent; margin: 0; }
.game {
  --g-fg: var(--color-text-primary, #1a1a1a);
  --g-bg: var(--color-background-primary, #ffffff);
  --g-line: var(--color-border-primary, #6b6b6b);
  --g-ring: var(--color-ring-primary, #1a56db);
  box-sizing: border-box;
  color: var(--g-fg);
  background: var(--g-bg);
  font-family: var(--font-sans, system-ui, sans-serif);
  padding: calc(16px + var(--hitch-safe-top, 0px)) calc(16px + var(--hitch-safe-right, 0px))
    calc(16px + var(--hitch-safe-bottom, 0px)) calc(16px + var(--hitch-safe-left, 0px));
}
/* Out of inline (in any host), keep the bottom clear: full screen in ChatGPT, its floating composer
   covers the bottom of the view (hostContext["openai/occludingRects"]). 112px is the composer's
   ~96px plus a 16px gap. The last control can scroll above it, and a focused one is scrolled clear
   of it. Keep this if you move controls to the bottom. */
.game[data-maximized] { padding-bottom: calc(16px + max(var(--hitch-safe-bottom, 0px), 112px)); }
html:has([data-maximized]) { scroll-padding-bottom: 112px; }
[data-theme="dark"] .game {
  --g-fg: var(--color-text-primary, #f2f2f2);
  --g-bg: var(--color-background-primary, #1c1c1c);
  --g-line: var(--color-border-primary, #a0a0a0);
  --g-ring: var(--color-ring-primary, #8ab4ff);
}
.game header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.game h1 { font-size: 1.25rem; margin: 0; }
.game h2 { font-size: 1rem; margin: 16px 0 8px; }
.game ul, .game ol { margin: 0; padding-left: 28px; }
.game form { display: flex; align-items: end; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.game label { display: flex; flex-direction: column; gap: 4px; }
.game input, .game button {
  font: inherit; color: var(--g-fg); background: var(--g-bg);
  border: 2px solid var(--g-line); border-radius: 8px; min-height: 44px; min-width: 44px; padding: 8px 14px;
}
.game button { cursor: pointer; }
.game button[aria-disabled="true"] { border-style: dashed; cursor: default; }
.game input:focus-visible, .game button:focus-visible { outline: 3px solid var(--g-ring); outline-offset: 2px; }
.game [role="status"] { margin-top: 16px; min-height: 1.5em; }
`;

/** A board older than the one shown (a slow poll that left before a guess) is ignored. */
function newest(current: Board | null, incoming: Board): Board {
  return current && incoming.version < current.version ? current : incoming;
}

const plural = (count: number) => `${count} ${count === 1 ? "guess" : "guesses"}`;

/** "too low" means the secret is higher: the words say which way to go, so they can't be misread. */
const wording = (result: "higher" | "lower" | "correct") =>
  result === "correct" ? "correct" : result === "higher" ? "too low" : "too high";

const RANGE_HINT = "Enter a whole number from 1 to 100.";

/** The card. It has no provider of its own: `Root` wraps it in one. */
function Game() {
  const opened = useToolResult<typeof play>();
  const liveBoard = useCallTool<typeof getBoard>("get_board", { refetchInterval: POLL_MS });
  const liveScores = useCallTool<typeof getLeaderboard>("get_leaderboard", {
    refetchInterval: POLL_MS,
  });
  const guessing = useCallTool<typeof makeGuess>("make_guess");
  const restarting = useCallTool<typeof newGame>("new_game");
  const display = useDisplayMode();
  const modelContext = useModelContext();

  // The server's newest board: the list, the status and the form's state come from it.
  const [shown, setShown] = useState<Board | null>(null);
  // The guess the server hasn't answered yet, listed at once, with how many guesses the board held when it left.
  const [pending, setPending] = useState<{ guess: number; after: number } | null>(null);
  const [typed, setTyped] = useState("");
  const [notice, setNotice] = useState("");
  const [invalid, setInvalid] = useState(false);
  const busy = useRef(false); // one guess at a time
  const seen = useRef(-1); // the newest board version shown
  // The newest version the model was told about.
  const told = useRef(-1);
  // Set by the user's own winning guess: only then does focus move to New game, never from a poll.
  const focusNewGame = useRef(false);
  // Whether "New game" holds focus: a poll that removes it must hand focus to the field.
  const newGameFocused = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const newGameRef = useRef<HTMLButtonElement>(null);

  /** Shows a board from any source; one older than what is shown changes nothing. */
  function show(board: Board) {
    seen.current = Math.max(seen.current, board.version);
    setShown((current) => newest(current, board));
  }

  useEffect(() => {
    if (opened) {
      const first = opened;
      seen.current = Math.max(seen.current, first.version);
      setShown((current) => newest(current, first));
    }
  }, [opened]);
  useEffect(() => {
    if (liveBoard.data) {
      const polled = liveBoard.data;
      seen.current = Math.max(seen.current, polled.version);
      setShown((current) => newest(current, polled));
    }
  }, [liveBoard.data]);
  // A notice is about the board it was shown beside: a new board takes it away.
  const version = shown?.version;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the trigger, not a value read here
  useEffect(() => {
    setNotice("");
  }, [version]);
  const won = shown?.won === true;
  useEffect(() => {
    if (won && focusNewGame.current) {
      focusNewGame.current = false;
      newGameRef.current?.focus();
    }
    if (!won && newGameFocused.current) {
      newGameFocused.current = false;
      fieldRef.current?.focus(); // the button that had focus is gone
    }
  }, [won]);

  async function submit() {
    if (busy.current || !opened || won) {
      return;
    }
    const guess = Number(typed);
    if (typed.trim() === "" || !Number.isInteger(guess) || guess < 1 || guess > 100) {
      setInvalid(true);
      setNotice(RANGE_HINT);
      return;
    }
    busy.current = true;
    setInvalid(false);
    setNotice("");
    setPending({ guess, after: shown?.guesses ?? 0 });
    const result = await guessing.call({ guess });
    busy.current = false;
    setPending(null);
    if (!result.data) {
      setNotice("That guess wasn't saved. Try it again.");
      return;
    }
    const { result: verdict, ...latest } = result.data;
    setTyped("");
    show(latest);
    if (verdict === "correct") {
      focusNewGame.current = true;
      void liveScores.call({}); // the win is on the leaderboard now: don't wait for the poll
    }
    if (latest.version < seen.current || latest.version <= told.current) {
      return; // an older response than what the card or the model already has
    }
    tell(latest);
  }

  /** Tells the model what the card shows, never the secret. Not a reply; each call replaces the last. */
  function tell(latest: Board) {
    told.current = latest.version;
    modelContext
      .call({
        content: [
          {
            type: "text",
            text: `The game card shows ${plural(latest.guesses)}${latest.won ? ", won" : ""}. Guesses: ${
              latest.history.map((item) => `${item.guess} (${wording(item.result)})`).join(", ") ||
              "none"
            }.`,
          },
        ],
        structuredContent: latest,
      })
      .catch(() => {});
  }

  async function startAgain() {
    const result = await restarting.call({});
    if (!result.data) {
      setNotice("A new game wasn't started. Try it again.");
      return;
    }
    show(result.data);
    setTyped("");
    setInvalid(false);
    fieldRef.current?.focus(); // the button that had focus is gone
    if (result.data.version < seen.current || result.data.version <= told.current) {
      return; // a poll already showed a newer board, or the model already has this one
    }
    tell(result.data);
  }

  const maximized = display.mode !== "inline";
  const history = shown?.history ?? [];
  // The pending guess is listed until the server's board holds it (a poll may deliver it first).
  const listPending = pending !== null && history.length <= pending.after;
  const last = history.at(-1);
  let status = "";
  if (!opened) {
    status = "Loading the game…";
  } else if (notice) {
    status = notice;
  } else if (shown?.won) {
    status = `You won in ${plural(shown.guesses)}.`;
  } else if (shown) {
    const way = last?.result === "higher" ? "higher" : "lower";
    status = `Guesses: ${shown.guesses}${last ? `. ${last.guess} is ${wording(last.result)}. Go ${way}.` : ""}`;
  }
  const locked = !opened || won;

  return (
    <main className="game" data-maximized={maximized || undefined}>
      <style>{CSS}</style>
      <header>
        <h1>Guess the number</h1>
        {display.available.includes("fullscreen") ? (
          <button
            type="button"
            onClick={() => {
              // Only from a click: a host refuses a mode requested on start or from a timer.
              display.request(maximized ? "inline" : "fullscreen").catch(() => {});
            }}
          >
            {maximized ? "Restore" : "Maximize"}
          </button>
        ) : null}
      </header>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label>
          Your guess
          <input
            ref={fieldRef}
            type="number"
            min={1}
            max={100}
            value={typed}
            readOnly={locked}
            aria-invalid={invalid ? "true" : undefined}
            aria-describedby={invalid ? "guess-hint" : undefined}
            onChange={(event) => {
              setTyped(event.target.value);
              setInvalid(false);
            }}
          />
        </label>
        {/* Not `disabled`: a disabled button drops focus. The guard in submit() does the refusing. */}
        <button type="submit" aria-disabled={locked || pending !== null ? "true" : undefined}>
          Guess
        </button>
        {won ? (
          <button
            type="button"
            ref={newGameRef}
            onClick={() => void startAgain()}
            onFocus={() => {
              newGameFocused.current = true;
            }}
            onBlur={() => {
              newGameFocused.current = false;
            }}
          >
            New game
          </button>
        ) : null}
      </form>
      {invalid ? <p id="guess-hint">{RANGE_HINT}</p> : null}
      {/* One live region: a poll or a guess changes its text in place and never moves focus. */}
      <p role="status">{status}</p>
      <h2 id="guesses-heading">Your guesses</h2>
      <ul aria-labelledby="guesses-heading">
        {history.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a guess may repeat, and the list is append-only
          <li key={index}>
            {item.guess}: {wording(item.result)}
          </li>
        ))}
        {listPending ? <li>{pending.guess}: …</li> : null}
      </ul>
      <h2 id="leaderboard-heading">Leaderboard</h2>
      <ol aria-labelledby="leaderboard-heading">
        {liveScores.data?.entries.length ? (
          liveScores.data.entries.map((entry) => (
            <li key={entry.rank}>
              {entry.name}: {plural(entry.guesses)}
              {entry.you ? " (you)" : ""}
            </li>
          ))
        ) : (
          <li>No scores yet</li>
        )}
      </ol>
    </main>
  );
}

/** The card inside its provider. `transport` exists for tests, which pass the test host's; the page leaves it out. */
function Root({ transport }: { transport?: ComponentProps<typeof WidgetProvider>["transport"] }) {
  return (
    <WidgetProvider name="game" {...(transport ? { transport } : {})}>
      <Game />
    </WidgetProvider>
  );
}

// The page the build generates has a #root; tests import this module without one.
const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<Root />);
}

export { Game, Root };
