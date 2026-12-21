// The host side of a widget test: a real ext-apps AppBridge linked to the view's transport through
// InMemoryTransport. ext-apps ships no test utility; its own tests connect an App to an AppBridge
// the same way. Test-only, not published (docs: `### The widget runtime on ext-apps`, "Driving a host in tests").

import {
  type CallToolRequest,
  type CallToolResult,
  InMemoryTransport,
  type Transport,
} from "@modelcontextprotocol/client";
import type { McpUiDisplayMode, McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
import {
  AppBridge,
  getViewDisplayModes,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps/app-bridge";

export interface TestHost {
  /** Send with bridge.sendToolInput / sendToolInputPartial / sendToolResult / setHostContext; answer with bridge.on*. */
  bridge: AppBridge;
  /** The view's end: createWidget(...).connect(host.transport) or <WidgetProvider transport={host.transport}>. */
  transport: Transport;
  /** Settles on the bridge's "initialized" event, so tests keep bridge.oninitialized free. */
  initialized: Promise<void>;
  /** Every tools/call the view sent, in order. */
  calls: CallToolRequest["params"][];
  /**
   * Replaces the host context the host keeps (one context, T7e3): sends host-context-changed with
   * what changed, and what a later granted display mode re-sends starts from it.
   */
  setHostContext(context: McpUiHostContext): void;
  /** The method of every request or notification the view sent, in order (test addition: lets a test count ui/initialize). */
  received: string[];
}

export interface TestHostOptions {
  capabilities?: McpUiHostCapabilities;
  hostContext?: McpUiHostContext;
  callTool?: (params: CallToolRequest["params"]) => CallToolResult | Promise<CallToolResult>;
  /** The widget resource's `_meta.ui`, as a host read it from resources/read. Its availableDisplayModes, when set, are the view's declared modes. */
  resourceUi?: McpUiResourceMeta;
}

const defer = (fn: () => void): void => {
  (globalThis as unknown as { setImmediate: (fn: () => void) => void }).setImmediate(fn);
};

export async function createTestHost(options: TestHostOptions = {}): Promise<TestHost> {
  const hostContext = options.hostContext ?? {};
  const bridge = new AppBridge(
    null,
    { name: "test-host", version: "0.0.0" },
    options.capabilities ?? { serverTools: {} },
    { hostContext },
  );
  const [viewTransport, hostTransport] = InMemoryTransport.createLinkedPair();
  const calls: CallToolRequest["params"][] = [];
  const received: string[] = [];

  const initialized = new Promise<void>((resolve) => {
    bridge.addEventListener("initialized", () => resolve());
  });

  bridge.oncalltool = async (params) => {
    calls.push(params);
    if (options.callTool) {
      return options.callTool(params);
    }
    return {
      isError: true,
      content: [{ type: "text", text: `${params.name} is not implemented by the test host` }],
    };
  };

  // Like a draft host: a mode the host context offers (and the view declared, when it declared any, from the
  // resource's _meta.ui first, else its capabilities) is granted
  // and announced with host-context-changed after the answer; any other mode answers the current one. Tests replace it
  // to refuse. The host keeps one context: setHostContext below updates the one a grant re-sends.
  let current: McpUiHostContext = hostContext;
  bridge.onrequestdisplaymode = async ({ mode }) => {
    const declared = getViewDisplayModes(options.resourceUi, bridge.getAppCapabilities());
    if (current.availableDisplayModes?.includes(mode) && (!declared || declared.includes(mode))) {
      current = { ...current, displayMode: mode };
      // As Claude does, the view moves and then receives the context change: the answer goes out first,
      // the host-context-changed notification follows on a later macrotask (not a timer a test fakes).
      const moved = current;
      defer(() => bridge.setHostContext(moved));
      return { mode };
    }
    return { mode: current.displayMode ?? "inline" };
  };

  await bridge.connect(hostTransport);
  const deliver = hostTransport.onmessage;
  hostTransport.onmessage = (message, extra) => {
    if ("method" in message) {
      received.push(message.method);
    }
    deliver?.(message, extra);
  };

  return {
    bridge,
    transport: viewTransport,
    initialized,
    calls,
    received,
    setHostContext(context) {
      current = context;
      bridge.setHostContext(context);
    },
  };
}

/**
 * Puts the element the server serves for `modes` in document.head, as withDisplayModes would. Returns a
 * function that removes it.
 */
export function serveDisplayModes(modes: readonly McpUiDisplayMode[]): () => void {
  const element = document.createElement("meta");
  element.setAttribute("name", "hitch-display-modes");
  element.setAttribute("content", modes.join(" "));
  document.head.prepend(element);
  return () => element.remove();
}

interface NodeProcessLike {
  on(event: "unhandledRejection", listener: (reason: unknown) => void): void;
  off(event: "unhandledRejection", listener: (reason: unknown) => void): void;
}

/**
 * Collects the promise rejections nobody handled while it is running. The widget tsconfig has no Node
 * types, so process and setImmediate are reached through globalThis.
 */
export function trackUnhandledRejections(): { reasons: unknown[]; stop(): void } {
  const nodeProcess = (globalThis as unknown as { process: NodeProcessLike }).process;
  const reasons: unknown[] = [];
  const record = (reason: unknown) => {
    reasons.push(reason);
  };
  nodeProcess.on("unhandledRejection", record);
  return { reasons, stop: () => nodeProcess.off("unhandledRejection", record) };
}

/** Lets pending microtasks and the runtime's unhandled-rejection check run. Not affected by fake timers. */
export function nextMacrotask(): Promise<void> {
  const setImmediateFn = (globalThis as unknown as { setImmediate: (fn: () => void) => void })
    .setImmediate;
  return new Promise((resolve) => setImmediateFn(resolve));
}

/** What the host's action handlers received, in order (T7e3). */
export interface ActionRequests {
  messages: unknown[];
  modelContexts: unknown[];
  samplings: unknown[];
  links: unknown[];
  downloads: unknown[];
  displayModes: string[];
}

/**
 * Installs answering handlers for the five actions and wraps the host's display-mode handler to
 * record what it was asked. Each action answers success (sampling answers a fixed assistant text).
 */
export function recordActions(host: TestHost): ActionRequests {
  const requests: ActionRequests = {
    messages: [],
    modelContexts: [],
    samplings: [],
    links: [],
    downloads: [],
    displayModes: [],
  };
  const { bridge } = host;
  bridge.onmessage = async (params) => {
    requests.messages.push(params);
    return {};
  };
  bridge.onupdatemodelcontext = async (params) => {
    requests.modelContexts.push(params);
    return {};
  };
  bridge.oncreatesamplingmessage = async (params) => {
    requests.samplings.push(params);
    return { model: "test-model", role: "assistant", content: { type: "text", text: "Hola" } };
  };
  bridge.onopenlink = async (params) => {
    requests.links.push(params);
    return {};
  };
  bridge.ondownloadfile = async (params) => {
    requests.downloads.push(params);
    return {};
  };
  const answer = bridge.onrequestdisplaymode;
  bridge.onrequestdisplaymode = async (params, extra) => {
    requests.displayModes.push(params.mode);
    if (!answer) {
      throw new Error("the test host has no display-mode handler");
    }
    return answer(params, extra);
  };
  return requests;
}
