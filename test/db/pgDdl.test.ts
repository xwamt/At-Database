import { describe, expect, it } from 'vitest';
import {
  buildPgCreateTableDdl,
  ddlWithTrailingSemicolon,
  resolvePgColumnType
} from '../../src/db/pgDdl';
import type { TableStructure } from '../../src/db/types';

function structureWith(overrides: Partial<TableStructure>): TableStructure {
  return {
    columns: [],
    indexes: [],
    foreignKeys: [],
    primaryKeyColumns: [],
    ...overrides
  };
}

describe('buildPgCreateTableDdl', () => {
  it('produces the full golden DDL block (table + index + fk + comments)', () => {
    const structure = structureWith({
      columns: [
        {
          name: 'id',
          dataType: 'bigint',
          formattedType: 'bigint',
          nullable: false,
          defaultValue: "nextval('orders_id_seq'::regclass)"
        },
        { name: 'user_id', dataType: 'bigint', formattedType: 'bigint', nullable: false },
        {
          name: 'amount',
          dataType: 'numeric',
          formattedType: 'numeric(10,2)',
          nullable: false,
          defaultValue: '0'
        },
        {
          name: 'note',
          dataType: 'character varying',
          formattedType: 'character varying(255)',
          nullable: true,
          comment: '备注'
        },
        {
          name: 'created_at',
          dataType: 'timestamp with time zone',
          formattedType: 'timestamp with time zone',
          nullable: false,
          defaultValue: 'now()'
        }
      ],
      indexes: [
        { name: 'orders_pkey', columns: ['id'], unique: true, primary: true },
        { name: 'idx_orders_user', columns: ['user_id'], unique: false, primary: false }
      ],
      foreignKeys: [
        {
          name: 'orders_user_id_fkey',
          columns: ['user_id'],
          referencedTable: 'users',
          referencedSchema: 'sales',
          referencedColumns: ['id']
        }
      ],
      primaryKeyColumns: ['id'],
      tableDetails: { comment: '订单表' }
    });

    const expected = `CREATE TABLE "sales"."orders" (
  "id" bigserial NOT NULL,
  "user_id" bigint NOT NULL,
  "amount" numeric(10,2) NOT NULL DEFAULT 0,
  "note" character varying(255),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_orders_user" ON "sales"."orders" ("user_id");

ALTER TABLE "sales"."orders"
  ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id")
  REFERENCES "sales"."users" ("id");

COMMENT ON TABLE "sales"."orders" IS '订单表';
COMMENT ON COLUMN "sales"."orders"."note" IS '备注';`;

    const ddl = buildPgCreateTableDdl({ schema: 'sales', table: 'orders', structure });
    expect(ddl.trim()).toBe(expected.trim());
  });

  it('rewrites integer/bigint/smallint + nextval defaults to serial types without DEFAULT', () => {
    const cases: Array<[string, string]> = [
      ['integer', 'serial'],
      ['bigint', 'bigserial'],
      ['smallint', 'smallserial']
    ];
    for (const [baseType, serialType] of cases) {
      const ddl = buildPgCreateTableDdl({
        table: 't',
        structure: structureWith({
          columns: [
            {
              name: 'id',
              dataType: baseType,
              formattedType: baseType,
              nullable: false,
              defaultValue: "nextval('users_id_seq'::regclass)"
            }
          ]
        })
      });
      expect(ddl).toContain(`"id" ${serialType} NOT NULL`);
      expect(ddl).not.toContain('DEFAULT');
    }
  });

  it('accepts schema-qualified sequence names in the serial detection', () => {
    const ddl = buildPgCreateTableDdl({
      table: 't',
      structure: structureWith({
        columns: [
          {
            name: 'id',
            dataType: 'integer',
            formattedType: 'integer',
            nullable: false,
            defaultValue: "nextval('public.users_id_seq'::regclass)"
          }
        ]
      })
    });
    expect(ddl).toContain('"id" serial NOT NULL');
  });

  it('never rewrites to serial when the default is not a nextval or the type does not match', () => {
    const numericDefault = buildPgCreateTableDdl({
      table: 't',
      structure: structureWith({
        columns: [
          { name: 'n', dataType: 'integer', formattedType: 'integer', nullable: false, defaultValue: '42' }
        ]
      })
    });
    expect(numericDefault).toContain('"n" integer NOT NULL DEFAULT 42');
    expect(numericDefault).not.toContain('serial');

    const textNextval = buildPgCreateTableDdl({
      table: 't',
      structure: structureWith({
        columns: [
          {
            name: 'code',
            dataType: 'text',
            formattedType: 'text',
            nullable: false,
            defaultValue: "nextval('codes_seq'::regclass)"
          }
        ]
      })
    });
    expect(textNextval).toContain(`"code" text NOT NULL DEFAULT nextval('codes_seq'::regclass)`);
    expect(textNextval).not.toContain('serial');
  });

  it('falls back to raw data_type without inventing lengths and marks unknowable types', () => {
    expect(
      resolvePgColumnType({ name: 'c', dataType: 'character varying', nullable: true })
    ).toBe('character varying');
    expect(resolvePgColumnType({ name: 'c', dataType: 'ARRAY', nullable: true })).toContain(
      '/* TODO'
    );
    expect(resolvePgColumnType({ name: 'c', dataType: 'USER-DEFINED', nullable: true })).toContain(
      '/* TODO'
    );
    expect(
      resolvePgColumnType({
        name: 'c',
        dataType: 'character varying',
        formattedType: 'character varying(64)',
        nullable: true
      })
    ).toBe('character varying(64)');
  });

  it('keeps timestamp with time zone verbatim (no timestamptz abbreviation)', () => {
    const ddl = buildPgCreateTableDdl({
      table: 't',
      structure: structureWith({
        columns: [
          { name: 'at', dataType: 'timestamp with time zone', nullable: true }
        ]
      })
    });
    expect(ddl).toContain('"at" timestamp with time zone');
    expect(ddl).not.toContain('timestamptz');
  });

  it('omits the PK constraint without primary key columns, skips primary indexes, renders unique indexes', () => {
    const ddl = buildPgCreateTableDdl({
      table: 't',
      structure: structureWith({
        columns: [{ name: 'email', dataType: 'text', nullable: false }],
        indexes: [
          { name: 't_pkey', columns: ['id'], unique: true, primary: true },
          { name: 'uq_email', columns: ['email'], unique: true, primary: false }
        ]
      })
    });
    expect(ddl).not.toContain('CONSTRAINT');
    expect(ddl).not.toContain('"t_pkey"');
    expect(ddl).toContain('CREATE UNIQUE INDEX "uq_email" ON "public"."t" ("email");');
  });

  it('escapes single quotes in comments and doubles quotes in identifiers', () => {
    const ddl = buildPgCreateTableDdl({
      table: 'we"ird',
      structure: structureWith({
        columns: [{ name: 'c', dataType: 'text', nullable: true }],
        tableDetails: { comment: "it's" }
      })
    });
    expect(ddl).toContain('CREATE TABLE "public"."we""ird"');
    expect(ddl).toContain(`IS 'it''s';`);
  });

  it('uses the table schema for foreign keys without a referencedSchema', () => {
    const ddl = buildPgCreateTableDdl({
      schema: 'sales',
      table: 'orders',
      structure: structureWith({
        columns: [{ name: 'user_id', dataType: 'bigint', nullable: false }],
        foreignKeys: [
          {
            name: 'fk_user',
            columns: ['user_id'],
            referencedTable: 'users',
            referencedColumns: ['id']
          }
        ]
      })
    });
    expect(ddl).toContain('REFERENCES "sales"."users" ("id");');
  });
});

describe('ddlWithTrailingSemicolon', () => {
  it('appends a semicolon when missing', () => {
    expect(ddlWithTrailingSemicolon('CREATE TABLE t (id int)')).toBe('CREATE TABLE t (id int);');
  });

  it('does not double an existing semicolon, even behind trailing whitespace', () => {
    expect(ddlWithTrailingSemicolon('CREATE TABLE t (id int);')).toBe('CREATE TABLE t (id int);');
    expect(ddlWithTrailingSemicolon('CREATE TABLE t (id int);\n  ')).toBe(
      'CREATE TABLE t (id int);'
    );
  });
});
