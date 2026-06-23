import { defineStore } from 'pinia';
import { reactive } from 'vue';

export type ConnectionDriver = 'postgresql' | 'mysql';

export interface ConnectionFormState {
  label: string;
  driver: ConnectionDriver;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  ssl: boolean;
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
  }
};

function createDefaultState(): ConnectionFormState {
  return {
    label: '',
    driver: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    database: 'postgres',
    username: 'postgres',
    password: '',
    ssl: false,
    testing: false,
    saving: false,
    testResult: null
  };
}

function pickDriver(input: unknown): ConnectionDriver {
  return input === 'mysql' ? 'mysql' : 'postgresql';
}

export const useConnectionFormStore = defineStore('connection-form', () => {
  const state = reactive<ConnectionFormState>(createDefaultState());

  function hydrate(input?: Partial<ConnectionFormState> | null): void {
    const nextDriver = pickDriver(input?.driver);
    const driverDefaults = defaultsByDriver[nextDriver];
    state.label = String(input?.label ?? '');
    state.driver = nextDriver;
    state.host = String(input?.host ?? '127.0.0.1');
    state.port = Number(input?.port ?? driverDefaults.port);
    state.database = String(input?.database ?? driverDefaults.database);
    state.username = String(input?.username ?? driverDefaults.username);
    state.password = String(input?.password ?? '');
    state.ssl = Boolean(input?.ssl);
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
    return {
      label: state.label,
      driver: state.driver,
      host: state.host,
      port: Number(state.port),
      database: state.database,
      username: state.username,
      password: state.password,
      ssl: state.ssl
    };
  }

  return {
    state,
    hydrate,
    setDriver,
    payload
  };
});
