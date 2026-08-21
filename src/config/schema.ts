import { z } from 'zod';

export const sshConfigSchema = z
  .object({
    enabled: z.boolean(),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    username: z.string().min(1),
    auth: z.enum(['password', 'privateKey']),
    privateKeyPath: z.string().optional()
  })
  .superRefine((data, ctx) => {
    if (data.enabled && data.auth === 'privateKey' && !data.privateKeyPath) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'privateKeyPath is required when ssh auth is privateKey',
        path: ['privateKeyPath']
      });
    }
  });

export type SshConfig = z.infer<typeof sshConfigSchema>;

const baseConnectionFields = {
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  ssl: z.boolean().default(false),
  sslAllowInvalidCert: z.boolean().default(false)
};

const sqlConnectionSchema = z.object({
  ...baseConnectionFields,
  driver: z.enum(['postgresql', 'mysql']),
  database: z.string().min(1),
  username: z.string().min(1),
  ssh: sshConfigSchema.optional()
});

const redisConnectionSchema = z.object({
  ...baseConnectionFields,
  driver: z.literal('redis'),
  database: z
    .string()
    .regex(/^\d+$/, 'database must be a numeric db index')
    .optional()
    .default('0'),
  username: z.string().min(1).optional(),
  ssh: sshConfigSchema.optional()
});

const connectionConfigSchema = z.discriminatedUnion('driver', [
  sqlConnectionSchema,
  redisConnectionSchema
]);

export type ConnectionConfig = z.infer<typeof connectionConfigSchema>;

export function parseConnectionConfig(input: unknown): ConnectionConfig {
  return connectionConfigSchema.parse(input);
}

export function parseConnectionConfigList(input: unknown): ConnectionConfig[] {
  return z.array(connectionConfigSchema).parse(input);
}
