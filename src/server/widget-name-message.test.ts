import { describe, expect, it } from "vitest";
import { WIDGET_NAME_MESSAGES } from "./contract";
import { createApp } from "./index";

// F12 (hitch-deploy L27): the server and the CLI give the same widget-name message.
describe("createApp().widget with a bad name (F12)", () => {
  it("throws the shared contract message", () => {
    const app = createApp({ name: "typed" });

    expect(() => app.widget("my widget", { entry: "widgets/x.tsx" })).toThrow(
      WIDGET_NAME_MESSAGES.invalid("my widget", 'in app "typed"'),
    );
  });

  // sdk-api review of T4a (L35): the message still names the app, as the duplicate-widget one does.
  it("names the app right after the widget name", () => {
    const app = createApp({ name: "typed" });

    expect(() => app.widget("my widget", { entry: "widgets/x.tsx" })).toThrow(
      /^Invalid widget name "my widget" in app "typed": /,
    );
  });
});
