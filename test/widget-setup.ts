// Vitest setup of the widget project. Testing Library's `waitFor` finds out that timers are fake only by
// asking Jest (`typeof jest !== "undefined"`, then a `clock` on `setTimeout`). Without a `jest` global,
// under `vi.useFakeTimers` its `waitFor` waits on a faked `setTimeout` nobody advances and never returns.
// This is the one method it calls; it moves Vitest's fake clock. Without fake timers nothing changes.
import { vi } from "vitest";

Object.assign(globalThis, {
  jest: { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) },
});
