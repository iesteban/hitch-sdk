import { AsyncLocalStorage } from "node:async_hooks";
import { createApp, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "hello" });

// Exercises the CLI's rule that node:* imports stay external.
const requests = new AsyncLocalStorage<string>();

// A script entry (the CLI generates the page) and an HTML entry.
app.widget("greeting", { entry: "widgets/greeting.ts" });
app.widget("card", { entry: "widgets/card.html" });

export const sayHello = app.tool(
  "say_hello",
  {
    title: "Say hello",
    description: "Greets someone by name.",
    input: z.object({ name: z.string() }),
    output: z.object({ greeting: z.string() }),
    widget: "greeting",
  },
  ({ name }) => {
    const greeting = requests.run("r", () => `Hello, ${name}!`);
    return { text: greeting, data: { greeting } };
  },
);

export default app;
