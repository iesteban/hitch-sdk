// What a card does on the host, as hooks. Reactivity only (A1): each hook reads the host context or the
// host's capabilities, so it re-renders when the handshake or a context change lands, and calls the
// widget client, which waits for the handshake (docs/sdk-design.md §15.3).

import type { App, McpUiDisplayMode, McpUiHostCapabilities } from "@modelcontextprotocol/ext-apps";
import type { WidgetActionName } from "../widget/index";
import { useWidget } from "./provider";
import { useHostCapabilities, useHostContext } from "./state-hooks";

/** A host feature that may not be available. `supported`: the host declared the capability (for `useSendMessage`, its `text` modality). `call` is always callable: an unsupported host answers with its own error. */
export interface Optional<F> {
  supported: boolean;
  call: F;
}

export interface UseDisplayMode {
  /** The host context's display mode, `"inline"` without one: it changes once the host moves the view. */
  mode: McpUiDisplayMode;
  /** The modes the host offers, narrowed to the widget's display modes (the list its server declares in `app.widget`, else the `displayModes` prop of `WidgetProvider`) when it has them; empty before the handshake. */
  available: McpUiDisplayMode[];
  /** Resolves with the mode the host returned, which can differ from the one requested (a refusal returns the current one). A list asks for the first mode the host offers. */
  request(mode: McpUiDisplayMode | readonly McpUiDisplayMode[]): Promise<McpUiDisplayMode>;
}

export function useDisplayMode(): UseDisplayMode {
  const widget = useWidget();
  const context = useHostContext(); // subscribes: re-renders when the host context changes
  return {
    mode: context?.displayMode ?? "inline",
    available: widget.getAvailableDisplayModes(),
    request: widget.requestDisplayMode,
  };
}

function useOptionalAction<K extends WidgetActionName>(
  name: K,
  capability: keyof McpUiHostCapabilities,
): Optional<App[K]> {
  const widget = useWidget();
  useHostCapabilities(); // subscribes: re-renders when the handshake lands
  // TypeScript can't resolve the mapped type at a generic key, though it is App[K] by definition.
  const call: App[K] = widget.actions[name] as App[K];
  return { supported: widget.supports(capability), call };
}

/**
 * Asks the host to add a user message to the conversation. `supported` is true only when the host's `message`
 * capability declares `text`, the content this hook is for. Hosts differ: ChatGPT sends it, Claude asks the user
 * to allow it or puts it in the message box, VS Code puts it in the chat input. Call it only from a click or key
 * press. A result without `isError` means the host took the request, not that the message was sent; a rejection
 * can mean the request timed out, not that the host refused. ext-apps' default request timeout is 60 s and may
 * fire while Claude's dialog is still open: pass `{ timeout }` as the second argument.
 */
export function useSendMessage(): Optional<App["sendMessage"]> {
  const { call } = useOptionalAction("sendMessage", "message");
  const supported = useHostCapabilities()?.message?.text !== undefined;
  return { supported, call };
}

/** Tells the model what the widget shows. Each call replaces the previous context. */
export function useModelContext(): Optional<App["updateModelContext"]> {
  return useOptionalAction("updateModelContext", "updateModelContext");
}

/** Asks the host's model for a completion. Not supported by Claude: prefer calling a model from the server. */
export function useSampling(): Optional<App["createSamplingMessage"]> {
  return useOptionalAction("createSamplingMessage", "sampling");
}

export function useOpenLink(): Optional<App["openLink"]> {
  return useOptionalAction("openLink", "openLinks");
}

/** ext-apps' 60 s default timeout may fire while Claude's download dialog is open: pass `{ timeout }`. */
export function useDownloadFile(): Optional<App["downloadFile"]> {
  return useOptionalAction("downloadFile", "downloadFile");
}
