import { randomUUID } from '../utils/uuid';

export interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export function createBridge(api: VsCodeApi) {
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  window.addEventListener('message', (event) => {
    const msg = event.data as { type?: string; requestId?: string; payload?: unknown; error?: string };
    if (!msg?.requestId) return;
    const entry = pending.get(msg.requestId);
    if (!entry) return;
    pending.delete(msg.requestId);
    if (msg.error) entry.reject(new Error(msg.error));
    else entry.resolve(msg.payload);
  });

  return {
    post<T>(type: string, payload?: unknown): Promise<T> {
      const requestId = randomUUID();
      return new Promise<T>((resolve, reject) => {
        pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject });
        api.postMessage({ type, requestId, payload });
      });
    },
    on(type: string, handler: (payload: unknown) => void) {
      const listener = (event: MessageEvent) => {
        const msg = event.data;
        if (msg?.type === type && !msg.requestId) handler(msg.payload ?? msg);
      };
      window.addEventListener('message', listener);
      return () => window.removeEventListener('message', listener);
    },
    getState<T>(): T | undefined {
      return api.getState() as T | undefined;
    },
    setState<T>(state: T): void {
      api.setState(state);
    }
  };
}
