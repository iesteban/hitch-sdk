import { createApp, ToolError, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "form" });

const KEEP = 20;
const TOPICS = ["bug", "idea", "question"] as const;

/** The one authority on what a submission may hold. The card checks the same rules before it sends. */
const submissionInput = z.object({
  topic: z.enum(TOPICS).describe("What the feedback is about: bug, idea or question."),
  rating: z.number().int().min(1).max(5).describe("A whole number from 1 (poor) to 5 (great)."),
  message: z.string().trim().min(1).max(500).describe("The feedback, 1 to 500 characters."),
});

/** One stored submission. A `type`, not an `interface`: the store takes JSON, and only a type alias has the implicit index signature. */
type Submission = {
  id: string;
  topic: (typeof TOPICS)[number];
  rating: number;
  message: string;
  submittedAt: string;
};

/** What a user's store holds: the newest KEEP submissions, newest last. `version` counts every save and never goes down. */
type State = { submissions: Submission[]; version: number };

const STATE_KEY = "state";
// The same message from every tool. A ToolError, so the text reaches the model and names the fix, not the tool.
const NEEDS_USER = 'This app needs "auth": "hitch" in hitch.json to keep submissions per user.';
const EMPTY: State = { submissions: [], version: 0 };

const KEPT = `Only the newest ${KEEP} are kept`;

const summarize = ({ topic, rating, message }: Submission) =>
  `${topic}, rating ${rating}: ${message}`;

// The card is the only thing that opens a widget.
// The card opens out of the chat in Claude and ChatGPT, when they can; its Restore button brings it
// back. `displayModes` and `preferredDisplayMode` are MCP Apps draft fields, not in the 2026-01-26
// spec. To keep the card in the chat in both hosts, remove both options: removing only
// `preferredDisplayMode` keeps it inline in Claude, not in ChatGPT.
app.widget("form", {
  entry: "widgets/form.tsx",
  prefersBorder: false,
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "fullscreen",
});

// 1. The ONE tool with a widget: opens the card.
export const openForm = app.tool(
  "open_form",
  {
    title: "Open the form",
    description:
      "Opens the feedback form as a card, which the user fills in and sends themselves. Call ONLY ONCE per " +
      "conversation. `my_submissions` lists what was sent.",
    input: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    widget: "form",
  },
  async (_input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const { submissions, version } = (await ctx.user.store.get<State>(STATE_KEY)) ?? EMPTY;
    // `text` stands alone: a host without MCP Apps shows only this.
    return {
      text:
        `The feedback form opens as a card where the user fills it in and sends it; ${submissions.length} sent so far. ` +
        "If no card appears, this host can't show it and feedback can't be sent from here. " +
        `${KEPT}. Call \`my_submissions\` to see what was sent.`,
      data: { count: submissions.length, version },
    };
  },
);

// 2. App-only: the user's input comes from the card, never from the model. No widget of its own.
export const submitForm = app.tool(
  "submit_form",
  {
    title: "Send the form",
    description:
      "Stores one feedback submission from the open card. Only the card calls it, with what the user typed.",
    input: submissionInput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, // writes only the user's own store
    visibility: ["app"],
  },
  async (input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const before = (await ctx.user.store.get<State>(STATE_KEY)) ?? EMPTY;
    const version = before.version + 1;
    const saved: Submission = {
      id: `${version}-${Date.now().toString(36)}`,
      ...input,
      submittedAt: new Date().toISOString(),
    };
    const after: State = { submissions: [...before.submissions, saved].slice(-KEEP), version };
    await ctx.user.store.set(STATE_KEY, after);
    return {
      text: `Saved: ${summarize(saved)}${version > KEEP ? ` ${KEPT}, so the oldest was removed.` : ""}`,
      data: { saved, count: after.submissions.length, version },
    };
  },
);

// 3. No widget: the model and the card can list what was sent.
export const mySubmissions = app.tool(
  "my_submissions",
  {
    title: "My submissions",
    description: `Lists the feedback the user has sent, newest last. ${KEPT}.`,
    input: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  async (_input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const { submissions, version } = (await ctx.user.store.get<State>(STATE_KEY)) ?? EMPTY;
    return {
      text: submissions.length
        ? `${submissions.map((item, index) => `${index + 1}. ${summarize(item)}`).join("\n")}\n${KEPT}.`
        : "No submissions yet.",
      data: { submissions, version },
    };
  },
);

export default app;
