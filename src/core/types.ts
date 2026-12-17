// Runtime-agnostic types shared by the server and widget sides (ADR 0001).
// Nothing in src/core may depend on Workers or DOM globals.

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/** What a tool handler returns. */
export interface ToolResult<D extends JsonObject = JsonObject> {
  /** Text the model reads. Hosts without MCP Apps support show only this. */
  text: string;
  /** Structured data for the widget. */
  data?: D;
}

/** Who may call a tool: the model, the widget ("app"), or both (the default). Maps to `_meta.ui.visibility`. */
export type ToolVisibility = "model" | "app";

declare const toolTypes: unique symbol;

/**
 * Returned by `app.tool()`. At runtime it only carries the tool's name; at type level it carries the
 * input and `data` types, so widgets can type results and calls through a type-only import.
 */
export interface ToolHandle<
  I = unknown,
  D extends JsonObject = JsonObject,
  N extends string = string,
> {
  /** The tool's name; a literal type for a handle from `app.tool`, so a misspelled name fails type-check. */
  readonly name: N;
  /** Phantom field for type inference only; never set at runtime. */
  readonly [toolTypes]?: { readonly input: I; readonly data: D };
}

/** The input type of a tool, from its handle. */
export type InferToolInput<H> = H extends ToolHandle<infer I, JsonObject> ? I : never;

/** The tool's name from its handle: the literal for a handle from `app.tool`, `string` otherwise. */
export type InferToolName<H> = H extends ToolHandle<unknown, JsonObject, infer N> ? N : string;

/** The `data` type a tool returns, from its handle. */
export type InferToolData<H> = H extends ToolHandle<unknown, infer D> ? D : never;

/**
 * The part of the Workers `ExecutionContext` the SDK uses. Declared here so the server's public
 * types don't depend on Workers globals and can be imported, as types, from widget code.
 */
export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  /** Set by the Workers runtime for dispatched Workers; the gateway puts `hitch` in it (docs/sdk-design.md §7). */
  readonly props?: unknown;
}
