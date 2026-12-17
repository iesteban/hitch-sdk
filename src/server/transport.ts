// The Streamable HTTP transport: `createMcpHandler` from the MCP SDK serves /mcp (docs/sdk-design.md §6, ADR 0008).
/// <reference path="./virtual-assets.d.ts" />

import assets from "virtual:hitch/assets";
import {
  getUiCapability,
  RESOURCE_MIME_TYPE,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import {
  type CallToolResult,
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  createMcpHandler,
  McpServer,
  readRequestBody,
} from "@modelcontextprotocol/server";
import type { ExecutionContextLike } from "../core/types";
import { isDevelopmentRequest, resolveContext } from "./context";
import { loopbackPreflight, rejectNonLoopback, withLoopbackCors } from "./dev-http";
import { createMemoryStorage, StorageQuotaExceededError } from "./store";
import type { Context, RegisteredTool, WidgetDefinition } from "./tool";
import { ToolError } from "./tool";
import { createWidgetChecker, registerWidgets, type WidgetResource } from "./widget";

export interface TransportOptions {
  name: string;
  version?: string | undefined;
  /** The app's tool registry; read on every request, so tools registered later are served. */
  tools: ReadonlyMap<string, RegisteredTool>;
  /** The app's widget registry; checked on the first request, so register widgets at module load. */
  widgets: ReadonlyMap<string, WidgetDefinition>;
}

type ToolMeta = { ui: { resourceUri?: string; visibility?: string[] } };

function toolMeta(
  appName: string,
  { definition }: RegisteredTool,
  served: ReadonlySet<string>,
): ToolMeta | undefined {
  const ui: ToolMeta["ui"] = {};
  // A widget left out in development has no resource, so the tool must not link to it.
  if (definition.widget !== undefined && served.has(definition.widget)) {
    ui.resourceUri = `ui://${appName}/${definition.widget}`;
  }
  if (definition.visibility !== undefined) ui.visibility = definition.visibility;
  return Object.keys(ui).length > 0 ? { ui } : undefined;
}

function errorResult(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

/** Runs the handler and maps its result and failures to the MCP wire (docs/sdk-design.md §10). */
async function callTool(
  name: string,
  tool: RegisteredTool,
  input: unknown,
  ctx: Context,
): Promise<CallToolResult> {
  const generic = errorResult(`Tool \`${name}\` failed (request ${ctx.requestId})`);
  try {
    const result = await tool.handler(input as never, ctx);
    const content: CallToolResult["content"] = [{ type: "text", text: result.text }];
    const { output } = tool.definition;
    if (output === undefined) {
      return { content, ...(result.data !== undefined && { structuredContent: result.data }) };
    }
    // McpServer's own output check would leak schema details to the client, so validate here, and
    // send the parsed value: it matches the advertised outputSchema (no undeclared keys).
    if (result.data === undefined) return generic;
    const parsed = output.safeParse(result.data);
    if (!parsed.success) return generic;
    return { content, structuredContent: parsed.data };
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.message);
    if (error instanceof StorageQuotaExceededError) {
      ctx.log.warn(
        "StorageQuotaExceededError: a store write went over the quota; the model sees the quota message",
        {
          tool: name,
          hint: "The quota is the account's storage across its apps; deletes always work. Catch the error to answer differently.",
        },
      );
      return errorResult(error.message);
    }
    // The model gets the generic text; the developer gets the cause, redacted by the logger.
    const cause = error instanceof Error ? error : undefined;
    ctx.log.error(cause?.message ?? describeThrown(error), {
      tool: name,
      ...(cause?.stack !== undefined && { stack: cause.stack }),
    });
    return generic;
  }
}

/** What one request needs to build its server. */
interface RequestState {
  ctx: Context;
  widgets: readonly WidgetResource[];
  /** False only for a `tools/list` from a client that can't show widgets. */
  listAppOnly: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A tool the model never sees: its visibility leaves out "model". */
function isAppOnly({ definition }: RegisteredTool): boolean {
  return definition.visibility !== undefined && !definition.visibility.includes("model");
}

/**
 * Whether this request may list `["app"]`-only tools (spec, Proposed API). On 2026-07-28 the
 * client's capabilities travel in each request's `_meta`, which the server factory never sees,
 * so they are read here, for `tools/list` only (its `Mcp-Method` header must match the body).
 * Anything unreadable counts as no UI support; the MCP handler still reports envelope errors.
 */
async function mayListAppOnly(request: Request): Promise<boolean> {
  if (request.headers.get("mcp-method") !== "tools/list") return true;
  try {
    // Bounded like the MCP handler's own read: an oversized body is refused by the handler anyway.
    const read = await readRequestBody(request.clone());
    if (read.tooLarge) return false;
    const body: unknown = JSON.parse(read.text);
    const params = isRecord(body) ? body.params : undefined;
    const meta = isRecord(params) ? params._meta : undefined;
    const capabilities = isRecord(meta) ? meta[CLIENT_CAPABILITIES_META_KEY] : undefined;
    if (!isRecord(capabilities)) return false;
    const ui = getUiCapability(capabilities as ClientCapabilities);
    return isRecord(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(RESOURCE_MIME_TYPE);
  } catch {
    return false;
  }
}

// The tool list depends on the client's capabilities, so a tools/list cache hint must stay private.
function buildServer(
  options: TransportOptions,
  { ctx, widgets, listAppOnly }: RequestState,
): McpServer {
  const server = new McpServer(
    { name: options.name, version: options.version ?? assets.buildId },
    // The tool list is fixed per deployment, so no list_changed notifications are ever sent.
    {
      capabilities: {
        tools: { listChanged: false },
        ...(widgets.length > 0 && { resources: { listChanged: false } }),
      },
    },
  );
  const served = new Set(widgets.map((widget) => widget.name));
  for (const [name, tool] of options.tools) {
    if (!listAppOnly && isAppOnly(tool)) continue;
    const { definition } = tool;
    const config = {
      ...(definition.title !== undefined && { title: definition.title }),
      description: definition.description,
      ...(definition.annotations !== undefined && {
        annotations: definition.annotations,
      }),
      inputSchema: definition.input,
      ...(definition.output !== undefined && { outputSchema: definition.output }),
    };
    const meta = toolMeta(options.name, tool, served);
    const callback = (input: unknown) => callTool(name, tool, input, ctx);
    if (meta?.ui.resourceUri !== undefined) {
      registerAppTool(server, name, { ...config, _meta: meta }, callback);
    } else {
      server.registerTool(name, { ...config, ...(meta && { _meta: meta }) }, callback);
    }
  }
  registerWidgets(server, widgets);
  return server;
}

/** Returns the app's `fetch`: `/mcp` is served by the MCP handler, every other path is `404`. */
export function createFetchHandler(options: TransportOptions) {
  const checkWidgets = createWidgetChecker(options.name, options.widgets);
  // Per-request data (the gateway ctx) reaches the factory through the Request it receives.
  const states = new WeakMap<Request, RequestState>();
  // Development stores live as long as the app instance, i.e. per isolate (docs/sdk-design.md §11).
  const devStorage = createMemoryStorage();
  const handler = createMcpHandler(
    ({ requestInfo }) => {
      const state = requestInfo && states.get(requestInfo);
      if (state === undefined) throw new Error("MCP request served without a Hitch context");
      return buildServer(options, state);
    },
    { legacy: "reject", responseMode: "auto" },
  );

  return async (
    request: Request,
    env: unknown,
    executionContext: ExecutionContextLike,
  ): Promise<Response> => {
    if (new URL(request.url).pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }
    const development = isDevelopmentRequest(env, executionContext);
    if (development) {
      const rejected = rejectNonLoopback(request);
      if (rejected !== undefined) return rejected;
      if (request.method === "OPTIONS") return loopbackPreflight(request);
    }
    const cors = (response: Response): Response =>
      development ? withLoopbackCors(request, response) : response;
    const resolved = resolveContext(env, executionContext, devStorage);
    if (!resolved.ok) return cors(new Response(resolved.message, { status: resolved.status }));
    const checks = checkWidgets(env);
    if (!checks.ok) return cors(new Response(checks.message, { status: checks.status }));
    const listAppOnly = await mayListAppOnly(request);
    states.set(request, { ctx: resolved.ctx, widgets: checks.resources, listAppOnly });
    const response = await handler.fetch(request);
    return cors(response);
  };
}

/** A thrown non-Error as text; a value whose string conversion itself throws gets a fixed text. */
function describeThrown(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "A non-Error value was thrown";
  }
}
