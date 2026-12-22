import { createApp, ToolError, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "quiz" });

// The answer key stays on the server. A tool's `data` becomes `structuredContent`, which the model may
// see, so no tool sends it: `answer_question` checks the choice here.
interface Question {
  id: string;
  prompt: string;
  choices: string[];
  answer: string;
}

const QUESTIONS: Question[] = [
  {
    id: "capital",
    prompt: "What is the capital of Germany?",
    choices: ["Berlin", "Madrid", "Paris"],
    answer: "Berlin",
  },
  {
    id: "spider",
    prompt: "How many legs does a spider have?",
    choices: ["Six", "Eight", "Ten"],
    answer: "Eight",
  },
  {
    id: "planet",
    prompt: "Which planet is closest to the Sun?",
    choices: ["Venus", "Mercury", "Mars"],
    answer: "Mercury",
  },
];

/** What a user's store holds: their own choice for each question, by question id (never the key), and a counter. */
// A `type`, not an `interface`: the store takes JSON, and only a type alias has the implicit index signature.
type State = {
  answers: Record<string, string>;
  version: number;
};

const STATE_KEY = "state";
// The same message from both tools. A ToolError, so the text reaches the model and names the fix, not the tool.
const NEEDS_USER = 'This app needs "auth": "hitch" in hitch.json to keep a score per user.';

const IDS = QUESTIONS.map((question) => question.id).join(", ");

/** What both tools return: the user's state and its score. `version` counts every change, so a card repaints only on a newer one. */
function summarize({ answers, version }: State) {
  return {
    score: QUESTIONS.filter((question) => answers[question.id] === question.answer).length,
    answered: QUESTIONS.filter((question) => question.id in answers).length,
    total: QUESTIONS.length,
    answers,
    version,
  };
}

// The card is the only thing that opens a widget.
// The card opens out of the chat in Claude and ChatGPT, when they can; its Restore button brings it
// back. `displayModes` and `preferredDisplayMode` are MCP Apps draft fields, not in the 2026-01-26
// spec. To keep the card in the chat in both hosts, remove both options: removing only
// `preferredDisplayMode` keeps it inline in Claude, not in ChatGPT.
app.widget("quiz", {
  entry: "widgets/quiz.tsx",
  prefersBorder: false,
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "fullscreen",
});

// 1. The ONE tool with a widget: opens the card.
export const startQuiz = app.tool(
  "start_quiz",
  {
    title: "Start quiz",
    description:
      "Opens the quiz card with every question. Call ONLY ONCE per conversation: the card updates " +
      "itself as the user answers, and `answer_question` records a choice without opening another card.",
    input: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    widget: "quiz",
  },
  async () => {
    const questions = QUESTIONS.map(({ id, prompt, choices }) => ({ id, prompt, choices }));
    // `text` stands alone: a host without MCP Apps shows only this, and the model answers from it.
    const lines = questions.map(
      (question, index) =>
        `${index + 1}. [${question.id}] ${question.prompt} (${question.choices.join(" / ")})`,
    );
    return {
      text:
        `Quiz opened with ${questions.length} questions:\n${lines.join("\n")}\n` +
        "To answer for the user, call `answer_question` with the question's id in brackets and one of its choices.",
      data: { questions },
    };
  },
);

// 2. A tool that changes state: NO widget, so no new card. The open card picks the change up.
export const answerQuestion = app.tool(
  "answer_question",
  {
    title: "Answer a question",
    description:
      "Records the user's choice for one question of the open quiz and says whether it was correct. " +
      "Updates the open card, which refreshes by itself; does not open another. Re-answering a question " +
      "replaces the earlier choice.",
    input: z.object({
      questionId: z.string().describe(`The id of the question, one of: ${IDS}.`),
      choice: z.string().describe("Exactly one of the question's choices."),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, // writes only the user's own store
  },
  async ({ questionId, choice }, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const question = QUESTIONS.find((candidate) => candidate.id === questionId);
    if (!question) {
      throw new ToolError(`There is no question "${questionId}". The question ids are: ${IDS}.`);
    }
    if (!question.choices.includes(choice)) {
      throw new ToolError(
        `"${choice}" is not a choice of "${questionId}". The choices are ${question.choices.join(", ")}.`,
      );
    }
    const before = (await ctx.user.store.get<State>(STATE_KEY)) ?? { answers: {}, version: 0 };
    const after: State = {
      answers: { ...before.answers, [questionId]: choice },
      version: before.version + 1,
    };
    await ctx.user.store.set(STATE_KEY, after);
    const correct = choice === question.answer;
    const summary = summarize(after);
    return {
      text: `${correct ? "Correct" : "Not correct"}. Score ${summary.score} of ${summary.total}, ${summary.answered} answered.`,
      data: { correct, ...summary },
    };
  },
);

// 3. An app-only tool: hidden from the model; the card polls it.
export const getQuizState = app.tool(
  "get_quiz_state",
  {
    title: "Get quiz state",
    description: "Returns the user's answers and score. The card polls it.",
    input: z.strictObject({}),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    visibility: ["app"],
  },
  async (_input, ctx) => {
    if (!ctx.user) {
      throw new ToolError(NEEDS_USER);
    }
    const summary = summarize(
      (await ctx.user.store.get<State>(STATE_KEY)) ?? { answers: {}, version: 0 },
    );
    return {
      text: `Score ${summary.score} of ${summary.total}, ${summary.answered} answered.`,
      data: summary,
    };
  },
);

export default app;
