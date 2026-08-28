import type { SupportedDriver } from './DbClient';

/** Schema name used in information_schema filters for the active driver. */
export function resolveTableSchema(
  driver: SupportedDriver,
  database: string,
  schema?: string
): string {
  return driver === 'postgresql' ? (schema ?? 'public') : database;
}
