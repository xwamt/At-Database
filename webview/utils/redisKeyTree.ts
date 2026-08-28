// MIRROR: keep in sync with src/db/redisKeyTree.ts — merge tracked in TASK-PROD-13
export interface RedisKeyTreeNode {
  id: string;
  name: string;
  fullPath: string;
  isKey: boolean;
  key?: string;
  keyCount: number;
  children: RedisKeyTreeNode[];
}

interface InternalNode {
  id: string;
  name: string;
  fullPath: string;
  isKey: boolean;
  key?: string;
  childrenMap: Map<string, InternalNode>;
}

// Module-level collator: creating one per comparison (localeCompare with
// options) is a hot spot when sorting large key sets.
const keyNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareTreeNodes(a: RedisKeyTreeNode, b: RedisKeyTreeNode): number {
  const aHasChildren = a.children.length > 0;
  const bHasChildren = b.children.length > 0;
  if (aHasChildren !== bHasChildren) {
    return aHasChildren ? -1 : 1; // Folders first
  }
  return keyNameCollator.compare(a.name, b.name);
}

export function buildRedisKeyTree(keys: string[], separator = ':'): RedisKeyTreeNode[] {
  const rootMap = new Map<string, InternalNode>();

  for (const key of keys) {
    if (!key) continue;

    const segments = key.split(separator);
    let currentMap = rootMap;
    let accumulatedPath = '';

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      accumulatedPath = accumulatedPath ? `${accumulatedPath}${separator}${segment}` : segment;
      const isLeaf = i === segments.length - 1;

      let node = currentMap.get(segment);
      if (!node) {
        node = {
          id: accumulatedPath,
          name: segment,
          fullPath: accumulatedPath,
          isKey: isLeaf,
          key: isLeaf ? key : undefined,
          childrenMap: new Map()
        };
        currentMap.set(segment, node);
      } else if (isLeaf) {
        node.isKey = true;
        node.key = key;
      }

      currentMap = node.childrenMap;
    }
  }

  function convert(internal: InternalNode): RedisKeyTreeNode {
    const children = Array.from(internal.childrenMap.values())
      .map(convert)
      .sort(compareTreeNodes);

    const childrenKeyCount = children.reduce((sum, child) => sum + child.keyCount, 0);
    const keyCount = (internal.isKey ? 1 : 0) + childrenKeyCount;

    return {
      id: internal.id,
      name: internal.name,
      fullPath: internal.fullPath,
      isKey: internal.isKey,
      key: internal.key,
      keyCount,
      children
    };
  }

  return Array.from(rootMap.values())
    .map(convert)
    .sort(compareTreeNodes);
}
