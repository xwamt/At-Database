/**
 * PostgreSQL CREATE TABLE DDL synthesizer (pure functions, no I/O).
 *
 * Known compromises, inherent to the `TableStructure` input:
 * - Indexes carry no expression / partial / method (GIN etc.) information, so
 *   every index is rendered as a plain btree column index; UNIQUE constraints
 *   degrade to unique indexes (semantically close, not identical).
 * - Foreign keys carry no ON DELETE / ON UPDATE actions; none are emitted.
 * - CHECK / EXCLUDE constraints, identity columns, partitioning, tablespaces
 *   and storage parameters are not represented and therefore not emitted.
 */
import { quoteIdentifier } from './sqlIdentifiers';
import type { TableStructure } from './types';

export interface PgDdlOptions {
  /** Defaults to 'public'. */
  schema?: string;
  table: string;
  structure: TableStructure;
}

const SERIAL_BASE_TYPES: Record<string, string> = {
  integer: 'serial',
  bigint: 'bigserial',
  smallint: 'smallserial'
};

const NEXTVAL_DEFAULT_RE =
  /^nextval\('(?:"?[A-Za-z0-9_$]+"?\.)?"?[A-Za-z0-9_$]+"?'::regclass\)$/;

/**
 * Column type text: prefer `formattedType` (complete `format_type()` output);
 * otherwise fall back to the information_schema `data_type` verbatim. The
 * fallback cannot recover array element types or enum names, so those get a
 * TODO marker instead of an invented type.
 */
export function resolvePgColumnType(column: TableStructure['columns'][number]): string {
  if (column.formattedType) {
    return column.formattedType;
  }
  const dataType = column.dataType;
  if (dataType === 'ARRAY' || dataType === 'USER-DEFINED') {
    return `${dataType} /* TODO: array element type unknown */`;
  }
  return dataType;
}

function serialTypeFor(column: TableStructure['columns'][number]): string | undefined {
  if (!column.defaultValue || !NEXTVAL_DEFAULT_RE.test(column.defaultValue)) {
    return undefined;
  }
  const baseType = (column.formattedType ?? column.dataType).toLowerCase();
  return SERIAL_BASE_TYPES[baseType];
}

function escapeLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * Synthesizes the full DDL block: CREATE TABLE + CREATE INDEX + FK
 * constraints + COMMENT ON statements. Statements are separated by blank
 * lines; every statement carries its own trailing semicolon, so consumers
 * must not append another one (use {@link ddlWithTrailingSemicolon}).
 */
export function buildPgCreateTableDdl(options: PgDdlOptions): string {
  const schema = options.schema ?? 'public';
  const { table, structure } = options;
  const quotedTable = `${quoteIdentifier('postgresql', schema)}.${quoteIdentifier('postgresql', table)}`;

  const lines: string[] = [];
  for (const column of structure.columns) {
    const serialType = serialTypeFor(column);
    const type = serialType ?? resolvePgColumnType(column);
    const notNull = column.nullable === false ? ' NOT NULL' : '';
    // serial implies the sequence + default, so the DEFAULT clause is absorbed.
    const defaultClause =
      !serialType && column.defaultValue !== undefined && column.defaultValue !== ''
        ? ` DEFAULT ${column.defaultValue}`
        : '';
    lines.push(`  ${quoteIdentifier('postgresql', column.name)} ${type}${notNull}${defaultClause}`);
  }

  if (structure.primaryKeyColumns.length > 0) {
    const pkName =
      structure.indexes.find((idx) => idx.primary === true)?.name ?? `${table}_pkey`;
    const pkColumns = structure.primaryKeyColumns
      .map((column) => quoteIdentifier('postgresql', column))
      .join(', ');
    lines.push(`  CONSTRAINT ${quoteIdentifier('postgresql', pkName)} PRIMARY KEY (${pkColumns})`);
  }

  const statements: string[] = [`CREATE TABLE ${quotedTable} (\n${lines.join(',\n')}\n);`];

  for (const index of structure.indexes) {
    if (index.primary === true) {
      continue;
    }
    const unique = index.unique ? 'UNIQUE ' : '';
    const columns = index.columns.map((column) => quoteIdentifier('postgresql', column)).join(', ');
    statements.push(
      `CREATE ${unique}INDEX ${quoteIdentifier('postgresql', index.name)} ON ${quotedTable} (${columns});`
    );
  }

  for (const fk of structure.foreignKeys) {
    const columns = fk.columns.map((column) => quoteIdentifier('postgresql', column)).join(', ');
    const refColumns = fk.referencedColumns
      .map((column) => quoteIdentifier('postgresql', column))
      .join(', ');
    const refSchema = fk.referencedSchema ?? schema;
    const refTable = `${quoteIdentifier('postgresql', refSchema)}.${quoteIdentifier('postgresql', fk.referencedTable)}`;
    statements.push(
      `ALTER TABLE ${quotedTable}\n  ADD CONSTRAINT ${quoteIdentifier('postgresql', fk.name)} FOREIGN KEY (${columns})\n  REFERENCES ${refTable} (${refColumns});`
    );
  }

  const comments: string[] = [];
  if (structure.tableDetails?.comment) {
    comments.push(
      `COMMENT ON TABLE ${quotedTable} IS '${escapeLiteral(structure.tableDetails.comment)}';`
    );
  }
  for (const column of structure.columns) {
    if (column.comment) {
      comments.push(
        `COMMENT ON COLUMN ${quotedTable}.${quoteIdentifier('postgresql', column.name)} IS '${escapeLiteral(column.comment)}';`
      );
    }
  }
  if (comments.length > 0) {
    statements.push(comments.join('\n'));
  }

  return statements.join('\n\n');
}

/**
 * Normalizes a DDL block so it ends with exactly one semicolon. MySQL's
 * `SHOW CREATE TABLE` output has no trailing semicolon while the synthesized
 * PostgreSQL block already carries one per statement; consumers use this
 * instead of blindly appending `;`.
 */
export function ddlWithTrailingSemicolon(ddl: string): string {
  const trimmed = ddl.trimEnd();
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
}
