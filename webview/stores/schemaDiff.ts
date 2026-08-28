import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface ColumnDiff {
  name: string;
  type: 'added' | 'removed' | 'modified' | 'unchanged';
  sourceType?: string;
  targetType?: string;
  sourceNullable?: boolean;
  targetNullable?: boolean;
  sourceDefault?: string;
  targetDefault?: string;
}

export interface TableDiff {
  tableName: string;
  type: 'added' | 'removed' | 'modified' | 'unchanged';
  columns: ColumnDiff[];
  indexes: any[];
  foreignKeys: any[];
  migrationSql: string[];
}

export interface SchemaDiffResult {
  sourceDatabase: string;
  targetDatabase: string;
  driver: 'postgresql' | 'mysql';
  sourceSchema?: string;
  targetSchema?: string;
  tables: TableDiff[];
  migrationSql: string;
}

export const useSchemaDiffStore = defineStore('schemaDiff', () => {
  const panelId = ref('');
  const sourceDb = ref('');
  const targetDb = ref('');
  const driver = ref<'postgresql' | 'mysql'>('mysql');

  const result = ref<SchemaDiffResult | null>(null);
  const selectedTable = ref<string>('');
  const loading = ref(false);
  const error = ref('');

  function initialize(options: {
    panelId: string;
    sourceDb: string;
    targetDb: string;
    driver: 'postgresql' | 'mysql';
  }): void {
    panelId.value = options.panelId;
    sourceDb.value = options.sourceDb;
    targetDb.value = options.targetDb;
    driver.value = options.driver;
    result.value = null;
    selectedTable.value = '';
    loading.value = false;
    error.value = '';
  }

  function setDiffResult(data: SchemaDiffResult): void {
    loading.value = false;
    error.value = '';
    result.value = data;
    if (data.tables.length > 0 && !selectedTable.value) {
      selectedTable.value = data.tables[0]!.tableName;
    }
  }

  function setError(msg: string): void {
    loading.value = false;
    error.value = msg;
  }

  return {
    panelId,
    sourceDb,
    targetDb,
    driver,
    result,
    selectedTable,
    loading,
    error,
    initialize,
    setDiffResult,
    setError
  };
});
