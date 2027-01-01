// @hitchapps/sdk/server: runs in the app's Worker. Mirrors @modelcontextprotocol/ext-apps/server (ADR 0001).
// Skeleton: the registry, the MCP transport (transport.ts), ctx.requestId ctx.user, the stores, ctx.env
// and ctx.log (context.ts, store.ts, log.ts) and widget resources (widget.ts) are real.
// Specification: docs/sdk-design.md.

import { z } from "zod";
import { DISPLAY_MODE_VALUES } from "../core/display-modes";
import type { ExecutionContextLike, JsonObject, ToolHandle } from "../core/types";
import { checkAppName, isWidgetName, WIDGET_NAME_MESSAGES } from "./contract";
import { installConsoleRedaction, secretValues } from "./log";
import {
  type Context,
  type RegisteredTool,
  type ToolDefinition,
  ToolError,
  type ToolHandler,
  type WidgetDefinition,
} from "./tool";
import { createFetchHandler } from "./transport";

/** MCP tool annotations (readOnlyHint, destructiveHint, ...), the type of `ToolDefinition.annotations`. */
export type { ToolAnnotations } from "@modelcontextprotocol/server";
export type {
  ExecutionContextLike,
  InferToolData,
  InferToolInput,
  InferToolName,
  JsonObject,
  JsonValue,
  ToolHandle,
  ToolResult,
  ToolVisibility,
} from "../core/types";
export type { Logger } from "./log";
export type { Store, StoreListOptions } from "./store";
export { StorageQuotaExceededError } from "./store";
/** The same Zod instance the SDK uses; apps must use this one. */
export { z };

export interface AppOptions {
  /** Must equal "name" in hitch.json. Used in ui:// URIs and MCP serverInfo. */
  name: string;
  /** Reported as MCP serverInfo.version. Defaults to the build ID. */
  version?: string;
}

export interface App {
  readonly name: string;
  /**
   * Registers a tool and returns a typed handle. Export it so widgets can type their calls and results.
   * The handle's input is `z.input`: what a widget sends, before defaults and transforms run.
   */
  tool<I extends z.ZodObject, D extends JsonObject = JsonObject, N extends string = string>(
    name: N,
    definition: ToolDefinition<I, D>,
    handler: ToolHandler<I, D>,
  ): ToolHandle<z.input<I>, D, N>;
  /** Registers a widget; the SDK serves it as a ui:// resource. */
  widget(name: string, definition: WidgetDefinition): void;
  /** Worker entry point: `export default app`. */
  fetch(request: Request, env: unknown, executionContext: ExecutionContextLike): Promise<Response>;
}

export type { Context, ToolDefinition, ToolHandler, WidgetDefinition };
export { ToolError };

// MCP 2026-07-28 tool names: 1-128 characters of A-Z a-z 0-9 _ - .
const TOOL_NAME_RULE = /^[A-Za-z0-9_.-]{1,128}$/;

export function createApp(options: AppOptions): App {
  // The app name is the URI authority of its widgets and its subdomain (the contract's rule).
  checkAppName(options.name);
  const tools = new Map<string, RegisteredTool>();
  const widgets = new Map<string, WidgetDefinition>();
  const handleFetch = createFetchHandler({
    name: options.name,
    version: options.version,
    tools,
    widgets,
  });

  return {
    name: options.name,

    tool(name, definition, handler) {
      if (!TOOL_NAME_RULE.test(name)) {
        throw new Error(
          `Invalid tool name ${JSON.stringify(name)} in app "${options.name}": a tool name must be 1-128 characters of A-Z, a-z, 0-9, "_", "-" and ".".`,
        );
      }
      if (tools.has(name)) {
        throw new Error(`Tool "${name}" is already registered in app "${options.name}".`);
      }
      if (definition.widget !== undefined && !widgets.has(definition.widget)) {
        const registered =
          widgets.size === 0
            ? "No widgets are registered yet."
            : `Registered widgets: ${[...widgets.keys()].map((w) => JSON.stringify(w)).join(", ")}.`;
        throw new Error(
          `Tool "${name}" uses widget "${definition.widget}", which is not registered. Call app.widget("${definition.widget}", ...) before app.tool("${name}", ...). ${registered}`,
        );
      }
      tools.set(name, {
        // Stored for any data type; the call site above enforces the pairing.
        definition: definition as unknown as RegisteredTool["definition"],
        // The registry stores handlers for any schema; types are enforced at the call site above.
        handler: handler as unknown as RegisteredTool["handler"],
      });
      return { name };
    },

    widget(name, definition) {
      if (!isWidgetName(name))
        throw new Error(WIDGET_NAME_MESSAGES.invalid(name, `in app "${options.name}"`));
      const modes: unknown = definition.displayModes;
      if (
        modes !== undefined &&
        !(
          Array.isArray(modes) &&
          modes.length > 0 &&
          new Set(modes).size === modes.length &&
          modes.every((mode) => DISPLAY_MODE_VALUES.includes(mode))
        )
      ) {
        throw new Error(
          `Widget "${name}" in app "${options.name}": displayModes must be a non-empty list of distinct modes, each "inline", "fullscreen" or "pip", not ${JSON.stringify(modes)}.`,
        );
      }
      const preferred: unknown = definition.preferredDisplayMode;
      if (preferred !== undefined && preferred !== "fullscreen") {
        throw new Error(
          `Widget "${name}" in app "${options.name}": preferredDisplayMode must be "fullscreen" or left out, not ${JSON.stringify(preferred)}.`,
        );
      }
      if (
        definition.preferredDisplayMode !== undefined &&
        definition.displayModes !== undefined &&
        !definition.displayModes.includes(definition.preferredDisplayMode)
      ) {
        throw new Error(
          `Widget "${name}" in app "${options.name}": preferredDisplayMode is ${JSON.stringify(definition.preferredDisplayMode)} but displayModes is ${JSON.stringify(definition.displayModes)}. Add it to displayModes or remove preferredDisplayMode.`,
        );
      }
      if (widgets.has(name)) {
        throw new Error(`Widget "${name}" is already registered in app "${options.name}".`);
      }
      // A snapshot of what passed the checks: the developer's object and array may change after registration.
      widgets.set(
        name,
        definition.displayModes === undefined
          ? { ...definition }
          : { ...definition, displayModes: [...definition.displayModes] },
      );
    },

    fetch(request, env, executionContext) {
      // Before any routing, so that whatever this request logs is redacted.
      try {
        installConsoleRedaction(secretValues(env));
      } catch {
        // Logging never changes what the app does.
      }
      return handleFetch(request, env, executionContext);
    },
  };
}
