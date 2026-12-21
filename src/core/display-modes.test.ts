import { describe, expect, it } from "vitest";
import { parseDisplayModes, withDisplayModes } from "./display-modes";

const ELEMENT = '<meta name="hitch-display-modes" content="inline fullscreen">';

describe("withDisplayModes (S4)", () => {
  it("withDisplayModes inserts the element right after the <head> start tag, attributes and case included, and changes nothing else", () => {
    const html =
      '<!DOCTYPE html><HTML lang="en"><HEAD data-x="1"><title>Lesson</title></HEAD><body><div id="root"></div></body></HTML>';

    expect(withDisplayModes(html, ["inline", "fullscreen"])).toBe(
      `<!DOCTYPE html><HTML lang="en"><HEAD data-x="1">${ELEMENT}<title>Lesson</title></HEAD><body><div id="root"></div></body></HTML>`,
    );
    // The modes go in the declared order, space-separated.
    expect(withDisplayModes("<head></head>", ["pip", "inline"])).toBe(
      '<head><meta name="hitch-display-modes" content="pip inline"></head>',
    );
    // The first <head> wins.
    expect(withDisplayModes("<head></head><head></head>", ["inline", "fullscreen"])).toBe(
      `<head>${ELEMENT}</head><head></head>`,
    );
  });

  it("withDisplayModes finds the real start tag: a quoted > in an attribute and a <head> inside a comment don't fool it, and a BOM or whitespace may precede the doctype", () => {
    expect(
      withDisplayModes(
        "<html><head data-label=\"a > b\" title='c > d'><title>x</title></head></html>",
        ["inline", "fullscreen"],
      ),
    ).toBe(`<html><head data-label="a > b" title='c > d'>${ELEMENT}<title>x</title></head></html>`);
    expect(
      withDisplayModes("<!doctype html><!-- <head> --><html><head><title>x</title></head></html>", [
        "inline",
        "fullscreen",
      ]),
    ).toBe(`<!doctype html><!-- <head> --><html><head>${ELEMENT}<title>x</title></head></html>`);
    expect(
      withDisplayModes('<!doctype html><!-- <html lang="x"> --><html><body></body></html>', [
        "inline",
        "fullscreen",
      ]),
    ).toBe(`<!doctype html><!-- <html lang="x"> --><html>${ELEMENT}<body></body></html>`);
    expect(
      withDisplayModes("\uFEFF\n<!doctype html><body>x</body>", ["inline", "fullscreen"]),
    ).toBe(`\uFEFF\n<!doctype html>${ELEMENT}<body>x</body>`);
  });

  it("withDisplayModes never takes a <header> start tag for <head>", () => {
    const html =
      '<!doctype html><html lang="en"><body><header>Top</header><div id="root"></div></body></html>';

    expect(withDisplayModes(html, ["inline", "fullscreen"])).toBe(
      `<!doctype html><html lang="en">${ELEMENT}<body><header>Top</header><div id="root"></div></body></html>`,
    );
  });

  it("withDisplayModes inserts it after the <html> start tag when there is no <head>, after the doctype when there is neither, and first when there is none", () => {
    expect(
      withDisplayModes('<!doctype html><HTML lang="en"><body></body></HTML>', [
        "inline",
        "fullscreen",
      ]),
    ).toBe(`<!doctype html><HTML lang="en">${ELEMENT}<body></body></HTML>`);
    expect(withDisplayModes("<!doctype html><body>x</body>", ["inline", "fullscreen"])).toBe(
      `<!doctype html>${ELEMENT}<body>x</body>`,
    );
    expect(withDisplayModes("<div>x</div>", ["inline", "fullscreen"])).toBe(
      `${ELEMENT}<div>x</div>`,
    );
  });
});

describe("parseDisplayModes (S4)", () => {
  it("parseDisplayModes keeps known modes in order, drops unknown tokens and repeats, and returns undefined for null, empty or unknown-only content", () => {
    expect(parseDisplayModes("inline fullscreen")).toEqual(["inline", "fullscreen"]);
    expect(parseDisplayModes("pip inline")).toEqual(["pip", "inline"]);
    expect(parseDisplayModes("  fullscreen   bogus inline fullscreen  ")).toEqual([
      "fullscreen",
      "inline",
    ]);
    expect(parseDisplayModes(null)).toBeUndefined();
    expect(parseDisplayModes(undefined)).toBeUndefined();
    expect(parseDisplayModes("")).toBeUndefined();
    expect(parseDisplayModes("   ")).toBeUndefined();
    expect(parseDisplayModes("bogus other")).toBeUndefined();
  });
});
