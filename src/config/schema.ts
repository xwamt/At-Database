import { z } from 'zod';

const connectionConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  driver: z.enum(['postgresql', 'mysql']),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  database: z.string().min(1),
  username: z.string().min(1),
  ssl: z.boolean().default(false)
});

export type ConnectionConfig = z.infer<typeof connectionConfigSchema>;

export function parseConnectionConfig(input: unknown): ConnectionConfig {
  return connectionConfigSchema.parse(input);
}

export function parseConnectionConfigList(input: unknown): ConnectionConfig[] {
  return z.array(connectionConfigSchema).parse(input);
}
