import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Call,
  fakeFetch,
  header,
  jsonResponse,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { run } from "./index";

const API = "https://app.hitchhub.org/api";
const TOKEN = "test-secret-token-value";
const VALUE = "test-secret-value-9f3a";
const NAME = "GREETING_SECRET";

let project: Project;
let s: Scratch;
beforeEach(() => {
  project = createProject();
  s = scratch();
});
afterEach(() => {
  project.remove();
  s.remove();
});

const apiError = (status: number, error: string, message: string) =>
  jsonResponse(status, { error, message });

/** What a pipe gives `hitch secret put`: the chunks, as strings or bytes. */
async function* piped(...chunks: (string | Uint8Array)[]) {
  for (const chunk of chunks) yield chunk;
}

type Opts = {
  stdin?: AsyncIterable<Uint8Array | string>;
  env?: Record<string, string | undefined>;
  respond?: (call: Call) => Response;
  /** Set to make stdin a terminal; `readSecret` answers the hidden prompt. */
  tty?: { answer: string };
};

async function secret(argv: string[], opts: Opts = {}) {
  const io = capture();
  const prompts: string[] = [];
  const fake = fakeFetch(opts.respond ?? (() => jsonResponse(200, { name: NAME, names: [] })));
  const code = await run(["secret", ...argv], {
    ...io,
    cwd: project.dir,
    env: opts.env ?? s.env({ HITCH_TOKEN: TOKEN }),
    fetch: fake.fetch,
    stdin: opts.stdin ?? piped(`${VALUE}\n`),
    ...(opts.tty
      ? {
          stdinIsTTY: true,
          readSecret: async (prompt: string) => {
            prompts.push(prompt);
            return (opts.tty as { answer: string }).answer;
          },
        }
      : {}),
  });
  return { code, out: io.out(), err: io.err(), calls: fake.calls, prompts };
}

const body = (call: Call | undefined) => JSON.parse(String(call?.init.body));

describe("hitch secret put (S6, S12): the value", () => {
  it("reads the value from stdin and sends PUT /apps/<name>/secrets with the bearer and { name, value }", async () => {
    const r = await secret(["put", NAME]);

    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.url).toBe(`${API}/apps/hello/secrets`);
    expect(r.calls[0]?.init.method).toBe("PUT");
    expect(header(r.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(header(r.calls[0]?.init ?? {}, "content-type")).toContain("application/json");
    expect(body(r.calls[0])).toEqual({ name: NAME, value: VALUE });
  });

  it("strips one trailing newline from a pipe (echo adds one) and keeps the rest", async () => {
    const a = await secret(["put", NAME], { stdin: piped("abc\n") });
    const b = await secret(["put", NAME], { stdin: piped("abc\r\n") });
    const c = await secret(["put", NAME], { stdin: piped("abc\n\n") });
    const d = await secret(["put", NAME], { stdin: piped("a b\nc") });

    expect(body(a.calls[0]).value).toBe("abc");
    expect(body(b.calls[0]).value).toBe("abc");
    expect(body(c.calls[0]).value).toBe("abc\n");
    expect(body(d.calls[0]).value).toBe("a b\nc");
  });

  it("joins chunks, bytes included, even when a chunk splits a multi-byte character", async () => {
    const bytes = new TextEncoder().encode("café-ü\n");
    const r = await secret(["put", NAME], {
      stdin: piped(bytes.slice(0, 4), bytes.slice(4, 5), bytes.slice(5)),
    });

    expect(body(r.calls[0]).value).toBe("café-ü");
  });

  it("confirms with the secret's name and never prints the value or the token", async () => {
    const r = await secret(["put", NAME]);

    expect(r.code).toBe(0);
    expect(r.out).toContain(NAME);
    expect(r.out + r.err).not.toContain(VALUE);
    expect(r.out + r.err).not.toContain(TOKEN);
  });

  it("never takes the value from an argument: refuses before any request and does not echo it", async () => {
    const arg = "s3cr3t-from-argv";
    const r = await secret(["put", NAME, arg]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.out + r.err).not.toContain(arg);
    expect(r.err).toContain("stdin");
  });

  it("refuses an empty value (empty pipe, or only a newline) before any request", async () => {
    for (const stdin of [piped(), piped("\n")]) {
      const r = await secret(["put", NAME], { stdin });
      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain("1 to 5120 bytes");
    }
  });

  it("accepts exactly 5120 bytes and refuses 5121 before any request, counting UTF-8 bytes", async () => {
    const ok = await secret(["put", NAME], { stdin: piped("a".repeat(5120)) });
    const tooLong = await secret(["put", NAME], { stdin: piped("a".repeat(5121)) });
    const multibyte = await secret(["put", NAME], { stdin: piped("é".repeat(2561)) });

    expect(ok.code).toBe(0);
    expect(ok.calls).toHaveLength(1);
    for (const r of [tooLong, multibyte]) {
      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain("5120 bytes");
    }
  });
});

describe("hitch secret put: the hidden prompt when stdin is a terminal (T4f handoff, L39)", () => {
  it("prompts with readSecret(prompt) naming the secret, does not read stdin, and sends the answer", async () => {
    const neverRead = {
      [Symbol.asyncIterator]() {
        throw new Error("stdin must not be read from a terminal");
      },
    };
    const r = await secret(["put", NAME], { tty: { answer: VALUE }, stdin: neverRead });

    expect(r.code).toBe(0);
    expect(r.prompts).toHaveLength(1);
    expect(r.prompts[0]).toContain(NAME);
    expect(body(r.calls[0])).toEqual({ name: NAME, value: VALUE });
    expect(r.out + r.err).not.toContain(VALUE);
  });

  it("refuses an empty answer and an answer over 5120 bytes before any request", async () => {
    for (const answer of ["", "a".repeat(5121)]) {
      const r = await secret(["put", NAME], { tty: { answer } });
      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain("5120 bytes");
    }
  });

  it("does not prompt when the name isn't declared, there's no token or the URL is bad", async () => {
    const cases: Opts[] = [
      { tty: { answer: VALUE }, env: s.env() },
      { tty: { answer: VALUE }, env: s.env({ HITCH_TOKEN: TOKEN, HITCH_API_URL: "ftp://x/api" }) },
    ];
    for (const opts of cases) {
      const r = await secret(["put", NAME], opts);
      expect(r.code).toBe(1);
      expect(r.prompts).toHaveLength(0);
      expect(r.calls).toHaveLength(0);
    }
    const undeclared = await secret(["put", "OTHER_SECRET"], { tty: { answer: VALUE } });
    expect(undeclared.code).toBe(1);
    expect(undeclared.prompts).toHaveLength(0);
    expect(undeclared.err).toContain("hitch.json");
  });
});

describe("hitch secret put: only declared names (S6)", () => {
  it("refuses a name hitch.json doesn't declare before any request, naming hitch.json", async () => {
    const r = await secret(["put", "OTHER_SECRET"]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("OTHER_SECRET");
    expect(r.err).toContain("hitch.json");
    expect(r.out + r.err).not.toContain(VALUE);
  });

  it("accepts every name in hitch.json → secrets", async () => {
    project.write(
      "hitch.json",
      JSON.stringify({ name: "hello", entry: "src/server.ts", secrets: ["A_ONE", "B_TWO"] }),
    );

    const r = await secret(["put", "B_TWO"]);

    expect(r.code).toBe(0);
    expect(body(r.calls[0]).name).toBe("B_TWO");
  });

  it("with no secrets in hitch.json every name is undeclared", async () => {
    project.write("hitch.json", JSON.stringify({ name: "hello", entry: "src/server.ts" }));

    const r = await secret(["put", NAME]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("hitch.json");
  });

  it("prints the API's undeclared_secret message as given (the live deployment may differ)", async () => {
    const message = `The live deployment doesn't declare ${NAME}. Deploy again.`;
    const r = await secret(["put", NAME], {
      respond: () => apiError(400, "undeclared_secret", message),
    });

    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
  });
});

describe("hitch secret list (S6, S12)", () => {
  it("sends GET /apps/<name>/secrets with the bearer and prints the names only, one per line", async () => {
    const r = await secret(["list"], {
      respond: () => jsonResponse(200, { names: ["B_TWO", "A_ONE"] }),
    });

    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.url).toBe(`${API}/apps/hello/secrets`);
    expect(r.calls[0]?.init.method).toBe("GET");
    expect(header(r.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(r.calls[0]?.init.body ?? undefined).toBeUndefined();
    expect(r.out).toBe("B_TWO\nA_ONE\n");
    expect(r.err).toBe("");
  });

  it("says so when there are no secrets", async () => {
    const r = await secret(["list"], { respond: () => jsonResponse(200, { names: [] }) });

    expect(r.code).toBe(0);
    expect(r.out).toContain("No secrets");
  });

  it("does not read stdin", async () => {
    const neverRead = {
      [Symbol.asyncIterator]() {
        throw new Error("list must not read stdin");
      },
    };
    const r = await secret(["list"], {
      stdin: neverRead,
      respond: () => jsonResponse(200, { names: ["A_ONE"] }),
    });

    expect(r.code).toBe(0);
  });
});

describe("hitch secret delete (S6, S12)", () => {
  it("sends DELETE /apps/<name>/secrets/<NAME> with the bearer and confirms with the name", async () => {
    const r = await secret(["delete", NAME], {
      respond: () => jsonResponse(200, { name: NAME }),
    });

    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.url).toBe(`${API}/apps/hello/secrets/${NAME}`);
    expect(r.calls[0]?.init.method).toBe("DELETE");
    expect(header(r.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(r.calls[0]?.init.body ?? undefined).toBeUndefined();
    expect(r.out).toContain(NAME);
  });

  it("pinned where S6 is silent: delete accepts a valid name hitch.json no longer declares", async () => {
    const r = await secret(["delete", "REMOVED_SECRET"], {
      respond: () => jsonResponse(200, { name: "REMOVED_SECRET" }),
    });

    expect(r.code).toBe(0);
    expect(r.calls[0]?.url).toBe(`${API}/apps/hello/secrets/REMOVED_SECRET`);
  });

  it.each(["lower", "HITCH_RESERVED", "1ABC", "A-B", "A".repeat(65)])(
    "refuses the malformed name %j before any request, with the name rule",
    async (name) => {
      const r = await secret(["delete", name]);

      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain("secret name");
    },
  );
});

describe("hitch secret: errors, checks before any request (S12)", () => {
  const commands: [string, string[]][] = [
    ["put", ["put", NAME]],
    ["list", ["list"]],
    ["delete", ["delete", NAME]],
  ];

  it.each(commands)(
    "%s before the first deploy: prints the API's message, exits 1",
    async (_n, argv) => {
      const message = 'You haven\'t deployed "hello" yet: deploy first with "hitch deploy".';
      const r = await secret(argv, { respond: () => apiError(409, "deploy_first", message) });

      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(1);
      expect(r.err).toContain(message);
      expect(r.out + r.err).not.toContain(VALUE);
      expect(r.out + r.err).not.toContain(TOKEN);
    },
  );

  it.each(commands)("%s not signed in: no request, says to run hitch login", async (_n, argv) => {
    const r = await secret(argv, { env: s.env() });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain('Run "hitch login"');
    expect(r.err).toContain(API);
  });

  it.each(commands)("%s with a bad HITCH_API_URL: no request", async (_n, argv) => {
    const r = await secret(argv, {
      env: s.env({ HITCH_TOKEN: TOKEN, HITCH_API_URL: "ftp://example.com/api" }),
    });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("HITCH_API_URL");
  });

  it.each(commands)(
    "%s with an unreadable hitch.json: no request, names hitch.json",
    async (_n, argv) => {
      project.write("hitch.json", "{ not json");

      const r = await secret(argv);

      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain("hitch.json");
    },
  );

  it.each(commands)(
    "%s with an unexpected failure after the value is read prints the error and neither secret (H8)",
    async (n, argv) => {
      const io = capture();
      const broken = {
        get status(): number {
          throw new Error(`boom ${TOKEN} ${VALUE}`);
        },
      };
      const code = await run(["secret", ...argv], {
        ...io,
        cwd: project.dir,
        env: s.env({ HITCH_TOKEN: TOKEN }),
        stdin: piped(`${VALUE}\n`),
        fetch: (async () => broken) as unknown as typeof fetch,
      });

      expect(code).toBe(1);
      expect(io.err()).toContain("boom");
      expect(io.out() + io.err()).not.toContain(TOKEN);
      if (n === "put") expect(io.out() + io.err()).not.toContain(VALUE);
    },
  );
});

describe("hitch secret: API errors never carry a secret value (H5)", () => {
  it("prints [value] in place of the value and [token] in place of the token", async () => {
    const r = await secret(["put", NAME], {
      respond: () =>
        apiError(400, "invalid_request", `The value ${VALUE} is not accepted (token ${TOKEN}).`),
    });

    expect(r.code).toBe(1);
    expect(r.err).toContain("The value [value] is not accepted");
    expect(r.err).toContain("[token]");
    expect(r.out + r.err).not.toContain(VALUE);
    expect(r.out + r.err).not.toContain(TOKEN);
  });

  // Security recheck (L70): control characters are stripped from the message before the value is
  // replaced, so a value holding \r or a tab must be replaced in its stripped form too.
  it("redacts a value holding a carriage return or a tab", async () => {
    const value = "pem\r\nline2\tend";
    const r = await secret(["put", NAME], {
      stdin: piped(`${value}\r\n`),
      respond: () => apiError(400, "invalid_request", `The value ${value} is not accepted.`),
    });

    expect(r.code).toBe(1);
    expect(r.err).toContain("The value [value] is not accepted");
    expect(r.err).not.toContain("line2");
  });
});

describe("hitch secret: usage (like E1)", () => {
  it.each([
    [[]],
    [["frobnicate"]],
    [["list", "extra"]],
    [["list", "--json"]],
    [["put"]],
    [["put", "--value", "x"]],
    [["put", NAME, "--value=x"]],
    [["put", NAME, "a", "b"]],
    [["delete"]],
    [["delete", NAME, "OTHER_SECRET"]],
    [["delete", NAME, "--force"]],
  ])("hitch secret %j prints usage, exits 1 and makes no request", async (argv) => {
    const r = await secret(argv as string[]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.out).toBe("");
    expect(r.err).not.toContain("not available yet");
    expect(r.err).toContain("Usage");
  });

  it("an unknown subcommand names itself and lists put, list and delete", async () => {
    const r = await secret(["frobnicate"]);

    expect(r.err).toContain("frobnicate");
    for (const sub of ["put", "list", "delete"]) expect(r.err).toContain(sub);
  });
});

describe("hitch secret list: names are printed safely (H6)", () => {
  const list = (names: string[]) =>
    secret(["list"], { respond: () => jsonResponse(200, { names }) });

  it("prints a normal name bare", async () => {
    const r = await list(["GOOD_NAME"]);

    expect(r.out).toBe("GOOD_NAME\n");
  });

  it("prints a name holding a newline quoted and escaped, on one line", async () => {
    const r = await list(["GOOD_NAME", "A\nB"]);

    expect(r.out).toBe('GOOD_NAME\n"A\\nB"\n');
  });

  it("prints a name holding a bidi override quoted, with no raw U+202E", async () => {
    const r = await list(["X\u202EY"]);

    expect(r.out).not.toContain("\u202E");
    expect(r.out.startsWith('"X')).toBe(true);
    expect(r.out.endsWith('Y"\n')).toBe(true);
  });

  it("never prints a raw escape sequence from a name", async () => {
    const r = await list(["\u001b[2JNAME"]);

    expect(r.out).not.toContain("\u001b");
    expect(r.out).toContain("NAME");
    expect(r.out.split("\n")).toHaveLength(2);
  });
});

describe("hitch secret: messages the developer can act on (H10, H11, H12)", () => {
  it("H10: delete with a malformed name names the rule and hitch secret list, not hitch.json", async () => {
    const r = await secret(["delete", "lower"]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("secret name");
    expect(r.err).toContain("hitch secret list");
    expect(r.err).not.toContain("Rename it in hitch.json");
  });

  it.each([[["put", NAME, "--value=x"]], [["put", NAME, "x"]], [["put", "--value", "x"]]])(
    "H11: hitch secret %j says the value comes from stdin or the hidden prompt and shows the pipe form",
    async (argv) => {
      const r = await secret(argv as string[]);

      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain("stdin");
      expect(r.err).toContain("hidden prompt");
      expect(r.err).toContain("hitch secret put");
      expect(r.err).toContain("< file");
    },
  );

  it.each([[piped()], [piped("\n")]])(
    "H12: an empty piped value says %# is empty, with the secret's name and the fix",
    async (stdin) => {
      const r = await secret(["put", NAME], { stdin });

      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.err).toContain(NAME);
      expect(r.err).toContain("is empty");
      expect(r.err).toContain("terminal");
    },
  );

  it("H12: a too-long piped value names the secret, its byte count and the limit", async () => {
    const r = await secret(["put", NAME], { stdin: piped("a".repeat(5121)) });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain(NAME);
    expect(r.err).toContain("5121 bytes");
    expect(r.err).toContain("5120");
  });
});

describe("hitch secret put: what a pipe may hold (H3, H4)", () => {
  it("H3: refuses a value that isn't valid UTF-8, saying so, and sends nothing", async () => {
    const bytes = Uint8Array.from([0x61, 0x62, 0xff, 0xfe, 0x63, 0x64]);
    const r = await secret(["put", NAME], { stdin: piped(bytes) });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("UTF-8");
    expect(r.err).toContain(NAME);
  });

  it("H4: stops reading a pipe shortly after the limit and refuses the value", async () => {
    let pulled = 0;
    async function* endless() {
      for (let i = 0; i < 100_000; i++) {
        pulled++;
        yield "a".repeat(1000);
      }
    }
    const r = await secret(["put", NAME], { stdin: endless() });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("5120");
    expect(pulled).toBeLessThanOrEqual(8);
  });
});

describe("hitch secret --help (H13)", () => {
  it.each([[["--help"]], [["-h"]], [["help"]], [["put", "--help"]], [["delete", "--help"]]])(
    "hitch secret %j prints the secret usage on stdout, exits 0, and neither prompts nor requests",
    async (argv) => {
      const neverRead = {
        [Symbol.asyncIterator]() {
          throw new Error("help must not read stdin");
        },
      };
      const r = await secret(argv as string[], {
        env: s.env(),
        stdin: neverRead,
        tty: { answer: VALUE },
      });

      expect(r.code).toBe(0);
      expect(r.out).toContain("Usage: hitch secret");
      for (const sub of ["put", "list", "delete"]) expect(r.out).toContain(sub);
      expect(r.err).toBe("");
      expect(r.calls).toHaveLength(0);
      expect(r.prompts).toHaveLength(0);
    },
  );
});

describe("hitch secret put: a short value (S12)", () => {
  const WARNING = `Warning: the value for ${NAME} is shorter than 4 characters. Hitch replaces secret values with [REDACTED] in your app's logs, so a value this short makes every log line that contains it hard to read.\n`;

  /** Asserts that `value` was sent as it is and the command succeeded, with `err` on stderr. */
  const expectSet = (r: Awaited<ReturnType<typeof secret>>, value: string, err: string) => {
    expect(r.err).toBe(err);
    expect(r.out).toBe(`Set ${NAME}.\n`);
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.init.method).toBe("PUT");
    expect(body(r.calls[0])).toEqual({ name: NAME, value });
  };

  it("a value under 4 characters warns on stderr, naming the secret, and is still set", async () => {
    // The pipe's trailing newline isn't part of the value, so it doesn't count.
    expectSet(await secret(["put", NAME], { stdin: piped("abc\n") }), "abc", WARNING);
    expectSet(await secret(["put", NAME], { stdin: piped("a") }), "a", WARNING);
    expectSet(await secret(["put", NAME], { tty: { answer: "abc" } }), "abc", WARNING);

    // The warning comes before the request, so a refusal by the API doesn't lose it.
    const refused = await secret(["put", NAME], {
      stdin: piped("abc"),
      respond: () => apiError(400, "undeclared_secret", "Deploy again."),
    });
    expect(refused.code).toBe(1);
    expect(refused.out).toBe("");
    expect(refused.err.startsWith(WARNING)).toBe(true);
    expect(refused.err).toContain("Deploy again.");
  });

  it("an empty value gets only its refusal, never the warning", async () => {
    for (const io of [{ stdin: piped() }, { stdin: piped("\n") }, { tty: { answer: "" } }]) {
      const r = await secret(["put", NAME], io);
      expect(r.code).toBe(1);
      expect(r.calls).toHaveLength(0);
      expect(r.out).toBe("");
      expect(r.err).toContain("1 to 5120 bytes");
      expect(r.err).not.toContain("Warning:");
    }
  });

  it("a 4-character value doesn't warn", async () => {
    expectSet(await secret(["put", NAME], { stdin: piped("abcd\n") }), "abcd", "");
    expectSet(await secret(["put", NAME], { tty: { answer: "abcd" } }), "abcd", "");
  });

  it("characters are counted as code points, so 4 emoji don't warn", async () => {
    const four = "😀".repeat(4);
    expectSet(await secret(["put", NAME], { stdin: piped(four) }), four, "");

    // 2 emoji are 4 UTF-16 units and 8 bytes, but 2 code points: they warn.
    const two = "😀".repeat(2);
    expectSet(await secret(["put", NAME], { stdin: piped(two) }), two, WARNING);
  });
});
