/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createBridge } from '../../webview/adapters/vscode-bridge';

describe('createBridge', () => {
  it('resolves post with matching requestId', async () => {
    const postMessage = vi.fn();
    const bridge = createBridge({ postMessage, getState: () => undefined, setState: () => {} });
    const promise = bridge.post<{ ok: boolean }>('ping', { x: 1 });
    const sent = postMessage.mock.calls[0][0];
    expect(sent.type).toBe('ping');
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'ping', requestId: sent.requestId, payload: { ok: true } }
      })
    );
    await expect(promise).resolves.toEqual({ ok: true });
  });
});
