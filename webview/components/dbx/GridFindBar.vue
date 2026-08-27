<script setup lang="ts">
import { ChevronDown, ChevronUp, X } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '../../i18n';

const props = defineProps<{
  modelValue: string;
  matchIndex: number;
  matchCount: number;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  next: [];
  prev: [];
  close: [];
}>();

const FIND_INPUT_DEBOUNCE_MS = 160;

const inputRef = ref<HTMLInputElement | null>(null);
const draft = ref(props.modelValue);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => props.modelValue,
  (value) => {
    if (value !== draft.value) {
      draft.value = value;
    }
  }
);

const matchLabel = computed(() => {
  if (props.matchCount === 0) {
    return t('gridFind.noResults');
  }
  return `${props.matchIndex + 1}/${props.matchCount}`;
});

const canNavigate = computed(() => props.matchCount > 0);

function cancelPendingEmit() {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function flushQuery() {
  cancelPendingEmit();
  if (draft.value !== props.modelValue) {
    emit('update:modelValue', draft.value);
  }
}

function onInput(event: Event) {
  draft.value = (event.target as HTMLInputElement).value;
  cancelPendingEmit();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    emit('update:modelValue', draft.value);
  }, FIND_INPUT_DEBOUNCE_MS);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelPendingEmit();
    emit('close');
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    flushQuery();
    if (event.shiftKey) {
      emit('prev');
    } else {
      emit('next');
    }
  }
}

onMounted(() => {
  void nextTick(() => inputRef.value?.focus());
});

onBeforeUnmount(() => {
  cancelPendingEmit();
});
</script>

<template>
  <div class="dbx-find-bar" @keydown.stop>
    <input
      ref="inputRef"
      class="dbx-find-input"
      type="text"
      :value="draft"
      :placeholder="t('gridFind.placeholder')"
      spellcheck="false"
      @input="onInput"
      @keydown="onKeydown"
    />
    <span
      class="dbx-find-count"
      :class="{ 'dbx-find-count--empty': matchCount === 0 }"
    >
      {{ matchLabel }}
    </span>
    <button
      type="button"
      class="dbx-find-btn"
      :disabled="!canNavigate"
      :title="t('gridFind.prev')"
      @click="emit('prev')"
    >
      <ChevronUp :size="14" />
    </button>
    <button
      type="button"
      class="dbx-find-btn"
      :disabled="!canNavigate"
      :title="t('gridFind.next')"
      @click="emit('next')"
    >
      <ChevronDown :size="14" />
    </button>
    <button
      type="button"
      class="dbx-find-btn"
      :title="t('gridFind.close')"
      @click="emit('close')"
    >
      <X :size="14" />
    </button>
  </div>
</template>

<style scoped>
.dbx-find-bar {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--vscode-editor-background, var(--popover, var(--background)));
  color: var(--vscode-editor-foreground, var(--foreground));
  box-shadow: 0 4px 16px color-mix(in srgb, var(--foreground) 28%, transparent);
  font-size: 12px;
}

.dbx-find-input {
  width: 160px;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--input);
  border-radius: 3px;
  background: var(--vscode-input-background, var(--secondary));
  color: var(--vscode-input-foreground, var(--foreground));
  font-size: 12px;
  outline: none;
}

.dbx-find-input:focus {
  border-color: var(--ring, var(--input));
}

.dbx-find-count {
  min-width: 36px;
  padding: 0 4px;
  text-align: center;
  color: var(--muted-foreground);
  font-size: 11px;
  user-select: none;
}

.dbx-find-count--empty {
  color: var(--destructive);
}

.dbx-find-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.dbx-find-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 80%, transparent);
  color: var(--foreground);
}

.dbx-find-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
