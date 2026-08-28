import { defineStore } from 'pinia';
import { reactive } from 'vue';

export type ConnectionDriver = 'postgresql' | 'mysql' | 'redis';

export interface SshFormState {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  auth: 'password' | 'privateKey';
  privateKeyPath: string;
}

export interface ConnectionFormState {
  label: string;
  driver: ConnectionDriver;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  ssl: boolean;
  sslAllowInvalidCert: boolean;
  ssh: SshFormState;
  sshPassword: string;
  sshPassphrase: string;
  testing: boolean;
  saving: boolean;
  testResult: { ok: boolean; message: string } | null;
  errors: FieldError[];
  /** Monotonic id of the in-flight connection test; stale results are ignored. */
  testRequestId: number;
}

export interface FieldError {
  field: string;
  key: string;
}

/**
 * Mirrors the zod rules in src/config/schema.ts so the form can reject bad
 * input inline instead of surfacing zod's technical English messages.
 */
export function validateForm(state: ConnectionFormState): FieldError[] {
  const errors: FieldError[] = [];
  if (!state.label.trim()) {
    errors.push({ field: 'label', key: 'connectionForm.validation.labelRequired' });
  }
  if (!state.host.trim()) {
    errors.push({ field: 'host', key: 'connectionForm.validation.hostRequired' });
  }
  if (!Number.isInteger(state.port) || state.port < 1 || state.port > 65535) {
    errors.push({ field: 'port', key: 'connectionForm.validation.portRange' });
  }
  if (state.driver !== 'redis') {
    if (!state.database.trim()) {
      errors.push({ field: 'database', key: 'connectionForm.validation.databaseRequired' });
    }
    if (!state.username.trim()) {
      errors.push({ field: 'username', key: 'connectionForm.validation.usernameRequired' });
    }
  }
  if (state.ssh.enabled) {
    if (!state.ssh.host.trim()) {
      errors.push({ field: 'sshHost', key: 'connectionForm.validation.sshHostRequired' });
    }
    if (!state.ssh.username.trim()) {
      errors.push({ field: 'sshUsername', key: 'connectionForm.validation.sshUsernameRequired' });
    }
    if (state.ssh.auth === 'privateKey' && !state.ssh.privateKeyPath?.trim()) {
      errors.push({ field: 'sshPrivateKeyPath', key: 'connectionForm.validation.privateKeyPathRequired' });
    }
  }
  return errors;
}

const defaultsByDriver: Record<
  ConnectionDriver,
  Pick<ConnectionFormState, 'port' | 'database' | 'username'>
> = {
  postgresql: {
    port: 5432,
    database: 'postgres',
    username: 'postgres'
  },
  mysql: {
    port: 3306,
    database: 'mysql',
    username: 'root'
  },
  redis: {
    port: 6379,
    database: '0',
    username: ''
  }
};

function createDefaultSshState(): SshFormState {
  return {
    enabled: false,
    host: '',
    port: 22,
    username: '',
    auth: 'password',
    privateKeyPath: ''
  };
}

function createDefaultState(): ConnectionFormState {
  return {
    label: '',
    driver: 'postgresql',
    host: '',
    port: 5432,
    database: 'postgres',
    username: 'postgres',
    password: '',
    ssl: false,
    sslAllowInvalidCert: false,
    ssh: createDefaultSshState(),
    sshPassword: '',
    sshPassphrase: '',
    testing: false,
    saving: false,
    testResult: null,
    errors: [],
    testRequestId: 0
  };
}

function pickDriver(input: unknown): ConnectionDriver {
  if (input === 'mysql') return 'mysql';
  if (input === 'redis') return 'redis';
  return 'postgresql';
}

function hydrateSsh(input?: Partial<SshFormState> | null): SshFormState {
  return {
    enabled: Boolean(input?.enabled),
    host: String(input?.host ?? ''),
    port: Number(input?.port ?? 22),
    username: String(input?.username ?? ''),
    auth: input?.auth === 'privateKey' ? 'privateKey' : 'password',
    privateKeyPath: String(input?.privateKeyPath ?? '')
  };
}

export const useConnectionFormStore = defineStore('connection-form', () => {
  const state = reactive<ConnectionFormState>(createDefaultState());

  function hydrate(input?: Partial<ConnectionFormState> | null): void {
    const nextDriver = pickDriver(input?.driver);
    const driverDefaults = defaultsByDriver[nextDriver];
    state.label = String(input?.label ?? '');
    state.driver = nextDriver;
    state.host = String(input?.host ?? '');
    state.port = Number(input?.port ?? driverDefaults.port);
    state.database = String(input?.database ?? driverDefaults.database);
    state.username = String(input?.username ?? driverDefaults.username);
    state.password = String(input?.password ?? '');
    state.ssl = Boolean(input?.ssl);
    state.sslAllowInvalidCert = Boolean(input?.sslAllowInvalidCert);
    state.ssh = hydrateSsh(input?.ssh);
    state.sshPassword = '';
    state.sshPassphrase = '';
    state.testing = false;
    state.saving = false;
    state.testResult = null;
    state.errors = [];
    state.testRequestId = 0;
  }

  function setDriver(driver: ConnectionDriver): void {
    state.driver = driver;
    state.port = defaultsByDriver[driver].port;
    state.database = defaultsByDriver[driver].database;
    state.username = defaultsByDriver[driver].username;
    state.testResult = null;
    state.errors = [];
  }

  function validate(): boolean {
    state.errors = validateForm(state);
    return state.errors.length === 0;
  }

  function clearFieldError(field: string): void {
    if (state.errors.length > 0) {
      state.errors = state.errors.filter((error) => error.field !== field);
    }
  }

  function errorKeyFor(field: string): string | undefined {
    return state.errors.find((error) => error.field === field)?.key;
  }

  function payload(): Record<string, unknown> {
    const hostValue = state.host.trim() || '127.0.0.1';
    const databaseValue =
      state.driver === 'redis'
        ? (state.database.trim() || '0')
        : state.database.trim();
    const result: Record<string, unknown> = {
      label: state.label,
      driver: state.driver,
      host: hostValue,
      port: Number(state.port),
      database: databaseValue,
      username: state.username,
      password: state.password,
      ssl: state.ssl,
      sslAllowInvalidCert: state.sslAllowInvalidCert,
      ssh: { ...state.ssh }
    };

    if (state.sshPassword) {
      result.sshPassword = state.sshPassword;
    }
    if (state.sshPassphrase) {
      result.sshPassphrase = state.sshPassphrase;
    }

    return result;
  }

  return {
    state,
    hydrate,
    setDriver,
    payload,
    validate,
    clearFieldError,
    errorKeyFor
  };
});
