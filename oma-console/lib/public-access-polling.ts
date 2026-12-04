import { useCallback, useEffect, useRef, useState } from "react";

const pollDelay = 5_000;

/** Read serially; the caller returns whether any of its targets are still pending. */
export function pollPublicAccess<T>(read: (signal: AbortSignal) => Promise<T>, accept: (next: T) => boolean) {
  const controller = new AbortController();
  let timer = setTimeout(tick, pollDelay);

  async function tick() {
    try {
      const next = await read(controller.signal);
      if (controller.signal.aborted || !accept(next)) return;
    } catch {
      // A background failure should not replace the last known status or operator feedback.
    }
    if (!controller.signal.aborted) timer = setTimeout(tick, pollDelay);
  }

  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

export function usePublicAccessPolling<T>(enabled: boolean, read: (signal: AbortSignal) => Promise<T>, accept: (next: T) => boolean) {
  const cancel = useRef<() => void>(undefined);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const stop = pollPublicAccess(read, accept);
    cancel.current = stop;
    return () => {
      stop();
      cancel.current = undefined;
    };
  }, [enabled, read, accept, generation]);

  return useCallback(() => {
    // Cancel now, not at effect cleanup: the old GET may resolve as a write starts.
    cancel.current?.();
    setGeneration((current) => current + 1);
  }, []);
}
