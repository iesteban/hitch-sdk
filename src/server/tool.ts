// Tool types shared by the registry (index.ts) and the transport (transport.ts); a separate file
// so neither imports the other.

import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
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
   * The display modes this widget supports, from the MCP Apps draft. Written on the resources/read content item as
   * `_meta.ui.availableDisplayModes` and as ChatGPT's `_meta["openai/ui"].availableDisplayModes` (which takes
   * "inline" and "fullscreen" only), so hosts know them before they show the widget; the widget declares the same
   * list when it connects. ChatGPT shows full screen a widget that lists both "inline" and "fullscreen" and sets no
   * `preferredDisplayMode`, so a widget that should stay in the chat in both hosts sets neither option here (a
   * `displayModes` prop on `WidgetProvider` still narrows what it requests). A host that offers none of the listed
   * modes still shows the widget in its default mode, usually "inline". Left out, no list is written, and the widget
   * declares what its `WidgetProvider` or `createWidget` `displayModes` say, if anything.
   */
  displayModes?: readonly McpUiDisplayMode[];
  /**
   * The display mode this widget prefers when a host first shows it: a hint from the MCP Apps draft, which hosts may
   * ignore. Written on the resources/read content item as `_meta.ui.preferredDisplayMode`, which Claude reads (it
   * opens its side panel, once, when it can), and as ChatGPT's `_meta["openai/ui"].preferredDisplayMode` (it opens
   * full screen). With `displayModes` set, the list must include it. Without it the host chooses how to show the
   * widget, and a button the widget renders can request "fullscreen" on a click.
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
