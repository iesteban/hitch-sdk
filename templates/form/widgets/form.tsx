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
import type { openForm, submitForm } from "../src/index";

// Host colors with fallbacks that pass 4.5:1 for text and 3:1 for controls in both themes. Text and
// background come from the same source. `--hitch-safe-*` keep the card out from under the host's header.
const CSS = `
html, body { background: transparent; margin: 0; }
.form {
  --f-fg: var(--color-text-primary, #1a1a1a);
  --f-bg: var(--color-background-primary, #ffffff);
  --f-line: var(--color-border-primary, #6b6b6b);
  --f-ring: var(--color-ring-primary, #1a56db);
  --f-error: var(--color-text-danger, #b42318);
  box-sizing: border-box;
  color: var(--f-fg);
  background: var(--f-bg);
  font-family: var(--font-sans, system-ui, sans-serif);
  padding: calc(16px + var(--hitch-safe-top, 0px)) calc(16px + var(--hitch-safe-right, 0px))
    calc(16px + var(--hitch-safe-bottom, 0px)) calc(16px + var(--hitch-safe-left, 0px));
}
/* Out of inline (in any host), keep the bottom clear: full screen in ChatGPT, its floating composer
   covers the bottom of the view (hostContext["openai/occludingRects"]). 112px is the composer's
   ~96px plus a 16px gap. The last control can scroll above it, and a focused one is scrolled clear
   of it. Keep this if you move controls to the bottom. */
.form[data-maximized] { padding-bottom: calc(16px + max(var(--hitch-safe-bottom, 0px), 112px)); }
html:has([data-maximized]) { scroll-padding-bottom: 112px; }
[data-theme="dark"] .form {
  --f-fg: var(--color-text-primary, #f2f2f2);
  --f-bg: var(--color-background-primary, #1c1c1c);
  --f-line: var(--color-border-primary, #a0a0a0);
  --f-ring: var(--color-ring-primary, #8ab4ff);
  --f-error: var(--color-text-danger, #ff9b8f);
}
.form header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.form h1 { font-size: 1.25rem; margin: 0; }
.form form { display: flex; flex-direction: column; gap: 12px; margin-top: 16px; max-width: 32rem; }
.form label { display: flex; flex-direction: column; gap: 4px; }
.form input, .form select, .form textarea, .form button {
  font: inherit; color: var(--f-fg); background: var(--f-bg);
  border: 2px solid var(--f-line); border-radius: 8px; min-height: 44px; min-width: 44px; padding: 8px 14px;
}
.form textarea { min-height: 6rem; }
.form [aria-invalid="true"] { border-color: var(--f-error); }
.form .reason { color: var(--f-error); margin: 0; }
.form .hint { margin: 0; font-size: 0.875rem; }
.form button { cursor: pointer; align-self: flex-start; }
.form button[aria-disabled="true"] { border-style: dashed; cursor: default; }
.form input:focus-visible, .form select:focus-visible, .form textarea:focus-visible,
.form button:focus-visible { outline: 3px solid var(--f-ring); outline-offset: 2px; }
.form [role="status"] { margin-top: 16px; min-height: 1.5em; }
`;

type Field = "topic" | "rating" | "message";
const LABELS: Record<Field, string> = { topic: "Topic", rating: "Rating", message: "Message" };
const TOPICS = [
  { value: "bug", label: "Bug" },
  { value: "idea", label: "Idea" },
  { value: "question", label: "Question" },
];

const REASONS: Record<Field, string> = {
  topic: "Choose a topic: bug, idea or question.",
  rating: "Enter a whole number from 1 to 5.",
  message: "Write a message of 1 to 500 characters.",
};
/** The limits, stated up front and linked to the field with aria-describedby. */
const HINTS: Partial<Record<Field, string>> = { rating: "1 to 5", message: "Up to 500 characters" };
// The card's checks repeat the server's Zod rules (src/index.ts): change both together.
const KEEP = 20;

type Topic = "bug" | "idea" | "question";
const isTopic = (value: string): value is Topic => TOPICS.some((option) => option.value === value);

/** What is wrong with the typed values, by field. The server's Zod schema stays the authority; this saves a round trip. */
function check(topic: string, rating: string, message: string): Partial<Record<Field, string>> {
  const problems: Partial<Record<Field, string>> = {};
  if (!isTopic(topic)) {
    problems.topic = REASONS.topic;
  }
  const value = Number(rating);
  if (rating.trim() === "" || !Number.isInteger(value) || value < 1 || value > 5) {
    problems.rating = REASONS.rating;
  }
  const length = message.trim().length;
  if (length < 1 || length > 500) {
    problems.message = REASONS.message;
  }
  return problems;
}

/** The card. It has no provider of its own: `Root` wraps it in one. Nothing outside the card changes the form, so it never polls. */
function Form() {
  const opened = useToolResult<typeof openForm>();
  const submitting = useCallTool<typeof submitForm>("submit_form");
  const display = useDisplayMode();
  const modelContext = useModelContext();

  const [topic, setTopic] = useState("");
  const [rating, setRating] = useState("");
  const [message, setMessage] = useState("");
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [news, setNews] = useState("");
  const [sending, setSending] = useState(false);
  const busy = useRef(false); // one submission at a time
  const seen = useRef(-1); // the newest version the card has seen
  const told = useRef(-1); // the newest version the model was told about

  useEffect(() => {
    if (opened) {
      seen.current = Math.max(seen.current, opened.version);
    }
  }, [opened]);

  async function send() {
    if (busy.current || !opened) {
      return;
    }
    const found = check(topic, rating, message);
    const fields = (Object.keys(found) as Field[]).filter((field) => found[field] !== undefined);
    setProblems(found);
    if (fields.length > 0) {
      setNews(`Check these fields: ${fields.map((field) => LABELS[field]).join(", ")}.`);
      return;
    }
    if (!isTopic(topic)) {
      return; // check() refused it above; this narrows the type
    }
    busy.current = true;
    setSending(true);
    setNews("");
    const sent = { topic, rating, message }; // what the fields held when Send was pressed
    const result = await submitting.call({
      topic,
      rating: Number(rating),
      message: message.trim(),
    });
    busy.current = false;
    setSending(false);
    if (!result.data) {
      // A server refusal says which field it refused ("...: rating: ..."): flag it like a card-side refusal.
      // That wording is the MCP SDK's input-validation text, not a Hitch contract: if it changes, the card
      // falls back to the plain message below.
      const named = (Object.keys(LABELS) as Field[]).find((field) =>
        (result.error?.message ?? "").includes(`Invalid arguments for tool submit_form: ${field}:`),
      );
      if (named) {
        setProblems({ [named]: REASONS[named] });
        setNews(`Check these fields: ${LABELS[named]}.`);
      } else {
        setNews("The form was not sent. Try it again.");
      }
      return;
    }
    const latest = result.data;
    const { saved } = latest;
    // Clear only what was sent: a field the user changed while the call was out keeps the new text.
    setTopic((current) => (current === sent.topic ? "" : current));
    setRating((current) => (current === sent.rating ? "" : current));
    setMessage((current) => (current === sent.message ? "" : current));
    const dropped =
      latest.version > KEEP ? ` Only the newest ${KEEP} are kept, so the oldest was removed.` : "";
    setNews(`Saved your ${saved.topic} (rating ${saved.rating}).${dropped}`);
    if (latest.version < seen.current || latest.version <= told.current) {
      return; // an older response than what the card or the model already has
    }
    seen.current = Math.max(seen.current, latest.version);
    told.current = latest.version;
    // Tell the model what was sent. Not a reply; each call replaces the last.
    modelContext
      .call({
        content: [
          {
            type: "text",
            text: `The user sent feedback from the form card: topic ${saved.topic}, rating ${saved.rating}, message "${saved.message}". ${latest.count} sent so far.`,
          },
        ],
        structuredContent: latest,
      })
      .catch(() => {});
  }

  const maximized = display.mode !== "inline";
  const status = opened ? news : "Loading the form…";

  /** A field's hint and, when it is refused, its reason; the flag goes when the field changes. */
  function fieldProps(field: Field) {
    const ids = [HINTS[field] ? `hint-${field}` : "", problems[field] ? `reason-${field}` : ""]
      .filter(Boolean)
      .join(" ");
    return {
      ...(problems[field] && { "aria-invalid": "true" as const }),
      ...(ids && { "aria-describedby": ids }),
    };
  }
  function changed(field: Field, set: (value: string) => void) {
    return (event: { target: { value: string } }) => {
      set(event.target.value);
      setProblems(({ [field]: _cleared, ...rest }) => rest);
    };
  }
  const hint = (field: Field) =>
    HINTS[field] ? (
      <span className="hint" id={`hint-${field}`}>
        {HINTS[field]}
      </span>
    ) : null;
  const reason = (field: Field) =>
    problems[field] ? (
      <span className="reason" id={`reason-${field}`}>
        {problems[field]}
      </span>
    ) : null;

  return (
    <main className="form" data-maximized={maximized || undefined}>
      <style>{CSS}</style>
      <header>
        <h1>Feedback</h1>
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
      {/* noValidate: the card checks by hand, so a bad value reaches onSubmit and is explained, not blocked by the browser. */}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label htmlFor="topic">Topic</label>
        <select
          id="topic"
          value={topic}
          onChange={changed("topic", setTopic)}
          {...fieldProps("topic")}
        >
          <option value="">Choose a topic</option>
          {TOPICS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {reason("topic")}
        <label htmlFor="rating">Rating</label>
        <input
          id="rating"
          type="number"
          min={1}
          max={5}
          value={rating}
          onChange={changed("rating", setRating)}
          {...fieldProps("rating")}
        />
        {hint("rating")}
        {reason("rating")}
        <label htmlFor="message">Message</label>
        <textarea
          id="message"
          value={message}
          onChange={changed("message", setMessage)}
          {...fieldProps("message")}
        />
        {hint("message")}
        {reason("message")}
        {/* Not `disabled`: a disabled button drops focus. The guard in send() does the refusing. */}
        <button type="submit" aria-disabled={sending ? "true" : undefined}>
          Send
        </button>
      </form>
      {/* One live region: a refusal or a save changes its text in place and never moves focus. */}
      <p role="status">{status}</p>
    </main>
  );
}

/** The card inside its provider. `transport` exists for tests, which pass the test host's; the page leaves it out. */
function Root({ transport }: { transport?: ComponentProps<typeof WidgetProvider>["transport"] }) {
  return (
    <WidgetProvider name="form" {...(transport ? { transport } : {})}>
      <Form />
    </WidgetProvider>
  );
}

// The page the build generates has a #root; tests import this module without one.
const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<Root />);
}

export { Form, Root };
