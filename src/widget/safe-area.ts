// The safe area a card lays itself out in: a pure function of the host context (A2).

import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/** Insets in pixels. */
export interface SafeArea {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The least top inset on mobile outside inline mode, in pixels: the host's own controls (a close
 * button, a handle) sit over the view there, and its insets don't always cover them.
 */
export const MOBILE_TOP_GAP = 56;

/**
 * The host's `safeAreaInsets` (zeros when it sent none), with `top` lifted to MOBILE_TOP_GAP outside
 * `"inline"` on mobile. Mobile is `platform === "mobile"`, or `coarsePointer` when the host sent no
 * platform. A context with no `displayMode` counts as inline.
 */
export function safeArea(context: McpUiHostContext, coarsePointer: boolean): SafeArea {
  const { top = 0, right = 0, bottom = 0, left = 0 } = context.safeAreaInsets ?? {};
  const mobile = context.platform === undefined ? coarsePointer : context.platform === "mobile";
  const inline = (context.displayMode ?? "inline") === "inline";
  return { top: mobile && !inline ? Math.max(top, MOBILE_TOP_GAP) : top, right, bottom, left };
}
