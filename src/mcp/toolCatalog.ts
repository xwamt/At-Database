import type { ToolCatalogEntry } from '@at-series/mcp-hub';

export const AT_DATABASE_PLUGIN_ID = 'at.database';
export const AT_DATABASE_PLUGIN_DISPLAY_NAME = 'AT Database';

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
    name: 'db_execute_query',
    title: 'Execute SQL Query',
    description: 'Execute a SQL query against a PostgreSQL or MySQL database.',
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
          description: 'SQL statement to execute'
        },
        limit: {
          type: 'number',
          description: 'Maximum rows to return (default: 100, max: 1000)'
        }
      },
      required: ['connectionId', 'sql'],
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
        }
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
        }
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
        }
      },
      required: ['connectionId', 'key', 'value', 'type'],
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
        }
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
        }
      },
      required: ['connectionId', 'channel', 'message'],
      additionalProperties: false
    }
  },
  {
    name: 'db_get_slow_queries',
    title: 'Get Slow Queries & Diagnostics',
    description: 'Inspect active processes and slow query statistics for MySQL or PostgreSQL.',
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
