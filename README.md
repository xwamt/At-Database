# AT Database

AT Database is a Cursor extension for browsing PostgreSQL databases and running SQL queries.

## Install From VSIX

1. Build the package:

```bash
npm run package:base
```

2. Install with Cursor CLI:

```bash
cursor --install-extension ./at-database-0.1.0.vsix
```

If `cursor` is not available in your shell, install from the Cursor UI extension panel by choosing "Install from VSIX".

## Development Commands

- Build: `npm run compile`
- Type check: `npm run typecheck`
- Test: `npm test`
- Package: `npm run package:base`

## M1 Scope

- PostgreSQL only
- Save and manage connection profiles
- Tree view for database/table navigation
- Read-only query grid for SQL results

## M2 Preview

- Editable data grid with inline update/delete flows
- Safer SQL workflow with guardrails and query templates
- Better connection/session observability and diagnostics
