import { describe, expect, it } from "vitest";
import type { McpUiHostContext } from "./index";
import { MOBILE_TOP_GAP, safeArea } from "./safe-area";

const INSETS = { top: 10, right: 2, bottom: 34, left: 3 };

describe("safeArea (a pure function of the host context)", () => {
  it("outside inline mode on mobile, the top inset is at least 56", () => {
    expect(MOBILE_TOP_GAP).toBe(56);
    for (const displayMode of ["fullscreen", "pip"] as const) {
      const context: McpUiHostContext = { platform: "mobile", displayMode, safeAreaInsets: INSETS };

      // The gap lifts the top; the other insets are the host's.
      expect(safeArea(context, false), displayMode).toEqual({
        top: 56,
        right: 2,
        bottom: 34,
        left: 3,
      });
    }
    // "At least": a larger host inset stays.
    expect(
      safeArea(
        { platform: "mobile", displayMode: "fullscreen", safeAreaInsets: { ...INSETS, top: 80 } },
        false,
      ).top,
    ).toBe(80);
  });

  it("inline mode keeps the host's insets", () => {
    expect(
      safeArea({ platform: "mobile", displayMode: "inline", safeAreaInsets: INSETS }, true),
    ).toEqual(INSETS);
    // Desktop never gets the mobile gap, in any mode.
    expect(
      safeArea({ platform: "desktop", displayMode: "fullscreen", safeAreaInsets: INSETS }, false),
    ).toEqual(INSETS);
    // Assumption: no displayMode in the context reads as "inline" (as useDisplayMode does).
    expect(safeArea({ platform: "mobile", safeAreaInsets: INSETS }, false)).toEqual(INSETS);
  });

  it("with no platform, a coarse pointer counts as mobile", () => {
    const context: McpUiHostContext = { displayMode: "fullscreen", safeAreaInsets: INSETS };

    expect(safeArea(context, true).top).toBe(56);
    expect(safeArea(context, false).top).toBe(10);
    // A platform the host sent wins over the pointer.
    expect(safeArea({ ...context, platform: "desktop" }, true).top).toBe(10);
    expect(safeArea({ ...context, platform: "web" }, true).top).toBe(10);
  });

  it("is zero on every side when the host sent no insets", () => {
    expect(safeArea({ platform: "desktop", displayMode: "inline" }, false)).toEqual({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
    // Mobile outside inline still gets the top gap, over zero.
    expect(safeArea({ platform: "mobile", displayMode: "fullscreen" }, false)).toEqual({
      top: 56,
      right: 0,
      bottom: 0,
      left: 0,
    });
  });
});
