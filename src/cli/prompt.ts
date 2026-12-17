import { StringDecoder } from "node:string_decoder";
import { CliError } from "./errors";

// biome-ignore lint/suspicious/noExplicitAny: the listener type of Node's EventEmitter, which `process.stdin` and the test doubles implement.
type Listener = (...args: any[]) => void;

/** What {@link readHidden} needs from the terminal (`process.stdin` plus a writer). */
export type HiddenTerminal = {
  setRawMode(mode: boolean): unknown;
  on(event: string, listener: Listener): unknown;
  off(event: string, listener: Listener): unknown;
  resume(): unknown;
  pause(): unknown;
  write(text: string): unknown;
};

/** The process seams: the exit, the signals and the timers of the quiet period. */
export type HiddenSeams = {
  exit(code: number): unknown;
  signals: {
    on(event: string, listener: () => void): unknown;
    off(event: string, listener: () => void): unknown;
  };
  timers: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
};

const ESC = "\u001b";
const PASTE_ON = `${ESC}[?2004h`;
const PASTE_OFF = `${ESC}[?2004l`;
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
/**
 * After Enter or a refusal, how long input must stay quiet before the terminal is given back. A
 * terminal without bracketed paste sends no paste markers, so a line end can't tell that a paste is
 * over; only silence can, and anything that arrives first is still read here, never by the shell.
 */
const QUIET_MS = 150;
/** After a refusal inside a paste whose end marker hasn't arrived yet, the longer wait for it. */
const OPEN_PASTE_MS = 2000;

const PIPE_HINT = "Pipe the value instead: hitch secret put NAME < file.";

/**
 * Reads one line from a terminal without echoing it: the prompt, a bracketed-paste switch and a
 * final newline are all it writes. A value of more than one line is refused (see {@link PIPE_HINT});
 * after Enter and after a refusal it keeps the terminal raw until input goes quiet (or a paste
 * ends), so nothing reaches the shell.
 */
export function readHidden(
  terminal: HiddenTerminal,
  prompt: string,
  { exit, signals, timers }: HiddenSeams,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder("utf8");
    let line: string[] = [];
    let pendingEscape: string | undefined;
    let pasting = false;
    let ended = false;
    // A line end inside a paste ends the value only if the paste's end marker comes next.
    let pasteLineEnd: "" | "\r" | "\n" = "";
    let refusal: CliError | undefined;
    let carry = "";
    let timer: unknown;
    let done = false;

    const restore = (): void => {
      done = true;
      if (timer !== undefined) timers.clearTimeout(timer);
      terminal.off("data", onData);
      terminal.off("end", onEnd);
      terminal.off("error", onError);
      signals.off("SIGHUP", onHangup);
      terminal.write(`${PASTE_OFF}\n`);
      terminal.setRawMode(false);
      terminal.pause();
    };
    const fail = (error: Error): void => {
      if (done) return;
      restore();
      reject(error);
    };
    const onEnd = (): void => fail(new CliError("The input ended before a value was entered."));
    const onError = (error: Error): void => fail(error);
    const onHangup = (): void => fail(new CliError("The terminal was closed."));

    const refuse = (message: string): void => {
      refusal = new CliError(`${message} ${PIPE_HINT}`);
      line = [];
    };

    /** One decoded character of live input. */
    const accept = (char: string): void => {
      if (char === "\u0003") {
        restore();
        reject(new CliError("Cancelled."));
        exit(130);
      } else if (ended) refuse("Only one line is accepted.");
      else if (pasteLineEnd !== "") {
        if (pasteLineEnd === "\r" && char === "\n") pasteLineEnd = "\n";
        else refuse("The pasted value has a line break.");
      } else if (char === "\r" || char === "\n") {
        if (pasting) pasteLineEnd = char;
        else ended = true;
      } else if (char === "\u0004") {
        if (pasting) refuse("The pasted value has a control character.");
        else ended = true;
      } else if (char === "\ufffd") refuse("The value isn't valid UTF-8.");
      else if (char === "\u007f" || char === "\b") line.pop();
      else if (char === "\u0015") line = [];
      else if (char < " ") refuse("The value has a control character.");
      else line.push(char);
    };

    /** Escape sequences are ignored, except the bracketed-paste markers. */
    const feed = (char: string): void => {
      if (pendingEscape === undefined) {
        if (char === ESC) pendingEscape = ESC;
        else accept(char);
        return;
      }
      pendingEscape += char;
      if (pendingEscape === `${ESC}[` || pendingEscape === `${ESC}O`) return;
      if (pendingEscape.length === 2) {
        pendingEscape = undefined;
        return;
      }
      if (pendingEscape.startsWith(`${ESC}[`) && char >= " " && char <= "?") return;
      if (pendingEscape === PASTE_START) pasting = true;
      else if (pendingEscape === PASTE_END) {
        pasting = false;
        if (pasteLineEnd !== "") ended = true;
        pasteLineEnd = "";
      }
      pendingEscape = undefined;
    };

    const quiet = (): void => {
      if (timer !== undefined) timers.clearTimeout(timer);
      timer = timers.setTimeout(() => finishRefusal(), pasting ? OPEN_PASTE_MS : QUIET_MS);
    };
    const finishValue = (): void => {
      if (done || refusal !== undefined) return;
      const value = line.join("");
      restore();
      resolve(value);
    };
    const finishRefusal = (): void => {
      if (done || refusal === undefined) return;
      const error = refusal;
      restore();
      reject(error);
    };

    /** Input after a refusal is read only to find where the paste ends. */
    const drain = (text: string): void => {
      const seen = carry + text;
      carry = seen.slice(-PASTE_END.length + 1);
      const lastStart = seen.lastIndexOf(PASTE_START);
      const lastEnd = seen.lastIndexOf(PASTE_END);
      if (lastStart > lastEnd) pasting = true;
      else if (lastEnd >= 0) pasting = false;
      if (lastEnd >= 0) finishRefusal();
      else quiet();
    };

    function onData(chunk: Buffer): void {
      if (done) return;
      const text = decoder.write(chunk);
      if (refusal !== undefined) {
        drain(text);
        return;
      }
      let index = 0;
      for (const char of text) {
        index += char.length;
        feed(char);
        if (done) return;
        if (refusal !== undefined) {
          carry = "";
          drain(text.slice(index));
          return;
        }
      }
      // A line that arrives before the quiet period ends is refused (see QUIET_MS).
      if (ended) {
        if (timer !== undefined) timers.clearTimeout(timer);
        timer = timers.setTimeout(finishValue, QUIET_MS);
      }
    }

    terminal.write(`${PASTE_ON}${prompt}`);
    terminal.setRawMode(true);
    terminal.resume();
    terminal.on("data", onData);
    terminal.on("end", onEnd);
    terminal.on("error", onError);
    signals.on("SIGHUP", onHangup);
  });
}
