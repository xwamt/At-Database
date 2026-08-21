<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '../i18n';
import { useSlowQueryStore } from '../stores/slowQuery';
import '../theme/ide-variables.css';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
}

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  panelId: string;
  connectionId: string;
  connectionLabel: string;
  driver: 'postgresql' | 'mysql';
}>();

const store = useSlowQueryStore();
let refreshTimer: NodeJS.Timeout | null = null;
let unsubscribeData: (() => void) | null = null;
let unsubscribeError: (() => void) | null = null;

const filteredProcesses = computed(() => {
  const query = store.filterText.trim().toLowerCase();
  if (!query) {
    return store.processes;
  }
  return store.processes.filter(
    (p) =>
      String(p.id).includes(query) ||
      p.user.toLowerCase().includes(query) ||
      p.db.toLowerCase().includes(query) ||
      p.info.toLowerCase().includes(query) ||
      p.state.toLowerCase().includes(query)
  );
});

const filteredSlowQueries = computed(() => {
  const query = store.filterText.trim().toLowerCase();
  if (!query) {
    return store.slowQueries;
  }
  return store.slowQueries.filter(
    (s) => s.query.toLowerCase().includes(query) || s.digest.toLowerCase().includes(query)
  );
});

function fetchDiagnostics(): void {
  store.loading = true;
  props.vscode.postMessage({
    type: 'fetchDiagnostics',
    panelId: props.panelId,
    connectionId: props.connectionId
  });
}

function killProcess(processId: string | number, mode: 'query' | 'connection'): void {
  props.vscode.postMessage({
    type: 'killProcess',
    panelId: props.panelId,
    connectionId: props.connectionId,
    processId,
    mode
  });
}

function updateAutoRefresh(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  if (store.autoRefreshInterval > 0) {
    refreshTimer = setInterval(() => {
      fetchDiagnostics();
    }, store.autoRefreshInterval * 1000);
  }
}

onMounted(() => {
  store.initialize({
    panelId: props.panelId,
    connectionId: props.connectionId,
    connectionLabel: props.connectionLabel,
    driver: props.driver
  });

  unsubscribeData = props.bridge.on('diagnosticsData', (message: any) => {
    const data = message?.diagnostics ?? message?.payload ?? message;
    const pid = message?.panelId ?? data?.panelId;
    if ((!pid || pid === props.panelId) && (data?.processes || Array.isArray(data?.processes))) {
      store.setDiagnosticsData(data);
    }
  });

  unsubscribeError = props.bridge.on('diagnosticsError', (message: any) => {
    const data = message?.payload ?? message;
    const pid = message?.panelId ?? data?.panelId;
    if ((!pid || pid === props.panelId) && data?.message) {
      store.setError(String(data.message));
    }
  });

  fetchDiagnostics();
});

onBeforeUnmount(() => {
  if (refreshTimer) {
    clearInterval(refreshTimer);
  }
  unsubscribeData?.();
  unsubscribeError?.();
});

watch(() => store.autoRefreshInterval, () => updateAutoRefresh());
</script>

<template>
  <main class="slow-query-root dbx-surface">
    <!-- Header Nav -->
    <header class="slow-query-nav dbx-border">
      <div class="tab-group">
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'processlist' }"
          @click="store.activeTab = 'processlist'"
        >
          {{ t('slowQuery.processlist') }}
          <span v-if="store.processes.length" class="badge">{{ store.processes.length }}</span>
        </button>
        <button
          class="nav-tab"
          :class="{ active: store.activeTab === 'slowQueries' }"
          @click="store.activeTab = 'slowQueries'"
        >
          {{ t('slowQuery.slowQueries') }}
        </button>
      </div>

      <div class="header-spacer"></div>

      <div class="toolbar-controls">
        <input
          v-model="store.filterText"
          type="text"
          class="search-input"
          :placeholder="t('Filter rows...')"
        />

        <div class="auto-refresh-control">
          <label>{{ t('slowQuery.autoRefresh') }}:</label>
          <select v-model.number="store.autoRefreshInterval" class="select-input">
            <option :value="0">{{ t('Off') }}</option>
            <option :value="2">2s</option>
            <option :value="5">5s</option>
            <option :value="10">10s</option>
          </select>
        </div>

        <button class="dbx-button" :disabled="store.loading" @click="fetchDiagnostics">
          {{ store.loading ? t('Loading...') : t('slowQuery.refresh') }}
        </button>
      </div>
    </header>

    <!-- Error Banner -->
    <div v-if="store.error" class="error-banner">
      {{ store.error }}
    </div>

    <!-- Notice Banner -->
    <div v-if="store.activeTab === 'slowQueries' && !store.hasDigestSupport" class="notice-banner">
      {{ store.digestNotice || t('slowQuery.noSlowQueries') }}
    </div>

    <!-- Processlist Tab -->
    <section v-if="store.activeTab === 'processlist'" class="table-container">
      <table class="diag-table">
        <thead>
          <tr>
            <th style="width: 80px;">ID</th>
            <th style="width: 100px;">{{ t('slowQuery.user') }}</th>
            <th style="width: 120px;">{{ t('slowQuery.database') }}</th>
            <th style="width: 90px;">{{ t('slowQuery.time') }}</th>
            <th style="width: 110px;">{{ t('slowQuery.state') }}</th>
            <th>{{ t('slowQuery.info') }}</th>
            <th style="width: 160px; text-align: right;">{{ t('Actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in filteredProcesses" :key="p.id">
            <td class="mono-cell font-bold">{{ p.id }}</td>
            <td class="mono-cell">{{ p.user }}</td>
            <td class="mono-cell">{{ p.db || '-' }}</td>
            <td>
              <span
                class="time-badge"
                :class="{
                  'time-fast': p.time < 2,
                  'time-med': p.time >= 2 && p.time < 5,
                  'time-slow': p.time >= 5
                }"
              >
                {{ p.time }}s
              </span>
            </td>
            <td class="mono-cell text-muted">{{ p.state || p.command }}</td>
            <td class="mono-cell sql-cell">{{ p.info || '-' }}</td>
            <td style="text-align: right;">
              <div class="row-actions">
                <button
                  class="action-btn cancel-btn"
                  :title="t('slowQuery.killQuery')"
                  @click="killProcess(p.id, 'query')"
                >
                  {{ t('Cancel') }}
                </button>
                <button
                  class="action-btn kill-btn"
                  :title="t('slowQuery.killConnection')"
                  @click="killProcess(p.id, 'connection')"
                >
                  {{ t('Kill') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="filteredProcesses.length === 0">
            <td colspan="7" class="empty-cell">
              {{ t('slowQuery.noProcesses') }}
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <!-- Slow Query Digest Tab -->
    <section v-else-if="store.activeTab === 'slowQueries'" class="table-container">
      <table class="diag-table">
        <thead>
          <tr>
            <th style="width: 90px;">{{ t('slowQuery.calls') }}</th>
            <th style="width: 120px;">{{ t('slowQuery.avgTime') }}</th>
            <th style="width: 120px;">{{ t('slowQuery.totalTime') }}</th>
            <th style="width: 110px;">{{ t('slowQuery.rowsSent') }}</th>
            <th>{{ t('slowQuery.info') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(s, idx) in filteredSlowQueries" :key="idx">
            <td class="mono-cell font-bold">{{ s.execCount }}</td>
            <td>
              <span class="time-badge" :class="s.avgTimeMs > 1000 ? 'time-slow' : 'time-fast'">
                {{ s.avgTimeMs }}ms
              </span>
            </td>
            <td class="mono-cell">{{ s.totalTimeMs }}ms</td>
            <td class="mono-cell">{{ s.rowsSent }}</td>
            <td class="mono-cell sql-cell">{{ s.query }}</td>
          </tr>
          <tr v-if="filteredSlowQueries.length === 0 && store.hasDigestSupport">
            <td colspan="5" class="empty-cell">
              {{ t('slowQuery.noSlowQueries') }}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  </main>
</template>

<style scoped>
.slow-query-root {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--background);
  color: var(--foreground);
}

.slow-query-nav {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 42px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--background) 90%, transparent);
}

.tab-group {
  display: flex;
  gap: 4px;
}

.nav-tab {
  background: transparent;
  border: none;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--muted-foreground);
  cursor: pointer;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.nav-tab:hover {
  background: var(--accent);
  color: var(--foreground);
}

.nav-tab.active {
  background: var(--accent);
  color: var(--foreground);
  font-weight: 600;
}

.badge {
  background: var(--primary);
  color: var(--primary-foreground);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 999px;
}

.header-spacer {
  flex: 1;
}

.toolbar-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}

.search-input {
  height: 24px;
  width: 180px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  padding: 0 8px;
  font-size: 12px;
}

.auto-refresh-control {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted-foreground);
}

.select-input {
  height: 24px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--secondary);
  color: var(--foreground);
  padding: 0 4px;
  font-size: 12px;
}

.error-banner {
  padding: 8px 12px;
  background: color-mix(in srgb, var(--destructive) 15%, transparent);
  color: var(--destructive);
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}

.notice-banner {
  padding: 8px 12px;
  background: color-mix(in srgb, var(--accent) 50%, transparent);
  color: var(--muted-foreground);
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}

.table-container {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.diag-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.diag-table th,
.diag-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

.diag-table th {
  background: color-mix(in srgb, var(--background) 85%, transparent);
  position: sticky;
  top: 0;
  z-index: 1;
}

.mono-cell {
  font-family: var(--font-mono);
}

.font-bold {
  font-weight: 600;
}

.text-muted {
  color: var(--muted-foreground);
}

.sql-cell {
  white-space: pre-wrap;
  word-break: break-all;
}

.time-badge {
  display: inline-block;
  padding: 2px 6px;
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
}

.time-fast {
  background: color-mix(in srgb, #1f8a65 20%, transparent);
  color: #1f8a65;
}

.time-med {
  background: color-mix(in srgb, #c08532 20%, transparent);
  color: #c08532;
}

.time-slow {
  background: color-mix(in srgb, #cf2d56 20%, transparent);
  color: #cf2d56;
}

.row-actions {
  display: inline-flex;
  gap: 6px;
}

.action-btn {
  border: 1px solid var(--border);
  background: transparent;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  cursor: pointer;
}

.cancel-btn:hover {
  background: var(--accent);
}

.kill-btn {
  color: var(--destructive);
  border-color: color-mix(in srgb, var(--destructive) 40%, transparent);
}

.kill-btn:hover {
  background: var(--destructive);
  color: #ffffff;
}

.empty-cell {
  text-align: center;
  padding: 48px;
  color: var(--muted-foreground);
}
</style>
