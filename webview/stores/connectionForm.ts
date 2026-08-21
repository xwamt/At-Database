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
    testResult: null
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
  }

  function setDriver(driver: ConnectionDriver): void {
    state.driver = driver;
    state.port = defaultsByDriver[driver].port;
    state.database = defaultsByDriver[driver].database;
    state.username = defaultsByDriver[driver].username;
    state.testResult = null;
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
    payload
  };
});
