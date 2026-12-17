import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { type Plugin, build as viteBuild } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { isWidgetName, WIDGET_NAME_MESSAGES } from "../server/contract";
import { isAppFile, WORKER_PATTERN, workerBanMessage } from "./bundle";
import { CliError } from "./errors";

/** A widget found by the static scan (ADR 0023 D9). */
export type WidgetEntry = { name: string; entry: string };

const WIDGET_CALL = /\.widget\s*\(/g;
const STRING_LITERAL = /^(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`((?:[^`\\$]|\$(?!\{))*)`)$/;
const OPENERS = "([{";
const CLOSERS = ")]}";

const REGEX_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/**
 * Index of the first `//` on the line text[from..to) that is outside a quoted string and not an
 * escaped slash, or -1. A `//` inside a regex class (`/[//]/`) is still misread; that is rare.
 */
function lineCommentStart(text: string, from: number, to: number): number {
  let quote = "";
  for (let k = from; k < to; k++) {
    const c = text[k] as string;
    if (quote) {
      if (c === "\\") k++;
      else if (c === quote) quote = "";
    } else if (c === "\\")
      k++; // an escaped character, e.g. the `\/` ending a regex
    else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "/" && text[k + 1] === "/") return k;
  }
  return -1;
}

/** Index of the last character before `i` that is not whitespace or inside a comment, or -1. */
function previousTokenEnd(text: string, i: number): number {
  let j = i - 1;
  for (;;) {
    while (j >= 0 && /\s/.test(text[j] as string)) j--;
    if (j >= 1 && text[j] === "/" && text[j - 1] === "*") {
      const open = text.lastIndexOf("/*", j - 2);
      if (open === -1) return j;
      j = open - 1;
      continue;
    }
    const lineStart = text.lastIndexOf("\n", j) + 1;
    const comment = lineCommentStart(text, lineStart, j + 1);
    if (comment === -1) return j;
    j = comment - 1;
  }
}

/** A `/` starts a regex unless the previous significant token ends an operand (then it divides). */
function startsRegex(text: string, i: number): boolean {
  const j = previousTokenEnd(text, i);
  if (j < 0) return true;
  const prev = text[j] as string;
  if (prev === ")" || prev === "]") return false;
  if (!/[\w$]/.test(prev)) return true;
  let k = j;
  while (k >= 0 && /[\w$]/.test(text[k] as string)) k--;
  return REGEX_KEYWORDS.has(text.slice(k + 1, j + 1));
}

/** Index just past the regex literal that starts at `i`, or `i` when the line ends first. */
function skipRegex(text: string, i: number): number {
  let inClass = false;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\n") return i;
    if (c === "\\") j++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return j + 1;
  }
  return i;
}

/** Index just past the template literal that starts at `i`, recursing into its `${}` expressions. */
function skipTemplate(text: string, i: number): number {
  let j = i + 1;
  while (j < text.length && text[j] !== "`") {
    if (text[j] === "\\") j += 2;
    else if (text[j] === "$" && text[j + 1] === "{") j = skipExpression(text, j + 2);
    else j++;
  }
  return j + 1;
}

/** Index just past the `}` that closes a `${` whose body starts at `i`. */
function skipExpression(text: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < text.length) {
    const skipped = skipLiteral(text, j);
    if (skipped !== j) j = skipped;
    else if (text[j] === "{") {
      depth++;
      j++;
    } else if (text[j] === "}") {
      if (depth === 0) return j + 1;
      depth--;
      j++;
    } else j++;
  }
  return j;
}

/** Index just past the string, template, regex or comment that starts at `i`, or `i` when none does. */
function skipLiteral(text: string, i: number): number {
  const c = text[i];
  if (c === "`") return skipTemplate(text, i);
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
    return j + 1;
  }
  if (c === "/" && text[i + 1] === "/") {
    const end = text.indexOf("\n", i);
    return end === -1 ? text.length : end;
  }
  if (c === "/" && text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end === -1 ? text.length : end + 2;
  }
  if (c === "/" && startsRegex(text, i)) return skipRegex(text, i);
  return i;
}

/** Splits the text after an opening bracket at its top-level commas; null when it never closes. */
function splitBalanced(text: string, start: number): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let from = start;
  for (let i = start; i < text.length; ) {
    const skipped = skipLiteral(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const c = text[i] as string;
    if (OPENERS.includes(c)) depth++;
    else if (CLOSERS.includes(c)) {
      if (depth === 0) {
        parts.push(text.slice(from, i));
        return parts;
      }
      depth--;
    } else if (c === "," && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
    i++;
  }
  return null;
}

const literalValue = (text: string): string | undefined => {
  const match = STRING_LITERAL.exec(text.trim());
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
};

/** The literal `entry` of an object literal's source, if it has one at the top level. */
function entryOf(objectSource: string): string | undefined {
  const body = objectSource.trim();
  if (!body.startsWith("{")) return undefined;
  for (const property of splitBalanced(body, 1) ?? []) {
    const match = /^\s*(?:entry|"entry"|'entry')\s*:([\s\S]*)$/.exec(property);
    if (match) return literalValue(match[1] as string);
  }
  return undefined;
}

/** Collects every `.widget(name, { entry })` call of the given source files; literals only. */
export function scanWidgets(files: { path: string; source: string }[]): WidgetEntry[] {
  const found = new Map<string, { widget: WidgetEntry; where: string }>();
  for (const { path, source } of files) {
    for (const match of source.matchAll(WIDGET_CALL)) {
      const index = match.index ?? 0;
      const where = `${path}:${source.slice(0, index).split("\n").length}`;
      const args = splitBalanced(source, index + match[0].length);
      const name = literalValue(args?.[0] ?? "");
      const entry = entryOf(args?.[1] ?? "");
      if (name === undefined || entry === undefined) {
        throw new CliError(
          `app.widget needs a literal name and entry so "hitch build" can find the widget (${where}).`,
        );
      }
      if (!isWidgetName(name)) throw new CliError(WIDGET_NAME_MESSAGES.invalid(name, `(${where})`));
      const earlier = found.get(name);
      if (earlier) {
        throw new CliError(
          `The widget ${JSON.stringify(name)} is registered twice (${earlier.where} and ${where}). Give each widget its own name.`,
        );
      }
      found.set(name, { widget: { name, entry }, where });
    }
  }
  return [...found.values()].map((f) => f.widget);
}

const CSS_URL = /url\(\s*["']?(\/[^)"'\s]+)/g;
const URL_ATTRIBUTE = /\b(?:src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const SRCSET = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Root-absolute URLs a widget's CSS (`url(/file)`) or HTML (`src`, `href`, `poster`, `srcset`, `url()`) names. */
function rootUrls(id: string, code: string): string[] {
  const urls: string[] = [];
  // The query is stripped before the extension test: `card.css?inline` is still a stylesheet.
  const path = id.split("?")[0] ?? id;
  if (path.endsWith(".html")) {
    for (const m of code.matchAll(URL_ATTRIBUTE)) urls.push((m[1] ?? m[2] ?? m[3]) as string);
    for (const m of code.matchAll(SRCSET)) {
      for (const part of ((m[1] ?? m[2]) as string).split(",")) {
        urls.push(part.trim().split(/\s+/)[0] as string);
      }
    }
  }
  if (path.endsWith(".html") || path.endsWith(".css") || id.endsWith(".css")) {
    for (const m of code.matchAll(CSS_URL)) urls.push(m[1] as string);
  }
  return urls.filter((url) => url.startsWith("/"));
}

/** True when `path` is an existing file (a folder, or nothing, is not). */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Without `public/` served, a root-absolute URL into it would break silently; refuse it. Vite wraps
 * a plugin's error with its absolute path and stack, so the refusal is also kept in `refused`.
 */
function refusePublicUrls(root: string, refused: CliError[]): Plugin {
  return {
    name: "hitch-refuse-public-urls",
    enforce: "pre",
    transform(code, id) {
      const path = id.split("?")[0] as string;
      for (const url of rootUrls(id, code)) {
        const target = join(root, "public", url.split(/[?#]/)[0] as string);
        if (isFile(target)) {
          const from = relative(root, path).split("\\").join("/");
          const fix = relative(dirname(path), target).split("\\").join("/");
          const error = new CliError(
            `${from} refers to ${url}, but no public/ folder is served, so a widget can't load it. Use the relative path ${fix} so the file is inlined, or remove the reference.`,
          );
          refused.push(error);
          throw error;
        }
      }
    },
  };
}

/**
 * ADR 0014 bans web workers in widget code too: Vite would emit them as separate files. Vite wraps
 * a plugin's error with its absolute path and stack, so the refusal is also kept in `refused`.
 */
function refuseWorkers(root: string, refused: CliError[]): Plugin {
  return {
    name: "hitch-refuse-workers",
    enforce: "pre",
    transform(code, id) {
      const file = relative(root, id.split("?")[0] as string);
      if (!isAppFile(file) || !WORKER_PATTERN.test(code)) return;
      const error = new CliError(workerBanMessage(file));
      refused.push(error);
      throw error;
    },
  };
}

const SCRIPT_ENTRY = new Set([".ts", ".tsx", ".js", ".jsx"]);

/** Builds one widget into a single self-contained HTML document (Vite + singlefile, ADR 0014). */
export async function buildWidget(root: string, widget: WidgetEntry): Promise<string> {
  const entryPath = join(root, widget.entry);
  const pagesDir = join(root, ".hitch", "pages");
  let input = entryPath;
  if (SCRIPT_ENTRY.has(extname(widget.entry))) {
    mkdirSync(pagesDir, { recursive: true });
    input = join(pagesDir, `${widget.name}.html`);
    writeFileSync(
      input,
      `<!doctype html>\n<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${widget.name}</title></head><body><div id="root"></div><script type="module" src="/${relative(root, entryPath).split("\\").join("/")}"></script></body></html>\n`,
    );
  }
  const refused: CliError[] = [];
  try {
    const result = await viteBuild({
      root,
      configFile: false,
      logLevel: "silent",
      publicDir: false,
      plugins: [refusePublicUrls(root, refused), refuseWorkers(root, refused), viteSingleFile()],
      build: {
        write: false,
        emptyOutDir: false,
        modulePreload: { polyfill: false },
        rollupOptions: { input },
      },
    });
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) =>
      "output" in r ? r.output : [],
    );
    const html = outputs.find((o) => o.type === "asset" && o.fileName.endsWith(".html"));
    if (html?.type !== "asset") {
      throw new CliError(`Widget "${widget.name}" (${widget.entry}) produced no HTML page.`);
    }
    const extra = outputs.filter((o) => o !== html).map((o) => o.fileName);
    if (extra.length > 0) {
      throw new CliError(
        `Widget "${widget.name}" (${widget.entry}) must build into one self-contained HTML page (ADR 0014), but it also produced ${extra.join(", ")}. Import those files so they are inlined, or remove them.`,
      );
    }
    return typeof html.source === "string"
      ? html.source
      : Buffer.from(html.source).toString("utf8");
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (refused[0] !== undefined) throw refused[0];
    throw new CliError(
      `hitch build couldn't build the widget "${widget.name}" (${widget.entry}): ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    rmSync(pagesDir, { recursive: true, force: true });
  }
}

/** Reads a source file for the scan. */
export const readSource = (path: string): string => readFileSync(path, "utf8");
