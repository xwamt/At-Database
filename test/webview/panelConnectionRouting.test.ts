import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PANELS = [
  'src/webview/TableStructurePanel.ts',
  'src/webview/TableDataPanel.ts',
  'src/webview/QueryPanel.ts'
];

function readSource(relativePath: string): string {
  return readFileSync(resolve(__dirname, '../../', relativePath), 'utf8');
}

describe('webview panels route database access through ConnectionService', () => {
  it.each(PANELS)('%s does not read connection passwords itself', (panel) => {
    expect(readSource(panel)).not.toContain('getPassword(');
  });

  it.each(PANELS)('%s does not hand-assemble driver options', (panel) => {
    expect(readSource(panel)).not.toMatch(/config:\s*(connection|queryConnection)\b/);
  });
});
