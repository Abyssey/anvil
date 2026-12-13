/** Leading-edge + rAF-coalesced batcher: 0ms first-token latency, <= 60Hz commits during bursts. */
export interface StreamDeltaBatcher {
  enqueue: (sessionId: string, kind: "token" | "thinking", text: string) => void;
  flush: (sessionId: string) => void;
  clear: (sessionId: string) => void;
  clearAll: () => void;
}

interface PendingBucket {
  token: string;
  thinking: string;
}

export function createStreamDeltaBatcher(
  onFlush: (sessionId: string, tokenDelta: string, thinkingDelta: string) => void,
): StreamDeltaBatcher {
  const buckets = new Map<string, PendingBucket>();
  const cooldownSessions = new Set<string>();
  let scheduledHandle: number | null = null;

  const flushAll = () => {
    scheduledHandle = null;
    if (buckets.size === 0) {
      cooldownSessions.clear();
      return;
    }
    const entries = Array.from(buckets.entries());
    buckets.clear();
    for (const [sid, bucket] of entries) {
      if (bucket.token || bucket.thinking) {
        onFlush(sid, bucket.token, bucket.thinking);
      }
    }
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      scheduledHandle = window.requestAnimationFrame(() => {
        scheduledHandle = null;
        if (buckets.size > 0) flushAll();
        else cooldownSessions.clear();
      });
    } else {
      cooldownSessions.clear();
    }
  };

  const armCooldown = (sessionId: string) => {
    cooldownSessions.add(sessionId);
    if (scheduledHandle !== null) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      scheduledHandle = window.requestAnimationFrame(flushAll);
    } else {
      queueMicrotask(flushAll);
    }
  };

  return {
    enqueue(sessionId, kind, text) {
      if (!text) return;
      if (!cooldownSessions.has(sessionId) && !buckets.has(sessionId)) {
        armCooldown(sessionId);
        onFlush(sessionId, kind === "token" ? text : "", kind === "thinking" ? text : "");
        return;
      }
      let bucket = buckets.get(sessionId);
      if (!bucket) {
        bucket = { token: "", thinking: "" };
        buckets.set(sessionId, bucket);
      }
      if (kind === "token") bucket.token += text;
      else bucket.thinking += text;
      armCooldown(sessionId);
    },

    flush(sessionId) {
      const bucket = buckets.get(sessionId);
      if (!bucket) return;
      buckets.delete(sessionId);
      if (bucket.token || bucket.thinking) {
        onFlush(sessionId, bucket.token, bucket.thinking);
      }
    },

    clear(sessionId) {
      buckets.delete(sessionId);
      cooldownSessions.delete(sessionId);
    },

    clearAll() {
      buckets.clear();
      cooldownSessions.clear();
      if (
        scheduledHandle !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(scheduledHandle);
      }
      scheduledHandle = null;
    },
  };
}
