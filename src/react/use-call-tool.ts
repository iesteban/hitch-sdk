// useCallTool: reactivity over `widget.callTool` (A1). The call itself, the handshake wait and the
// error mapping live in the widget client.

import { useCallback, useEffect, useRef, useState } from "react";
import type { InferToolData, InferToolInput, InferToolName, ToolHandle } from "../core/types";
import type { PollOptions } from "../widget/client";
import { useWidget } from "./provider";

// The internal channel of `widget.poll` (see src/widget/client.ts): the same registry symbol.
const POLL_CALL_SENT = Symbol.for("@hitchapps/sdk.pollCallSent");

/**
 * `refetchInterval` polls with `input` (D-A6). A tool whose input has a required field must be given
 * `input` to poll, so `useCallTool<typeof getLesson>("get_lesson", { refetchInterval: 2000 })` without
 * it doesn't compile. A tool whose input is `{}` (`z.object({})`) may leave it out. `input` is read only
 * when polling; `call(input)` takes its own. The poll restarts when the interval or the content of `input` changes.
 * `refetchInterval` is in milliseconds, at least 1000, counted from each answer; `0` means no polling.
 */
export type UseCallToolOptions<H extends ToolHandle = ToolHandle> =
  // biome-ignore lint/complexity/noBannedTypes: `{} extends I` asks whether the empty object is a valid input, i.e. whether every field is optional.
  {} extends InferToolInput<H>
    ? { input?: InferToolInput<H>; refetchInterval?: number }
    :
        | { input: InferToolInput<H>; refetchInterval: number }
        | { input?: InferToolInput<H>; refetchInterval?: undefined };

/** What one `call()` came to. */
export interface CallOutcome<H extends ToolHandle> {
  data: InferToolData<H> | undefined;
  error: Error | undefined;
}

export interface UseCallTool<H extends ToolHandle> {
  /** Never rejects. Resolves this call's own outcome; `data` and `error` below follow the newest call or poll. */
  call(input: InferToolInput<H>): Promise<CallOutcome<H>>;
  /** The newest successful result of a call or poll. */
  data: InferToolData<H> | undefined;
  /** The newest call or poll's failure; a later success clears it. */
  error: Error | undefined;
  /** True while a `call()` is pending, and until the first poll answers when `refetchInterval` is set. */
  loading: boolean;
}

interface Shown<H extends ToolHandle> {
  data: InferToolData<H> | undefined;
  error: Error | undefined;
}

/**
 * Calls a server tool by name from the widget: `useCallTool<typeof getState>("get_state")`. The type
 * argument types the input and `data`, and the name must be the handle's. Mounting calls nothing.
 */
export function useCallTool<H extends ToolHandle = ToolHandle>(
  name: InferToolName<H>,
  options?: UseCallToolOptions<H>,
): UseCallTool<H> {
  const widget = useWidget();
  const [shown, setShown] = useState<Shown<H>>({ data: undefined, error: undefined });
  const [pending, setPending] = useState(0);
  // Every call takes the next number; a result applies only when it is newer than the last one applied.
  const issued = useRef(0);
  const applied = useRef(0);
  // Which poll generation has answered: a restart on a new name or input starts a new generation.
  const [answeredPoll, setAnsweredPoll] = useState<{ key: string; generation: number }>();
  const generation = useRef(0);
  const generationKey = useRef<string | undefined>(undefined);
  const refetchInterval = options?.refetchInterval;
  // Content, not identity: a new object with the same fields doesn't restart the poll.
  const inputKey = JSON.stringify(options?.input ?? {});

  // A result applies only when it is newer than the last one applied, whether it answers a call or a poll.
  const apply = useCallback((sequence: number, outcome: CallOutcome<H>): void => {
    if (sequence > applied.current) {
      applied.current = sequence;
      const { data, error } = outcome;
      setShown((current) => ({ data: error ? current.data : data, error }));
    }
  }, []);

  const call = useCallback(
    async (input: InferToolInput<H>): Promise<CallOutcome<H>> => {
      setPending((count) => count + 1);
      // Numbered when the request is sent, after the handshake, like a poll's call (A6).
      let sequence: number | undefined;
      let outcome: CallOutcome<H>;
      try {
        const internalCall = widget.callTool as (
          name: InferToolName<H>,
          input: InferToolInput<H>,
          channel: { [POLL_CALL_SENT]: () => void },
        ) => Promise<InferToolData<H> | undefined>;
        const data = await internalCall.call(widget, name, input, {
          [POLL_CALL_SENT]: () => {
            sequence = ++issued.current;
          },
        });
        outcome = { data, error: undefined };
      } catch (cause) {
        outcome = {
          data: undefined,
          error: cause instanceof Error ? cause : new Error(String(cause)),
        };
      }
      setPending((count) => count - 1);
      // Never sent (the handshake failed): nothing is older, so it is the newest.
      apply(sequence ?? ++issued.current, outcome);
      return outcome;
    },
    [widget, name, apply],
  );

  const pollKey = `${name}\u0000${inputKey}`;
  // 0 means no polling, like undefined; any other value is checked by widget.poll, which throws a RangeError.
  const polling = refetchInterval !== undefined && refetchInterval !== 0;
  useEffect(() => {
    if (!polling) {
      return;
    }
    const input = JSON.parse(inputKey) as InferToolInput<H>;
    if (generationKey.current !== pollKey) {
      generationKey.current = pollKey;
      generation.current += 1;
    }
    const startedGeneration = generation.current;
    const answered = (sequence: number, outcome: CallOutcome<H>): void => {
      setAnsweredPoll({ key: pollKey, generation: startedGeneration });
      apply(sequence, outcome);
    };
    const options: PollOptions<H> & {
      [POLL_CALL_SENT]: () => Pick<PollOptions<H>, "onData" | "onError">;
    } = {
      intervalMs: refetchInterval as number,
      // Reached only when no call was sent (a failed connect): nothing is older, so it is the newest.
      onData: (data) => answered(++issued.current, { data, error: undefined }),
      onError: (error) => answered(++issued.current, { data: undefined, error }),
      // A poll's call takes the next sequence number when it is sent (A6).
      [POLL_CALL_SENT]: () => {
        const sequence = ++issued.current;
        return {
          onData: (data) => answered(sequence, { data, error: undefined }),
          onError: (error) => answered(sequence, { data: undefined, error }),
        };
      },
    };
    return widget.poll<H>(name, input, options);
  }, [widget, name, polling, refetchInterval, inputKey, pollKey, apply]);

  // True until the current generation's first answer; a changed interval alone doesn't start a new one.
  const waitingForFirstPoll =
    polling && (answeredPoll?.key !== pollKey || answeredPoll.generation !== generation.current);
  return {
    call,
    data: shown.data,
    error: shown.error,
    loading: pending > 0 || waitingForFirstPoll,
  };
}
