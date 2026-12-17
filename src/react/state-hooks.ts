// What the host sends, as hooks: each one reads the widget client's state store (reactivity only, A1).

import type { McpUiHostCapabilities, McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useMemo, useSyncExternalStore } from "react";
import type { InferToolData, InferToolInput, ToolHandle } from "../core/types";
import type { SafeArea, WidgetState } from "../widget/index";
import { useWidget } from "./provider";

/**
 * While partial, any field may be missing; the type makes only top-level fields optional (Partial is
 * shallow), so check nested ones too: "MUST NOT rely on partial arguments for critical operations".
 */
export type ToolInputState<H extends ToolHandle = ToolHandle> =
  | { partial: false; input: InferToolInput<H> | undefined }
  | { partial: true; input: Partial<InferToolInput<H>> };

function useWidgetState(): WidgetState {
  const widget = useWidget();
  return useSyncExternalStore(widget.subscribe, widget.getState);
}

/** The tool's arguments, including partial arguments while they stream. Narrow on `partial`. */
export function useToolInput<H extends ToolHandle = ToolHandle>(): ToolInputState<H> {
  const { toolInput, toolInputPartial } = useWidgetState();
  return toolInputPartial
    ? { partial: true, input: (toolInput ?? {}) as Partial<InferToolInput<H>> }
    : { partial: false, input: toolInput as InferToolInput<H> | undefined };
}

/** The tool's `data`, typed from its handle: `useToolResult<typeof nextLesson>()`. */
export function useToolResult<H extends ToolHandle>(): InferToolData<H> | undefined {
  return useWidgetState().toolData as InferToolData<H> | undefined;
}

/** Theme, locale, time zone, platform, display mode, container size and safe area. */
export function useHostContext(): McpUiHostContext | undefined {
  return useWidgetState().hostContext;
}

/** What the host declared in its ui/initialize answer; undefined until the handshake is done. */
export function useHostCapabilities(): McpUiHostCapabilities | undefined {
  return useWidgetState().hostCapabilities;
}

/**
 * Safe-area insets in pixels, with a minimum top gap on mobile outside inline mode. The same values
 * as the `--hitch-safe-*` CSS variables, for layout in JavaScript.
 */
export function useSafeArea(): SafeArea {
  // Reading the widget's state subscribes the hook: it re-renders on a host-context change.
  const widget = useWidget();
  useWidgetState();
  const { top, right, bottom, left } = widget.getSafeArea();
  // getSafeArea returns a new object each call; the same four values keep one identity.
  return useMemo(() => ({ top, right, bottom, left }), [top, right, bottom, left]);
}
