export interface ColumnMeta {
  name: string;
  dataType: string;
}

export interface QueryResult {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  totalCount?: number;
}

export interface TableDetails {
  engine?: string;
  tableRows?: number;
  dataLength?: number;
  indexLength?: number;
  collation?: string;
  createTime?: string;
  comment?: string;
}

export interface TableStructure {
  columns: Array<{
    name: string;
    dataType: string;
    nullable: boolean;
    defaultValue?: string;
    comment?: string;
  }>;
  indexes: Array<{
    name: string;
    columns: string[];
    unique: boolean;
    primary?: boolean;
  }>;
  foreignKeys: Array<{
    name: string;
    columns: string[];
    referencedTable: string;
    referencedColumns: string[];
  }>;
  primaryKeyColumns: string[];
  tableDetails?: TableDetails;
  ddl?: string;
}
