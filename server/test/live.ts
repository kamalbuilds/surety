import { test } from 'node:test';

const TRANSIENT = /\b(502|503|504)\b|UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Bad Gateway|socket hang up|fetch failed/i;

/** Runs a test against the live testnet node: transient gateway or transport errors (the public gRPC proxy answers 502 now and then) retry the whole body, assertion failures never do. */
export function liveTest(name: string, fn: () => Promise<void>, attempts = 4) {
  test(name, { timeout: 120_000 }, async () => {
    for (let i = 1; ; i++) {
      try { return await fn(); } catch (e: any) {
        const text = `${e?.message ?? e} ${e?.code ?? ''} ${e?.cause?.message ?? ''}`;
        if (e?.name === 'AssertionError' || i >= attempts || !TRANSIENT.test(text)) throw e;
        await new Promise((r) => setTimeout(r, 1500 * i));
      }
    }
  });
}
