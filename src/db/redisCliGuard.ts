/**
 * Classifier for commands typed into the Redis CLI tab.
 *
 * The CLI executes on the shared pooled connection (`ConnectionService.withRedis`),
 * so two command classes can never be allowed through:
 *
 * - **State pollution** (`SELECT`, `SUBSCRIBE`, `MULTI`, ...): they leave the
 *   pooled connection in a different database / subscriber / transaction state,
 *   silently corrupting every later panel and tree operation on the same pool.
 * - **Blocking** (`BLPOP`, `WAIT`, `XREAD BLOCK`, ...): they park the pooled
 *   connection until a timeout, starving all other consumers.
 *
 * These are rejected with a pointer to the equivalent UI (DB dropdown,
 * Pub/Sub tab) rather than routed to a dedicated connection: the plugin
 * already offers safe UI for each of them, and handing out throwaway
 * connections would just encourage bypassing that UI. If a dedicated channel
 * is ever needed, add a `dedicated: true` option to
 * `RedisClient.executeRawCommand` and connect with options that omit the
 * pooled `redis` field — `connect()` already falls back to an owned
 * connection in that case.
 *
 * Dangerous-but-legitimate commands (`FLUSHALL`, `CONFIG SET`, ...) are
 * *not* rejected; they return `confirm` so the panel can show a modal
 * confirmation before executing.
 */

export type CliCommandVerdict =
  | { kind: 'safe' }
  | { kind: 'confirm'; reason: string }
  | { kind: 'reject'; reason: string };

/** Commands that permanently change the state of the shared pooled connection. */
const REJECT_STATE_POLLUTION: Record<string, string> = {
  SELECT: 'SELECT would switch the database of the shared pooled connection. Use the DB dropdown in the Key Browser tab instead.',
  SUBSCRIBE: 'Subscribe commands put the shared pooled connection into subscriber mode. Use the Pub/Sub tab instead.',
  PSUBSCRIBE: 'Subscribe commands put the shared pooled connection into subscriber mode. Use the Pub/Sub tab instead.',
  UNSUBSCRIBE: 'Subscribe commands put the shared pooled connection into subscriber mode. Use the Pub/Sub tab instead.',
  PUNSUBSCRIBE: 'Subscribe commands put the shared pooled connection into subscriber mode. Use the Pub/Sub tab instead.',
  SSUBSCRIBE: 'Subscribe commands put the shared pooled connection into subscriber mode. Use the Pub/Sub tab instead.',
  SUNSUBSCRIBE: 'Subscribe commands put the shared pooled connection into subscriber mode. Use the Pub/Sub tab instead.',
  MULTI: 'Transaction commands leave transaction state on the shared pooled connection.',
  EXEC: 'Transaction commands leave transaction state on the shared pooled connection.',
  DISCARD: 'Transaction commands leave transaction state on the shared pooled connection.',
  WATCH: 'Transaction commands leave transaction state on the shared pooled connection.',
  UNWATCH: 'Transaction commands leave transaction state on the shared pooled connection.',
  MONITOR: 'MONITOR turns the shared pooled connection into a monitor stream and blocks it permanently.'
};

/** Commands that block the shared pooled connection until data arrives or a timeout fires. */
const REJECT_BLOCKING = new Set([
  'BLPOP',
  'BRPOP',
  'BLMOVE',
  'BRPOPLPUSH',
  'BLMPOP',
  'BZPOPMIN',
  'BZPOPMAX',
  'BZMPOP',
  'WAIT'
]);

/** Dangerous commands that may run after an explicit user confirmation. */
const CONFIRM_COMMANDS: Record<string, string> = {
  FLUSHALL: 'FLUSHALL deletes every key in every database.',
  FLUSHDB: 'FLUSHDB deletes every key in the current database.',
  SHUTDOWN: 'SHUTDOWN stops the Redis server.',
  DEBUG: 'DEBUG subcommands can crash or block the server.',
  SWAPDB: 'SWAPDB swaps the contents of two databases for all connected clients.',
  REPLICAOF: 'REPLICAOF changes the replication topology of this server.',
  SLAVEOF: 'SLAVEOF changes the replication topology of this server.',
  FAILOVER: 'FAILOVER triggers a coordinated replication failover.',
  RESTORE: 'RESTORE overwrites keys from a serialized payload.',
  MIGRATE: 'MIGRATE moves keys to another Redis instance and may delete them locally.',
  KEYS: 'KEYS scans the entire keyspace in one blocking call and can stall the server on large databases. Prefer SCAN.'
};

/** CLUSTER subcommands that are read-only and safe to run without confirmation. */
const CLUSTER_READONLY_SUBCOMMANDS = new Set(['INFO', 'NODES', 'SLOTS', 'SHARDS']);

export function classifyCliCommand(tokens: string[]): CliCommandVerdict {
  const command = (tokens[0] ?? '').toUpperCase();
  if (!command) {
    return { kind: 'safe' };
  }
  const subCommand = (tokens[1] ?? '').toUpperCase();

  const pollutionReason = REJECT_STATE_POLLUTION[command];
  if (pollutionReason !== undefined) {
    return { kind: 'reject', reason: pollutionReason };
  }

  if (command === 'CLIENT' && (subCommand === 'REPLY' || subCommand === 'NO-EVICT')) {
    return {
      kind: 'reject',
      reason: `CLIENT ${subCommand} changes connection-level state of the shared pooled connection.`
    };
  }

  if (REJECT_BLOCKING.has(command)) {
    return {
      kind: 'reject',
      reason: `${command} blocks the shared pooled connection until data arrives or a timeout fires.`
    };
  }

  if ((command === 'XREAD' || command === 'XREADGROUP') && tokens.some((token) => token.toUpperCase() === 'BLOCK')) {
    return {
      kind: 'reject',
      reason: `${command} with BLOCK blocks the shared pooled connection until data arrives or a timeout fires.`
    };
  }

  const confirmReason = CONFIRM_COMMANDS[command];
  if (confirmReason !== undefined) {
    return { kind: 'confirm', reason: confirmReason };
  }

  if (command === 'CONFIG' && (subCommand === 'SET' || subCommand === 'REWRITE' || subCommand === 'RESETSTAT')) {
    return { kind: 'confirm', reason: `CONFIG ${subCommand} changes live server configuration.` };
  }

  if (command === 'CLUSTER' && !CLUSTER_READONLY_SUBCOMMANDS.has(subCommand)) {
    return { kind: 'confirm', reason: `CLUSTER ${subCommand || '(no subcommand)'} can reconfigure the cluster.` };
  }

  if (command === 'SCRIPT' && subCommand === 'FLUSH') {
    return { kind: 'confirm', reason: 'SCRIPT FLUSH removes all cached Lua scripts.' };
  }

  if (command === 'CLIENT' && subCommand === 'KILL') {
    return { kind: 'confirm', reason: 'CLIENT KILL terminates other client connections.' };
  }

  return { kind: 'safe' };
}
