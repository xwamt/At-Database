import type { ToolCatalogEntry } from '@at-series/mcp-hub';

export const AT_DATABASE_PLUGIN_ID = 'at.database';
export const AT_DATABASE_PLUGIN_DISPLAY_NAME = 'AT Database';

/** Shared schema fragment for the optional Redis DB index override. */
const REDIS_DATABASE_PROPERTY = {
  type: 'string',
  pattern: '^[0-9]+$',
  description: "Redis DB index (default: connection's configured index)"
} as const;

export const AT_DATABASE_TOOL_CATALOG: ToolCatalogEntry[] = [
  {
    name: 'db_list_connections',
    title: 'List Connections',
    description: 'List all configured database and Redis connections.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'db_list_databases',
    title: 'List Databases',
    description: 'List all available databases on a configured SQL connection.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        }
      },
      required: ['connectionId'],
      additionalProperties: false
    }
  },
  {
    name: 'db_list_tables',
    title: 'List Tables',
    description: 'List all tables and views in a specific database.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: 'The database name'
        }
      },
      required: ['connectionId', 'database'],
      additionalProperties: false
    }
  },
  {
    name: 'db_get_table_structure',
    title: 'Get Table Structure',
    description: 'Get table structure, columns, types, nullability, defaults, primary keys, indexes, and DDL.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: 'The database name'
        },
        table: {
          type: 'string',
          description: 'The table name'
        }
      },
      required: ['connectionId', 'database', 'table'],
      additionalProperties: false
    }
  },
  {
    name: 'db_query',
    title: 'Run Read-Only SQL Query',
    description:
      'Run a read-only SQL statement (SELECT / WITH / EXPLAIN / SHOW) against a PostgreSQL or MySQL database. ' +
      'The connection account\'s own privileges remain the final safeguard on the server side. ' +
      'Note: a timed-out query keeps running server-side; use db_get_slow_queries and kill it if needed.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: "Target database name (default: connection's configured database)"
        },
        sql: {
          type: 'string',
          description: 'Read-only SQL statement. Only SELECT / WITH / EXPLAIN / SHOW are accepted.'
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 10000,
          description: 'Maximum rows to return (default: 100)'
        }
      },
      required: ['connectionId', 'sql'],
      additionalProperties: false
    }
  },
  {
    name: 'db_execute_query',
    title: 'Execute SQL Query',
    description:
      'Execute a SQL statement against a PostgreSQL or MySQL database. Intended for INSERT / UPDATE / DELETE / DDL; ' +
      'use db_query for SELECT. Requires the user to enable the atDatabase.mcp.allowWrite setting. ' +
      'Note: a timed-out statement keeps running server-side; use db_get_slow_queries and kill it if needed.',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: 'Target database name'
        },
        sql: {
          type: 'string',
          description: 'SQL statement to execute. Write statements require the atDatabase.mcp.allowWrite setting.'
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 10000,
          description: 'Maximum rows to return for statements that yield rows (default: 100)'
        }
      },
      required: ['connectionId', 'sql'],
      additionalProperties: false
    }
  },
  {
    name: 'db_sample_rows',
    title: 'Sample Table Rows',
    description: 'Fetch a small sample of rows from a table (default 10, max 100).',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: 'The database name'
        },
        table: {
          type: 'string',
          description: 'The table name'
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'Number of sample rows (default: 10)'
        }
      },
      required: ['connectionId', 'database', 'table'],
      additionalProperties: false
    }
  },
  {
    name: 'db_explain_query',
    title: 'Explain Query Plan',
    description:
      'Show the execution plan for a read-only statement. PostgreSQL supports analyze=true for EXPLAIN (ANALYZE, BUFFERS); ' +
      'MySQL ignores analyze and reports analyzeIgnored: true.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: 'Target database name'
        },
        sql: {
          type: 'string',
          description: 'Read-only statement to explain (SELECT / WITH only)'
        },
        analyze: {
          type: 'boolean',
          description:
            'PostgreSQL only: run EXPLAIN (ANALYZE, BUFFERS). The statement is actually executed. Default: false'
        }
      },
      required: ['connectionId', 'sql'],
      additionalProperties: false
    }
  },
  {
    name: 'db_test_connection',
    title: 'Test Connection',
    description: 'Verify a configured connection is reachable and report its latency.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        }
      },
      required: ['connectionId'],
      additionalProperties: false
    }
  },
  {
    name: 'db_export_table',
    title: 'Export Table',
    description:
      'Export a table as CSV or a SQL dump (DDL + batched INSERTs). Output above 512 KB is truncated and flagged.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        database: {
          type: 'string',
          description: 'The database name'
        },
        table: {
          type: 'string',
          description: 'The table name'
        },
        format: {
          type: 'string',
          enum: ['csv', 'sql'],
          description: 'Export format (default: csv)'
        },
        includeDdl: {
          type: 'boolean',
          description: 'SQL format only: include CREATE TABLE DDL (default: true)'
        },
        includeData: {
          type: 'boolean',
          description: 'SQL format only: include INSERT statements (default: true)'
        }
      },
      required: ['connectionId', 'database', 'table'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_scan',
    title: 'Redis Scan Keys',
    description: 'Scan Redis keys matching a pattern (e.g. "user:*").',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        pattern: {
          type: 'string',
          description: 'Pattern to search for (default: "*")'
        },
        cursor: {
          type: 'string',
          description: 'Scan cursor (default: "0")'
        },
        database: REDIS_DATABASE_PROPERTY
      },
      required: ['connectionId'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_get',
    title: 'Redis Get Key',
    description: 'Get the value, type, and TTL of a Redis key (string, hash, list, set, zset, stream).',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        key: {
          type: 'string',
          description: 'The Redis key name'
        },
        database: REDIS_DATABASE_PROPERTY
      },
      required: ['connectionId', 'key'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_set',
    title: 'Redis Set Key',
    description: 'Set the value of a string or hash Redis key.',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        key: {
          type: 'string',
          description: 'The Redis key name'
        },
        value: {
          description: 'String or Record<string, string> for hash'
        },
        type: {
          type: 'string',
          enum: ['string', 'hash'],
          description: 'Redis data type'
        },
        database: REDIS_DATABASE_PROPERTY
      },
      required: ['connectionId', 'key', 'value', 'type'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_delete',
    title: 'Redis Delete Key',
    description: 'Delete a Redis key. Returns the number of keys removed (0 if the key did not exist).',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        key: {
          type: 'string',
          description: 'The Redis key to delete'
        },
        database: REDIS_DATABASE_PROPERTY
      },
      required: ['connectionId', 'key'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_expire',
    title: 'Redis Set Key TTL (EXPIRE)',
    description: 'Set a TTL in seconds on a Redis key. Returns applied: false when the key does not exist.',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        key: {
          type: 'string',
          description: 'The Redis key name'
        },
        seconds: {
          type: 'number',
          minimum: 1,
          description: 'TTL in seconds (EXPIRE)'
        },
        database: REDIS_DATABASE_PROPERTY
      },
      required: ['connectionId', 'key', 'seconds'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_xadd',
    title: 'Redis Stream Append (XADD)',
    description: 'Append an entry to a Redis stream with optional maxlen trimming.',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        key: {
          type: 'string',
          description: 'Stream key name'
        },
        fields: {
          type: 'object',
          description: 'Field-value pairs to append',
          additionalProperties: { type: 'string' }
        },
        entryId: {
          type: 'string',
          description: 'Stream entry ID (default: "*")'
        },
        maxlen: {
          type: 'number',
          description: 'Optional MAXLEN threshold'
        },
        approximate: {
          type: 'boolean',
          description: 'Whether to use approximate trimming (~)'
        },
        database: REDIS_DATABASE_PROPERTY
      },
      required: ['connectionId', 'key', 'fields'],
      additionalProperties: false
    }
  },
  {
    name: 'db_redis_publish',
    title: 'Redis Publish Message',
    description: 'Publish a message to a Redis Pub/Sub channel.',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the Redis connection'
        },
        channel: {
          type: 'string',
          description: 'Target channel name'
        },
        message: {
          type: 'string',
          description: 'Message payload to publish'
        },
        database: {
          type: 'string',
          pattern: '^[0-9]+$',
          description:
            "Session DB index. Note: Redis Pub/Sub channels are NOT scoped per database; this only affects the connection's SELECT."
        }
      },
      required: ['connectionId', 'channel', 'message'],
      additionalProperties: false
    }
  },
  {
    name: 'db_get_slow_queries',
    title: 'Get Slow Queries & Diagnostics',
    description:
      'Inspect database diagnostics. MySQL/PostgreSQL return the processlist plus the slow-query digest; ' +
      'Redis returns SLOWLOG entries plus CLIENT LIST.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: {
          type: 'string',
          description: 'The unique ID or label of the connection'
        },
        count: {
          type: 'number',
          minimum: 1,
          maximum: 128,
          description: 'Redis only: number of SLOWLOG entries to fetch (default: 100)'
        }
      },
      required: ['connectionId'],
      additionalProperties: false
    }
  },
  {
    name: 'db_compare_schemas',
    title: 'Compare Database Schemas',
    description: 'Compare two database schemas and generate DDL migration script.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        sourceConnectionId: {
          type: 'string',
          description: 'Source connection ID'
        },
        sourceDatabase: {
          type: 'string',
          description: 'Source database name'
        },
        targetConnectionId: {
          type: 'string',
          description: 'Target connection ID'
        },
        targetDatabase: {
          type: 'string',
          description: 'Target database name'
        }
      },
      required: ['sourceConnectionId', 'sourceDatabase', 'targetConnectionId', 'targetDatabase'],
      additionalProperties: false
    }
  }
];
