<script setup lang="ts">
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Copy,
  Filter,
  Plus,
  RefreshCcw,
  RotateCcw,
  Save,
  X
} from '@lucide/vue';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  CANVAS_DATA_GRID_ROW_HEIGHT,
  drawCanvasDataGrid,
  type CanvasDataGridRow,
  type CanvasSearchMatch
} from '../../lib/dbx/canvasDataGridRenderer';
import { displayCellValue, type CellValue } from '../../lib/dbx/cellValue';
import {
  addBlankRow,
  applyCellEdit,
  collectPendingChanges,
  createRowsFromResult,
  filterChangedRows,
  markRowDeleted,
  rollbackEdits,
  type EditableGridRow,
  type PendingGridChange
} from '../../lib/dbx/gridEditState';
import { formatGridCopyText } from '../../lib/dbx/gridClipboard';
import { isColumnEditable } from '../../lib/dbx/gridColumnEditable';
import { findGridMatches, findNavigableMatches, type GridSearchMatch } from '../../lib/dbx/gridSearch';
import { clearSelection, reduceGridSelection, type GridSelectionState } from '../../lib/dbx/gridSelection';
import { applyThemeBodyClass, isVsCodeDarkTheme, listenThemeChanges } from '../../lib/vscodeTheme';
import { hitTestGrid } from '../../lib/dbx/gridHitTest';
import { computeCellEditorRect } from '../../lib/dbx/gridEditorLayout';
import { applyHorizontalWheelScroll, computeHorizontalScrollbarMetrics, resolveCanvasSurfaceWidth, scrollLeftFromThumbPosition } from '../../utils/canvasGridLayout';
import GridFindBar from './GridFindBar.vue';

export interface DbxColumn {
  name: string;
  dataType: string;
}

export interface DbxGridResult {
  columns: DbxColumn[];
  rows: Record<string, unknown>[];
  totalCount?: number;
}

interface UpdateCellPayload {
  requestId?: string;
  rowIndex: number;
  table?: string;
  pk?: Record<string, unknown>;
  column: string;
  value: string;
}

const props = withDefaults(
  defineProps<{
    result: DbxGridResult | null;
    loading?: boolean;
    errorMessage?: string;
    editable?: boolean;
    tableName?: string;
    primaryKeyColumns?: string[];
    readOnlyColumns?: string[];
    showEditActions?: boolean;
    editMode?: 'none' | 'staged' | 'immediate';
    context?: 'results' | 'table';
  }>(),
  {
    loading: false,
    errorMessage: '',
    editable: false,
    tableName: '',
    primaryKeyColumns: () => [],
    readOnlyColumns: () => [],
    showEditActions: undefined,
    editMode: 'none',
    context: 'results'
  }
);

const emit = defineEmits<{
  reload: [];
  'fetch-page': [
    payload: {
      offset: number;
      limit: number;
      sort?: { column: string; dir: 'asc' | 'desc' };
      filter?: { column: string; value: string };
    }
  ];
  'update-cell': [payload: UpdateCellPayload];
  commit: [payload: { changes: PendingGridChange[] }];
}>();

const ROW_NUM_WIDTH = 48;
const DEFAULT_COL_WIDTH = 160;

const rowStatusFilter = ref<'all' | 'changed'>('all');
const whereInput = ref('');
const orderByInput = ref('');
const offset = ref(0);
const limit = ref(50);
const sortColumn = ref('');
const sortDir = ref<'asc' | 'desc' | ''>('');
const filterColumn = ref('');
const filterValue = ref('');

const canvasRef = ref<HTMLCanvasElement | null>(null);
const scrollerRef = ref<HTMLDivElement | null>(null);
const hScrollTrackRef = ref<HTMLDivElement | null>(null);
const gridWrapRef = ref<HTMLDivElement | null>(null);
const scrollLeft = ref(0);
const canvasViewportWidth = ref(0);
const canvasViewportHeight = ref(0);
const hScrollDragging = ref(false);
let resizeObserver: ResizeObserver | null = null;
let hScrollDragState: { thumbOffsetPx: number } | null = null;

const selection = ref<GridSelectionState>(clearSelection());
const findOpen = ref(false);
const findQuery = ref('');
const findMatches = ref<GridSearchMatch[]>([]);
const findIndex = ref(0);

const editableRows = ref<EditableGridRow[]>([]);
const editingCell = ref<{
  visibleRow: number;
  sourceRow: number;
  col: number;
  value: string;
} | null>(null);

const contextMenu = ref<{
  open: boolean;
  x: number;
  y: number;
} | null>(null);

const resolvedShowEditActions = computed(
  () => props.showEditActions ?? props.editMode === 'staged'
);
const canStagedEdit = computed(() => props.editMode === 'staged' && props.editable);
const canImmediateEdit = computed(() => props.editMode === 'immediate' && props.editable);

const columnWidths = computed(() =>
  (props.result?.columns ?? []).map(() => DEFAULT_COL_WIDTH)
);

const columnOffsets = computed(() => {
  const offsets: number[] = [];
  let acc = 0;
  for (const width of columnWidths.value) {
    offsets.push(acc);
    acc += width;
  }
  return offsets;
});

const totalWidth = computed(
  () => ROW_NUM_WIDTH + columnWidths.value.reduce((sum, width) => sum + width, 0)
);

const totalPages = computed(() => {
  const total = props.result?.totalCount;
  if (!total) return 1;
  return Math.max(1, Math.ceil(total / limit.value));
});

const currentPage = computed(() => Math.floor(offset.value / limit.value) + 1);

const horizontalScrollbar = computed(() =>
  computeHorizontalScrollbarMetrics(totalWidth.value, canvasViewportWidth.value, scrollLeft.value)
);

const hScrollThumbStyle = computed(() => ({
  width: `${horizontalScrollbar.value.thumbWidthPercent}%`,
  left: `${horizontalScrollbar.value.thumbLeftPercent}%`
}));

const headerColumnsWidth = computed(() => Math.max(0, totalWidth.value - ROW_NUM_WIDTH));
const headerColumnsStyle = computed(() => ({
  width: `${headerColumnsWidth.value}px`,
  transform: `translateX(-${scrollLeft.value}px)`
}));

const canvasSurfaceWidth = computed(() =>
  resolveCanvasSurfaceWidth(totalWidth.value, canvasViewportWidth.value)
);

const visibleRowEntries = computed(() => {
  const base = editableRows.value.map((row, sourceIndex) => ({ row, sourceIndex }));
  if (rowStatusFilter.value !== 'changed') {
    return base;
  }
  const changedSet = new Set(filterChangedRows(editableRows.value).map((row) => row.id));
  return base.filter((entry) => changedSet.has(entry.row.id));
});

const contentHeight = computed(
  () => visibleRowEntries.value.length * CANVAS_DATA_GRID_ROW_HEIGHT
);

const currentSearchMatch = computed<CanvasSearchMatch | null>(() => {
  if (!findOpen.value || findMatches.value.length === 0) {
    return null;
  }
  const match = findMatches.value[Math.max(0, Math.min(findIndex.value, findMatches.value.length - 1))];
  if (!match || match.kind !== 'cell') {
    return null;
  }
  return {
    kind: 'cell',
    displayRow: offset.value + match.row + 1,
    col: match.col
  };
});

const searchMatchKeys = computed(() => {
  const keys = new Set<string>();
  for (const match of findMatches.value) {
    if (match.kind !== 'cell') {
      continue;
    }
    keys.add(`cell:${offset.value + match.row + 1}:${match.col}`);
  }
  return keys;
});

const canCopySelection = computed(() => selection.value.mode !== 'none');
const findDisplayIndex = computed(() =>
  findMatches.value.length > 0 ? findIndex.value : -1
);

const editingCellStyle = computed(() => {
  if (!editingCell.value) {
    return {};
  }
  const rect = computeCellEditorRect({
    col: editingCell.value.col,
    visibleRow: editingCell.value.visibleRow,
    columnOffsets: columnOffsets.value,
    columnWidths: columnWidths.value,
    rowNumWidth: ROW_NUM_WIDTH,
    rowHeight: CANVAS_DATA_GRID_ROW_HEIGHT
  });
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`
  };
});

function typeColorClass(type: string): string {
  const base = type.replace(/\(.*\)$/, '').toLowerCase();
  if (['int', 'integer', 'bigint', 'smallint', 'serial'].some((token) => base.includes(token))) {
    return 'dbx-type-int';
  }
  if (['float', 'double', 'numeric', 'decimal', 'real', 'money'].some((token) => base.includes(token))) {
    return 'dbx-type-float';
  }
  if (['char', 'text', 'varchar', 'string'].some((token) => base.includes(token))) {
    return 'dbx-type-string';
  }
  if (['bool', 'boolean'].some((token) => base.includes(token))) {
    return 'dbx-type-bool';
  }
  if (['timestamp', 'date', 'time'].some((token) => base.includes(token))) {
    return 'dbx-type-time';
  }
  if (['json', 'jsonb'].some((token) => base.includes(token))) {
    return 'dbx-type-json';
  }
  if (base.includes('uuid')) return 'dbx-type-uuid';
  if (['bytea', 'blob', 'binary'].some((token) => base.includes(token))) {
    return 'dbx-type-binary';
  }
  return 'dbx-type-default';
}

function formatHeaderType(type: string): string {
  return type;
}

function rawCellValue(row: Record<string, unknown>, column: string): CellValue {
  const value = row[column];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return JSON.stringify(value);
}

function toRowData(row: EditableGridRow): CanvasDataGridRow {
  return {
    ...row,
    displayIndex: 0
  };
}

function rowAt(index: number): CanvasDataGridRow | undefined {
  const entry = visibleRowEntries.value[index];
  if (!entry) {
    return undefined;
  }
  return {
    ...toRowData(entry.row),
    id: entry.sourceIndex,
    displayIndex: offset.value + index + 1
  };
}

function selectedSourceRows(): Set<number> {
  if (selection.value.mode !== 'row') {
    return new Set();
  }
  const set = new Set<number>();
  for (const visibleIndex of selection.value.rows) {
    const source = visibleRowEntries.value[visibleIndex]?.sourceIndex;
    if (source !== undefined) {
      set.add(source);
    }
  }
  return set;
}

function paintCanvas(): void {
  const canvas = canvasRef.value;
  const scroller = scrollerRef.value;
  const result = props.result;
  if (!canvas || !scroller || !result) return;

  const width = canvasSurfaceWidth.value;
  const height = canvasViewportHeight.value;
  if (width <= 0 || height <= 0) return;

  const isDark = isVsCodeDarkTheme();
  const selectedRows = selectedSourceRows();
  const selectedCellDisplayRow =
    selection.value.mode === 'cell' ? offset.value + selection.value.row + 1 : -1;
  const selectedCellCol = selection.value.mode === 'cell' ? selection.value.col : -1;

  drawCanvasDataGrid({
    canvas,
    scroller,
    width,
    height,
    isDark,
    rowCount: visibleRowEntries.value.length,
    rowAt,
    renderedColumnWidths: columnWidths.value,
    renderedColumnOffsets: columnOffsets.value,
    visibleColumnIndexes: result.columns.map((_, index) => index),
    rowNumberWidth: ROW_NUM_WIDTH,
    hoverCell: null,
    isScrolling: false,
    editingCell: editingCell.value
      ? { rowId: editingCell.value.sourceRow, col: editingCell.value.col }
      : null,
    searchMatchKeys: searchMatchKeys.value,
    currentSearchMatch: currentSearchMatch.value,
    formatCell: (value) => displayCellValue(value as CellValue),
    isRowActive: (displayRow) => currentSearchMatch.value?.displayRow === displayRow,
    rowCellsUseSelectionVisual: (rowId) => selectedRows.has(rowId),
    cellIsSelected: (displayRow, visibleColIdx) =>
      displayRow === selectedCellDisplayRow && visibleColIdx === selectedCellCol,
    cellCanHover: () => props.editable,
    infiniteScrollEnabled: false,
    pageSize: limit.value,
    currentPage: currentPage.value
  });
}

function setScrollLeft(nextLeft: number): void {
  const scroller = scrollerRef.value;
  if (!scroller) return;
  const clamped = Math.max(0, Math.min(horizontalScrollbar.value.maxScrollLeft, nextLeft));
  scroller.scrollLeft = clamped;
  scrollLeft.value = clamped;
  paintCanvas();
}

function updateViewportSize(): void {
  const scroller = scrollerRef.value;
  if (!scroller) return;
  canvasViewportWidth.value = scroller.clientWidth;
  canvasViewportHeight.value = scroller.clientHeight;
  scrollLeft.value = scroller.scrollLeft;
  requestAnimationFrame(paintCanvas);
}

function onScrollerScroll(): void {
  const scroller = scrollerRef.value;
  if (!scroller) return;
  scrollLeft.value = scroller.scrollLeft;
  paintCanvas();
}

function onCanvasWheel(event: WheelEvent): void {
  const scroller = scrollerRef.value;
  if (!scroller) return;
  const nextLeft = applyHorizontalWheelScroll(
    scroller,
    event.deltaX,
    event.deltaY,
    event.shiftKey
  );
  if (nextLeft === null) return;
  event.preventDefault();
  setScrollLeft(nextLeft);
}

function startHScrollDrag(event: PointerEvent): void {
  const track = hScrollTrackRef.value;
  if (!track || !horizontalScrollbar.value.hasOverflow) return;
  const thumb = track.querySelector('.dbx-hscroll-thumb') as HTMLElement | null;
  const trackRect = track.getBoundingClientRect();
  const thumbRect = thumb?.getBoundingClientRect();
  const thumbOffsetPx = thumbRect ? event.clientX - thumbRect.left : 0;
  if (!thumbRect || event.target === track) {
    setScrollLeft(
      scrollLeftFromThumbPosition(
        event.clientX,
        trackRect,
        horizontalScrollbar.value.thumbWidthPercent,
        thumbOffsetPx,
        horizontalScrollbar.value.maxScrollLeft
      )
    );
  }
  hScrollDragState = { thumbOffsetPx };
  hScrollDragging.value = true;
  document.body.style.userSelect = 'none';
  window.addEventListener('pointermove', onHScrollDragMove, true);
  window.addEventListener('pointerup', stopHScrollDrag, true);
  window.addEventListener('pointercancel', stopHScrollDrag, true);
}

function onHScrollDragMove(event: PointerEvent): void {
  const track = hScrollTrackRef.value;
  const dragState = hScrollDragState;
  if (!track || !dragState) return;
  event.preventDefault();
  setScrollLeft(
    scrollLeftFromThumbPosition(
      event.clientX,
      track.getBoundingClientRect(),
      horizontalScrollbar.value.thumbWidthPercent,
      dragState.thumbOffsetPx,
      horizontalScrollbar.value.maxScrollLeft
    )
  );
}

function stopHScrollDrag(): void {
  hScrollDragState = null;
  hScrollDragging.value = false;
  document.body.style.userSelect = '';
  window.removeEventListener('pointermove', onHScrollDragMove, true);
  window.removeEventListener('pointerup', stopHScrollDrag, true);
  window.removeEventListener('pointercancel', stopHScrollDrag, true);
}

function clearTransientState(): void {
  selection.value = clearSelection();
  findOpen.value = false;
  findQuery.value = '';
  findMatches.value = [];
  findIndex.value = 0;
  editingCell.value = null;
}

function syncEditableRowsFromResult(): void {
  const result = props.result;
  if (!result) {
    editableRows.value = [];
    return;
  }
  editableRows.value = createRowsFromResult(
    result.rows,
    result.columns.map((column) => column.name)
  );
}

function resetOnPageChange(): void {
  if (props.editMode === 'staged') {
    editableRows.value = rollbackEdits(editableRows.value);
  }
  clearTransientState();
}

function requestPage(): void {
  resetOnPageChange();
  const payload: {
    offset: number;
    limit: number;
    sort?: { column: string; dir: 'asc' | 'desc' };
    filter?: { column: string; value: string };
  } = { offset: offset.value, limit: limit.value };
  if (sortColumn.value && sortDir.value) {
    payload.sort = { column: sortColumn.value, dir: sortDir.value };
  }
  const fv = filterValue.value.trim();
  if (filterColumn.value && fv) {
    payload.filter = { column: filterColumn.value, value: fv };
  }
  emit('fetch-page', payload);
}

function applyWhereOrder(): void {
  resetOnPageChange();
  offset.value = 0;
  emit('reload');
}

function toggleSort(column: string): void {
  resetOnPageChange();
  if (sortColumn.value !== column) {
    sortColumn.value = column;
    sortDir.value = 'asc';
  } else if (sortDir.value === 'asc') {
    sortDir.value = 'desc';
  } else {
    sortColumn.value = '';
    sortDir.value = '';
  }
  offset.value = 0;
  requestPage();
}

function sortIcon(column: string): typeof ArrowUpDown {
  if (sortColumn.value !== column) return ArrowUpDown;
  return sortDir.value === 'asc' ? ArrowUp : ArrowDown;
}

function performHitTest(event: MouseEvent) {
  const canvas = canvasRef.value;
  const scroller = scrollerRef.value;
  if (!canvas || !scroller) return { kind: null, row: -1, col: -1 } as const;
  const rect = canvas.getBoundingClientRect();
  return hitTestGrid(
    event.clientX - rect.left,
    event.clientY - rect.top,
    scroller.scrollTop,
    scroller.scrollLeft,
    visibleRowEntries.value.length,
    columnWidths.value,
    ROW_NUM_WIDTH,
    CANVAS_DATA_GRID_ROW_HEIGHT
  );
}

function onCanvasClick(event: MouseEvent): void {
  const hit = performHitTest(event);
  const bounds = {
    rowCount: visibleRowEntries.value.length,
    colCount: props.result?.columns.length ?? 0
  };
  if (hit.kind === 'row') {
    selection.value = reduceGridSelection(
      selection.value,
      {
        type: 'click-row',
        row: hit.row,
        shift: event.shiftKey,
        ctrl: event.metaKey || event.ctrlKey
      },
      bounds
    );
  } else if (hit.kind === 'cell') {
    selection.value = reduceGridSelection(
      selection.value,
      { type: 'click-cell', row: hit.row, col: hit.col },
      bounds
    );
  }
  hideContextMenu();
  paintCanvas();
}

function canCellBeEdited(visibleRow: number, col: number): boolean {
  const column = props.result?.columns[col];
  if (!column || (!canImmediateEdit.value && !canStagedEdit.value)) {
    return false;
  }
  return isColumnEditable(column.name, {
    primaryKeyColumns: props.primaryKeyColumns,
    readOnlyColumns: props.readOnlyColumns
  });
}

function onCanvasDoubleClick(event: MouseEvent): void {
  const hit = performHitTest(event);
  if (hit.kind !== 'cell' || !canCellBeEdited(hit.row, hit.col)) {
    return;
  }
  const sourceRow = visibleRowEntries.value[hit.row]?.sourceIndex;
  if (sourceRow === undefined) {
    return;
  }
  const current = editableRows.value[sourceRow]?.data[hit.col];
  editingCell.value = {
    visibleRow: hit.row,
    sourceRow,
    col: hit.col,
    value: current === null || current === undefined ? '' : String(current)
  };
  paintCanvas();
}

function hideContextMenu(): void {
  contextMenu.value = null;
}

async function copySelectionToClipboard(): Promise<void> {
  if (!props.result || selection.value.mode === 'none') {
    return;
  }
  const rowStrings = visibleRowEntries.value.map(({ row }) => ({
    cells: row.data.map((value) => displayCellValue(value))
  }));
  const allColumns = props.result.columns.map((_, index) => index);
  if (selection.value.mode === 'row') {
    const text = formatGridCopyText({
      mode: 'row',
      rows: rowStrings,
      rowIndexes: selection.value.rows,
      colIndexes: allColumns
    });
    await navigator.clipboard.writeText(text);
    return;
  }
  const text = formatGridCopyText({
    mode: 'cell',
    rows: rowStrings,
    rowIndexes: [selection.value.row],
    colIndexes: [selection.value.col]
  });
  await navigator.clipboard.writeText(text);
}

async function onContextMenuCopy(): Promise<void> {
  await copySelectionToClipboard();
  hideContextMenu();
}

function onCanvasContextMenu(event: MouseEvent): void {
  if (!canCopySelection.value) {
    hideContextMenu();
    return;
  }
  event.preventDefault();
  const wrap = gridWrapRef.value?.getBoundingClientRect();
  contextMenu.value = {
    open: true,
    x: event.clientX - (wrap?.left ?? 0),
    y: event.clientY - (wrap?.top ?? 0)
  };
}

function openFind(): void {
  findOpen.value = true;
}

function closeFind(): void {
  findOpen.value = false;
  findQuery.value = '';
  findMatches.value = [];
  findIndex.value = 0;
}

function syncFindMatches(): void {
  if (!findQuery.value) {
    findMatches.value = [];
    findIndex.value = 0;
    return;
  }
  findMatches.value = findNavigableMatches(
    visibleRowEntries.value.map(({ row }) => ({
      columns: props.result?.columns.map((column) => column.name) ?? [],
      cells: row.data.map((value) => displayCellValue(value))
    })),
    findQuery.value
  );
  if (findIndex.value >= findMatches.value.length) {
    findIndex.value = 0;
  }
}

function jumpSearch(direction: 1 | -1): void {
  if (findMatches.value.length === 0) {
    return;
  }
  const total = findMatches.value.length;
  findIndex.value = (findIndex.value + direction + total) % total;
  const match = findMatches.value[findIndex.value];
  if (match.kind === 'cell') {
    selection.value = reduceGridSelection(
      selection.value,
      { type: 'click-cell', row: match.row, col: match.col },
      {
        rowCount: visibleRowEntries.value.length,
        colCount: props.result?.columns.length ?? 0
      }
    );
  }
}

function buildPrimaryKey(sourceRow: number): Record<string, unknown> {
  const resultRow = props.result?.rows[sourceRow];
  const pkColumns = props.primaryKeyColumns;
  const pk: Record<string, unknown> = {};
  if (!resultRow || pkColumns.length === 0) {
    return pk;
  }
  for (const column of pkColumns) {
    pk[column] = resultRow[column];
  }
  return pk;
}

function submitEdit(): void {
  if (!editingCell.value || !props.result) {
    return;
  }
  const { sourceRow, col, value } = editingCell.value;
  const column = props.result.columns[col]?.name;
  if (!column) {
    editingCell.value = null;
    return;
  }

  if (canStagedEdit.value) {
    editableRows.value = applyCellEdit(editableRows.value, sourceRow, col, value);
    editingCell.value = null;
    paintCanvas();
    return;
  }

  if (canImmediateEdit.value) {
    emit('update-cell', {
      requestId: crypto.randomUUID(),
      rowIndex: sourceRow,
      table: props.tableName,
      pk: buildPrimaryKey(sourceRow),
      column,
      value
    });
  }
  editingCell.value = null;
  paintCanvas();
}

function cancelEdit(): void {
  editingCell.value = null;
  paintCanvas();
}

function onGridKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
    event.preventDefault();
    void copySelectionToClipboard();
    return;
  }

  if (event.key === 'Delete' && canStagedEdit.value && selection.value.mode === 'row') {
    event.preventDefault();
    for (const visibleIndex of selection.value.rows) {
      const sourceIndex = visibleRowEntries.value[visibleIndex]?.sourceIndex;
      if (sourceIndex !== undefined) {
        editableRows.value = markRowDeleted(editableRows.value, sourceIndex);
      }
    }
    paintCanvas();
    return;
  }

  const arrowKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  if (!arrowKeys.has(event.key)) {
    return;
  }
  event.preventDefault();
  const baseRow =
    selection.value.mode === 'cell' ? selection.value.row : selection.value.mode === 'row' ? selection.value.anchor : 0;
  const baseCol = selection.value.mode === 'cell' ? selection.value.col : 0;
  let nextRow = baseRow;
  let nextCol = baseCol;
  if (event.key === 'ArrowUp') nextRow -= 1;
  if (event.key === 'ArrowDown') nextRow += 1;
  if (event.key === 'ArrowLeft') nextCol -= 1;
  if (event.key === 'ArrowRight') nextCol += 1;
  selection.value = reduceGridSelection(
    selection.value,
    { type: 'arrow', row: nextRow, col: nextCol },
    {
      rowCount: visibleRowEntries.value.length,
      colCount: props.result?.columns.length ?? 0
    }
  );
  paintCanvas();
}

function onWindowKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openFind();
  }
}

function onOutsidePointerDown(event: PointerEvent): void {
  if (!contextMenu.value) {
    return;
  }
  const target = event.target as HTMLElement | null;
  if (!target?.closest('.dbx-context-menu')) {
    hideContextMenu();
  }
}

function onAddRow(): void {
  if (!canStagedEdit.value) {
    return;
  }
  editableRows.value = addBlankRow(editableRows.value, props.result?.columns.length ?? 0);
  paintCanvas();
}

function onRollback(): void {
  if (!canStagedEdit.value) {
    return;
  }
  editableRows.value = rollbackEdits(editableRows.value);
  clearTransientState();
  paintCanvas();
}

function onCommit(): void {
  if (!canStagedEdit.value || !props.result) {
    return;
  }
  emit('commit', {
    changes: collectPendingChanges(
      editableRows.value,
      props.result.columns.map((column) => column.name),
      props.primaryKeyColumns
    )
  });
}

watch(
  () => props.result,
  () => {
    if (props.editMode === 'staged') {
      editableRows.value = rollbackEdits(editableRows.value);
    }
    clearTransientState();
    syncEditableRowsFromResult();
    requestAnimationFrame(() => {
      updateViewportSize();
      paintCanvas();
    });
  },
  { immediate: true, deep: true }
);

watch(
  () => [findQuery.value, visibleRowEntries.value, props.result?.columns],
  () => {
    syncFindMatches();
    paintCanvas();
  },
  { deep: true }
);

watch(
  () => [editableRows.value, selection.value, currentSearchMatch.value, totalWidth.value],
  () => {
    requestAnimationFrame(paintCanvas);
  },
  { deep: true }
);

watch(
  () => props.loading,
  () => requestAnimationFrame(paintCanvas)
);

let stopThemeListener: (() => void) | null = null;

onMounted(() => {
  applyThemeBodyClass(isVsCodeDarkTheme() ? 'vscode-dark' : 'vscode-light');
  stopThemeListener = listenThemeChanges(() => {
    applyThemeBodyClass(isVsCodeDarkTheme() ? 'vscode-dark' : 'vscode-light');
    requestAnimationFrame(paintCanvas);
  });
  updateViewportSize();
  const scroller = scrollerRef.value;
  if (scroller && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => updateViewportSize());
    resizeObserver.observe(scroller);
    const surface = scroller.querySelector('.dbx-scroll-surface');
    if (surface) {
      resizeObserver.observe(surface);
    }
  }
  window.addEventListener('resize', updateViewportSize);
  window.addEventListener('keydown', onWindowKeydown);
  window.addEventListener('pointerdown', onOutsidePointerDown, true);
});

onUnmounted(() => {
  stopThemeListener?.();
  stopThemeListener = null;
  stopHScrollDrag();
  resizeObserver?.disconnect();
  resizeObserver = null;
  window.removeEventListener('resize', updateViewportSize);
  window.removeEventListener('keydown', onWindowKeydown);
  window.removeEventListener('pointerdown', onOutsidePointerDown, true);
});
</script>

<template>
  <div class="dbx-grid-root">
    <div class="dbx-topbar">
      <div v-if="context === 'table'" class="dbx-topbar-section">
        <select v-model="rowStatusFilter" class="dbx-select-compact">
          <option value="all">全部行</option>
          <option value="changed">已修改行</option>
        </select>
      </div>

      <div class="dbx-where-order">
        <div class="dbx-where">
          <Filter class="dbx-filter-icon" />
          <span class="dbx-label-where">WHERE</span>
          <input
            v-model="whereInput"
            class="dbx-inline-input"
            spellcheck="false"
            @keydown.enter.prevent="applyWhereOrder"
          />
          <button v-if="whereInput" type="button" class="dbx-icon-btn" @click="whereInput = ''; applyWhereOrder()">
            <X :size="12" />
          </button>
        </div>
        <div class="dbx-splitter" />
        <div class="dbx-order">
          <span class="dbx-label-order">ORDER BY</span>
          <input
            v-model="orderByInput"
            class="dbx-inline-input"
            spellcheck="false"
            @keydown.enter.prevent="applyWhereOrder"
          />
          <button type="button" class="dbx-icon-btn">
            <ChevronDown :size="12" />
          </button>
        </div>
      </div>

      <div class="dbx-topbar-actions">
        <button type="button" class="dbx-btn" :disabled="loading" @click="emit('reload')">
          <RefreshCcw :size="12" />
          刷新
        </button>
        <template v-if="context === 'table' && resolvedShowEditActions">
          <button v-if="canStagedEdit" type="button" class="dbx-btn" @click="onAddRow">
            <Plus :size="12" />
            新增行
          </button>
          <button v-if="canStagedEdit" type="button" class="dbx-btn dbx-btn-primary" @click="onCommit">
            <Save :size="12" />
            提交
          </button>
          <button v-if="canStagedEdit" type="button" class="dbx-btn" @click="onRollback">
            <RotateCcw :size="12" />
            回滚
          </button>
        </template>
      </div>
    </div>

    <div v-if="loading" class="dbx-state">正在加载…</div>
    <div v-else-if="errorMessage" class="dbx-state dbx-state-error">{{ errorMessage }}</div>
    <div v-else-if="!result?.columns.length" class="dbx-state">暂无数据</div>

    <template v-else>
      <div class="dbx-grid-data">
        <div class="dbx-header-bar">
          <div class="dbx-header-cell dbx-header-rownum">#</div>
          <div class="dbx-header-cols-clip">
            <div class="dbx-header-cols" :style="headerColumnsStyle">
              <div
                v-for="(col, idx) in result.columns"
                :key="col.name"
                class="dbx-header-cell"
                :style="{ width: `${columnWidths[idx]}px` }"
                @click="toggleSort(col.name)"
              >
                <div class="dbx-header-name">
                  <span class="dbx-col-title">{{ col.name }}</span>
                  <component :is="sortIcon(col.name)" :size="12" class="dbx-sort-icon" />
                </div>
                <span class="dbx-col-type" :class="typeColorClass(col.dataType)">
                  {{ formatHeaderType(col.dataType) }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div
          ref="gridWrapRef"
          class="dbx-canvas-wrap"
          tabindex="0"
          @keydown="onGridKeydown"
        >
          <GridFindBar
            v-if="findOpen"
            v-model="findQuery"
            :match-index="findDisplayIndex"
            :match-count="findMatches.length"
            @close="closeFind"
            @next="jumpSearch(1)"
            @prev="jumpSearch(-1)"
          />
          <div
            ref="scrollerRef"
            class="dbx-body-scroller"
            @scroll="onScrollerScroll"
            @wheel="onCanvasWheel"
          >
            <div
              class="dbx-scroll-surface"
              :style="{ width: `${totalWidth}px`, height: `${contentHeight}px` }"
            >
              <canvas
                ref="canvasRef"
                class="dbx-canvas-sticky"
                :style="{
                  width: `${canvasSurfaceWidth}px`,
                  height: `${canvasViewportHeight}px`
                }"
                @click="onCanvasClick"
                @dblclick="onCanvasDoubleClick"
                @contextmenu="onCanvasContextMenu"
              />
              <input
                v-if="editingCell"
                v-model="editingCell.value"
                class="dbx-cell-editor"
                :style="editingCellStyle"
                spellcheck="false"
                @keydown.enter.prevent="submitEdit"
                @keydown.esc.prevent="cancelEdit"
                @blur="submitEdit"
              />
            </div>
          </div>

          <div
            v-show="horizontalScrollbar.hasOverflow"
            ref="hScrollTrackRef"
            class="dbx-hscroll-track"
            :class="{ 'dbx-hscroll-track--dragging': hScrollDragging }"
            @pointerdown="startHScrollDrag"
          >
            <div class="dbx-hscroll-thumb" :style="hScrollThumbStyle" />
          </div>

          <div
            v-if="contextMenu?.open"
            class="dbx-context-menu"
            :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
          >
            <button type="button" class="dbx-context-menu-item" @click="onContextMenuCopy">
              <Copy :size="12" />
              复制
            </button>
          </div>
        </div>
      </div>

      <div class="dbx-footer">
        <select v-model.number="limit" class="dbx-select" @change="offset = 0; requestPage()">
          <option :value="25">25</option>
          <option :value="50">50</option>
          <option :value="100">100</option>
        </select>
        <span class="dbx-footer-text">行/页</span>
        <span class="dbx-footer-spacer" />
        <button type="button" class="dbx-btn" :disabled="offset <= 0" @click="offset = Math.max(0, offset - limit); requestPage()">
          上一页
        </button>
        <span class="dbx-footer-text">{{ currentPage }} / {{ totalPages }}</span>
        <button
          type="button"
          class="dbx-btn"
          :disabled="result.totalCount !== undefined && offset + limit >= result.totalCount"
          @click="offset += limit; requestPage()"
        >
          下一页
        </button>
        <span v-if="result.totalCount !== undefined" class="dbx-footer-text">
          共 {{ result.totalCount }} 行
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dbx-grid-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--background);
  color: var(--foreground);
}

.dbx-topbar {
  display: flex;
  align-items: stretch;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--muted) 20%, transparent);
  font-size: 12px;
  overflow-x: auto;
}

.dbx-topbar-section {
  display: flex;
  align-items: center;
  padding: 0 8px;
  border-right: 1px solid var(--border);
}

.dbx-select-compact {
  border: 0;
  background: transparent;
  font-size: 12px;
  color: var(--foreground);
  outline: none;
}

.dbx-where-order {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: stretch;
}

.dbx-where,
.dbx-order {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  min-width: 0;
}

.dbx-where {
  border-right: 1px solid var(--border);
}

.dbx-filter-icon {
  width: 14px;
  height: 14px;
  color: var(--muted-foreground);
  flex-shrink: 0;
}

.dbx-label-where {
  color: #2563eb;
  font-weight: 600;
  flex-shrink: 0;
}

body.vscode-dark .dbx-label-where {
  color: #60a5fa;
}

.dbx-label-order {
  color: #ea580c;
  font-weight: 600;
  flex-shrink: 0;
}

body.vscode-dark .dbx-label-order {
  color: #fb923c;
}

.dbx-inline-input {
  flex: 1;
  min-width: 0;
  height: 20px;
  border: 0;
  background: transparent;
  font-size: 12px;
  outline: none;
  font-family: var(--font-mono);
}

.dbx-splitter {
  width: 8px;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  border-right: 1px solid var(--border);
  background: color-mix(in srgb, var(--muted) 15%, transparent);
  cursor: col-resize;
}

.dbx-icon-btn {
  border: 0;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
  padding: 0;
  display: flex;
}

.dbx-topbar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  margin-left: auto;
  flex-shrink: 0;
}

.dbx-grid-data {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.dbx-header-bar {
  display: flex;
  flex-shrink: 0;
  overflow: hidden;
  border-bottom: 1px solid var(--border);
  background: rgb(239 239 239);
}

body.vscode-dark .dbx-header-bar {
  background: color-mix(in srgb, var(--muted) 60%, transparent);
}

.dbx-header-cols-clip {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.dbx-header-cols {
  display: flex;
  flex-wrap: nowrap;
  will-change: transform;
}

.dbx-canvas-wrap {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  outline: none;
}

.dbx-body-scroller {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  position: relative;
}

.dbx-body-scroller::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}

.dbx-body-scroller::-webkit-scrollbar-track {
  background: transparent;
}

.dbx-body-scroller::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground) 22%, transparent);
}

.dbx-body-scroller:hover::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--foreground) 42%, transparent);
}

.dbx-scroll-surface {
  position: relative;
}

.dbx-canvas-sticky {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 1;
  display: block;
}

.dbx-cell-editor {
  position: absolute;
  z-index: 7;
  border: 1px solid var(--ring, var(--border));
  background: var(--background);
  color: var(--foreground);
  font-size: 12px;
  font-family: var(--font-mono);
  padding: 0 6px;
  box-sizing: border-box;
}

.dbx-header-cell {
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  padding: 6px 8px;
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  font-size: 12px;
  font-weight: 600;
}

.dbx-header-cell:hover {
  background: color-mix(in srgb, var(--accent) 80%, transparent);
}

.dbx-header-rownum {
  width: 48px;
  flex-shrink: 0;
  text-align: center;
  color: var(--muted-foreground);
  cursor: default;
}

.dbx-header-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.dbx-col-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dbx-col-type {
  display: block;
  font-size: 10px;
  font-weight: 400;
  line-height: 1.2;
  margin-top: 2px;
}

.dbx-sort-icon {
  opacity: 0.5;
  flex-shrink: 0;
}

.dbx-hscroll-track {
  position: relative;
  flex-shrink: 0;
  height: 12px;
  margin: 2px 10px 4px calc(48px + 8px);
  cursor: pointer;
  touch-action: none;
  opacity: 0.5;
  transition: opacity 140ms ease;
}

.dbx-hscroll-track:hover,
.dbx-hscroll-track--dragging {
  opacity: 1;
}

.dbx-hscroll-track::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 5px;
  height: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground) 18%, transparent);
}

.dbx-hscroll-track:hover::before,
.dbx-hscroll-track--dragging::before {
  background: color-mix(in srgb, var(--foreground) 28%, transparent);
}

.dbx-hscroll-thumb {
  position: absolute;
  top: 4px;
  height: 4px;
  min-width: 24px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--foreground) 34%, transparent);
  transition:
    height 120ms ease,
    top 120ms ease,
    background-color 120ms ease;
}

.dbx-hscroll-track:hover .dbx-hscroll-thumb,
.dbx-hscroll-track--dragging .dbx-hscroll-thumb {
  top: 3px;
  height: 6px;
  background: color-mix(in srgb, var(--foreground) 58%, transparent);
}

.dbx-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
  font-size: 12px;
}

.dbx-select {
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--background);
  color: var(--foreground);
  padding: 2px 6px;
  font-size: 12px;
}

.dbx-footer-text {
  color: var(--muted-foreground);
}

.dbx-footer-spacer {
  flex: 1;
}

.dbx-state {
  padding: 24px;
  text-align: center;
  color: var(--muted-foreground);
  font-size: 13px;
}

.dbx-state-error {
  color: var(--destructive);
}

.dbx-context-menu {
  position: absolute;
  z-index: 12;
  min-width: 92px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--vscode-menu-background, var(--vscode-editor-background, var(--background)));
  color: var(--vscode-menu-foreground, var(--foreground));
  box-shadow: 0 6px 20px color-mix(in srgb, var(--foreground) 30%, transparent);
  padding: 4px;
}

.dbx-context-menu-item {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--vscode-menu-foreground, var(--foreground));
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 4px 6px;
  border-radius: 3px;
  text-align: left;
  cursor: pointer;
}

.dbx-context-menu-item:hover {
  background: color-mix(in srgb, var(--accent) 80%, transparent);
}
</style>
