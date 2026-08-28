<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue';
import DriverTabs from '../components/connection/DriverTabs.vue';
import { t } from '../i18n';
import { useConnectionFormStore } from '../stores/connectionForm';
import '../theme/ide-variables.css';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

interface BridgeApi {
  on(type: string, handler: (payload: unknown) => void): () => void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

interface InitialConnection {
  id?: string;
  label?: string;
  driver?: 'postgresql' | 'mysql' | 'redis';
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  ssl?: boolean;
  sslAllowInvalidCert?: boolean;
  ssh?: {
    enabled?: boolean;
    host?: string;
    port?: number;
    username?: string;
    auth?: 'password' | 'privateKey';
    privateKeyPath?: string;
  };
}

const props = defineProps<{
  vscode: VsCodeApi;
  bridge: BridgeApi;
  initial?: InitialConnection | null;
}>();

const store = useConnectionFormStore();
const isEditMode = computed(() => Boolean(props.initial?.id));
const title = computed(() =>
  isEditMode.value ? t('connectionForm.titleEdit') : t('connectionForm.titleNew')
);
const isRedis = computed(() => store.state.driver === 'redis');
const databaseLabel = computed(() =>
  isRedis.value ? t('connectionForm.dbIndex') : t('connectionForm.database')
);

const unsubscribeTestResult = props.bridge.on('testResult', (message) => {
  const payload = (message ?? {}) as { ok?: boolean; message?: string; requestId?: number };
  // A late reply from a cancelled or superseded test must not clobber state.
  if (typeof payload.requestId === 'number' && payload.requestId !== store.state.testRequestId) {
    return;
  }
  store.state.testing = false;
  store.state.testResult = {
    ok: Boolean(payload.ok),
    message: String(payload.message ?? '')
  };
});

const unsubscribeSaveResult = props.bridge.on('saveResult', (message) => {
  const payload = (message ?? {}) as { ok?: boolean; message?: string };
  store.state.saving = false;
  if (!payload.ok && payload.message) {
    store.state.testResult = {
      ok: false,
      message: payload.message
    };
  }
});

const persisted = props.bridge.getState<Partial<typeof store.state>>();
store.hydrate({ ...persisted, ...props.initial });

watch(
  () => ({
    label: store.state.label,
    driver: store.state.driver,
    host: store.state.host,
    port: store.state.port,
    database: store.state.database,
    username: store.state.username,
    ssl: store.state.ssl,
    sslAllowInvalidCert: store.state.sslAllowInvalidCert,
    ssh: { ...store.state.ssh }
  }),
  (next) => {
    props.bridge.setState(next);
  },
  { deep: true }
);

function submit(): void {
  if (!store.validate()) {
    return;
  }
  store.state.saving = true;
  props.vscode.postMessage({ type: 'submit', payload: store.payload() });
}

function testConnection(): void {
  if (!store.validate()) {
    return;
  }
  store.state.testing = true;
  store.state.testResult = null;
  store.state.testRequestId += 1;
  // Test runs are fire-and-forget and return through testResult events.
  props.vscode.postMessage({
    type: 'testConnection',
    payload: store.payload(),
    requestId: store.state.testRequestId
  });
}

function cancelTest(): void {
  props.vscode.postMessage({ type: 'cancelTest', requestId: store.state.testRequestId });
  store.state.testing = false;
}

function fieldError(field: string): string | undefined {
  return store.errorKeyFor(field);
}

onBeforeUnmount(() => {
  unsubscribeTestResult();
  unsubscribeSaveResult();
});
</script>

<template>
  <main class="connection-page dbx-surface">
    <section class="connection-card dbx-surface dbx-border">
      <header class="card-header">
        <h1 class="card-title">{{ title }}</h1>
      </header>

      <div class="section">
        <div class="section-title">{{ t('connectionForm.driver') }}</div>
        <DriverTabs
          :model-value="store.state.driver"
          @update:model-value="(value) => store.setDriver(value)"
        />
      </div>

      <div class="section">
        <div class="section-title">{{ t('connectionForm.general') }}</div>
        <div class="field-grid">
          <label class="field">
            <span>{{ t('connectionForm.label') }}</span>
            <input
              v-model="store.state.label"
              class="dbx-input"
              :class="{ invalid: fieldError('label') }"
              type="text"
              required
              @input="store.clearFieldError('label')"
            />
            <span v-if="fieldError('label')" class="field-error">{{ t(fieldError('label')!) }}</span>
          </label>
          <label class="field">
            <span>{{ t('connectionForm.host') }}</span>
            <input
              v-model="store.state.host"
              class="dbx-input"
              :class="{ invalid: fieldError('host') }"
              type="text"
              placeholder="127.0.0.1"
              @input="store.clearFieldError('host')"
            />
            <span v-if="fieldError('host')" class="field-error">{{ t(fieldError('host')!) }}</span>
          </label>
          <label class="field">
            <span>{{ t('connectionForm.port') }}</span>
            <input
              v-model.number="store.state.port"
              class="dbx-input"
              :class="{ invalid: fieldError('port') }"
              type="number"
              min="1"
              max="65535"
              required
              @input="store.clearFieldError('port')"
            />
            <span v-if="fieldError('port')" class="field-error">{{ t(fieldError('port')!) }}</span>
          </label>
          <label v-if="!isRedis" class="field">
            <span>{{ databaseLabel }}</span>
            <input
              v-model="store.state.database"
              class="dbx-input"
              :class="{ invalid: fieldError('database') }"
              type="text"
              required
              @input="store.clearFieldError('database')"
            />
            <span v-if="fieldError('database')" class="field-error">{{ t(fieldError('database')!) }}</span>
          </label>
        </div>
      </div>

      <div class="section">
        <div class="section-title">{{ t('connectionForm.credentials') }}</div>
        <div class="field-grid">
          <label v-if="!isRedis" class="field">
            <span>{{ t('connectionForm.username') }}</span>
            <input
              v-model="store.state.username"
              class="dbx-input"
              :class="{ invalid: fieldError('username') }"
              type="text"
              required
              @input="store.clearFieldError('username')"
            />
            <span v-if="fieldError('username')" class="field-error">{{ t(fieldError('username')!) }}</span>
          </label>
          <label class="field">
            <span>{{ t('connectionForm.password') }}</span>
            <input v-model="store.state.password" class="dbx-input" type="password" />
          </label>
        </div>
        <label class="toggle">
          <input v-model="store.state.ssl" type="checkbox" />
          <span>{{ t('connectionForm.ssl') }}</span>
        </label>
        <label v-if="store.state.ssl" class="toggle">
          <input v-model="store.state.sslAllowInvalidCert" type="checkbox" />
          <span>{{ t('connectionForm.sslAllowInvalidCert') }}</span>
        </label>
      </div>

      <details class="section ssh-section" :open="store.state.ssh.enabled">
        <summary class="ssh-summary">
          <span class="section-title">{{ t('connectionForm.sshTitle') }}</span>
          <label class="toggle" @click.stop>
            <input v-model="store.state.ssh.enabled" type="checkbox" />
            <span>{{ t('connectionForm.sshEnable') }}</span>
          </label>
        </summary>

        <div v-if="store.state.ssh.enabled" class="ssh-fields">
          <div class="field-grid">
            <label class="field">
              <span>{{ t('connectionForm.sshHost') }}</span>
              <input
                v-model="store.state.ssh.host"
                class="dbx-input"
                :class="{ invalid: fieldError('sshHost') }"
                type="text"
                placeholder="127.0.0.1"
                required
                @input="store.clearFieldError('sshHost')"
              />
              <span v-if="fieldError('sshHost')" class="field-error">{{ t(fieldError('sshHost')!) }}</span>
            </label>
            <label class="field">
              <span>{{ t('connectionForm.sshPort') }}</span>
              <input
                v-model.number="store.state.ssh.port"
                class="dbx-input"
                type="number"
                min="1"
                max="65535"
                required
              />
            </label>
            <label class="field">
              <span>{{ t('connectionForm.sshUsername') }}</span>
              <input
                v-model="store.state.ssh.username"
                class="dbx-input"
                :class="{ invalid: fieldError('sshUsername') }"
                type="text"
                required
                @input="store.clearFieldError('sshUsername')"
              />
              <span v-if="fieldError('sshUsername')" class="field-error">{{ t(fieldError('sshUsername')!) }}</span>
            </label>
            <label class="field">
              <span>{{ t('connectionForm.sshAuth') }}</span>
              <select v-model="store.state.ssh.auth" class="dbx-input">
                <option value="password">{{ t('connectionForm.sshAuthPassword') }}</option>
                <option value="privateKey">{{ t('connectionForm.sshAuthPrivateKey') }}</option>
              </select>
            </label>
            <label v-if="store.state.ssh.auth === 'privateKey'" class="field field-span-2">
              <span>{{ t('connectionForm.sshPrivateKeyPath') }}</span>
              <input
                v-model="store.state.ssh.privateKeyPath"
                class="dbx-input"
                :class="{ invalid: fieldError('sshPrivateKeyPath') }"
                type="text"
                required
                @input="store.clearFieldError('sshPrivateKeyPath')"
              />
              <span v-if="fieldError('sshPrivateKeyPath')" class="field-error">{{
                t(fieldError('sshPrivateKeyPath')!)
              }}</span>
            </label>
            <label v-if="store.state.ssh.auth === 'password'" class="field">
              <span>{{ t('connectionForm.sshPassword') }}</span>
              <input v-model="store.state.sshPassword" class="dbx-input" type="password" />
            </label>
            <label v-if="store.state.ssh.auth === 'privateKey'" class="field">
              <span>{{ t('connectionForm.sshPassphrase') }}</span>
              <input v-model="store.state.sshPassphrase" class="dbx-input" type="password" />
            </label>
          </div>
        </div>
      </details>

      <div class="status-row">
        <span v-if="store.state.testResult" :class="store.state.testResult.ok ? 'ok' : 'error'">
          {{ store.state.testResult.ok ? '✓' : '✗' }} {{ store.state.testResult.message }}
        </span>
        <span v-else>{{ t('connectionForm.statusIdle') }}</span>
      </div>

      <footer class="actions">
        <button
          type="button"
          class="dbx-button secondary"
          @click="store.state.testing ? cancelTest() : testConnection()"
        >
          {{ store.state.testing ? t('connectionForm.cancelTest') : t('connectionForm.testConnection') }}
        </button>
        <button type="button" class="dbx-button primary" :disabled="store.state.saving" @click="submit">
          {{ store.state.saving ? t('connectionForm.saving') : t('connectionForm.save') }}
        </button>
      </footer>
    </section>
  </main>
</template>

<style scoped>
.connection-page {
  min-height: 100vh;
  padding: 20px;
}

.connection-card {
  max-width: 760px;
  border: 1px solid var(--atdb-border);
  border-radius: 12px;
  padding: 16px;
  margin: 0 auto;
  display: grid;
  gap: 16px;
}

.card-header {
  display: flex;
  align-items: center;
}

.card-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.section {
  display: grid;
  gap: 10px;
  border: 1px solid var(--atdb-border);
  border-radius: 10px;
  padding: 12px;
}

.section-title {
  font-size: 12px;
  font-weight: 700;
  opacity: 0.9;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.ssh-section {
  padding: 0;
}

.ssh-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px;
  cursor: pointer;
  list-style: none;
}

.ssh-summary::-webkit-details-marker {
  display: none;
}

.ssh-fields {
  padding: 0 12px 12px;
}

.field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.field {
  display: grid;
  gap: 6px;
  font-size: 12px;
}

.field-span-2 {
  grid-column: span 2;
}

.dbx-input {
  width: 100%;
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
  padding: 8px;
}

.dbx-input.invalid {
  border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-testing-iconFailed, #f14c4c));
}

.field-error {
  color: var(--vscode-inputValidation-errorBorder, var(--vscode-testing-iconFailed, #f14c4c));
  font-size: 11px;
}

.toggle {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  font-size: 12px;
}

.status-row {
  min-height: 18px;
  font-size: 12px;
  opacity: 0.92;
}

.ok {
  color: var(--vscode-testing-iconPassed, var(--atdb-fg));
}

.error {
  color: var(--vscode-testing-iconFailed, var(--atdb-fg));
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.dbx-button {
  border: 1px solid var(--atdb-border);
  border-radius: 6px;
  padding: 8px 12px;
  font-weight: 600;
  cursor: pointer;
}

.dbx-button.primary {
  background: var(--atdb-button-bg);
  color: var(--atdb-button-fg);
}

.dbx-button.secondary {
  background: var(--atdb-input-bg);
  color: var(--atdb-input-fg);
}

.dbx-button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
