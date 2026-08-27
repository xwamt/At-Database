import { randomUUID } from '../utils/uuid';

export interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export const BRIDGE_REQUEST_TIMEOUT_MS = 30_000;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createBridge(api: VsCodeApi) {
  const pending = new Map<string, PendingRequest>();
  const handlers = new Map<string, Set<(payload: unknown) => void>>();

  // Single window listener dispatching through the handler map, instead of one
  // addEventListener per on() subscription.
  window.addEventListener('message', (event) => {
    const msg = event.data as { type?: string; requestId?: string; payload?: unknown; error?: string };
    if (msg?.requestId) {
      const entry = pending.get(msg.requestId);
      if (!entry) return;
      pending.delete(msg.requestId);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error));
      else entry.resolve(msg.payload);
      return;
    }
    if (!msg?.type) return;
    const typeHandlers = handlers.get(msg.type);
    if (!typeHandlers || typeHandlers.size === 0) return;
    const payload = msg.payload ?? msg;
    // Copy so handlers that unsubscribe during dispatch stay safe.
    for (const handler of [...typeHandlers]) {
      handler(payload);
    }
  });

  return {
    post<T>(type: string, payload?: unknown): Promise<T> {
      const requestId = randomUUID();
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(`Bridge request "${type}" timed out after ${BRIDGE_REQUEST_TIMEOUT_MS}ms`));
        }, BRIDGE_REQUEST_TIMEOUT_MS);
        pending.set(requestId, { resolve: resolve as (value: unknown) => void, reject, timer });
        api.postMessage({ type, requestId, payload });
      });
    },
    on(type: string, handler: (payload: unknown) => void) {
      let typeHandlers = handlers.get(type);
      if (!typeHandlers) {
        typeHandlers = new Set();
        handlers.set(type, typeHandlers);
      }
      typeHandlers.add(handler);
      return () => {
        typeHandlers.delete(handler);
        if (typeHandlers.size === 0) {
          handlers.delete(type);
        }
      };
    },
    getState<T>(): T | undefined {
      return api.getState() as T | undefined;
    },
    setState<T>(state: T): void {
      api.setState(state);
    }
  };
}
