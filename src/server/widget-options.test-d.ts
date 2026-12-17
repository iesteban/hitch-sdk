import { describe, it } from "vitest";
import { createApp } from "./index";

const app = createApp({ name: "lingo" });

describe("app.widget options", () => {
  it('app.widget takes preferredDisplayMode "fullscreen" and refuses "inline" and "pip"', () => {
    app.widget("lesson", { entry: "widgets/lesson.tsx", preferredDisplayMode: "fullscreen" });
    // @ts-expect-error "inline" is both hosts' default, not an option value
    app.widget("a", { entry: "widgets/a.tsx", preferredDisplayMode: "inline" });
    // @ts-expect-error neither host documents "pip" for this key
    app.widget("b", { entry: "widgets/b.tsx", preferredDisplayMode: "pip" });
  });
});
