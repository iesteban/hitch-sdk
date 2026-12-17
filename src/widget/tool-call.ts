// Tool calls from the widget: the error a failed call rejects with, and the mapping of a result to `data`.

import type { CallToolResult } from "@modelcontextprotocol/client";
import type { JsonObject } from "../core/types";

/** A tool answered with `isError: true`. The message is the result's text content, or "<tool> failed" without one. */
export class ToolCallError extends Error {
  override readonly name = "ToolCallError";
  /** The tool that answered isError. */
  readonly tool: string;

  constructor(tool: string, message: string) {
    super(message);
    this.tool = tool;
  }
}

/** The result's `structuredContent`, or `undefined` without it; throws `ToolCallError` when the tool reported an error. */
export function toolData(tool: string, result: CallToolResult): JsonObject | undefined {
  if (result.isError) {
    const text = result.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n");
    throw new ToolCallError(tool, text || `${tool} failed`);
  }
  return result.structuredContent as JsonObject | undefined;
}
