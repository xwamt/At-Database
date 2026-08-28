import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AT_DATABASE_TOOL_CATALOG } from '../../src/mcp/toolCatalog';

const readme = readFileSync(resolve(process.cwd(), 'README.md'), 'utf8');

describe('README MCP tool table (generated from toolCatalog.ts)', () => {
  const begin = readme.indexOf('<!-- MCP-TOOLS-BEGIN');
  const end = readme.indexOf('<!-- MCP-TOOLS-END -->');
  const section = readme.slice(begin, end);

  it('has both generation markers', () => {
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
  });

  it('lists every catalog tool with its risk between the markers', () => {
    for (const tool of AT_DATABASE_TOOL_CATALOG) {
      expect(section, tool.name).toContain(`| \`${tool.name}\` | \`${tool.risk}\` |`);
    }
  });

  it('lists exactly as many table rows as catalog entries', () => {
    const rows = section.split('\n').filter((line) => /^\| `db_/.test(line));
    expect(rows).toHaveLength(AT_DATABASE_TOOL_CATALOG.length);
  });

  it('keeps the tool count marker in sync with the catalog', () => {
    const match = /<!-- MCP-TOOL-COUNT -->(\d+)<!-- \/MCP-TOOL-COUNT -->/.exec(readme);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBe(AT_DATABASE_TOOL_CATALOG.length);
  });
});
