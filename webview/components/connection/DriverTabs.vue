<script setup lang="ts">
const props = defineProps<{
  modelValue: 'postgresql' | 'mysql' | 'redis';
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: 'postgresql' | 'mysql' | 'redis'): void;
}>();

const drivers: Array<{ value: 'postgresql' | 'mysql' | 'redis'; label: string }> = [
  { value: 'postgresql', label: 'PostgreSQL' },
  { value: 'mysql', label: 'MySQL' },
  { value: 'redis', label: 'Redis' }
];

function selectDriver(value: 'postgresql' | 'mysql' | 'redis'): void {
  emit('update:modelValue', value);
}
</script>

<template>
  <div class="driver-tabs dbx-surface dbx-border">
    <button
      v-for="driver in drivers"
      :key="driver.value"
      type="button"
      class="driver-tab"
      :class="{ active: props.modelValue === driver.value }"
      @click="selectDriver(driver.value)"
    >
      {{ driver.label }}
    </button>
  </div>
</template>

<style scoped>
.driver-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid var(--atdb-border);
  border-radius: 8px;
  overflow: hidden;
}

.driver-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--atdb-fg);
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.driver-tab:not(.active):hover {
  background: var(--atdb-list-hover);
}

.driver-tab.active {
  background: var(--atdb-button-bg);
  color: var(--atdb-button-fg);
}
</style>
