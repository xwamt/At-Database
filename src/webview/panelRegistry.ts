import type { ConnectionConfig } from '../config/schema';

export const MAX_QUERY_PANELS = 8;

const registry = new Map<string, { connectionId: string; connection: ConnectionConfig }>();

export function registerQueryPanel(panelId: string, connection: ConnectionConfig): void {
  if (!registry.has(panelId) && registry.size >= MAX_QUERY_PANELS) {
    throw new Error('MAX_PANELS');
  }

  registry.set(panelId, {
    connectionId: connection.id,
    connection
  });
}

export function getQueryPanel(panelId: string): { connectionId: string; connection: ConnectionConfig } | undefined {
  return registry.get(panelId);
}

export function unregisterQueryPanel(panelId: string): void {
  registry.delete(panelId);
}
