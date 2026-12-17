import { App } from "@hitchapps/sdk";

document.body.textContent = "WIDGET_MARKER_GREETING";

const app = new App({ name: "greeting", version: "1.0.0" });
app.ontoolresult = (result) => {
  document.body.dataset.result = JSON.stringify(result.structuredContent ?? null);
};
// Handlers first, then connect, so the first tool result is never lost.
app.connect().catch(() => {});
