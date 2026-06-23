export class Uri {
  static file(path: string) { return { fsPath: path }; }
  static joinPath(base: { fsPath: string }, ...parts: string[]) {
    return { fsPath: [base.fsPath, ...parts].join('/').replace(/\/+/g, '/') };
  }
}
export const workspace = { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) };
export const window = { createTreeView: () => ({ dispose: () => {} }), showErrorMessage: async () => {} };
export const commands = { registerCommand: () => ({ dispose: () => {} }) };
export class EventEmitter<T> {
  private listener?: (e: T) => void;
  event = (listener: (e: T) => void) => { this.listener = listener; return { dispose: () => {} }; };
  fire(value: T) { this.listener?.(value); }
}
export class TreeItem {
  constructor(public label: string, public collapsibleState: number) {}
}
export enum TreeItemCollapsibleState { None = 0, Collapsed = 1, Expanded = 2 }
