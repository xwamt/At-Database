import { describe, expect, it } from 'vitest';
import { classifyCliCommand } from '../../src/db/redisCliGuard';
import { parseCommandTokens } from '../../src/db/RedisClient';

function classify(command: string) {
  return classifyCliCommand(parseCommandTokens(command));
}

describe('classifyCliCommand', () => {
  it('rejects state-polluting commands with a pointer to the equivalent UI', () => {
    const select = classify('select 1');
    expect(select.kind).toBe('reject');
    expect(select).toMatchObject({ reason: expect.stringMatching(/dropdown/i) });

    const subscribe = classify('SUBSCRIBE ch');
    expect(subscribe.kind).toBe('reject');
    expect(subscribe).toMatchObject({ reason: expect.stringMatching(/Pub\/Sub/i) });

    for (const cmd of ['psubscribe u.*', 'UNSUBSCRIBE', 'punsubscribe u.*', 'SSUBSCRIBE s', 'sunsubscribe s']) {
      expect(classify(cmd).kind).toBe('reject');
    }

    for (const cmd of ['multi', 'EXEC', 'discard', 'WATCH k', 'unwatch', 'MONITOR']) {
      expect(classify(cmd).kind).toBe('reject');
    }
  });

  it('rejects connection-state CLIENT subcommands but not read-only ones', () => {
    expect(classify('CLIENT REPLY OFF').kind).toBe('reject');
    expect(classify('client no-evict on').kind).toBe('reject');
    expect(classify('CLIENT LIST').kind).toBe('safe');
    expect(classify('CLIENT GETNAME').kind).toBe('safe');
  });

  it('rejects blocking commands', () => {
    for (const cmd of [
      'BLPOP q 0',
      'brpop q 5',
      'BLMOVE a b LEFT RIGHT 0',
      'BRPOPLPUSH a b 0',
      'BLMPOP 0 2 a b LEFT',
      'bzpopmin z 0',
      'BZPOPMAX z 0',
      'BZMPOP 0 1 z MIN',
      'WAIT 1 100'
    ]) {
      expect(classify(cmd).kind).toBe('reject');
    }
  });

  it('rejects XREAD/XREADGROUP only when BLOCK is present', () => {
    expect(classify('XREAD BLOCK 0 STREAMS s $').kind).toBe('reject');
    expect(classify('xreadgroup GROUP g c block 100 STREAMS s >').kind).toBe('reject');
    expect(classify('XREAD COUNT 10 STREAMS s 0').kind).toBe('safe');
    expect(classify('XREADGROUP GROUP g c COUNT 10 STREAMS s >').kind).toBe('safe');
  });

  it('asks for confirmation on dangerous but legitimate commands', () => {
    for (const cmd of [
      'FLUSHALL',
      'flushdb async',
      'SHUTDOWN NOSAVE',
      'DEBUG SLEEP 5',
      'swapdb 0 1',
      'REPLICAOF host 6379',
      'slaveof no one',
      'FAILOVER',
      'RESTORE k 0 payload',
      'MIGRATE host 6379 k 0 5000',
      'KEYS *',
      'SCRIPT FLUSH',
      'CLIENT KILL ID 5'
    ]) {
      expect(classify(cmd).kind, cmd).toBe('confirm');
    }
  });

  it('splits CONFIG by subcommand: GET is safe, SET/REWRITE/RESETSTAT confirm', () => {
    expect(classify('CONFIG GET maxmemory').kind).toBe('safe');
    expect(classify('CONFIG SET maxmemory 0').kind).toBe('confirm');
    expect(classify('config rewrite').kind).toBe('confirm');
    expect(classify('CONFIG RESETSTAT').kind).toBe('confirm');
  });

  it('splits CLUSTER by subcommand: read-only ones are safe, the rest confirm', () => {
    expect(classify('CLUSTER INFO').kind).toBe('safe');
    expect(classify('cluster nodes').kind).toBe('safe');
    expect(classify('CLUSTER SLOTS').kind).toBe('safe');
    expect(classify('CLUSTER SHARDS').kind).toBe('safe');
    expect(classify('CLUSTER RESET').kind).toBe('confirm');
    expect(classify('CLUSTER FORGET node').kind).toBe('confirm');
  });

  it('treats regular commands as safe regardless of casing', () => {
    for (const cmd of ['GET k', 'set k v', 'SCAN 0', 'HGETALL h', 'InFo', 'DBSIZE', 'EVAL "return 1" 0']) {
      expect(classify(cmd).kind, cmd).toBe('safe');
    }
  });

  it('treats an empty command as safe (no-op upstream)', () => {
    expect(classifyCliCommand([]).kind).toBe('safe');
  });
});
