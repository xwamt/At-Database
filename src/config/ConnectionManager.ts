import { parseConnectionConfig, parseConnectionConfigList, type ConnectionConfig } from './schema';

const CONNECTIONS_KEY = 'dbManager.connections';
const PASSWORD_PREFIX = 'dbManager.password.';
const SSH_PASSWORD_PREFIX = 'dbManager.sshPassword.';
const SSH_PASSPHRASE_PREFIX = 'dbManager.sshPassphrase.';

export interface ExtensionMemento {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

export interface SecretStore {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}

export class ConnectionManager {
  constructor(
    private readonly globalState: ExtensionMemento,
    private readonly secrets: SecretStore
  ) {}

  async listConnections(): Promise<ConnectionConfig[]> {
    return parseConnectionConfigList(this.globalState.get<unknown[]>(CONNECTIONS_KEY, []));
  }

  async getConnection(idOrLabel: string): Promise<ConnectionConfig | undefined> {
    const all = await this.listConnections();
    return all.find((c) => c.id === idOrLabel) ?? all.find((c) => c.label === idOrLabel);
  }

  async saveConnection(config: ConnectionConfig, password?: string): Promise<void> {
    const parsed = parseConnectionConfig(config);
    const all = await this.listConnections();
    const next = [...all.filter((c) => c.id !== parsed.id), parsed].sort((a, b) =>
      a.label.localeCompare(b.label)
    );
    await this.globalState.update(CONNECTIONS_KEY, next);
    if (password !== undefined) {
      await this.secrets.store(this.passwordKey(parsed.id), password);
    }
  }

  async deleteConnection(id: string): Promise<void> {
    const all = await this.listConnections();
    await this.globalState.update(
      CONNECTIONS_KEY,
      all.filter((c) => c.id !== id)
    );
    await this.secrets.delete(this.passwordKey(id));
    await this.secrets.delete(this.sshPasswordKey(id));
    await this.secrets.delete(this.sshPassphraseKey(id));
  }

  async getPassword(id: string): Promise<string | undefined> {
    return this.secrets.get(this.passwordKey(id));
  }

  async saveSshPassword(id: string, password: string): Promise<void> {
    await this.secrets.store(this.sshPasswordKey(id), password);
  }

  async getSshPassword(id: string): Promise<string | undefined> {
    return this.secrets.get(this.sshPasswordKey(id));
  }

  async saveSshPassphrase(id: string, passphrase: string): Promise<void> {
    await this.secrets.store(this.sshPassphraseKey(id), passphrase);
  }

  async getSshPassphrase(id: string): Promise<string | undefined> {
    return this.secrets.get(this.sshPassphraseKey(id));
  }

  passwordKey(id: string): string {
    return `${PASSWORD_PREFIX}${id}`;
  }

  sshPasswordKey(id: string): string {
    return `${SSH_PASSWORD_PREFIX}${id}`;
  }

  sshPassphraseKey(id: string): string {
    return `${SSH_PASSPHRASE_PREFIX}${id}`;
  }
}
