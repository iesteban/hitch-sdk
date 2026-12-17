// Tool types shared by the registry (index.ts) and the transport (transport.ts); a separate file
// so neither imports the other.

import type { ToolAnnotations } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { JsonObject, ToolResult, ToolVisibility } from "../core/types";
import type { Logger } from "./log";
import type { Store } from "./store";

export interface WidgetDefinition {
  /** Widget entry file relative to the project root, e.g. "widgets/lesson.tsx". Bundled by the CLI. */
  entry: string;
  /** Origins the widget may use, per MCP Apps CSP field (→ _meta.ui.csp). Only what is declared is sent; with nothing declared, the spec's restrictive default applies. */
  csp?: {
    connectDomains?: string[];
    resourceDomains?: string[];
    frameDomains?: string[];
    baseUriDomains?: string[];
  };
  /** Maps to _meta.ui.permissions. The host may or may not grant them. */
  permissions?: {
    camera?: Record<string, never>;
    microphone?: Record<string, never>;
    geolocation?: Record<string, never>;
    clipboardWrite?: Record<string, never>;
  };
  /** Maps to _meta.ui.prefersBorder. */
  prefersBorder?: boolean;
  /**
   * Host hint, outside the MCP Apps specification: open this widget out of the chat when a tool opens it, with no click.
   * Written on the resources/read content item only, as two host-specific keys:
   * - `_meta.ui.preferredDisplayMode`, read by Claude: it opens the side panel, once, when it can. Claude says the
   *   key's place can change.
   * - `_meta["openai/ui"].preferredDisplayMode`, read by ChatGPT: it opens full screen.
   * No other host documents either key. If the widget declares `displayModes` (on `WidgetProvider` or
   * `createWidget`), the list must include "fullscreen"; left out, hosts treat the widget as supporting both modes.
   * Without this option the widget opens inline, and a button the widget renders can request "fullscreen" on a click.
   */
  preferredDisplayMode?: "fullscreen";
}

/** Throw from a tool handler to show `message` to the model as a tool error. */
export class ToolError extends Error {
  override readonly name = "ToolError";
}

export interface ToolDefinition<I extends z.ZodObject, D extends JsonObject = JsonObject> {
  description: string;
  /** Zod object schema; becomes the MCP inputSchema. */
  input: I;
  /** Zod schema of `data`; becomes the MCP outputSchema and types the tool's handle. */
  output?: z.ZodType<D>;
  /** Passed through as MCP tool annotations (readOnlyHint, ...). */
  annotations?: ToolAnnotations;
  title?: string;
  /** Name given to app.widget(); links the tool to its ui:// resource. */
  widget?: string;
  /** Maps to _meta.ui.visibility. Default ["model", "app"]. */
  visibility?: ToolVisibility[];
}

/** The context passed to every tool (docs/sdk-design.md §3). */
export interface Context {
  readonly requestId: string;
  /** The end user. Undefined for apps with `"auth": "app"` or `"none"`, so check it before use. */
  readonly user?: { readonly id: string; readonly store: Store };
  readonly app: { readonly store: Store };
  /** The Worker env without `HITCH_*` keys, frozen (docs/sdk-design.md §3.3). */
  readonly env: Readonly<Record<string, unknown>>;
  /** Structured logs; secrets in `env` are redacted (docs/sdk-design.md §3.4). */
  readonly log: Logger;
}

export type ToolHandler<I extends z.ZodObject, D extends JsonObject> = (
  input: z.infer<I>,
  ctx: Context,
) => ToolResult<D> | Promise<ToolResult<D>>;

/** A registered tool, stored for any schema; the `app.tool()` call site enforces the pairing. */
export interface RegisteredTool {
  readonly definition: ToolDefinition<z.ZodObject>;
  readonly handler: ToolHandler<z.ZodObject, JsonObject>;
}
