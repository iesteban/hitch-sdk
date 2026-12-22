// The widget client: the one ext-apps App of a widget, its handlers, its state store and its connection.
// Only module of the widget side that reads browser globals (`document`, `window.matchMedia`, `console`) (A7).
// What this client adds over ext-apps: docs/sdk-design.md §15.2.

import type { Transport } from "@modelcontextprotocol/client";
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiAppCapabilities,
  type McpUiDisplayMode,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { DISPLAY_MODES_META, parseDisplayModes } from "../core/display-modes";
import type {
  InferToolData,
  InferToolInput,
  InferToolName,
  JsonObject,
  ToolHandle,
} from "../core/types";
import { type SafeArea, safeArea } from "./safe-area";
import { toolData } from "./tool-call";

/** How long a call waits for `connect()` to start before it fails (the widget forgot to connect). */
const CONNECT_GRACE_MS = 5_000;

/**
 * The internal channel from `poll` to `useCallTool` (A6): the hook passes a function under this
 * registry symbol in the options, and `poll` calls it when a call is sent. It returns the callbacks for
 * that call's answer. Not exported, so it isn't public API; src/react/use-call-tool.ts declares the same
 * `Symbol.for` key (a shared module would add a file to the package).
 */
const POLL_CALL_SENT = Symbol.for("@hitchapps/sdk.pollCallSent");

/** poll's floor (a shorter interval floods the host) and ceiling (setInterval and setTimeout overflow past it). */
const MIN_POLL_MS = 1_000;
const MAX_POLL_MS = 2_147_483_647;

const NOT_CONNECTED =
  "@hitchapps/sdk: the widget isn't connected. Call widget.connect() once at startup, or render inside <WidgetProvider>, which connects for you.";

export interface WidgetOptions {
  /** Reported to the host as the view's name. */
  name: string;
  version?: string;
  /**
   * Display modes this widget supports, for a widget whose server doesn't declare them. When the page was served
   * by `app.widget` with `displayModes`, that list is used instead, and a different list here logs a warning.
   * The list is declared to the host as availableDisplayModes and narrows `getAvailableDisplayModes()`. Left out
   * on both sides, the widget declares none and the host decides which modes it offers.
   */
  displayModes?: readonly McpUiDisplayMode[];
  /** Apply the host's theme, style variables, fonts and locale automatically. Default true. */
  applyHostStyles?: boolean;
}

/** The latest values received from the host. */
export interface WidgetState {
  toolInput: JsonObject | undefined;
  /** True while the input is still streaming (partial). */
  toolInputPartial: boolean;
  toolData: JsonObject | undefined;
  hostContext: McpUiHostContext | undefined;
  hostCapabilities: McpUiHostCapabilities | undefined;
  /** True once ui/notifications/initialized was sent. */
  connected: boolean;
  /** Set when connect() failed: the widget can't reach the host until the view reloads. */
  connectionError: Error | undefined;
}

/** The `App` methods that go to the host, each one waiting for the handshake first. */
export type WidgetActionName =
  | "sendMessage"
  | "updateModelContext"
  | "createSamplingMessage"
  | "openLink"
  | "downloadFile";

/** `widget.actions`: the App's methods of the same name, with the same signatures. */
export type WidgetActions = { readonly [K in WidgetActionName]: App[K] };

const ACTION_NAMES: readonly WidgetActionName[] = [
  "sendMessage",
  "updateModelContext",
  "createSamplingMessage",
  "openLink",
  "downloadFile",
];

type PollCallbacks<H extends ToolHandle> = Pick<PollOptions<H>, "onData" | "onError">;

/** What `widget.poll` does with each answer. */
export interface PollOptions<H extends ToolHandle = ToolHandle> {
  /**
   * Milliseconds from one call's answer to the next call: at least 1000 and at most 2147483647, else
   * `poll` throws a `RangeError`. `useCallTool`'s `refetchInterval` is this value.
   */
  intervalMs: number;
  /** A tool result, or `undefined` when the result has no `structuredContent`. */
  onData(data: InferToolData<H> | undefined): void;
  /** A failed call: `ToolCallError` for an `isError` result, the host's error otherwise. Polling goes on. */
  onError(error: Error): void;
}

export type { SafeArea };

export interface Widget {
  /**
   * The underlying ext-apps App, for anything this client doesn't wrap. The client sets
   * `app.onteardown` to stop its polls and answer `{}`. An app that sets its own `onteardown` replaces it,
   * so its handler must stop its polls (the stop functions `poll` returned) and return `{}` itself.
   */
  readonly app: App;
  /**
   * One ui/initialize per widget, and a failure is final: later calls return the first call's promise
   * and ignore their transport. Defaults to a PostMessageTransport to window.parent, as App.connect does.
   */
  connect(transport?: Transport): Promise<void>;
  /**
   * Calls a server tool by name through the host (`tools/call`), once the handshake is done. The handle
   * only types it: `widget.callTool<typeof tool>("tool_name", input)`. Resolves the result's
   * `structuredContent` (or `undefined`), rejects `ToolCallError` when the tool answered `isError`, and
   * rejects with the host's error otherwise.
   */
  callTool<H extends ToolHandle = ToolHandle>(
    name: InferToolName<H>,
    input: InferToolInput<H>,
  ): Promise<InferToolData<H> | undefined>;
  /**
   * Calls a tool once the handshake is done, even while the document is hidden, then `intervalMs`
   * after each answer. A tick is skipped while `document.visibilityState` is `"hidden"` (the browser
   * tab is hidden, not a card scrolled out of view). Throws a `RangeError` before sending anything
   * when `intervalMs` is not a finite number from 1000 to 2147483647. Returns a function that stops
   * it; a result or failure that arrives after that is dropped. `ui/resource-teardown` stops every
   * poll, and a poll started after it does nothing. A failed connect is reported once, then the poll
   * stops.
   */
  poll<H extends ToolHandle = ToolHandle>(
    name: InferToolName<H>,
    input: InferToolInput<H>,
    options: PollOptions<H>,
  ): () => void;
  /**
   * True when the host declared the capability in its ui/initialize answer, not when it will honor a request.
   * `supports("message")` is true for any message capability: before sending text with `actions.sendMessage`, check
   * `getState().hostCapabilities?.message?.text`, as `useSendMessage().supported` does.
   */
  supports(capability: keyof McpUiHostCapabilities): boolean;
  /**
   * Waits for the handshake, then asks the host for the first requested mode in `getAvailableDisplayModes()`.
   * Takes a bare mode (or a list), not ext-apps' `{ mode }`. Resolves the mode the host returned, which can differ: Claude
   * answers with the current mode when it refuses. With none offered it resolves the current mode and sends
   * nothing. Call it from a click handler: Claude refuses `fullscreen` without a recent user gesture.
   */
  requestDisplayMode(
    mode: McpUiDisplayMode | readonly McpUiDisplayMode[],
  ): Promise<McpUiDisplayMode>;
  /**
   * The App's host actions. Each waits for the handshake, then goes out at once (no timer, so a click's
   * user gesture is kept), and rejects when the connection failed.
   */
  readonly actions: WidgetActions;
  /**
   * The modes the host offers (its `availableDisplayModes`, in its order), narrowed to the widget's display modes
   * (the list its server declares in `app.widget`, else the `displayModes` option) when it has them. Empty before
   * the handshake.
   */
  getAvailableDisplayModes(): McpUiDisplayMode[];
  /** The host's safe-area insets in pixels; all zeros before the handshake. */
  getSafeArea(): SafeArea;
  getState(): WidgetState;
  /** Calls `listener` whenever the state changes. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

const initialState: WidgetState = {
  toolInput: undefined,
  toolInputPartial: false,
  toolData: undefined,
  hostContext: undefined,
  hostCapabilities: undefined,
  connected: false,
  connectionError: undefined,
};

/** Settles once the handshake is done; a gate that rejected can be replaced by a fresh one. */
interface Gate {
  promise: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
}

function newGate(): Gate {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A widget nobody uses (StrictMode's discarded client) must not raise an unhandled rejection;
  // callers that await the promise still get the error.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

export function createWidget(options: WidgetOptions): Widget {
  const capabilities: McpUiAppCapabilities = {};
  // The list the server declared in app.widget travels in the served page; it wins over the option.
  const served =
    typeof document === "undefined"
      ? undefined
      : parseDisplayModes(
          document.querySelector(`meta[name="${DISPLAY_MODES_META}"]`)?.getAttribute("content"),
        );
  const declared = served ?? options.displayModes;
  if (declared) {
    // Deprecated in the draft in favor of the resource's _meta.ui.availableDisplayModes, but sent on
    // purpose: a view whose resource sets the list SHOULD declare the same list here (ADR 0049).
    capabilities.availableDisplayModes = [...declared];
  }
  // autoResize is passed explicitly, so size reporting stays on whatever ext-apps' default becomes.
  // webMcpBridge (ext-apps 2.1+) is explicit for the same reason: tools the page registers on
  // document.modelContext are served to the host over tools/list and tools/call, and connect()
  // declares the tools capability only when the page has some (ADR 0049).
  const app = new App({ name: options.name, version: options.version ?? "0.0.0" }, capabilities, {
    autoResize: true,
    webMcpBridge: true,
  });
  const applyHostStyles = options.applyHostStyles ?? true;
  const listeners = new Set<() => void>();
  let state = initialState;
  let connecting: Promise<void> | undefined;
  let gate = newGate();
  let graceExpired = false;

  function setState(patch: Partial<WidgetState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener();
    }
  }

  function applyStyles(context: McpUiHostContext | undefined): void {
    if (!applyHostStyles || !context) {
      return;
    }
    if (context.theme) {
      applyDocumentTheme(context.theme);
    }
    if (context.styles?.variables) {
      applyHostStyleVariables(context.styles.variables);
    }
    if (context.styles?.css?.fonts) {
      applyHostFonts(context.styles.css.fonts);
    }
    if (context.locale) {
      document.documentElement.lang = context.locale;
    }
  }

  function currentSafeArea(context: McpUiHostContext | undefined): SafeArea {
    const coarsePointer = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    return safeArea(context ?? {}, coarsePointer);
  }

  // Hitch's own layout values, not the host's look: set whatever applyHostStyles says.
  function applySafeAreaVariables(context: McpUiHostContext | undefined): void {
    const area = currentSafeArea(context);
    const style = document.documentElement.style;
    style.setProperty("--hitch-safe-top", `${area.top}px`);
    style.setProperty("--hitch-safe-right", `${area.right}px`);
    style.setProperty("--hitch-safe-bottom", `${area.bottom}px`);
    style.setProperty("--hitch-safe-left", `${area.left}px`);
  }

  // Handlers go through addEventListener, so `widget.app.on*` stays the app's, and they are registered
  // before any connect: ext-apps warns about a one-shot event whose first handler comes after the handshake.
  app.addEventListener("toolinput", (params) => {
    setState({ toolInput: params.arguments as JsonObject | undefined, toolInputPartial: false });
  });
  app.addEventListener("toolinputpartial", (params) => {
    setState({ toolInput: params.arguments as JsonObject | undefined, toolInputPartial: true });
  });
  app.addEventListener("toolresult", (result) => {
    const data = result.isError ? undefined : (result.structuredContent as JsonObject | undefined);
    setState({ toolData: data });
  });
  app.addEventListener("hostcontextchanged", () => {
    // The update is partial; the App holds the merged context.
    const hostContext = app.getHostContext();
    applyStyles(hostContext);
    applySafeAreaVariables(hostContext);
    setState({ hostContext });
  });

  // Every active poll's stop function; the host's teardown stops them all (M5).
  const stopPolls = new Set<() => void>();
  let tornDown = false;
  app.onteardown = async () => {
    tornDown = true;
    for (const stop of [...stopPolls]) {
      stop();
    }
    return {};
  };

  const grace = setTimeout(() => {
    if (!connecting) {
      graceExpired = true;
      gate.reject(new Error(NOT_CONNECTED));
    }
  }, CONNECT_GRACE_MS);

  // Logged from connect(), which runs once, so createWidget has no side effect and the warning comes once.
  function warnIfOptionDiffers(): void {
    const option = options.displayModes;
    if (!served || !option) return;
    if (
      option.every((mode) => served.includes(mode)) &&
      served.every((mode) => option.includes(mode))
    )
      return;
    console.warn(
      `@hitchapps/sdk: the widget "${options.name}" was given displayModes ${JSON.stringify(option)}, but its server declares ${JSON.stringify(served)} in app.widget; it uses the server's list. Remove displayModes from WidgetProvider or createWidget, or make it match.`,
    );
  }

  async function doConnect(transport: Transport | undefined): Promise<void> {
    clearTimeout(grace);
    warnIfOptionDiffers();
    if (graceExpired) {
      // Calls made after the grace wait on this handshake, not on the rejected gate.
      gate = newGate();
    }
    try {
      await app.connect(transport);
    } catch (cause) {
      const error = toError(cause);
      setState({ connectionError: error });
      console.error(`@hitchapps/sdk: the widget couldn't connect to the host: ${error.message}`);
      gate.reject(error);
      throw error;
    }
    const hostContext = app.getHostContext();
    applyStyles(hostContext);
    applySafeAreaVariables(hostContext);
    setState({
      connected: true,
      hostCapabilities: app.getHostCapabilities(),
      hostContext,
    });
    gate.resolve();
  }

  async function callTool<H extends ToolHandle = ToolHandle>(
    name: InferToolName<H>,
    input: InferToolInput<H>,
    // Internal, not in the Widget type: useCallTool numbers a call when it is sent (A6), like a poll's.
    channel?: { [POLL_CALL_SENT]?: () => void },
  ): Promise<InferToolData<H> | undefined> {
    // Waits for the handshake; once connected the gate is settled, so the request goes out at once.
    await gate.promise;
    channel?.[POLL_CALL_SENT]?.();
    return sendTool<H>(name, input);
  }

  async function sendTool<H extends ToolHandle = ToolHandle>(
    name: InferToolName<H>,
    input: InferToolInput<H>,
  ): Promise<InferToolData<H> | undefined> {
    const result = await app.callServerTool({
      name,
      arguments: input as Record<string, unknown> | undefined,
    });
    return toolData(name, result) as InferToolData<H> | undefined;
  }

  function getAvailableDisplayModes(): McpUiDisplayMode[] {
    const offered = state.hostContext?.availableDisplayModes ?? [];
    return declared ? offered.filter((mode) => declared.includes(mode)) : [...offered];
  }

  async function requestDisplayMode(
    mode: McpUiDisplayMode | readonly McpUiDisplayMode[],
  ): Promise<McpUiDisplayMode> {
    // The host's real list is only known after the handshake.
    await gate.promise;
    const context = app.getHostContext();
    const offered = getAvailableDisplayModes();
    const requested = typeof mode === "string" ? [mode] : mode;
    const chosen = requested.find((candidate) => offered.includes(candidate));
    if (chosen === undefined) {
      return context?.displayMode ?? "inline";
    }
    return (await app.requestDisplayMode({ mode: chosen })).mode;
  }

  // One cast: TypeScript can't carry an overloaded method's signature through a generic wrapper.
  const actions = Object.fromEntries(
    ACTION_NAMES.map((name) => [
      name,
      async (...args: unknown[]) => {
        await gate.promise;
        return (app[name] as (...params: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as WidgetActions;

  return {
    app,
    connect(transport) {
      connecting ??= doConnect(transport);
      return connecting;
    },
    callTool,
    poll<H extends ToolHandle = ToolHandle>(
      name: InferToolName<H>,
      input: InferToolInput<H>,
      pollOptions: PollOptions<H>,
    ): () => void {
      const { intervalMs } = pollOptions;
      if (!Number.isFinite(intervalMs) || intervalMs < MIN_POLL_MS || intervalMs > MAX_POLL_MS) {
        throw new RangeError(
          `@hitchapps/sdk: poll's intervalMs is ${intervalMs}; it must be a number from ${MIN_POLL_MS} to ${MAX_POLL_MS} (milliseconds). Call the function poll returns to stop polling.`,
        );
      }
      if (tornDown) {
        return () => {};
      }
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = (): void => {
        stopped = true;
        clearTimeout(timer);
        stopPolls.delete(stop);
      };
      // The next call is due intervalMs after this one's answer, so calls never overlap.
      const schedule = (): void => {
        timer = setTimeout(() => {
          // Hidden means the browser tab; the first call ignores it.
          if (document.visibilityState === "hidden") {
            schedule();
          } else {
            void run();
          }
        }, intervalMs);
      };
      const run = async (): Promise<void> => {
        let callbacks: PollCallbacks<H> = pollOptions;
        let report: () => void;
        let final = false;
        try {
          await gate.promise;
          if (stopped) {
            return;
          }
          // The hook numbers the call here, when it is sent (A6).
          callbacks =
            (pollOptions as { [POLL_CALL_SENT]?: () => PollCallbacks<H> })[POLL_CALL_SENT]?.() ??
            pollOptions;
          const answered = callbacks;
          const data = await sendTool<H>(name, input);
          report = () => answered.onData(data);
        } catch (cause) {
          const error = toError(cause);
          // A failed connect is final: report it once and stop.
          final = error === state.connectionError;
          const failed = callbacks;
          report = () => failed.onError(error);
        }
        if (stopped) {
          return;
        }
        try {
          report();
        } catch (cause) {
          // The caller's handler threw: that is not a tool failure, and nobody awaits this promise.
          console.error("@hitchapps/sdk: a poll callback threw:", cause);
        }
        if (final) {
          stop();
        } else if (!stopped) {
          schedule();
        }
      };
      stopPolls.add(stop);
      void run();
      return stop;
    },
    supports(capability) {
      return app.getHostCapabilities()?.[capability] !== undefined;
    },
    requestDisplayMode,
    getAvailableDisplayModes,
    actions,
    getSafeArea() {
      return currentSafeArea(state.hostContext);
    },
    getState() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
