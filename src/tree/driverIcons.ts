import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';

const DRIVER_ICON_FILES: Record<ConnectionConfig['driver'], string> = {
  mysql: 'driver-mysql.svg',
  postgresql: 'driver-postgresql.svg',
  redis: 'driver-redis.svg'
};

export function driverIconUri(
  extensionUri: vscode.Uri,
  driver: ConnectionConfig['driver']
): vscode.Uri {
  return vscode.Uri.joinPath(extensionUri, 'media', DRIVER_ICON_FILES[driver]);
}
