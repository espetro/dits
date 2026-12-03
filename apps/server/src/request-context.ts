import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request id propagated through async context so log lines and AppError
 * `context.ref` values correlate with the `x-request-id` response header.
 */
const store = new AsyncLocalStorage<string>();

export function currentRequestId(): string | undefined {
  return store.getStore();
}

export function runWithRequestId<T>(id: string, fn: () => T): T {
  return store.run(id, fn);
}
