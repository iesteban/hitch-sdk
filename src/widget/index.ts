// @hitchapps/sdk (root): runs in the host's iframe. Mirrors @modelcontextprotocol/ext-apps (ADR 0001).
// Public exports only: the client is in ./client.ts. What it adds over ext-apps: docs/sdk-design.md §15.2.

// Re-exported unchanged, so apps never need to import ext-apps directly.
// For widgets without React (ADR 0001's mirror). Don't build a second App or PostMessageTransport
// next to createWidget: the host takes one ui/initialize per iframe. Use `widget.app` instead.
export {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  getDocumentTheme,
  type McpUiAppCapabilities,
  type McpUiDisplayMode,
  type McpUiHostCapabilities,
  type McpUiHostContext,
  type McpUiTheme,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps";
export type {
  InferToolData,
  InferToolInput,
  InferToolName,
  JsonObject,
  JsonValue,
  ToolHandle,
} from "../core/types";
export {
  createWidget,
  type PollOptions,
  type SafeArea,
  type Widget,
  type WidgetActionName,
  type WidgetActions,
  type WidgetOptions,
  type WidgetState,
} from "./client";
export { ToolCallError } from "./tool-call";
