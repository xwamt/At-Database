import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../../src/config/schema';
import type { SchemaDiffResult, SchemaDiffService } from '../../src/db/diff/SchemaDiffService';
import { SchemaDiffPanel } from '../../src/webview/SchemaDiffPanel';

vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const actualWindow = actual.window as Record<string, unknown>;
  const actualWorkspace = actual.workspace as Record<string, unknown>;
  return {
    ...actual,
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      ...actualWindow,
      activeColorTheme: { kind: 1 }
    },
    workspace: {
      ...actualWorkspace,
      fs: { writeFile: vi.fn(async () => undefined) }
    }
  };
});

interface FakePanel {
  panel: {
    webview: {
      html: string;
      cspSource: string;
      asWebviewUri(uri: unknown): unknown;
      postMessage: ReturnType<typeof vi.fn>;
      onDidReceiveMessage(handler: (message: unknown) => unknown): { dispose(): void };
    };
    visible: boolean;
    onDidChangeViewState(handler: () => void): { dispose(): void };
    onDidDispose(handler: () => void): { dispose(): void };
    dispose(): void;
  };
  posted: Array<Record<string, unknown>>;
  send(message: Record<string, unknown>): Promise<void>;
}

function createFakePanel(): FakePanel {
  const posted: Array<Record<string, unknown>> = [];
  const handlers: Array<(message: unknown) => unknown> = [];
  const panel: FakePanel['panel'] = {
    webview: {
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: (uri: unknown) => uri,
      postMessage: vi.fn((message: Record<string, unknown>) => {
        posted.push(message);
        return Promise.resolve(true);
      }),
      onDidReceiveMessage: (handler) => {
        handlers.push(handler);
        return { dispose: () => undefined };
      }
    },
    visible: true,
    onDidChangeViewState: () => ({ dispose: () => undefined }),
    onDidDispose: () => ({ dispose: () => undefined }),
    dispose: () => undefined
  };
  return {
    panel,
    posted,
    send: async (message) => {
      for (const handler of handlers) {
        await handler(message);
      }
    }
  };
}

function connection(id: string, driver: 'postgresql' | 'mysql'): ConnectionConfig {
  return {
    id,
    label: id,
    driver,
    host: '127.0.0.1',
    port: 5432,
    database: 'db',
    username: 'u',
    ssl: false,
    sslAllowInvalidCert: false
  };
}

function diffResult(migrationSql: string): SchemaDiffResult {
  return {
    sourceDatabase: 'src_db',
    targetDatabase: 'tgt_db',
    driver: 'postgresql',
    sourceSchema: 'sales',
    targetSchema: 'archive',
    tables: [],
    migrationSql
  };
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('SchemaDiffPanel', () => {
  const context = { extensionUri: vscode.Uri.file('/ext') } as unknown as vscode.ExtensionContext;
  const windowAny = vscode.window as unknown as Record<string, unknown> & {
    __resetDialogs(): void;
    __setSaveDialogResult(path: string): void;
  };
  const writeFile = (vscode.workspace as unknown as { fs: { writeFile: ReturnType<typeof vi.fn> } })
    .fs.writeFile;

  beforeEach(() => {
    windowAny.__resetDialogs();
    writeFile.mockClear();
  });

  function openPanel(migrationSql: string): {
    fake: FakePanel;
    compareSchemas: ReturnType<typeof vi.fn>;
  } {
    const fake = createFakePanel();
    windowAny.createWebviewPanel = vi.fn(() => fake.panel);
    const compareSchemas = vi.fn().mockResolvedValue(diffResult(migrationSql));
    SchemaDiffPanel.open(
      context,
      connection('src-conn', 'postgresql'),
      connection('tgt-conn', 'postgresql'),
      'src_db',
      'tgt_db',
      { compareSchemas } as unknown as SchemaDiffService,
      undefined,
      'sales',
      'archive'
    );
    return { fake, compareSchemas };
  }

  it('passes source/target schemas through to compareSchemas and posts the result', async () => {
    const { fake, compareSchemas } = openPanel('CREATE TABLE "sales"."t" ();');
    await flushAsync();

    expect(compareSchemas).toHaveBeenCalledWith(
      'src-conn',
      'src_db',
      'tgt-conn',
      'tgt_db',
      'postgresql',
      'sales',
      'archive'
    );
    const message = fake.posted.find((m) => m.type === 'diffResult');
    expect(message).toBeDefined();
    expect((message?.payload as SchemaDiffResult).sourceSchema).toBe('sales');
  });

  it('saves the extension-side migration SQL through showSaveDialog + workspace.fs', async () => {
    const sql = 'DROP TABLE "sales"."old_t";\n';
    const { fake } = openPanel(sql);
    await flushAsync();
    const panelId = fake.posted.find((m) => m.type === 'diffResult')?.panelId;
    expect(panelId).toBeTruthy();

    windowAny.__setSaveDialogResult('/tmp/src_db_to_tgt_db_migration.sql');
    await fake.send({ type: 'saveMigrationSql', panelId });

    expect(writeFile).toHaveBeenCalledTimes(1);
    const [uri, contents] = writeFile.mock.calls[0]!;
    expect((uri as { fsPath: string }).fsPath).toBe('/tmp/src_db_to_tgt_db_migration.sql');
    expect(Buffer.from(contents as Uint8Array).toString('utf8')).toBe(sql);
  });

  it('warns instead of opening a save dialog when there is no migration SQL', async () => {
    const showWarningMessage = vi.fn(async () => undefined);
    windowAny.showWarningMessage = showWarningMessage;
    const { fake } = openPanel('   ');
    await flushAsync();
    const panelId = fake.posted.find((m) => m.type === 'diffResult')?.panelId;

    await fake.send({ type: 'saveMigrationSql', panelId });

    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('ignores save requests addressed to another panel', async () => {
    const { fake } = openPanel('DROP TABLE "t";');
    await flushAsync();

    windowAny.__setSaveDialogResult('/tmp/never-used.sql');
    await fake.send({ type: 'saveMigrationSql', panelId: 'someone-else' });

    expect(writeFile).not.toHaveBeenCalled();
  });
});
