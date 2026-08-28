import { describe, expect, it } from 'vitest';
import {
  AT_DATABASE_PLUGIN_ID,
  AT_DATABASE_PLUGIN_DISPLAY_NAME,
  AT_DATABASE_TOOL_CATALOG
} from '../../src/mcp/toolCatalog';

describe('AT Database MCP Tool Catalog', () => {
  it('has valid plugin identity', () => {
    expect(AT_DATABASE_PLUGIN_ID).toBe('at.database');
    expect(AT_DATABASE_PLUGIN_DISPLAY_NAME).toBe('AT Database');
  });

  it('declares unique tool names and valid schemas', () => {
    const names = new Set<string>();

    for (const tool of AT_DATABASE_TOOL_CATALOG) {
      expect(names.has(tool.name), `Duplicate tool name: ${tool.name}`).toBe(false);
      names.add(tool.name);

      expect(tool.description).toBeTruthy();
      expect(tool.title).toBeTruthy();
      expect(['read', 'write', 'exec']).toContain(tool.risk);
      expect(tool.inputSchema).toBeDefined();
      expect(tool.inputSchema.type).toBe('object');
    }

    expect(names.size).toBe(19);
    expect(names).toContain('db_list_connections');
    expect(names).toContain('db_list_databases');
    expect(names).toContain('db_list_tables');
    expect(names).toContain('db_get_table_structure');
    expect(names).toContain('db_query');
    expect(names).toContain('db_execute_query');
    expect(names).toContain('db_sample_rows');
    expect(names).toContain('db_explain_query');
    expect(names).toContain('db_test_connection');
    expect(names).toContain('db_export_table');
    expect(names).toContain('db_redis_scan');
    expect(names).toContain('db_redis_get');
    expect(names).toContain('db_redis_set');
    expect(names).toContain('db_redis_delete');
    expect(names).toContain('db_redis_expire');
    expect(names).toContain('db_redis_xadd');
    expect(names).toContain('db_redis_publish');
    expect(names).toContain('db_get_slow_queries');
    expect(names).toContain('db_compare_schemas');
  });

  it('marks db_query as read and db_execute_query as write', () => {
    const byName = new Map(AT_DATABASE_TOOL_CATALOG.map((tool) => [tool.name, tool]));
    expect(byName.get('db_query')!.risk).toBe('read');
    expect(byName.get('db_execute_query')!.risk).toBe('write');
    expect(byName.get('db_execute_query')!.description).toContain('atDatabase.mcp.allowWrite');
  });

  it('exposes a database property on every redis tool schema', () => {
    const redisTools = AT_DATABASE_TOOL_CATALOG.filter((tool) => tool.name.startsWith('db_redis_'));
    expect(redisTools.length).toBe(7);
    for (const tool of redisTools) {
      const properties = tool.inputSchema.properties as Record<string, { type?: string }>;
      expect(properties.database, `${tool.name} should accept a database index`).toBeDefined();
    }
  });
});
