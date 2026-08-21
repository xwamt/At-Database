import { describe, expect, it } from 'vitest';
import { buildRedisKeyTree } from '../../webview/utils/redisKeyTree';

describe('buildRedisKeyTree', () => {
  it('builds tree from flat list of keys with colon separators', () => {
    const keys = [
      'login_tokens:user:1',
      'login_tokens:user:2',
      'login_tokens:admin',
      'sys_dict:type:user',
      'channel:live',
      'standalone'
    ];

    const tree = buildRedisKeyTree(keys);

    // Folders come first: channel, login_tokens, sys_dict, then standalone
    expect(tree.map((n) => n.name)).toEqual(['channel', 'login_tokens', 'sys_dict', 'standalone']);

    const loginNode = tree.find((n) => n.name === 'login_tokens')!;
    expect(loginNode.keyCount).toBe(3);
    expect(loginNode.children.map((c) => c.name)).toEqual(['user', 'admin']);

    const userFolder = loginNode.children.find((c) => c.name === 'user')!;
    expect(userFolder.keyCount).toBe(2);
    expect(userFolder.children.map((c) => c.name)).toEqual(['1', '2']);
    expect(userFolder.children[0].isKey).toBe(true);
    expect(userFolder.children[0].key).toBe('login_tokens:user:1');

    const adminKey = loginNode.children.find((c) => c.name === 'admin')!;
    expect(adminKey.isKey).toBe(true);
    expect(adminKey.key).toBe('login_tokens:admin');
  });

  it('handles empty keys and duplicates cleanly', () => {
    const keys = ['', 'a:b', 'a:b', 'a'];
    const tree = buildRedisKeyTree(keys);

    expect(tree.length).toBe(1);
    const aNode = tree[0];
    expect(aNode.name).toBe('a');
    expect(aNode.isKey).toBe(true);
    expect(aNode.key).toBe('a');
    expect(aNode.keyCount).toBe(2); // 'a' and 'a:b'
    expect(aNode.children.length).toBe(1);
    expect(aNode.children[0].name).toBe('b');
    expect(aNode.children[0].isKey).toBe(true);
  });
});
