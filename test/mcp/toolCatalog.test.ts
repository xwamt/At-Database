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

    expect(names.size).toBeGreaterThanOrEqual(10);
    expect(names).toContain('db_list_connections');
    expect(names).toContain('db_list_tables');
    expect(names).toContain('db_get_table_structure');
    expect(names).toContain('db_execute_query');
    expect(names).toContain('db_redis_scan');
    expect(names).toContain('db_redis_get');
    expect(names).toContain('db_redis_xadd');
    expect(names).toContain('db_redis_publish');
    expect(names).toContain('db_get_slow_queries');
    expect(names).toContain('db_compare_schemas');
  });
});
