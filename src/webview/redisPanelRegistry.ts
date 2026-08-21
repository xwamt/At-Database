import type { ConnectionConfig } from '../config/schema';

export const MAX_REDIS_PANELS = 16;

const registry = new Map<string, { connectionId: string; connection: ConnectionConfig }>();

export function registerRedisPanel(panelId: string, connection: ConnectionConfig): void {
  if (!registry.has(panelId) && registry.size >= MAX_REDIS_PANELS) {
    throw new Error('MAX_PANELS');
  }

  registry.set(panelId, {
    connectionId: connection.id,
    connection
  });
}

export function getRedisPanel(
  panelId: string
): { connectionId: string; connection: ConnectionConfig } | undefined {
  return registry.get(panelId);
}

export function unregisterRedisPanel(panelId: string): void {
  registry.delete(panelId);
}
