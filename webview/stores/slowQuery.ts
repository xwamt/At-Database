import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface ProcessItem {
  id: string | number;
  user: string;
  host: string;
  db: string;
  command: string;
  time: number;
  state: string;
  info: string;
}

export interface SlowQueryDigest {
  digest: string;
  query: string;
  execCount: number;
  totalTimeMs: number;
  avgTimeMs: number;
  lockTimeMs: number;
  rowsExamined: number;
  rowsSent: number;
}

export const useSlowQueryStore = defineStore('slowQuery', () => {
  const panelId = ref('');
  const connectionId = ref('');
  const connectionLabel = ref('');
  const driver = ref<'postgresql' | 'mysql'>('mysql');
  const activeTab = ref<'processlist' | 'slowQueries'>('processlist');

  const processes = ref<ProcessItem[]>([]);
  const slowQueries = ref<SlowQueryDigest[]>([]);
  const hasDigestSupport = ref(true);
  const digestNotice = ref('');
  const loading = ref(false);
  const error = ref('');
  const filterText = ref('');
  const autoRefreshInterval = ref<number>(0); // 0 = off, >0 seconds

  function initialize(options: {
    panelId: string;
    connectionId: string;
    connectionLabel: string;
    driver: 'postgresql' | 'mysql';
  }): void {
    panelId.value = options.panelId;
    connectionId.value = options.connectionId;
    connectionLabel.value = options.connectionLabel;
    driver.value = options.driver;
    processes.value = [];
    slowQueries.value = [];
    hasDigestSupport.value = true;
    digestNotice.value = '';
    loading.value = false;
    error.value = '';
    filterText.value = '';
  }

  function setDiagnosticsData(payload: {
    processes: ProcessItem[];
    slowQueries: SlowQueryDigest[];
    hasDigestSupport: boolean;
    digestNotice?: string;
  }): void {
    loading.value = false;
    error.value = '';
    processes.value = payload.processes;
    slowQueries.value = payload.slowQueries;
    hasDigestSupport.value = payload.hasDigestSupport;
    digestNotice.value = payload.digestNotice ?? '';
  }

  function setError(msg: string): void {
    loading.value = false;
    error.value = msg;
  }

  return {
    panelId,
    connectionId,
    connectionLabel,
    driver,
    activeTab,
    processes,
    slowQueries,
    hasDigestSupport,
    digestNotice,
    loading,
    error,
    filterText,
    autoRefreshInterval,
    initialize,
    setDiagnosticsData,
    setError
  };
});
