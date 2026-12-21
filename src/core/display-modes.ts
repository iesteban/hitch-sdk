// The display mode names, and the <meta> element that carries a widget's list in its served HTML, shared by the
// server (validation, serving) and the widget client (parsing) (A9).

import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";

/** Every display mode the MCP Apps draft defines, in its order. */
export const DISPLAY_MODE_VALUES: readonly McpUiDisplayMode[] = ["inline", "fullscreen", "pip"];

/** The name of the <meta> element that carries a widget's display modes in its served HTML. */
export const DISPLAY_MODES_META = "hitch-display-modes";

/**
 * Returns `html` with `<meta name="hitch-display-modes" content="inline fullscreen">` inserted right after the
 * `<head>` start tag (attributes kept); without one, right after the `<html>` start tag; without that, right after
 * the doctype (a BOM or whitespace may precede it); else at the start. Nothing else changes. Matching is
 * case-insensitive and takes the first real start tag: comments are skipped, a quoted `>` in an attribute value
 * doesn't end the tag, and `<header>` never matches.
 */
export function withDisplayModes(html: string, modes: readonly McpUiDisplayMode[]): string {
  const element = `<meta name="${DISPLAY_MODES_META}" content="${modes.join(" ")}">`;
  const at =
    startTagEnd(html, "head") ??
    startTagEnd(html, "html") ??
    /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html)?.[0].length ??
    0;
  return html.slice(0, at) + element + html.slice(at);
}

/**
 * The index right after the first `<name ...>` start tag outside a comment, or undefined. The alternatives inside
 * the tag start with different characters, so matching stays linear.
 */
function startTagEnd(html: string, name: "head" | "html"): number | undefined {
  const tokens = new RegExp(
    `<!--[\\s\\S]*?(?:-->|$)|<${name}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`,
    "gi",
  );
  for (let match = tokens.exec(html); match !== null; match = tokens.exec(html)) {
    if (!match[0].startsWith("<!--")) return match.index + match[0].length;
  }
  return undefined;
}

/** The modes in an element's content, in order, unknown tokens and repeats dropped; undefined for null, undefined or no known mode. */
export function parseDisplayModes(
  content: string | null | undefined,
): McpUiDisplayMode[] | undefined {
  const modes = new Set<McpUiDisplayMode>();
  for (const token of (content ?? "").split(/\s+/)) {
    const mode = DISPLAY_MODE_VALUES.find((known) => known === token);
    if (mode !== undefined) modes.add(mode);
  }
  return modes.size > 0 ? [...modes] : undefined;
}
