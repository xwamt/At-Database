/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_REQUEST_TIMEOUT_MS, createBridge } from '../../webview/adapters/vscode-bridge';

function createApi() {
  return { postMessage: vi.fn(), getState: () => undefined, setState: () => {} };
}

describe('createBridge', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('resolves post with matching requestId', async () => {
    const api = createApi();
    const bridge = createBridge(api);
    const promise = bridge.post<{ ok: boolean }>('ping', { x: 1 });
    const sent = api.postMessage.mock.calls[0][0];
    expect(sent.type).toBe('ping');
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'ping', requestId: sent.requestId, payload: { ok: true } }
      })
    );
    await expect(promise).resolves.toEqual({ ok: true });
  });

  it('rejects post with bridge error payloads', async () => {
    const api = createApi();
    const bridge = createBridge(api);
    const promise = bridge.post('boom');
    const sent = api.postMessage.mock.calls[0][0];
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { requestId: sent.requestId, error: 'exploded' }
      })
    );
    await expect(promise).rejects.toThrow('exploded');
  });

  it('rejects pending requests after the 30s timeout', async () => {
    vi.useFakeTimers();
    const bridge = createBridge(createApi());
    const promise = bridge.post('slow');
    const expectation = expect(promise).rejects.toThrow(/timed out/);
    vi.advanceTimersByTime(BRIDGE_REQUEST_TIMEOUT_MS);
    await expectation;

    // A late response after the timeout must be ignored (entry was deleted).
    expect(() =>
      window.dispatchEvent(
        new MessageEvent('message', { data: { requestId: 'unknown', payload: 1 } })
      )
    ).not.toThrow();
  });

  it('dispatches broadcasts through a single window listener with a handler map', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const bridge = createBridge(createApi());
    const listenersAfterCreate = addSpy.mock.calls.filter(([type]) => type === 'message').length;
    expect(listenersAfterCreate).toBe(1);

    const seen: Array<[string, unknown]> = [];
    const offA = bridge.on('tick', (payload) => seen.push(['a', payload]));
    const offB = bridge.on('tick', (payload) => seen.push(['b', payload]));
    bridge.on('other', (payload) => seen.push(['other', payload]));

    // on() must not register additional window listeners.
    expect(addSpy.mock.calls.filter(([type]) => type === 'message').length).toBe(1);

    window.dispatchEvent(new MessageEvent('message', { data: { type: 'tick', payload: 1 } }));
    expect(seen).toEqual([
      ['a', 1],
      ['b', 1]
    ]);

    offA();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'tick', payload: 2 } }));
    expect(seen).toEqual([
      ['a', 1],
      ['b', 1],
      ['b', 2]
    ]);
    offB();
  });

  it('does not deliver response-style messages (with requestId) to on() handlers', () => {
    const bridge = createBridge(createApi());
    const handler = vi.fn();
    bridge.on('queryResult', handler);

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'queryResult', requestId: 'r-1', payload: { rows: [] } }
      })
    );
    expect(handler).not.toHaveBeenCalled();

    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'queryResult', payload: { rows: [] } } })
    );
    expect(handler).toHaveBeenCalledWith({ rows: [] });
  });

  it('falls back to the whole message when payload is absent', () => {
    const bridge = createBridge(createApi());
    const handler = vi.fn();
    bridge.on('themeChanged', handler);

    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'themeChanged', themeClass: 'vscode-dark' } })
    );
    expect(handler).toHaveBeenCalledWith({ type: 'themeChanged', themeClass: 'vscode-dark' });
  });
});
