import { describe, expect, it } from "vitest";
import { printable } from "./printable";

// Names come from the API, so a name can hold anything. These cases are the ones that only the
// escape step catches (JSON.stringify leaves them raw), plus a valid name with a suffix.
describe("printable: names from the API never reach the terminal raw", () => {
  it("prints a valid secret name bare", () => {
    expect(printable("OLD_KEY")).toBe("OLD_KEY");
  });

  it("escapes a C1 control, such as the one-byte CSI U+009B", () => {
    expect(printable("A\u009b2JB")).toBe('"A\\u{9b}2JB"');
  });

  it("escapes DEL and the line and paragraph separators", () => {
    expect(printable("A\u007fB")).toBe('"A\\u{7f}B"');
    expect(printable("A\u2028B")).toBe('"A\\u{2028}B"');
    expect(printable("A\u2029B")).toBe('"A\\u{2029}B"');
  });

  it("quotes a valid name followed by a control character", () => {
    expect(printable("OLD_KEY\u0007")).toBe('"OLD_KEY\\u0007"');
  });
});
