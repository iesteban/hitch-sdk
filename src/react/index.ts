// @hitchapps/sdk/react: React bindings for the widget client. Mirrors @modelcontextprotocol/ext-apps/react (ADR 0001).
// The hooks add reactivity only; all logic lives in the widget client (docs/sdk-design.md §15.3).

import {
  useAutoResize as extAppsUseAutoResize,
  useDocumentTheme as extAppsUseDocumentTheme,
  useHostFonts as extAppsUseHostFonts,
  useHostStyles as extAppsUseHostStyles,
  useHostStyleVariables as extAppsUseHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";

export {
  type Optional,
  type UseDisplayMode,
  useDisplayMode,
  useDownloadFile,
  useModelContext,
  useOpenLink,
  useSampling,
  useSendMessage,
} from "./actions";
export { useWidget, WidgetProvider, type WidgetProviderProps } from "./provider";
export {
  type ToolInputState,
  useHostCapabilities,
  useHostContext,
  useSafeArea,
  useToolInput,
  useToolResult,
} from "./state-hooks";
export {
  type CallOutcome,
  type UseCallTool,
  type UseCallToolOptions,
  useCallTool,
} from "./use-call-tool";

// ext-apps' `useApp` is not re-exported: it builds and connects an App of its own, a second
// ui/initialize from the same iframe. `useWidget().app` is the one App, already connected.
// The hooks below take an App and open no connection.

/**
 * Applies the host's theme, style variables and fonts. Only with `applyHostStyles: false`:
 * WidgetProvider already applies the host's styles. Call it as
 * `useHostStyles(useWidget().app, useHostContext())`: ext-apps' `app?.getHostContext()` form reads
 * `undefined` on the first render under WidgetProvider.
 */
export const useHostStyles = extAppsUseHostStyles;

/**
 * Applies the host's style variables. Only with `applyHostStyles: false`: WidgetProvider already does.
 * Call it as `useHostStyleVariables(useWidget().app, useHostContext())`.
 */
export const useHostStyleVariables = extAppsUseHostStyleVariables;

/**
 * Applies the host's fonts. Only with `applyHostStyles: false`: WidgetProvider already does.
 * Call it as `useHostFonts(useWidget().app, useHostContext())`.
 */
export const useHostFonts = extAppsUseHostFonts;

/** The document's theme: the one WidgetProvider applied from the host's context. */
export const useDocumentTheme = extAppsUseDocumentTheme;

/** Not needed under WidgetProvider: the widget client reports size changes. */
export const useAutoResize = extAppsUseAutoResize;
