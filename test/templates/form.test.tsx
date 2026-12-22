// T8c of odd/tasks/developer-experience.md (S7): the form template's card, rendered under WidgetProvider against a
// real AppBridge (test/widget-host.ts), with @hitchapps/sdk and /react aliased to src/ (Design: "Standalone public
// repository"). The card is the named export `Form` of widgets/form.tsx (no provider: the entry's root wraps it in
// WidgetProvider); `Root` is the entry's root with a test-only `transport` prop. It shows the tool result of `open_form`
// ({ count, version }) sent by the host and sends the app-only `submit_form` tool ({ topic, rating, message }). It never
// polls: nothing outside the card changes the form. Its controls: a select "Topic" (options Bug, Idea, Question, none
// chosen at first), a number field "Rating" (1 to 5), a text area "Message" and a button "Send". One role="status"
// region carries the news. The rules are the quiz's and the game's card rules (L81-L94), pinned by L95.

import type { CallToolResult } from "@modelcontextprotocol/client";
import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WidgetProvider } from "../../src/react/index";
import { Form, Root } from "../../templates/form/widgets/form";
import { createTestHost, serveDisplayModes, type TestHost } from "../widget-host";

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
  displayModes: string[];
  modelContexts: { content?: { type: string; text?: string }[]; structuredContent?: unknown }[];
  /** Resolves the display-mode request the host is holding, when `holdDisplayMode` was set. */
  release(): void;
  /** Settles the submit_form call the host is holding, when `holdSubmit` was set. */
  settleSubmit(outcome: "saved" | "failed"): void;
}

async function mount(
  options: {
    holdDisplayMode?: boolean;
    holdSubmit?: boolean;
    sendResult?: boolean;
    modes?: McpUiDisplayMode[];
    displayMode?: McpUiDisplayMode;
    /** The version open_form reports (what the card has seen). */
    opened?: number;
    /** The version each save answers with, in order; by default the opened version plus the number of saves. */
    versions?: number[];
    /** What a failed save says; by default a plain failure that names no field. */
    failure?: string;
  } = {},
) {
  const displayModes: string[] = [];
  const modelContexts: Scenario["modelContexts"] = [];
  const opened = options.opened ?? 0;
  let saves = 0;
  let settleSubmit: (outcome: "saved" | "failed") => void = () => {};
  const host = await createTestHost({
    hostContext: {
      displayMode: options.displayMode ?? "inline",
      availableDisplayModes: options.modes ?? ["inline", "fullscreen"],
    },
    callTool: (params) => {
      if (params.name === "submit_form") {
        const input = params.arguments as { topic: string; rating: number; message: string };
        const run = (outcome: "saved" | "failed"): CallToolResult => {
          if (outcome === "failed") {
            return {
              isError: true,
              content: [{ type: "text", text: options.failure ?? "Could not save" }],
            };
          }
          const version = options.versions?.[saves] ?? opened + saves + 1;
          saves += 1;
          return textResult(
            `Saved your ${input.topic} (rating ${input.rating}): ${input.message}`,
            {
              saved: { id: `s${saves}`, ...input, submittedAt: "2026-12-16T10:00:00.000Z" },
              count: saves,
              version,
            },
          );
        };
        if (options.holdSubmit) {
          return new Promise<CallToolResult>((resolve) => {
            settleSubmit = (outcome) => resolve(run(outcome));
          });
        }
        return run("saved");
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
    createElement(WidgetProvider, { name: "form", transport: host.transport }, createElement(Form)),
  );
  await host.initialized;
  if (options.sendResult !== false) {
    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Form opened" }],
      structuredContent: { count: 0, version: opened },
    });
  }
  const scenario: Scenario = {
    host,
    displayModes,
    modelContexts,
    release: () => release(),
    settleSubmit: (outcome) => settleSubmit(outcome),
  };
  return scenario;
}

const topic = (): HTMLSelectElement =>
  screen.getByRole("combobox", { name: "Topic" }) as HTMLSelectElement;
const rating = (): HTMLInputElement =>
  screen.getByRole("spinbutton", { name: "Rating" }) as HTMLInputElement;
const message = (): HTMLTextAreaElement =>
  screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const send = (): HTMLButtonElement =>
  screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const status = () => screen.getByRole("status").textContent ?? "";
/** What each control's `aria-describedby` held when the form was first shown: its up-front hint, if any. */
let hints: Record<string, string[]> = {};
const tokens = (element: HTMLElement): string[] =>
  (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
const ready = async () => {
  await waitFor(() => expect(message()).toBeDefined());
  hints = {
    Topic: tokens(topic()),
    Rating: tokens(rating()),
    Message: tokens(message()),
  };
};
const callsTo = (scenario: Scenario, name: string) =>
  scenario.host.calls.filter((c) => c.name === name);

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

interface Values {
  topic?: string;
  rating?: string;
  message?: string;
}

/** Fills the fields the way a user does, leaving out the ones not given. */
async function fill(values: Values): Promise<void> {
  await act(async () => {
    if (values.topic !== undefined) {
      fireEvent.change(topic(), { target: { value: values.topic } });
    }
    if (values.rating !== undefined) {
      fireEvent.change(rating(), { target: { value: values.rating } });
    }
    if (values.message !== undefined) {
      fireEvent.change(message(), { target: { value: values.message } });
    }
  });
}
const GOOD: Values = { topic: "bug", rating: "4", message: "The export button does nothing." };

async function clickSend(): Promise<void> {
  await act(async () => {
    fireEvent.click(send());
  });
  await advance(50);
}

/** The text of what an invalid field points at besides its up-front hint: its reason for being refused. */
function reasonOf(element: HTMLElement): string {
  const own = tokens(element).filter(
    (id) => !Object.values(hints).some((list) => list.includes(id)),
  );
  expect(own, "aria-describedby names a reason").not.toEqual([]);
  return own.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
}

describe("the form card (S7)", () => {
  it("each field has a label, and a refused submit is announced in a status region", async () => {
    const scenario = await mount();
    await ready();

    // Every field has a visible label that names it, and the submit button a name.
    for (const name of ["Topic", "Rating", "Message"]) {
      expect(screen.getByLabelText(name), name).toBeDefined();
    }
    expect(topic().value).toBe("");
    expect([...topic().options].map((option) => option.value).filter(Boolean)).toEqual([
      "bug",
      "idea",
      "question",
    ]);
    expect([...topic().options].map((option) => option.textContent).filter((t) => t)).toEqual(
      expect.arrayContaining(["Bug", "Idea", "Question"]),
    );
    expect(rating().type).toBe("number");
    expect(rating().min).toBe("1");
    expect(rating().max).toBe("5");
    expect(send().type).toBe("submit");
    expect(screen.getByRole("button", { name: "Maximize" })).toBeDefined();
    // One live region carries the news, and nothing is flagged before a submit.
    expect(screen.getAllByRole("status")).toHaveLength(1);
    for (const control of [topic(), rating(), message()]) {
      expect(control.getAttribute("aria-invalid")).not.toBe("true");
    }

    // An empty submit is refused in the card: each field is flagged, with its own reason, and the status names them all.
    await clickSend();

    expect(callsTo(scenario, "submit_form")).toEqual([]);
    for (const control of [topic(), rating(), message()]) {
      expect(control.getAttribute("aria-invalid")).toBe("true");
      expect(reasonOf(control).trim()).not.toBe("");
    }
    expect(reasonOf(rating())).toContain("1 to 5");
    expect(reasonOf(message())).toContain("500");
    expect(screen.getAllByRole("status")).toHaveLength(1);
    for (const name of ["Topic", "Rating", "Message"]) {
      expect(status(), name).toContain(name);
    }
    // The reasons are not three copies of one text.
    expect(new Set([topic(), rating(), message()].map(reasonOf)).size).toBe(3);
  });

  it.each([
    ["a rating of 0", { ...GOOD, rating: "0" }, "Rating", "1 to 5"],
    ["a rating of 6", { ...GOOD, rating: "6" }, "Rating", "1 to 5"],
    ["a fractional rating", { ...GOOD, rating: "3.5" }, "Rating", "1 to 5"],
    ["a whitespace-only message", { ...GOOD, message: "  \n  " }, "Message", "500"],
    ["a message of 501 characters", { ...GOOD, message: "a".repeat(501) }, "Message", "500"],
  ])(
    "%s is refused in the card: only that field is flagged, nothing is sent and the values stay",
    async (_label, values, name, hint) => {
      const scenario = await mount();
      await ready();
      await fill(values);

      await clickSend();

      expect(callsTo(scenario, "submit_form")).toEqual([]);
      const flagged = screen.getByLabelText(name) as HTMLElement;
      expect(flagged.getAttribute("aria-invalid")).toBe("true");
      expect(reasonOf(flagged)).toContain(hint);
      expect(status()).toContain(name);
      for (const other of ["Topic", "Rating", "Message"].filter((n) => n !== name)) {
        expect(screen.getByLabelText(other).getAttribute("aria-invalid")).not.toBe("true");
      }
      expect(topic().value).toBe(values.topic);
      expect(rating().value).toBe(values.rating);
      expect(message().value).toBe(values.message);
    },
  );

  it("fixing a refused field and sending again clears the flag and sends the submission", async () => {
    const scenario = await mount();
    await ready();
    await fill({ ...GOOD, rating: "9" });
    await clickSend();
    expect(rating().getAttribute("aria-invalid")).toBe("true");

    await fill({ rating: "5" });
    await clickSend();

    await waitFor(() => expect(callsTo(scenario, "submit_form")).toHaveLength(1));
    expect(rating().getAttribute("aria-invalid")).not.toBe("true");
    // Only the up-front hint is left (L98: the hint is now referenced too).
    expect(tokens(rating())).toEqual(hints.Rating);
  });

  it("states the limits up front, each linked with aria-describedby, and a refusal adds its reason to the hint", async () => {
    await mount();
    await ready();

    // Before any refusal: Rating and Message each point at a visible hint with their limit.
    const hintText = (control: HTMLElement) =>
      tokens(control).map((id) => document.getElementById(id)?.textContent ?? "");
    expect(hintText(rating()).join(" ")).toContain("1 to 5");
    expect(hintText(message()).join(" ")).toContain("Up to 500 characters");
    for (const id of [...tokens(rating()), ...tokens(message())]) {
      const element = document.getElementById(id) as HTMLElement;
      expect(element.closest("[hidden], [aria-hidden='true']")).toBeNull();
    }
    expect(rating().getAttribute("aria-invalid")).not.toBe("true");
    const ratingHint = tokens(rating());
    const messageHint = tokens(message());

    // A refusal keeps the hint and adds the reason.
    await fill({ topic: "bug", rating: "9", message: "   " });
    await clickSend();

    expect(rating().getAttribute("aria-invalid")).toBe("true");
    expect(tokens(rating())).toHaveLength(ratingHint.length + 1);
    expect(tokens(rating())).toEqual(expect.arrayContaining(ratingHint));
    expect(tokens(message())).toHaveLength(messageHint.length + 1);
    expect(tokens(message())).toEqual(expect.arrayContaining(messageHint));
    expect(reasonOf(rating())).toContain("1 to 5");
    expect(reasonOf(message())).toContain("500");
  });

  it("a refused field's flag and reason clear when that field changes, and only that field's", async () => {
    await mount();
    await ready();
    await clickSend();
    for (const control of [topic(), rating(), message()]) {
      expect(control.getAttribute("aria-invalid")).toBe("true");
    }
    const ratingReason = tokens(rating()).filter((id) => !hints.Rating?.includes(id));
    expect(ratingReason).not.toEqual([]);

    await fill({ rating: "3" });

    expect(rating().getAttribute("aria-invalid")).not.toBe("true");
    expect(tokens(rating())).toEqual(hints.Rating);
    for (const id of ratingReason) {
      expect(document.getElementById(id)).toBeNull();
    }
    // The other two are still refused until they change too.
    expect(topic().getAttribute("aria-invalid")).toBe("true");
    expect(message().getAttribute("aria-invalid")).toBe("true");
    await fill({ topic: "idea" });
    expect(topic().getAttribute("aria-invalid")).not.toBe("true");
    expect(message().getAttribute("aria-invalid")).toBe("true");
    await fill({ message: "ok" });
    expect(message().getAttribute("aria-invalid")).not.toBe("true");
  });

  it.each([
    [
      "rating",
      "Rating",
      "Input validation error: Invalid arguments for tool submit_form: rating: Too big: expected number to be <=5",
    ],
    [
      "message",
      "Message",
      "Input validation error: Invalid arguments for tool submit_form: message: Too big: expected string to have <=500 characters",
    ],
  ])(
    "a server refusal that names the %s field flags it in the card and the status names it",
    async (_field, name, failure) => {
      const scenario = await mount({ holdSubmit: true, failure });
      await ready();
      await fill(GOOD);
      await clickSend();

      await act(async () => {
        scenario.settleSubmit("failed");
      });
      await advance(50);

      const flagged = screen.getByLabelText(name) as HTMLElement;
      await waitFor(() => expect(flagged.getAttribute("aria-invalid")).toBe("true"));
      expect(reasonOf(flagged).trim()).not.toBe("");
      expect(status()).toContain(name);
      expect(status()).not.toContain("The form was not sent. Try it again.");
      for (const other of ["Topic", "Rating", "Message"].filter((n) => n !== name)) {
        expect(screen.getByLabelText(other).getAttribute("aria-invalid")).not.toBe("true");
      }
      // What was typed stays, and the button is live for a new try.
      expect(message().value).toBe("The export button does nothing.");
      expect(send().getAttribute("aria-disabled")).not.toBe("true");
    },
  );

  it("a failure whose text only mentions a field name is not taken for a refusal of that field", async () => {
    const scenario = await mount({ holdSubmit: true, failure: "Upstream error message: timeout" });
    await ready();
    await fill(GOOD);
    await clickSend();

    await act(async () => {
      scenario.settleSubmit("failed");
    });
    await advance(50);

    await waitFor(() => expect(status()).toContain("The form was not sent. Try it again."));
    for (const name of ["Topic", "Rating", "Message"]) {
      expect(screen.getByLabelText(name).getAttribute("aria-invalid")).not.toBe("true");
    }
    expect(message().value).toBe("The export button does nothing.");
  });

  it("says the oldest submission was removed once a save is past the 20 kept, and not before", async () => {
    const DROPPED = "Only the newest 20 are kept, so the oldest was removed.";
    const past = await mount({ opened: 20 });
    await ready();
    await fill(GOOD);

    await clickSend();

    await waitFor(() => expect(status()).toContain(DROPPED));
    expect(status()).toMatch(/saved/i);
    cleanup();

    await mount({ opened: 19 });
    await ready();
    await fill(GOOD);
    await clickSend();
    await waitFor(() => expect(status()).toMatch(/saved/i));
    expect(status()).not.toContain(DROPPED);
    expect(callsTo(past, "submit_form")).toHaveLength(1);
  });

  it("a save clears only the fields that still hold what was sent; an edit made while sending stays", async () => {
    const scenario = await mount({ holdSubmit: true });
    await ready();
    await fill(GOOD);
    await clickSend();
    // While the call is out, the user starts the next note.
    await fill({ message: "Also, the import button." });

    await act(async () => {
      scenario.settleSubmit("saved");
    });
    await advance(50);

    await waitFor(() => expect(status()).toMatch(/saved/i));
    expect(message().value).toBe("Also, the import button.");
    expect(topic().value).toBe("");
    expect(rating().value).toBe("");
  });

  it("sends the topic, the rating as a number and the message, and clears the form once it is saved", async () => {
    const scenario = await mount();
    await ready();
    await fill({ topic: "idea", rating: "5", message: "  Add dark mode.  " });

    await clickSend();

    await waitFor(() =>
      // ext-apps' callServerTool always sets onprogress, so the client adds _meta.progressToken:
      // compare the name and arguments exactly, ignoring that transport field.
      expect(
        callsTo(scenario, "submit_form").map((c) => ({ name: c.name, arguments: c.arguments })),
      ).toEqual([
        {
          name: "submit_form",
          arguments: { topic: "idea", rating: 5, message: "Add dark mode." },
        },
      ]),
    );
    await waitFor(() => expect(status()).toMatch(/saved/i));
    expect(topic().value).toBe("");
    expect(rating().value).toBe("");
    expect(message().value).toBe("");
    for (const control of [topic(), rating(), message()]) {
      expect(control.getAttribute("aria-invalid")).not.toBe("true");
    }
    // The form is ready for the next one.
    expect(send().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("keeps what was typed when the call fails, and says it was not saved", async () => {
    const scenario = await mount({ holdSubmit: true });
    await ready();
    await fill(GOOD);

    await clickSend();
    await act(async () => {
      scenario.settleSubmit("failed");
    });
    await advance(50);

    await waitFor(() => expect(status()).toContain("The form was not sent. Try it again."));
    expect(topic().value).toBe("bug");
    expect(rating().value).toBe("4");
    expect(message().value).toBe("The export button does nothing.");
    expect(status()).not.toMatch(/saved/i);
    // The server failed, not a field: nothing is flagged, and a new try goes out.
    for (const control of [topic(), rating(), message()]) {
      expect(control.getAttribute("aria-invalid")).not.toBe("true");
    }
    expect(send().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("sends one submission at a time: a second send while one is pending sends nothing, and the button stays enabled for focus", async () => {
    const scenario = await mount({ holdSubmit: true });
    await ready();
    await fill(GOOD);
    send().focus();

    await clickSend();

    // Pending: aria-disabled and not disabled, so focus stays on it; a click and a form submit are no-ops.
    expect(send().getAttribute("aria-disabled")).toBe("true");
    expect(send().disabled).toBe(false);
    expect(document.activeElement).toBe(send());
    await act(async () => {
      fireEvent.click(send());
      fireEvent.submit(send().closest("form") as HTMLFormElement);
    });
    await advance(50);
    expect(callsTo(scenario, "submit_form")).toHaveLength(1);

    await act(async () => {
      scenario.settleSubmit("saved");
    });
    await advance(50);

    await waitFor(() => expect(send().getAttribute("aria-disabled")).not.toBe("true"));
    await fill({ topic: "question", rating: "3", message: "How do I export?" });
    await clickSend();
    // The second one waits for its own response (the host holds it), so one call was made after the first settled.
    expect(callsTo(scenario, "submit_form")).toHaveLength(2);
  });

  it("tells the model what was saved: a text block with the topic, rating and message, and the saved state", async () => {
    const scenario = await mount();
    await ready();
    await fill(GOOD);

    await clickSend();

    await waitFor(() => expect(scenario.modelContexts).toHaveLength(1));
    const context = scenario.modelContexts[0];
    const text = context?.content?.find((block) => block.type === "text")?.text ?? "";
    // Claude reads text blocks first, so the text names what was saved.
    expect(text).toContain("bug");
    expect(text).toContain("4");
    expect(text).toContain("The export button does nothing.");
    expect(context?.structuredContent).toMatchObject({
      saved: { topic: "bug", rating: 4, message: "The export button does nothing." },
      count: 1,
      version: 1,
    });
  });

  it("tells the model nothing for a response older than what the card has seen or already told", async () => {
    // open_form reports version 5. The first save answers 3 (older than seen), then 7, 7 again (not newer than told), 8.
    const scenario = await mount({ opened: 5, versions: [3, 7, 7, 8] });
    await ready();

    for (const word of ["one", "two", "three", "four"]) {
      await fill({ ...GOOD, message: `Message ${word}` });
      await clickSend();
    }

    await waitFor(() => expect(callsTo(scenario, "submit_form")).toHaveLength(4));
    const told = scenario.modelContexts.map(
      (context) => (context.structuredContent as { version: number }).version,
    );
    expect(told).toEqual([7, 8]);
    expect(
      scenario.modelContexts[0]?.content?.find((block) => block.type === "text")?.text,
    ).toContain("Message two");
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

  it("never polls: no tool call is made until the user sends something", async () => {
    const scenario = await mount();
    await ready();

    await advance(60_000);

    expect(scenario.host.calls).toEqual([]);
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
      content: [{ type: "text", text: "Form opened" }],
      structuredContent: { count: 0, version: 0 },
    });

    await ready();
    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
  });

  it("says it is loading until the tool result arrives", async () => {
    await mount({ sendResult: false });

    expect(screen.getByRole("status").textContent).toContain("Loading the form…");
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
