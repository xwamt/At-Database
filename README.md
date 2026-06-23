# AT Database

AT Database is a Cursor extension for browsing databases and running SQL queries with a practical daily workflow.

## Install From VSIX

1. Build the package:

```bash
npm run package:base
```

2. Install with Cursor CLI:

```bash
cursor --install-extension ./at-database-0.2.0.vsix
```

If `cursor` is not available in your shell, install from the Cursor UI extension panel by choosing "Install from VSIX".

## Development Commands

- Build extension bundle: `npm run build`
- Build base variant only: `npm run build:base`
- Type check: `npm run typecheck`
- Test: `npm test`
- Package base VSIX: `npm run package:base`

## M2 Scope (Completed)

- DBX-inspired webview UI flow adapted for AT Database
- PostgreSQL and MySQL query support in one extension
- Inline data grid edit/update/delete interactions
- Safety guardrails for risky SQL actions and safer query workflow
- Table structure panel for schema inspection during query work

## M3 Preview

- Redis-first browsing and key/value workflows
- Better query history, diagnostics, and session introspection
- Expanded quality pass for UX polish and reliability
