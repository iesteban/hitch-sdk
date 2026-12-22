import type { McpUiDisplayMode, McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTestHost,
  recordActions,
  serveDisplayModes,
  type TestHost,
} from "../../test/widget-host";
import {
  useDisplayMode,
  useDownloadFile,
  useModelContext,
  useOpenLink,
  useSafeArea,
  useSampling,
  useSendMessage,
  WidgetProvider,
} from "./index";

const HOST_CONTEXT: McpUiHostContext = {
  platform: "desktop",
  displayMode: "inline",
  availableDisplayModes: ["inline", "fullscreen"],
};

afterEach(() => {
  cleanup();
  for (const element of document.querySelectorAll('meta[name="hitch-display-modes"]')) {
    element.remove();
  }
  document.documentElement.removeAttribute("style");
});

function renderUnderHost(host: TestHost, card: ReactNode) {
  return render(createElement(WidgetProvider, { name: "lesson", transport: host.transport }, card));
}

/** Records what useDisplayMode returned on each render. */
function DisplayProbe(props: { seen: string[] }) {
  const display = useDisplayMode();
  props.seen.push(`${display.mode}|${display.available.join(",")}`);
  return null;
}

/** Records `supported` from useSendMessage on each render. */
function SupportProbe(props: { seen: boolean[] }) {
  props.seen.push(useSendMessage().supported);
  return null;
}

function ContextCard() {
  const { supported, call } = useModelContext();
  return createElement(
    "button",
    {
      type: "button",
      onClick: () => {
        void call({ content: [{ type: "text", text: "Lesson 3 is open" }] });
      },
    },
    `context:${supported}`,
  );
}

function AreaCard() {
  const { top, right, bottom, left } = useSafeArea();
  return createElement("p", { "data-testid": "area" }, `${top} ${right} ${bottom} ${left}`);
}

/** Reports what useDisplayMode returns and asks for fullscreen on click; the last answer is shown. */
function DisplayCard(props: { answers?: McpUiDisplayMode[] }) {
  const display = useDisplayMode();
  return createElement(
    "div",
    null,
    createElement("p", { "data-testid": "mode" }, display.mode),
    createElement("p", { "data-testid": "available" }, display.available.join(",")),
    createElement(
      "button",
      {
        type: "button",
        onClick: () => {
          void display.request("fullscreen").then((mode) => props.answers?.push(mode));
        },
      },
      "go fullscreen",
    ),
  );
}

function ActionsCard() {
  const sendMessage = useSendMessage();
  const modelContext = useModelContext();
  const sampling = useSampling();
  const openLink = useOpenLink();
  const download = useDownloadFile();
  return createElement(
    "div",
    null,
    createElement(
      "p",
      { "data-testid": "supported" },
      [
        `message:${sendMessage.supported}`,
        `context:${modelContext.supported}`,
        `sampling:${sampling.supported}`,
        `link:${openLink.supported}`,
        `download:${download.supported}`,
      ].join(" "),
    ),
    createElement(
      "button",
      {
        type: "button",
        onClick: () => {
          void sendMessage.call({
            role: "user",
            content: [{ type: "text", text: "Next lesson, please" }],
          });
          void modelContext.call({ content: [{ type: "text", text: "Lesson 3 is open" }] });
          void sampling.call({
            messages: [{ role: "user", content: { type: "text", text: "Translate hola" } }],
            maxTokens: 50,
          });
          void openLink.call({ url: "https://example.com/lesson" });
          void download.call({
            contents: [
              {
                type: "resource",
                resource: { uri: "file:///lesson.txt", mimeType: "text/plain", text: "Hola" },
              },
            ],
          });
        },
      },
      "act",
    ),
  );
}

describe("useDisplayMode (T7e3)", () => {
  it("useDisplayMode requests fullscreen from the host and its mode follows the host context after a granted request", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const answers: McpUiDisplayMode[] = [];
    renderUnderHost(host, createElement(DisplayCard, { answers }));
    await waitFor(() => {
      expect(screen.getByTestId("available").textContent).toBe("inline,fullscreen");
    });
    expect(screen.getByTestId("mode").textContent).toBe("inline");

    fireEvent.click(screen.getByText("go fullscreen"));

    await waitFor(() => {
      expect(screen.getByTestId("mode").textContent).toBe("fullscreen");
    });
    expect(requests.displayModes).toEqual(["fullscreen"]);
    expect(answers).toEqual(["fullscreen"]);
  });

  it("useDisplayMode keeps its mode when the host refuses", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const asked: string[] = [];
    // Claude's refusal: the current mode comes back and the context doesn't change.
    host.bridge.onrequestdisplaymode = async ({ mode }) => {
      asked.push(mode);
      return { mode: "inline" };
    };
    const answers: McpUiDisplayMode[] = [];
    renderUnderHost(host, createElement(DisplayCard, { answers }));
    await waitFor(() => {
      expect(screen.getByTestId("available").textContent).toBe("inline,fullscreen");
    });

    fireEvent.click(screen.getByText("go fullscreen"));

    await waitFor(() => {
      expect(answers).toEqual(["inline"]);
    });
    expect(asked).toEqual(["fullscreen"]);
    expect(screen.getByTestId("mode").textContent).toBe("inline");
  });

  it("useDisplayMode's mode follows the host context, not the resolved promise", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    // Grants and answers, but never announces the move: the context still says inline.
    host.bridge.onrequestdisplaymode = async () => ({ mode: "fullscreen" });
    const answers: McpUiDisplayMode[] = [];
    renderUnderHost(host, createElement(DisplayCard, { answers }));
    await waitFor(() => {
      expect(screen.getByTestId("available").textContent).toBe("inline,fullscreen");
    });

    fireEvent.click(screen.getByText("go fullscreen"));
    await waitFor(() => {
      expect(answers).toEqual(["fullscreen"]);
    });
    expect(screen.getByTestId("mode").textContent).toBe("inline");

    // The host's own notification is what moves it.
    host.setHostContext({ ...HOST_CONTEXT, displayMode: "fullscreen" });
    await waitFor(() => {
      expect(screen.getByTestId("mode").textContent).toBe("fullscreen");
    });
  });

  it("useDisplayMode defaults to inline with nothing available before the handshake", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const seen: string[] = [];
    renderUnderHost(host, createElement(DisplayProbe, { seen }));

    expect(seen[0]).toBe("inline|");
    await waitFor(() => {
      expect(seen.at(-1)).toBe("inline|inline,fullscreen");
    });
  });
});

describe("the action hooks (T7e3)", () => {
  it("an action hook mounted before the handshake reports supported: true after it", async () => {
    const host = await createTestHost({ capabilities: { serverTools: {}, message: { text: {} } } });
    const seen: boolean[] = [];
    renderUnderHost(host, createElement(SupportProbe, { seen }));

    // The first render happens before ui/initialize is answered: the host has declared nothing yet.
    expect(seen[0]).toBe(false);
    // The handshake re-renders the hook with the host's answer.
    await waitFor(() => {
      expect(seen.at(-1)).toBe(true);
    });
  });

  it("useModelContext sends ui/update-model-context, supported from updateModelContext", async () => {
    const host = await createTestHost({
      capabilities: { serverTools: {}, updateModelContext: { text: {} } },
    });
    const requests = recordActions(host);
    renderUnderHost(host, createElement(ContextCard));
    await waitFor(() => {
      expect(screen.getByText("context:true")).toBeDefined();
    });

    fireEvent.click(screen.getByText("context:true"));

    await waitFor(() => {
      expect(requests.modelContexts).toEqual([
        { content: [{ type: "text", text: "Lesson 3 is open" }] },
      ]);
    });
    expect(host.received).toContain("ui/update-model-context");
  });

  it("useSendMessage, useSampling, useOpenLink and useDownloadFile report supported from the host's capabilities and reach the host", async () => {
    const host = await createTestHost({
      capabilities: {
        serverTools: {},
        message: { text: {} },
        sampling: {},
        openLinks: {},
        downloadFile: {},
      },
    });
    const requests = recordActions(host);
    renderUnderHost(host, createElement(ActionsCard));
    await waitFor(() => {
      expect(screen.getByTestId("supported").textContent).toBe(
        "message:true context:false sampling:true link:true download:true",
      );
    });

    fireEvent.click(screen.getByText("act"));

    await waitFor(() => {
      expect(requests.downloads).toHaveLength(1);
    });
    expect(requests.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Next lesson, please" }] },
    ]);
    expect(requests.samplings).toEqual([
      {
        messages: [{ role: "user", content: { type: "text", text: "Translate hola" } }],
        maxTokens: 50,
      },
    ]);
    expect(requests.links).toEqual([{ url: "https://example.com/lesson" }]);
    expect(requests.downloads).toEqual([
      {
        contents: [
          {
            type: "resource",
            resource: { uri: "file:///lesson.txt", mimeType: "text/plain", text: "Hola" },
          },
        ],
      },
    ]);
  });

  it("the action hooks report supported: false when the host declared nothing, and call still reaches the host", async () => {
    const host = await createTestHost();
    const requests = recordActions(host);
    renderUnderHost(host, createElement(ActionsCard));
    await waitFor(() => {
      expect(host.received).toContain("ui/notifications/initialized");
    });
    await waitFor(() => {
      expect(screen.getByTestId("supported").textContent).toBe(
        "message:false context:false sampling:false link:false download:false",
      );
    });

    // supported only says what the host declared (a host on the stable spec may support a request
    // without declaring it), so call is always callable.
    fireEvent.click(screen.getByText("act"));

    await waitFor(() => {
      expect(requests.messages).toHaveLength(1);
    });
    await waitFor(() => {
      expect(requests.modelContexts).toHaveLength(1);
    });
    expect(requests.links).toHaveLength(1);
  });
});

describe("useSafeArea (T7e3)", () => {
  it("useSafeArea returns the host's insets with the mobile top gap", async () => {
    const context: McpUiHostContext = {
      platform: "mobile",
      displayMode: "fullscreen",
      availableDisplayModes: ["inline", "fullscreen"],
      safeAreaInsets: { top: 10, right: 2, bottom: 34, left: 3 },
    };
    const host = await createTestHost({ hostContext: context });
    renderUnderHost(host, createElement(AreaCard));

    await waitFor(() => {
      expect(screen.getByTestId("area").textContent).toBe("56 2 34 3");
    });

    // Back inline: the host's insets, without the gap.
    host.setHostContext({ ...context, displayMode: "inline" });
    await waitFor(() => {
      expect(screen.getByTestId("area").textContent).toBe("10 2 34 3");
    });
  });
});

/** Shows each action hook's `supported`, in a fixed order. */
function SupportedCard() {
  const flags = [
    ["message", useSendMessage().supported],
    ["context", useModelContext().supported],
    ["sampling", useSampling().supported],
    ["link", useOpenLink().supported],
    ["download", useDownloadFile().supported],
  ] as const;
  return createElement(
    "p",
    { "data-testid": "flags" },
    flags.map(([name, supported]) => `${name}:${supported}`).join(" "),
  );
}

type Resolution = { resolved?: McpUiDisplayMode; modeAtResolution?: string | null };

/** Records the hook's mode on screen at the moment a fullscreen request resolves. */
function ResolutionCard(props: { seen: Resolution }) {
  const display = useDisplayMode();
  return createElement(
    "div",
    null,
    createElement("p", { "data-testid": "mode" }, display.mode),
    createElement(
      "button",
      {
        type: "button",
        onClick: async () => {
          props.seen.resolved = await display.request("fullscreen");
          props.seen.modeAtResolution = screen.getByTestId("mode").textContent;
        },
      },
      "go",
    ),
  );
}

describe("each action hook reads its own capability (L66)", () => {
  it("only sampling and downloadFile declared: useSampling and useDownloadFile are supported, the rest are not", async () => {
    const host = await createTestHost({
      capabilities: { serverTools: {}, sampling: {}, downloadFile: {} },
    });
    renderUnderHost(host, createElement(SupportedCard));

    await waitFor(() => {
      expect(screen.getByTestId("flags").textContent).toBe(
        "message:false context:false sampling:true link:false download:true",
      );
    });
  });

  it("only message, openLinks and updateModelContext declared: useSendMessage, useOpenLink and useModelContext are supported, the rest are not", async () => {
    const host = await createTestHost({
      capabilities: {
        serverTools: {},
        message: { text: {} },
        openLinks: {},
        updateModelContext: { text: {} },
      },
    });
    renderUnderHost(host, createElement(SupportedCard));

    await waitFor(() => {
      expect(screen.getByTestId("flags").textContent).toBe(
        "message:true context:true sampling:false link:true download:false",
      );
    });
  });
});

describe("each action hook reads only its own capability, one at a time (L66)", () => {
  const CASES = [
    [
      "message",
      { message: { text: {} } },
      "message:true context:false sampling:false link:false download:false",
    ],
    [
      "updateModelContext",
      { updateModelContext: { text: {} } },
      "message:false context:true sampling:false link:false download:false",
    ],
    [
      "sampling",
      { sampling: {} },
      "message:false context:false sampling:true link:false download:false",
    ],
    [
      "openLinks",
      { openLinks: {} },
      "message:false context:false sampling:false link:true download:false",
    ],
    [
      "downloadFile",
      { downloadFile: {} },
      "message:false context:false sampling:false link:false download:true",
    ],
  ] as const;

  it("a host declaring a single capability makes exactly that action's hook supported", async () => {
    for (const [capability, declared, expected] of CASES) {
      const host = await createTestHost({ capabilities: { serverTools: {}, ...declared } });
      renderUnderHost(host, createElement(SupportedCard));

      await waitFor(() => {
        expect(screen.getByTestId("flags").textContent, capability).toBe(expected);
      });
      cleanup();
    }
  });
});

describe("useDisplayMode and the widget's declared displayModes (L66)", () => {
  it("useDisplayMode().available is narrowed to the declared displayModes, and request refuses the rest", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const answers: McpUiDisplayMode[] = [];
    render(
      createElement(
        WidgetProvider,
        { name: "lesson", transport: host.transport, displayModes: ["inline"] },
        createElement(DisplayCard, { answers }),
      ),
    );
    await waitFor(() => {
      expect(host.received).toContain("ui/notifications/initialized");
    });
    await waitFor(() => {
      expect(screen.getByTestId("available").textContent).toBe("inline");
    });

    fireEvent.click(screen.getByText("go fullscreen"));

    await waitFor(() => {
      expect(answers).toEqual(["inline"]);
    });
    expect(requests.displayModes).toEqual([]);
    expect(screen.getByTestId("mode").textContent).toBe("inline");
  });

  it("useDisplayMode().available follows the served page's display modes under a WidgetProvider without displayModes (S4)", async () => {
    serveDisplayModes(["inline"]);
    const host = await createTestHost({
      hostContext: HOST_CONTEXT,
      resourceUi: { availableDisplayModes: ["inline"] },
    });
    const requests = recordActions(host);
    const answers: McpUiDisplayMode[] = [];
    renderUnderHost(host, createElement(DisplayCard, { answers }));
    await waitFor(() => {
      expect(host.received).toContain("ui/notifications/initialized");
    });
    await waitFor(() => {
      expect(screen.getByTestId("available").textContent).toBe("inline");
    });

    fireEvent.click(screen.getByText("go fullscreen"));

    await waitFor(() => {
      expect(answers).toEqual(["inline"]);
    });
    expect(requests.displayModes).toEqual([]);
    expect(screen.getByTestId("mode").textContent).toBe("inline");
  });

  it("after await request('fullscreen') resolves, the mode follows once the host's context change lands", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const seen: Resolution = {};
    renderUnderHost(host, createElement(ResolutionCard, { seen }));
    await waitFor(() => {
      expect(host.received).toContain("ui/notifications/initialized");
    });

    fireEvent.click(screen.getByText("go"));
    await waitFor(() => {
      expect(seen.resolved).toBe("fullscreen");
    });

    // The host answers first and announces the move after (as Claude does), so the answer is the truth
    // at resolution and the hook's mode, which follows the context, is still inline at that instant.
    expect(seen.modeAtResolution).toBe("inline");
    await waitFor(() => {
      expect(screen.getByTestId("mode").textContent).toBe("fullscreen");
    });
  });
});

describe("useSendMessage needs the text modality (S6)", () => {
  it("useSendMessage reports supported: false when the host's message capability has no text (message: { image: {} }), and call still reaches the host", async () => {
    // openLinks is declared only to tell the answered handshake apart from the first render.
    const host = await createTestHost({
      capabilities: { serverTools: {}, message: { image: {} }, openLinks: {} },
    });
    const requests = recordActions(host);
    renderUnderHost(host, createElement(ActionsCard));
    await waitFor(() => {
      expect(screen.getByTestId("supported").textContent).toContain("link:true");
    });

    expect(screen.getByTestId("supported").textContent).toBe(
      "message:false context:false sampling:false link:true download:false",
    );

    fireEvent.click(screen.getByText("act"));

    await waitFor(() => {
      expect(requests.messages).toEqual([
        { role: "user", content: [{ type: "text", text: "Next lesson, please" }] },
      ]);
    });
  });

  it("useSendMessage reports supported: true when the host's message capability declares text beside other modalities", async () => {
    const host = await createTestHost({
      capabilities: { serverTools: {}, message: { image: {}, text: {} } },
    });
    renderUnderHost(host, createElement(SupportedCard));

    await waitFor(() => {
      expect(screen.getByTestId("flags").textContent).toBe(
        "message:true context:false sampling:false link:false download:false",
      );
    });
  });

  it("useModelContext stays supported when updateModelContext declares no text (S6: it doesn't change)", async () => {
    const host = await createTestHost({
      capabilities: { serverTools: {}, updateModelContext: { image: {} } },
    });
    renderUnderHost(host, createElement(SupportedCard));

    await waitFor(() => {
      expect(screen.getByTestId("flags").textContent).toBe(
        "message:false context:true sampling:false link:false download:false",
      );
    });
  });
});
