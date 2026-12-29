import type { PlayableRunOutput } from "./runBest";
import { isUnreliableSource } from "./sourceHealth";

function keyFor({ stream }: PlayableRunOutput) {
  return stream.type === "hls" ? stream.playlist : JSON.stringify(stream.qualities);
}

// One queue per title/episode. Every verified stream stays available as a
// fallback, so a stream that fails or stalls while playing can hand over to
// the next working one.
export function createStartupQueue() {
  const waiting = new Map<string, PlayableRunOutput>();
  const tried = new Set<string>();
  let closed = false;
  let pending: (() => void) | undefined;
  return {
    add(output: PlayableRunOutput) {
      const key = keyFor(output);
      if (closed || tried.has(key)) return;
      waiting.set(key, output);
      pending?.();
    },
    markTried(output: PlayableRunOutput) {
      const key = keyFor(output);
      waiting.delete(key);
      tried.add(key);
    },
    next(failedId: string, onReady: (output: PlayableRunOutput | null) => void) {
      const cancel = () => {
        clearTimeout(timer);
        if (pending === tryNext) pending = undefined;
      };
      const tryNext = () => {
        const candidates = [...waiting.values()];
        // A different source is worth more than another stream from the one
        // that just failed; among those, the most reliable one comes first.
        const otherSources = candidates.filter((entry) => entry.sourceId !== failedId);
        const pool = otherSources.length > 0 ? otherSources : candidates;
        const reliable = pool.filter((entry) => !isUnreliableSource(entry.sourceId));
        const ranked = (reliable.length > 0 ? reliable : pool)
          .slice()
          .sort((a, b) => (b.sourceRank ?? 0) - (a.sourceRank ?? 0));
        const next = ranked[0];
        if (!next) {
          if (closed) {
            cancel();
            onReady(null);
          }
          return;
        }
        cancel();
        onReady(next);
      };
      const timer = setTimeout(() => {
        cancel();
        onReady(null);
      }, 8000);
      pending = tryNext;
      tryNext();
      return cancel;
    },
    close() {
      closed = true;
      waiting.clear();
      const notifyClosed = pending;
      pending = undefined;
      notifyClosed?.();
    },
  };
}
