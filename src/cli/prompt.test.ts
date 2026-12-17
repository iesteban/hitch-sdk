import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { readHidden } from "./prompt";

const ESC = "\u001b";
const PASTE_ON = `${ESC}[?2004h`;
const PASTE_OFF = `${ESC}[?2004l`;
const PROMPT = "Value of GREETING_SECRET (hidden): ";

/** A terminal the test drives: an event emitter with the raw-mode and writer seams. */
class FakeTerminal extends EventEmitter {
  isTTY = true;
  rawModes: boolean[] = [];
  writes: string[] = [];
  paused = false;
  setRawMode = vi.fn((mode: boolean) => {
    this.rawModes.push(mode);
    return this;
  });
  resume = vi.fn(() => {
    this.paused = false;
    return this;
  });
  pause = vi.fn(() => {
    this.paused = true;
    return this;
  });
  write(text: string): boolean {
    this.writes.push(text);
    return true;
  }
  get raw(): boolean {
    return this.rawModes.at(-1) === true;
  }
  send(...chunks: (string | number[])[]): void {
    for (const chunk of chunks) this.emit("data", Buffer.from(chunk));
  }
}

/** Timers the test fires by hand: the quiet period after a refused paste. */
function fakeTimers() {
  const pending = new Map<number, () => void>();
  let next = 1;
  let lastMs: number | undefined;
  return {
    setTimeout: (fn: () => void, ms: number) => {
      const id = next++;
      pending.set(id, fn);
      lastMs = ms;
      return id;
    },
    get lastMs() {
      return lastMs;
    },
    clearTimeout: (id: unknown) => {
      pending.delete(id as number);
    },
    get pendingCount() {
      return pending.size;
    },
    fireAll() {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
  };
}

function setup() {
  const terminal = new FakeTerminal();
  const signals = new EventEmitter();
  const timers = fakeTimers();
  const exit = vi.fn();
  const read = () => readHidden(terminal, PROMPT, { exit, signals, timers });
  return { terminal, signals, timers, exit, read };
}

/** Lets promise callbacks and listeners run. */
const tick = () => new Promise<void>((r) => setImmediate(r));

describe("readHidden (H1): what the terminal sees", () => {
  it("writes only the prompt, the bracketed-paste on and off sequences and a final newline; no typed character", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    terminal.send("sup", "er-secret\r");
    timers.fireAll();

    await expect(result).resolves.toBe("super-secret");
    const written = terminal.writes.join("");
    expect(written.replace(PASTE_ON, "").replace(PASTE_OFF, "")).toBe(`${PROMPT}\n`);
    expect(written).not.toContain("super");
    expect(written.indexOf(PASTE_ON)).toBeGreaterThanOrEqual(0);
    expect(written.indexOf(PASTE_OFF)).toBeGreaterThan(written.indexOf(PASTE_ON));
    expect(terminal.rawModes[0]).toBe(true);
    expect(terminal.raw).toBe(false);
    expect(terminal.paused).toBe(true);
  });

  it("Enter ends a one-line value (\\r and \\n)", async () => {
    for (const end of ["\r", "\n"]) {
      const { terminal, timers, read } = setup();
      const result = read();
      terminal.send(`abc${end}`);
      timers.fireAll();
      await expect(result).resolves.toBe("abc");
    }
  });

  it("Ctrl-D ends a one-line value", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    terminal.send("abc\u0004");
    timers.fireAll();
    await expect(result).resolves.toBe("abc");
    expect(terminal.raw).toBe(false);
  });

  it("Backspace removes one character", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    terminal.send("ab\u007fc\b\r");
    timers.fireAll();
    await expect(result).resolves.toBe("a");
  });

  it("Ctrl-U clears the line", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    terminal.send("abc\u0015d\r");
    timers.fireAll();
    await expect(result).resolves.toBe("d");
  });

  it("Ctrl-C restores raw mode and exits with 130", async () => {
    const { terminal, exit, read } = setup();
    void read().catch(() => {});
    terminal.send("ab\u0003");
    await tick();

    expect(terminal.raw).toBe(false);
    expect(exit).toHaveBeenCalledWith(130);
  });
});

describe("readHidden (H1): a value of more than one line is refused", () => {
  it("refuses a bracketed paste of two lines, saying to pipe the value with < file, and restores the terminal", async () => {
    const { terminal, read } = setup();
    const result = read();
    const refused = result.then(
      (value) => ({ value }),
      (error: Error) => ({ error }),
    );
    terminal.send(`${ESC}[200~line1\nline2${ESC}[201~`);
    const outcome = await refused;

    expect(outcome).toHaveProperty("error");
    expect((outcome as { error: Error }).error.message).toContain("< file");
    expect((outcome as { error: Error }).error.message).not.toContain("line1");
    expect(terminal.raw).toBe(false);
    expect(terminal.writes.join("")).not.toContain("line1");
  });

  it("refuses bytes after the line end in the same chunk", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    const refused = expect(result).rejects.toThrow("< file");
    terminal.send("first\rsecond");
    timers.fireAll();

    await refused;
    expect(terminal.raw).toBe(false);
  });

  it("refuses a paste split across two chunks and keeps raw mode on until the quiet period passes", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    let settled: "pending" | "rejected" | "resolved" = "pending";
    result.then(
      () => {
        settled = "resolved";
      },
      () => {
        settled = "rejected";
      },
    );
    terminal.send(`${ESC}[200~line1\nli`);
    await tick();
    terminal.send("ne2\nline3");
    await tick();

    // Still draining: the rest of the paste must not reach the shell.
    expect(terminal.raw).toBe(true);
    expect(terminal.listenerCount("data")).toBeGreaterThan(0);
    expect(settled).toBe("pending");

    timers.fireAll();
    await tick();
    expect(settled).toBe("rejected");
    expect(terminal.raw).toBe(false);
    await expect(result).rejects.toThrow("< file");
    expect(terminal.writes.join("")).not.toContain("line");
  });

  // Orchestrator's recheck of the H1 drain (L69): a terminal without bracketed paste sends no
  // paste markers, so a line end can't tell the paste is over; only a quiet period can.
  it("keeps the terminal raw for a quiet period after Enter and refuses a line that arrives in it", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    let settled: "pending" | "rejected" | "resolved" = "pending";
    result.then(
      () => {
        settled = "resolved";
      },
      () => {
        settled = "rejected";
      },
    );
    terminal.send("line1\r");
    await tick();
    expect(terminal.raw).toBe(true);
    expect(settled).toBe("pending");

    terminal.send("line2\r");
    await tick();
    expect(terminal.raw).toBe(true);
    expect(terminal.listenerCount("data")).toBeGreaterThan(0);
    expect(settled).toBe("pending");

    timers.fireAll();
    await tick();
    expect(settled).toBe("rejected");
    expect(terminal.raw).toBe(false);
    await expect(result).rejects.toThrow("< file");
    expect(terminal.writes.join("")).not.toContain("line");
  });

  it("after a refusal, a line end doesn't end the drain: a later chunk of the paste is still swallowed", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    let settled: "pending" | "rejected" | "resolved" = "pending";
    result.then(
      () => {
        settled = "resolved";
      },
      () => {
        settled = "rejected";
      },
    );
    terminal.send("line1\rline2\r");
    await tick();
    expect(terminal.raw).toBe(true);
    expect(settled).toBe("pending");

    terminal.send("line3\r");
    await tick();
    expect(terminal.raw).toBe(true);
    expect(terminal.listenerCount("data")).toBeGreaterThan(0);
    expect(settled).toBe("pending");

    timers.fireAll();
    await tick();
    expect(settled).toBe("rejected");
    expect(terminal.raw).toBe(false);
  });

  it("stops draining as soon as the paste end arrives", async () => {
    const { terminal, read } = setup();
    const result = read();
    terminal.send(`${ESC}[200~line1\nli`);
    await tick();
    terminal.send(`ne2${ESC}[201~`);

    await expect(result).rejects.toThrow("< file");
    expect(terminal.raw).toBe(false);
  });
});

describe("readHidden (H1, H7): raw mode is restored on every path", () => {
  it("a stream end settles the promise with a rejection instead of hanging", async () => {
    const { terminal, read } = setup();
    const result = read();
    terminal.send("ab");
    terminal.emit("end");

    await expect(result).rejects.toThrow();
    expect(terminal.raw).toBe(false);
  });

  it("a stream error settles the promise with a rejection", async () => {
    const { terminal, read } = setup();
    const result = read();
    terminal.emit("error", new Error("EIO"));

    await expect(result).rejects.toThrow();
    expect(terminal.raw).toBe(false);
  });

  it("SIGHUP restores raw mode and settles the promise", async () => {
    const { terminal, signals, read } = setup();
    const result = read();
    signals.emit("SIGHUP");

    await expect(result).rejects.toThrow();
    expect(terminal.raw).toBe(false);
  });

  it("removes its listeners when it is done", async () => {
    const { terminal, signals, timers, read } = setup();
    const result = read();
    terminal.send("a\r");
    timers.fireAll();
    await result;

    expect(terminal.listenerCount("data")).toBe(0);
    expect(signals.listenerCount("SIGHUP")).toBe(0);
  });
});

describe("readHidden (H2): escape sequences and control characters", () => {
  it("ignores arrow keys, Home and Delete: ab, Left, c is abc", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    terminal.send(`ab${ESC}[Dc${ESC}[H${ESC}[3~\r`);
    timers.fireAll();

    await expect(result).resolves.toBe("abc");
  });

  it("refuses another control character such as Ctrl-Z, and stores nothing", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    const refused = expect(result).rejects.toThrow();
    terminal.send("ab\u001ac\r");
    timers.fireAll();

    await refused;
    expect(terminal.raw).toBe(false);
  });
});

describe("readHidden (H3): UTF-8", () => {
  it("decodes a multi-byte character split across two chunks", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    terminal.send([0x61, 0xc3], [0xa9, 0xe2], [0x82], [0xac, 0x0d]);
    timers.fireAll();

    await expect(result).resolves.toBe("aé€");
  });
});

// Rechecks of 3f7046a and f359a8f (L70): sdk-api's minor and security's notes.
describe("readHidden (L70): after the rechecks", () => {
  it("accepts a one-line paste that ends with its line end (\\n or \\r\\n), as Enter", async () => {
    for (const end of ["\n", "\r\n", "\r"]) {
      const { terminal, timers, read } = setup();
      const result = read();
      terminal.send(`${ESC}[200~sk-paste-3${end}${ESC}[201~`);
      timers.fireAll();
      await expect(result).resolves.toBe("sk-paste-3");
    }
  });

  it("still refuses a paste with text after its line end", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    const refused = expect(result).rejects.toThrow("< file");
    terminal.send(`${ESC}[200~line1\r\nline2\n${ESC}[201~`);
    timers.fireAll();
    await refused;
  });

  it("keeps draining an open paste far longer than the quiet period, until its end marker", async () => {
    const { terminal, timers, read } = setup();
    void read().catch(() => {});
    terminal.send(`${ESC}[200~line1\nli`);
    await tick();
    expect(timers.lastMs).toBeGreaterThanOrEqual(2000);

    const outside = setup();
    void outside.read().catch(() => {});
    outside.terminal.send("first\rsecond");
    await tick();
    expect(outside.timers.lastMs).toBe(150);
  });

  it("refuses bytes typed at the prompt that aren't valid UTF-8", async () => {
    const { terminal, timers, read } = setup();
    const result = read();
    const refused = expect(result).rejects.toThrow(/UTF-8/);
    terminal.send([0x61, 0xff, 0x62, 0x0d]);
    timers.fireAll();
    await refused;
    expect(terminal.raw).toBe(false);
  });

  it("Ctrl-C right after Enter still cancels with exit 130", async () => {
    const { terminal, exit, read } = setup();
    void read().catch(() => {});
    terminal.send("abc\r");
    await tick();
    terminal.send("\u0003");
    await tick();
    expect(exit).toHaveBeenCalledWith(130);
    expect(terminal.raw).toBe(false);
  });
});
