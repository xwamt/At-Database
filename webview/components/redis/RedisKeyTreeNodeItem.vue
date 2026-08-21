<script setup lang="ts">
import { computed } from 'vue';
import type { RedisKeyTreeNode } from '../../utils/redisKeyTree';

const props = defineProps<{
  node: RedisKeyTreeNode;
  depth?: number;
  selectedKey: string;
  expandedFolders: Set<string>;
}>();

const emit = defineEmits<{
  (e: 'selectKey', key: string): void;
  (e: 'toggleFolder', id: string): void;
}>();

const currentDepth = computed(() => props.depth ?? 0);
const isExpanded = computed(() => props.expandedFolders.has(props.node.id));
</script>

<template>
  <div class="tree-node-wrapper">
    <!-- Folder Row (if node has children) -->
    <div
      v-if="node.children.length > 0"
      class="tree-folder-row"
      :style="{ paddingLeft: `${currentDepth * 14 + 6}px` }"
      @click="emit('toggleFolder', node.id)"
    >
      <span class="folder-arrow" :class="{ expanded: isExpanded }">›</span>
      <span class="folder-icon">📁</span>
      <span class="folder-name">{{ node.name }}</span>
      <span class="folder-count">({{ node.keyCount }})</span>
    </div>

    <!-- Recursive Sub-tree -->
    <div v-if="node.children.length > 0 && isExpanded" class="tree-children">
      <RedisKeyTreeNodeItem
        v-for="child in node.children"
        :key="child.id"
        :node="child"
        :depth="currentDepth + 1"
        :selected-key="selectedKey"
        :expanded-folders="expandedFolders"
        @select-key="(k) => emit('selectKey', k)"
        @toggle-folder="(id) => emit('toggleFolder', id)"
      />
    </div>

    <!-- Leaf Key Button -->
    <button
      v-if="node.children.length === 0"
      class="key-item tree-key-row"
      :class="{ selected: selectedKey === (node.key || node.fullPath) }"
      :style="{ paddingLeft: `${currentDepth * 14 + 20}px` }"
      type="button"
      @click="emit('selectKey', node.key || node.fullPath)"
    >
      <span class="key-icon">🔑</span>
      <span class="key-name" :title="node.key || node.fullPath">{{ node.name }}</span>
    </button>
  </div>
</template>

<style scoped>
.tree-node-wrapper {
  display: flex;
  flex-direction: column;
  width: 100%;
}

.tree-folder-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 5px;
  padding-bottom: 5px;
  padding-right: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  border-radius: 4px;
  transition: background-color 0.15s ease;
  color: var(--vscode-foreground, #cccccc);
}

.tree-folder-row:hover {
  background-color: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.08));
}

.folder-arrow {
  display: inline-block;
  font-size: 12px;
  font-weight: bold;
  color: var(--vscode-descriptionForeground, #888888);
  transition: transform 0.15s ease;
  width: 10px;
  text-align: center;
}

.folder-arrow.expanded {
  transform: rotate(90deg);
}

.folder-icon {
  font-size: 14px;
  line-height: 1;
}

.folder-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-count {
  font-size: 11px;
  color: var(--vscode-descriptionForeground, #888888);
  margin-left: 2px;
}

.tree-children {
  display: flex;
  flex-direction: column;
  width: 100%;
}

.tree-key-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding-top: 4px;
  padding-bottom: 4px;
  padding-right: 8px;
  border: none;
  background: transparent;
  text-align: left;
  font-size: 12px;
  color: var(--vscode-foreground, #cccccc);
  cursor: pointer;
  border-radius: 4px;
  transition: background-color 0.15s ease;
}

.tree-key-row:hover {
  background-color: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.08));
}

.tree-key-row.selected {
  background-color: var(--vscode-list-activeSelectionBackground, #094771);
  color: var(--vscode-list-activeSelectionForeground, #ffffff);
}

.key-icon {
  font-size: 12px;
  opacity: 0.85;
}

.key-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
