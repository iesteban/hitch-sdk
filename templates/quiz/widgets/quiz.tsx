import {
  useCallTool,
  useDisplayMode,
  useModelContext,
  useSendMessage,
  useToolResult,
  WidgetProvider,
} from "@hitchapps/sdk/react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
// Widgets only ever `import type` from the server: a value import would pull server code into the bundle.
import type { answerQuestion, getQuizState, startQuiz } from "../src/index";

// Every poll is a real tool call. The score changes only when this user answers, so poll rarely.
const POLL_MS = 15_000;
// The host may ask the user before it takes a message, so allow longer than the SDK's 60 s default.
const ASK_TIMEOUT_MS = 120_000;

interface Summary {
  score: number;
  answered: number;
  total: number;
  answers: Record<string, string>;
  version: number;
}

// Host colors with fallbacks that pass 4.5:1 for text and 3:1 for controls in both themes. Text and
// background come from the same source. `--hitch-safe-*` keep the card out from under the host's header.
const CSS = `
html, body { background: transparent; margin: 0; }
.quiz {
  --q-fg: var(--color-text-primary, #1a1a1a);
  --q-bg: var(--color-background-primary, #ffffff);
  --q-line: var(--color-border-primary, #6b6b6b);
  --q-ring: var(--color-ring-primary, #1a56db);
  box-sizing: border-box;
  color: var(--q-fg);
  background: var(--q-bg);
  font-family: var(--font-sans, system-ui, sans-serif);
  padding: calc(16px + var(--hitch-safe-top, 0px)) calc(16px + var(--hitch-safe-right, 0px))
    calc(16px + var(--hitch-safe-bottom, 0px)) calc(16px + var(--hitch-safe-left, 0px));
}
/* Out of inline (in any host), keep the bottom clear: full screen in ChatGPT, its floating composer
   covers the bottom of the view (hostContext["openai/occludingRects"]). 112px is the composer's
   ~96px plus a 16px gap. The last control can scroll above it, and a focused one is scrolled clear
   of it. Keep this if you move controls to the bottom. */
.quiz[data-maximized] { padding-bottom: calc(16px + max(var(--hitch-safe-bottom, 0px), 112px)); }
html:has([data-maximized]) { scroll-padding-bottom: 112px; }
[data-theme="dark"] .quiz {
  --q-fg: var(--color-text-primary, #f2f2f2);
  --q-bg: var(--color-background-primary, #1c1c1c);
  --q-line: var(--color-border-primary, #a0a0a0);
  --q-ring: var(--color-ring-primary, #8ab4ff);
}
.quiz header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.quiz h1 { font-size: 1.25rem; margin: 0; }
.quiz h2 { font-size: 1rem; margin: 16px 0 8px; }
.quiz ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.quiz button {
  font: inherit; color: var(--q-fg); background: var(--q-bg);
  border: 2px solid var(--q-line); border-radius: 8px; min-height: 44px; min-width: 44px; padding: 8px 14px;
  cursor: pointer;
}
.quiz button[aria-pressed="true"] { border-color: var(--q-ring); font-weight: 600; }
.quiz button:focus-visible { outline: 3px solid var(--q-ring); outline-offset: 2px; }
.quiz section > button { margin-top: 8px; }
.quiz [role="status"] { margin-top: 16px; min-height: 1.5em; }
`;

/** A summary older than the one shown (a slow poll that left before an answer) is ignored. */
function newest(current: Summary | null, incoming: Summary): Summary {
  return current && incoming.version < current.version ? current : incoming;
}

function Quiz() {
  const opened = useToolResult<typeof startQuiz>();
  const live = useCallTool<typeof getQuizState>("get_quiz_state", { refetchInterval: POLL_MS });
  const answering = useCallTool<typeof answerQuestion>("answer_question");
  const display = useDisplayMode();
  const modelContext = useModelContext();
  const ask = useSendMessage();

  // The server's newest state: what is pressed and what the status says come from it.
  const [shown, setShown] = useState<Summary | null>(null);
  // Clicks the server hasn't answered yet, pressed at once and dropped when their call settles.
  const [pending, setPending] = useState<Record<string, string>>({});
  // What the last answer said, kept only while the state shown is that answer's.
  const [outcome, setOutcome] = useState<{ text: string; version: number } | null>(null);
  const [notice, setNotice] = useState("");
  // What the last Ask said; shown beside the score, never instead of it.
  const [asked, setAsked] = useState("");
  // The newest version the model was told about: responses can arrive out of order.
  const told = useRef(-1);
  // The newest Ask: an older one that settles late must not replace its status.
  const lastAsk = useRef(0);

  useEffect(() => {
    if (live.data) {
      const polled = live.data;
      setShown((current) => newest(current, polled));
    }
  }, [live.data]);

  async function askAbout(question: { prompt: string; choices: string[] }) {
    const mine = ++lastAsk.current;
    setNotice("");
    setAsked("Asking the chat… ");
    try {
      // Only from the click, once per click, and never with an answer: the card has none.
      const result = await ask.call(
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Help me think through this quiz question without telling me the answer: "${question.prompt}" Choices: ${question.choices.join(" / ")}.`,
            },
          ],
        },
        { timeout: ASK_TIMEOUT_MS },
      );
      if (mine !== lastAsk.current) {
        return;
      }
      setAsked(
        result.isError
          ? "The chat didn't accept your question. You can try again in a moment. "
          : // The host took the request; it may still ask the user before it sends it.
            `The chat took your question about "${question.prompt}". You may need to allow it or send it from your message box. `,
      );
    } catch {
      if (mine !== lastAsk.current) {
        return;
      }
      setAsked("Your question couldn't be confirmed. Check the chat before you ask again. ");
    }
  }

  async function choose(questionId: string, choice: string) {
    setNotice("");
    setAsked("");
    setPending((before) => ({ ...before, [questionId]: choice }));
    const result = await answering.call({ questionId, choice });
    setPending(({ [questionId]: _settled, ...rest }) => rest);
    if (!result.data) {
      setNotice("That answer wasn't saved. Choose it again to retry.");
      return;
    }
    const { correct, ...latest } = result.data;
    setShown((current) => newest(current, latest));
    setOutcome({ text: correct ? "Correct." : "Not correct.", version: latest.version });
    if (latest.version <= told.current) {
      return; // an older response than what the model already has
    }
    told.current = latest.version;
    // Tell the model what the card shows, with the full state. Not a reply; each call replaces the last.
    modelContext
      .call({
        content: [
          {
            type: "text",
            text: `The quiz card shows ${latest.answered} of ${latest.total} questions answered, score ${latest.score}. Answers: ${
              Object.entries(latest.answers)
                .map(([id, choice]) => `${id}: ${choice}`)
                .join(", ") || "none"
            }.`,
          },
        ],
        structuredContent: latest,
      })
      .catch(() => {});
  }

  const pressed = { ...shown?.answers, ...pending };
  const maximized = display.mode !== "inline";
  let status = "";
  if (!opened) {
    status = "Loading questions…";
  } else if (notice) {
    status = notice;
  } else if (shown) {
    const said = outcome?.version === shown.version ? `${outcome.text} ` : "";
    status = `${asked || said}Score ${shown.score} of ${shown.total}.`;
  } else {
    status = asked;
  }

  return (
    <main className="quiz" data-maximized={maximized || undefined}>
      <style>{CSS}</style>
      <header>
        <h1>Quiz</h1>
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
      {opened?.questions.map((question) => (
        <section key={question.id} aria-labelledby={`q-${question.id}`}>
          <h2 id={`q-${question.id}`}>{question.prompt}</h2>
          <ul>
            {question.choices.map((choice) => (
              <li key={choice}>
                <button
                  type="button"
                  aria-pressed={pressed[question.id] === choice}
                  onClick={() => void choose(question.id, choice)}
                >
                  {choice}
                  {pressed[question.id] === choice ? <span aria-hidden="true"> ✓</span> : null}
                </button>
              </li>
            ))}
          </ul>
          {ask.supported ? (
            <button
              type="button"
              aria-describedby={`q-${question.id}`}
              onClick={() => void askAbout(question)}
            >
              Ask about this question
            </button>
          ) : null}
        </section>
      ))}
      {/* One live region: a poll or an answer changes its text in place and never moves focus. */}
      <p role="status">{status}</p>
    </main>
  );
}

/** The card inside its provider. `transport` exists for tests, which pass the test host's; the page leaves it out. */
function Root({ transport }: { transport?: ComponentProps<typeof WidgetProvider>["transport"] }) {
  return (
    <WidgetProvider name="quiz" {...(transport ? { transport } : {})}>
      <Quiz />
    </WidgetProvider>
  );
}

// The page the build generates has a #root; tests import this module without one.
const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<Root />);
}

export { Quiz, Root };
