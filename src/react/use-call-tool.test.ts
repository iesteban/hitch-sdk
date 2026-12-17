import type { CallToolResult } from "@modelcontextprotocol/client";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode, useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestHost, nextMacrotask, type TestHost } from "../../test/widget-host";
import type { ToolHandle } from "../core/types";
import { ToolCallError } from "../widget/index";
import { useCallTool, WidgetProvider } from "./index";

type NextLesson = ToolHandle<{ language: string }, { level: number }, "next_lesson">;

afterEach(cleanup);

function wrapperFor(host: TestHost) {
  return ({ children }: { children?: ReactNode }) =>
    createElement(WidgetProvider, { name: "lesson", transport: host.transport }, children);
}

/** Tools/calls the test answers by hand, by the order in which the host received them. */
function manualTool() {
  const pending: Array<(result: CallToolResult) => void> = [];
  const callTool = () =>
    new Promise<CallToolResult>((resolve) => {
      pending.push(resolve);
    });
  return {
    callTool,
    answer(index: number, result: { level: number } | Error) {
      pending[index]?.(
        result instanceof Error
          ? { isError: true, content: [{ type: "text", text: result.message }] }
          : { content: [{ type: "text", text: "ok" }], structuredContent: result },
      );
    },
  };
}

/** Calls the tool in its mount effect, which React runs before WidgetProvider's own effect (the one that connects). */
function EagerCard() {
  const { call, data } = useCallTool<NextLesson>("next_lesson");
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void call({ language: "es" });
    }
  }, [call]);
  return createElement("p", null, data ? `level ${data.level}` : "waiting");
}

describe("useCallTool", () => {
  it("call() sends the call to the host, sets loading, then data", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeUndefined();

    let outcome!: Promise<unknown>;
    act(() => {
      outcome = result.current.call({ language: "es" });
    });
    expect(result.current.loading).toBe(true);
    await waitFor(() => {
      expect(host.calls).toHaveLength(1);
    });
    expect(host.calls[0]).toMatchObject({ name: "next_lesson", arguments: { language: "es" } });

    await act(async () => {
      tool.answer(0, { level: 1 });
      await outcome;
    });

    await expect(outcome).resolves.toEqual({ data: { level: 1 }, error: undefined });
    expect(result.current.data).toEqual({ level: 1 });
    expect(result.current.error).toBeUndefined();
    expect(result.current.loading).toBe(false);
  });

  it("a failed call() resolves { error }, sets error and keeps the last data", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let first!: Promise<unknown>;
    act(() => {
      first = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(1));
    await act(async () => {
      tool.answer(0, { level: 1 });
      await first;
    });
    expect(result.current.data).toEqual({ level: 1 });

    let second!: Promise<{ data: unknown; error: Error | undefined }>;
    act(() => {
      second = result.current.call({ language: "fr" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(2));
    await act(async () => {
      tool.answer(1, new Error("No lessons left"));
      await second;
    });

    const outcome = await second;
    expect(outcome.data).toBeUndefined();
    expect(outcome.error).toBeInstanceOf(ToolCallError);
    expect(outcome.error?.message).toBe("No lessons left");
    expect(result.current.error).toBe(outcome.error);
    expect(result.current.data).toEqual({ level: 1 });
    expect(result.current.loading).toBe(false);
  });

  it("a later success clears the error", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let failing!: Promise<unknown>;
    act(() => {
      failing = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(1));
    await act(async () => {
      tool.answer(0, new Error("Boom"));
      await failing;
    });
    expect(result.current.error).toBeInstanceOf(Error);

    let succeeding!: Promise<unknown>;
    act(() => {
      succeeding = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(2));
    await act(async () => {
      tool.answer(1, { level: 2 });
      await succeeding;
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.data).toEqual({ level: 2 });
  });

  it("a slower earlier call() never overwrites a later one's data", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let earlier!: Promise<unknown>;
    let later!: Promise<unknown>;
    act(() => {
      earlier = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(1));
    act(() => {
      later = result.current.call({ language: "fr" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(2));

    await act(async () => {
      tool.answer(1, { level: 2 });
      await later;
    });
    expect(result.current.data).toEqual({ level: 2 });
    await act(async () => {
      tool.answer(0, { level: 1 });
      await earlier;
    });

    // The older answer still reaches its own caller, but never the hook's state.
    await expect(earlier).resolves.toEqual({ data: { level: 1 }, error: undefined });
    expect(result.current.data).toEqual({ level: 2 });
    expect(result.current.error).toBeUndefined();
  });

  it("an older success never clears the error of a newer call()", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let earlier!: Promise<unknown>;
    let later!: Promise<unknown>;
    act(() => {
      earlier = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(1));
    act(() => {
      later = result.current.call({ language: "fr" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(2));

    await act(async () => {
      tool.answer(1, new Error("Newer failed"));
      await later;
    });
    await act(async () => {
      tool.answer(0, { level: 1 });
      await earlier;
    });

    expect(result.current.error?.message).toBe("Newer failed");
    expect(result.current.data).toBeUndefined();
  });

  it("an older failure never sets error after a newer call() succeeded", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let earlier!: Promise<{ data: unknown; error: Error | undefined }>;
    let later!: Promise<unknown>;
    act(() => {
      earlier = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(1));
    act(() => {
      later = result.current.call({ language: "fr" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(2));

    await act(async () => {
      tool.answer(1, { level: 2 });
      await later;
    });
    await act(async () => {
      tool.answer(0, new Error("Older failed"));
      await earlier;
    });

    const outcome = await earlier;
    expect(outcome.data).toBeUndefined();
    expect(outcome.error).toBeInstanceOf(ToolCallError);
    expect(result.current.error).toBeUndefined();
    expect(result.current.data).toEqual({ level: 2 });
  });

  it("overlapping calls keep loading true until both settle", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = result.current.call({ language: "es" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(1));
    act(() => {
      second = result.current.call({ language: "fr" });
    });
    await waitFor(() => expect(host.calls).toHaveLength(2));
    expect(result.current.loading).toBe(true);

    await act(async () => {
      tool.answer(0, { level: 1 });
      await first;
    });
    expect(result.current.loading).toBe(true);

    await act(async () => {
      tool.answer(1, { level: 2 });
      await second;
    });
    expect(result.current.loading).toBe(false);
  });

  it("mounting the hook calls no tool by itself", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });
    await host.initialized;
    await nextMacrotask();

    expect(host.calls).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBeUndefined();
  });

  it("a call() made in a child's mount effect, before the provider connects, reaches the host after the handshake", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 7 },
      }),
    });
    const view = render(createElement(wrapperFor(host), null, createElement(EagerCard)));

    await waitFor(() => {
      expect(view.getByText("level 7")).toBeDefined();
    });
    expect(host.calls).toHaveLength(1);
    expect(host.received.indexOf("tools/call")).toBeGreaterThan(
      host.received.indexOf("ui/notifications/initialized"),
    );
  });

  it("call() resolves { error } instead of rejecting when the host answers a JSON-RPC error", async () => {
    const host = await createTestHost({
      callTool: () => {
        throw new Error("Unknown tool: next_lesson");
      },
    });
    const { result } = renderHook(() => useCallTool<NextLesson>("next_lesson"), {
      wrapper: wrapperFor(host),
    });

    let outcome!: { data: unknown; error: Error | undefined };
    await act(async () => {
      outcome = await result.current.call({ language: "es" });
    });

    expect(outcome.data).toBeUndefined();
    expect(outcome.error?.message).toContain("Unknown tool: next_lesson");
    expect(result.current.error).toBe(outcome.error);
  });
});

// Polling through the hook. Only the timers are faked (docs: "Driving a host in tests"), so the
// transport's microtasks still deliver. Testing Library's waitFor polls with the faked timers and
// would stall, so these tests settle with real macrotasks inside act() instead.
type GetState = ToolHandle<Record<string, never>, { level: number }, "get_state">;

async function settle(rounds = 5): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    await act(async () => {
      await nextMacrotask();
    });
  }
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

describe("useCallTool with refetchInterval", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refetchInterval polls the host every interval and stops on unmount", async () => {
    let level = 0;
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: ++level },
      }),
    });
    const { result, unmount } = renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host) },
    );
    await settle();

    // The first poll goes out as soon as the handshake is done, before the first interval (D-A7).
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toMatchObject({ name: "next_lesson", arguments: { language: "es" } });
    expect(result.current.data).toEqual({ level: 1 });

    await tick(1000);
    expect(host.calls).toHaveLength(2);
    expect(result.current.data).toEqual({ level: 2 });
    await tick(1000);
    expect(host.calls).toHaveLength(3);
    expect(result.current.data).toEqual({ level: 3 });

    unmount();
    await tick(5000);
    expect(host.calls).toHaveLength(3);
  });

  it("polls with {} when the tool's input may be empty and no input is given", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    renderHook(() => useCallTool<GetState>("get_state", { refetchInterval: 1000 }), {
      wrapper: wrapperFor(host),
    });
    await settle();

    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toMatchObject({ name: "get_state", arguments: {} });
  });

  it("restarts when the interval or the input's content changes, not when only its identity does", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    const { rerender } = renderHook(
      (props: { language: string; interval: number }) =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: props.language },
          refetchInterval: props.interval,
        }),
      { wrapper: wrapperFor(host), initialProps: { language: "es", interval: 1000 } },
    );
    await settle();
    expect(host.calls).toHaveLength(1);

    // A new object with the same content: no restart, so no new immediate call.
    rerender({ language: "es", interval: 1000 });
    await settle();
    expect(host.calls).toHaveLength(1);

    // A new input restarts the poll: it calls at once with the new input.
    rerender({ language: "fr", interval: 1000 });
    await settle();
    expect(host.calls).toHaveLength(2);
    expect(host.calls[1]).toMatchObject({ arguments: { language: "fr" } });

    // A new interval restarts it too, and the old interval no longer fires.
    rerender({ language: "fr", interval: 4000 });
    await settle();
    expect(host.calls).toHaveLength(3);
    await tick(1000);
    expect(host.calls).toHaveLength(3);
    await tick(3000);
    expect(host.calls).toHaveLength(4);
  });

  it("an older poll result never overwrites a newer call()", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host) },
    );
    await settle();
    expect(host.calls).toHaveLength(1); // the poll, still pending

    let later!: Promise<unknown>;
    act(() => {
      later = result.current.call({ language: "fr" });
    });
    await settle();
    expect(host.calls).toHaveLength(2);

    await act(async () => {
      tool.answer(1, { level: 2 });
      await later;
    });
    expect(result.current.data).toEqual({ level: 2 });

    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    expect(result.current.data).toEqual({ level: 2 });
    expect(result.current.error).toBeUndefined();
  });

  it("a poll that answers isError sets error and keeps data, and a newer call()'s data is not cleared by an older failed poll", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host) },
    );
    await settle();

    // Poll 0 answers; then poll 1 (a tick) is pending when a call() is made and answers first.
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    expect(result.current.data).toEqual({ level: 1 });

    await tick(1000);
    expect(host.calls).toHaveLength(2);
    let later!: Promise<unknown>;
    act(() => {
      later = result.current.call({ language: "fr" });
    });
    await settle();
    expect(host.calls).toHaveLength(3);
    await act(async () => {
      tool.answer(2, { level: 5 });
      await later;
    });
    expect(result.current.data).toEqual({ level: 5 });

    // The older poll fails after the newer call succeeded: nothing changes.
    await act(async () => {
      tool.answer(1, new Error("Poll failed"));
    });
    await settle();
    expect(result.current.error).toBeUndefined();
    expect(result.current.data).toEqual({ level: 5 });

    // The next poll fails and is the newest: error is set and data is kept.
    await tick(1000);
    expect(host.calls).toHaveLength(4);
    await act(async () => {
      tool.answer(3, new Error("Poll failed again"));
    });
    await settle();
    expect(result.current.error).toBeInstanceOf(ToolCallError);
    expect(result.current.error?.message).toBe("Poll failed again");
    expect(result.current.data).toEqual({ level: 5 });
  });

  it("a poll that gets a JSON-RPC error sets error, keeps data, and polling goes on", async () => {
    let failing = false;
    const host = await createTestHost({
      callTool: () => {
        if (failing) {
          throw new Error("Unknown tool: next_lesson");
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { level: 1 } };
      },
    });
    const { result } = renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host) },
    );
    await settle();
    expect(result.current.data).toEqual({ level: 1 });

    failing = true;
    await tick(1000);
    expect(result.current.error?.message).toContain("Unknown tool: next_lesson");
    expect(result.current.data).toEqual({ level: 1 });

    failing = false;
    await tick(1000);
    expect(host.calls).toHaveLength(3);
    expect(result.current.error).toBeUndefined();
  });

  it("loading is true only until the first poll answers", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host) },
    );
    expect(result.current.loading).toBe(true);
    await settle();
    expect(host.calls).toHaveLength(1);
    expect(result.current.loading).toBe(true);

    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    expect(result.current.loading).toBe(false);

    // Later polls don't flash the spinner.
    await tick(1000);
    expect(host.calls).toHaveLength(2);
    expect(result.current.loading).toBe(false);
    await act(async () => {
      tool.answer(1, { level: 2 });
    });
    await settle();
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ level: 2 });
  });

  it("ui/resource-teardown stops the hook's polling", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host) },
    );
    await settle();
    await tick(1000);
    expect(host.calls).toHaveLength(2);

    await expect(host.bridge.teardownResource({})).resolves.toEqual({});
    await settle();
    const before = host.calls.length;
    await tick(10_000);

    expect(host.calls).toHaveLength(before);
  });

  it("without refetchInterval the hook polls nothing, even with input", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    renderHook(() => useCallTool<NextLesson>("next_lesson", { input: { language: "es" } }), {
      wrapper: wrapperFor(host),
    });
    await host.initialized;
    await settle();
    await tick(10_000);

    expect(host.calls).toEqual([]);
  });
});

describe("useCallTool with refetchInterval, L58 rules", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const okHost = () =>
    createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });

  /** A hook polling `next_lesson` with the given language and interval. */
  function mountPolling(host: TestHost) {
    return renderHook(
      (props: { language: string; interval: number }) =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: props.language },
          refetchInterval: props.interval,
        }),
      { wrapper: wrapperFor(host), initialProps: { language: "es", interval: 1000 } },
    );
  }

  it("refetchInterval: 0 polls nothing, like undefined", async () => {
    const host = await okHost();
    const { result } = renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", { input: { language: "es" }, refetchInterval: 0 }),
      { wrapper: wrapperFor(host) },
    );
    await host.initialized;
    await settle();
    // Checked before any timer advances: a 0 ms interval would otherwise spin the fake clock.
    expect(host.calls).toEqual([]);
    await tick(10_000);
    expect(host.calls).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBeUndefined();
  });

  it("refetchInterval: 500 throws the RangeError poll throws, and sends nothing", async () => {
    const host = await okHost();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let thrown: unknown;
    try {
      renderHook(
        () =>
          useCallTool<NextLesson>("next_lesson", {
            input: { language: "es" },
            refetchInterval: 500,
          }),
        { wrapper: wrapperFor(host) },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RangeError);
    expect((thrown as RangeError).message).toContain("@hitchapps/sdk");
    expect((thrown as RangeError).message).toContain("500");
    await settle();
    expect(host.calls).toEqual([]);
  });

  it("under StrictMode the hook sends exactly one tools/call at mount", async () => {
    const host = await okHost();
    renderHook(
      () =>
        useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        }),
      { wrapper: wrapperFor(host), reactStrictMode: true },
    );
    await settle();

    expect(host.calls).toHaveLength(1);
  });

  it("an older slow call() never overwrites a newer poll answer", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = mountPolling(host);
    await settle();
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();

    let slow!: Promise<unknown>;
    act(() => {
      slow = result.current.call({ language: "fr" });
    });
    await settle();
    await tick(1000); // a poll sent after the call: host call 2
    expect(host.calls).toHaveLength(3);
    await act(async () => {
      tool.answer(2, { level: 8 });
    });
    await settle();
    expect(result.current.data).toEqual({ level: 8 });

    await act(async () => {
      tool.answer(1, { level: 5 });
      await slow;
    });
    await settle();
    expect(result.current.data).toEqual({ level: 8 });
  });

  it("a poll whose call is sent after a call() has settled applies", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = mountPolling(host);
    await settle();
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    let call!: Promise<unknown>;
    act(() => {
      call = result.current.call({ language: "fr" });
    });
    await settle();
    await act(async () => {
      tool.answer(1, { level: 5 });
      await call;
    });
    expect(result.current.data).toEqual({ level: 5 });

    await tick(1000);
    expect(host.calls).toHaveLength(3);
    await act(async () => {
      tool.answer(2, { level: 7 });
    });
    await settle();

    expect(result.current.data).toEqual({ level: 7 });
  });

  it("a poll sent after a still-pending call() applies when it answers first, and the older call's answer is dropped for data and error", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result } = mountPolling(host);
    await settle();
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    let call!: Promise<{ data: unknown; error: Error | undefined }>;
    act(() => {
      call = result.current.call({ language: "fr" });
    });
    await settle();
    await tick(1000); // the poll's call is sent after the call()
    expect(host.calls).toHaveLength(3);
    await act(async () => {
      tool.answer(2, { level: 7 });
    });
    await settle();
    expect(result.current.data).toEqual({ level: 7 });

    await act(async () => {
      tool.answer(1, { level: 5 });
      await call;
    });
    await settle();

    // The call's own outcome still carries its own answer; the hook keeps the newer poll's.
    await expect(call).resolves.toEqual({ data: { level: 5 }, error: undefined });
    expect(result.current.data).toEqual({ level: 7 });
    expect(result.current.error).toBeUndefined();
  });

  it("after a call(), an input-change restart applies the new poll's first answer", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result, rerender } = mountPolling(host);
    await settle();
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    let call!: Promise<unknown>;
    act(() => {
      call = result.current.call({ language: "fr" });
    });
    await settle();
    await act(async () => {
      tool.answer(1, { level: 5 });
      await call;
    });

    rerender({ language: "de", interval: 1000 });
    await settle();
    expect(host.calls).toHaveLength(3);
    expect(host.calls[2]).toMatchObject({ arguments: { language: "de" } });
    await act(async () => {
      tool.answer(2, { level: 9 });
    });
    await settle();

    expect(result.current.data).toEqual({ level: 9 });
  });

  it("a restart on a new input sets loading until that input's first answer and keeps data meanwhile; a changed interval alone doesn't", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result, rerender } = mountPolling(host);
    await settle();
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ level: 1 });

    // A changed interval restarts the poll but doesn't show a spinner.
    rerender({ language: "es", interval: 4000 });
    await settle();
    expect(host.calls).toHaveLength(2);
    expect(result.current.loading).toBe(false);
    await act(async () => {
      tool.answer(1, { level: 2 });
    });
    await settle();

    // A new input does, and the previous input's data stays until the new answer.
    rerender({ language: "de", interval: 4000 });
    await settle();
    expect(host.calls).toHaveLength(3);
    expect(host.calls[2]).toMatchObject({ arguments: { language: "de" } });
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toEqual({ level: 2 });

    await act(async () => {
      tool.answer(2, { level: 3 });
    });
    await settle();
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ level: 3 });
  });

  it("a call() made before the handshake is numbered when it is sent, not when it is made", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    // The poll's effect (inside the hook) runs before this effect, so both wait on the gate, the poll first.
    const { result } = renderHook(
      () => {
        const hook = useCallTool<NextLesson>("next_lesson", {
          input: { language: "es" },
          refetchInterval: 1000,
        });
        const started = useRef(false);
        useEffect(() => {
          if (!started.current) {
            started.current = true;
            void hook.call({ language: "fr" });
          }
        }, [hook.call]);
        return hook;
      },
      { wrapper: wrapperFor(host) },
    );
    await settle();
    // When the gate opened, the poll was sent first and the call second.
    expect(host.calls).toHaveLength(2);
    expect(host.calls[0]).toMatchObject({ arguments: { language: "es" } });
    expect(host.calls[1]).toMatchObject({ arguments: { language: "fr" } });

    // The call (sent last) answers first, then the poll (sent first, so older).
    await act(async () => {
      tool.answer(1, { level: 5 });
    });
    await settle();
    expect(result.current.data).toEqual({ level: 5 });
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();

    expect(result.current.data).toEqual({ level: 5 });
  });

  it("switching input A to B to A before B answers sets loading until the restarted A poll answers", async () => {
    const tool = manualTool();
    const host = await createTestHost({ callTool: tool.callTool });
    const { result, rerender } = mountPolling(host);
    await settle();
    await act(async () => {
      tool.answer(0, { level: 1 });
    });
    await settle();
    expect(result.current.loading).toBe(false);

    rerender({ language: "de", interval: 1000 });
    await settle();
    expect(host.calls).toHaveLength(2);
    expect(result.current.loading).toBe(true);

    // Back to the first input before B answered: its poll restarts and has not answered yet.
    rerender({ language: "es", interval: 1000 });
    await settle();
    expect(host.calls).toHaveLength(3);
    expect(host.calls[2]).toMatchObject({ arguments: { language: "es" } });
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toEqual({ level: 1 });

    await act(async () => {
      tool.answer(2, { level: 3 });
    });
    await settle();
    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ level: 3 });
  });
});
