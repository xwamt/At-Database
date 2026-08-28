<script setup lang="ts">
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  ChevronDown,
  Copy,
  Download,
  Filter,
  Plus,
  RefreshCcw,
  RotateCcw,
  Save,
  X
} from '@lucide/vue';
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import {
  CANVAS_DATA_GRID_ROW_HEIGHT,
  canvasSearchMatchKey,
  drawCanvasDataGrid,
  invalidateCanvasRenderStateCache,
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
import { clampColumnWidth, clampPage, resolveColumnWidths } from '../../lib/dbx/columnSizing';
import { hitTestGrid } from '../../lib/dbx/gridHitTest';
import { computeCellEditorRect } from '../../lib/dbx/gridEditorLayout';
import { applyHorizontalWheelScroll, computeHorizontalScrollbarMetrics, resolveCanvasSurfaceWidth, scrollLeftFromThumbPosition } from '../../utils/canvasGridLayout';
import GridFindBar from './GridFindBar.vue';
import VisualFilterBuilder from './VisualFilterBuilder.vue';
import SmartSortDropdown from './SmartSortDropdown.vue';
import { t } from '../../i18n';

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
  /** `null` means SQL NULL (Set NULL action); `''` is an empty string. */
  value: string | null;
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
    visibleColumnNames?: string[];
    initialWhere?: string;
    initialOrderBy?: string;
    /** false hides the footer pagination and suppresses fetch-page emits. */
    paginated?: boolean;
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
    context: 'results',
    visibleColumnNames: undefined,
    initialWhere: '',
    initialOrderBy: '',
    paginated: true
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
      customWhere?: string;
      customOrderBy?: string;
    }
  ];
  'update-cell': [payload: UpdateCellPayload];
  commit: [payload: { changes: PendingGridChange[] }];
  'update:where': [where: string];
  'update:orderBy': [orderBy: string];
  'export-results': [payload: { format: 'csv' | 'json' }];
}>();

const ROW_NUM_WIDTH = 48;
const DEFAULT_COL_WIDTH = 160;

const rowStatusFilter = ref<'all' | 'changed'>('all');
const whereInput = ref(props.initialWhere ?? '');
const orderByInput = ref(props.initialOrderBy ?? '');
const filterBuilderOpen = ref(false);
const sortDropdownOpen = ref(false);
const offset = ref(0);
const limit = ref(50);
const sortColumn = ref('');
const sortDir = ref<'asc' | 'desc' | ''>('');
const filterColumn = ref('');
const filterValue = ref('');

watch(
  () => props.initialWhere,
  (val) => {
    if (val !== undefined && val !== whereInput.value) {
      whereInput.value = val;
    }
  }
);

watch(
  () => props.initialOrderBy,
  (val) => {
    if (val !== undefined && val !== orderByInput.value) {
      orderByInput.value = val;
    }
  }
);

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
const findMatches = shallowRef<GridSearchMatch[]>([]);
const findIndex = ref(0);

// Row data can be large; every mutation helper in gridEditState returns a new
// array, so shallow reference tracking is sufficient.
const editableRows = shallowRef<EditableGridRow[]>([]);
const editingCell = ref<{
  visibleRow: number;
  sourceRow: number;
  col: number;
  value: string;
  /** True when the cell was NULL when the editor opened (TASK-SQL-07). */
  wasNull: boolean;
} | null>(null);

const contextMenu = ref<{
  open: boolean;
  x: number;
  y: number;
} | null>(null);

const exportMenuOpen = ref(false);
const canExport = computed(() => Boolean(props.result && props.result.rows.length > 0));

function onExportResults(format: 'csv' | 'json'): void {
  exportMenuOpen.value = false;
  if (!canExport.value) {
    return;
  }
  emit('export-results', { format });
}

const resolvedShowEditActions = computed(
  () => props.showEditActions ?? props.editMode === 'staged'
);
const canStagedEdit = computed(() => props.editMode === 'staged' && props.editable);
const canImmediateEdit = computed(() => props.editMode === 'immediate' && props.editable);

const displayedColumns = computed(() => {
  if (!props.result?.columns) return [];
  const names = props.visibleColumnNames;
  if (!names || names.length === 0) {
    return props.result.columns.map((col, idx) => ({ col, originalIndex: idx }));
  }
  const nameSet = new Set(names);
  const filtered = props.result.columns
    .map((col, idx) => ({ col, originalIndex: idx }))
    .filter((entry) => nameSet.has(entry.col.name));
  return filtered.length > 0
    ? filtered
    : props.result.columns.map((col, idx) => ({ col, originalIndex: idx }));
});

// Column widths dragged by the user, keyed by column name (TASK-SQL-08).
const columnWidthOverrides = ref<Record<string, number>>({});

const columnWidths = computed(() =>
  resolveColumnWidths({
    columnNames: displayedColumns.value.map((entry) => entry.col.name),
    overrides: columnWidthOverrides.value,
    viewportWidth: Math.max(0, canvasViewportWidth.value - ROW_NUM_WIDTH),
    defaultWidth: DEFAULT_COL_WIDTH
  })
);

let colResizeState: { colName: string; startX: number; startWidth: number } | null = null;
const colResizing = ref(false);

function startColResize(idx: number, event: PointerEvent): void {
  const name = displayedColumns.value[idx]?.col.name;
  if (!name) return;
  colResizing.value = true;
  colResizeState = {
    colName: name,
    startX: event.clientX,
    startWidth: columnWidths.value[idx] ?? DEFAULT_COL_WIDTH
  };
  try {
    (event.target as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
  } catch {
    // ignore pointer capture errors in unsupported environments
  }
}

function onColResizeMove(event: PointerEvent): void {
  if (!colResizeState) return;
  const next = clampColumnWidth(colResizeState.startWidth + event.clientX - colResizeState.startX);
  columnWidthOverrides.value = { ...columnWidthOverrides.value, [colResizeState.colName]: next };
  schedulePaint();
}

function stopColResize(): void {
  colResizeState = null;
  colResizing.value = false;
}

/** Double-clicking a resizer restores that column's default width. */
function resetColWidth(idx: number): void {
  const name = displayedColumns.value[idx]?.col.name;
  if (!name || columnWidthOverrides.value[name] === undefined) return;
  const next = { ...columnWidthOverrides.value };
  delete next[name];
  columnWidthOverrides.value = next;
  schedulePaint();
}

// A different column set (new query) invalidates dragged widths.
watch(
  () => props.result?.columns.map((column) => column.name).join('\u0000') ?? '',
  (next, prev) => {
    if (next !== prev) {
      columnWidthOverrides.value = {};
    }
  }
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

// Direct page jump (TASK-SQL-09).
const pageInput = ref(1);

watch(currentPage, (page) => {
  pageInput.value = page;
});

function jumpToPage(): void {
  const target = clampPage(pageInput.value, totalPages.value);
  pageInput.value = target;
  const nextOffset = (target - 1) * limit.value;
  if (nextOffset === offset.value) {
    return;
  }
  offset.value = nextOffset;
  requestPage();
}

/** Blur resets invalid input (empty, NaN, out of range) to the current page. */
function syncPageInput(): void {
  const raw = Number(pageInput.value);
  const truncated = Math.trunc(raw);
  if (!Number.isFinite(raw) || truncated < 1 || truncated > totalPages.value) {
    pageInput.value = currentPage.value;
  }
}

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

const QUICK_FILTER_DEBOUNCE_MS = 160;

// The input binds to quickFilterInput; the applied filter (quickFilterText)
// follows after a short debounce so large row sets are not re-filtered per keystroke.
const quickFilterInput = ref('');
const quickFilterText = ref('');
let quickFilterTimer: ReturnType<typeof setTimeout> | null = null;

watch(quickFilterInput, (next) => {
  if (quickFilterTimer !== null) {
    clearTimeout(quickFilterTimer);
    quickFilterTimer = null;
  }
  if (!next) {
    quickFilterText.value = '';
    return;
  }
  quickFilterTimer = setTimeout(() => {
    quickFilterTimer = null;
    quickFilterText.value = next;
  }, QUICK_FILTER_DEBOUNCE_MS);
});

const visibleRowEntries = computed(() => {
  let base = editableRows.value.map((row, sourceIndex) => ({ row, sourceIndex }));
  if (rowStatusFilter.value === 'changed') {
    const changedSet = new Set(filterChangedRows(editableRows.value).map((row) => row.id));
    base = base.filter((entry) => changedSet.has(entry.row.id));
  }
  const q = quickFilterText.value.trim().toLowerCase();
  if (q) {
    base = base.filter(({ row }) =>
      row.data.some((val) => {
        if (val === null || val === undefined) return false;
        return String(val).toLowerCase().includes(q);
      })
    );
  }
  return base;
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

const searchMatchColumnCount = computed(() => props.result?.columns.length ?? 0);

const searchMatchKeys = computed(() => {
  const keys = new Set<number>();
  const colCount = searchMatchColumnCount.value;
  if (colCount === 0) {
    return keys;
  }
  for (const match of findMatches.value) {
    if (match.kind !== 'cell') {
      continue;
    }
    keys.add(canvasSearchMatchKey(offset.value + match.row + 1, match.col, colCount));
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

// drawCanvasDataGrid consumes each row synchronously before requesting the
// next one, so a single mutable view object avoids allocating (and spreading)
// one object per visible row on every frame.
const reusableRowView: CanvasDataGridRow = {
  id: 0,
  displayIndex: 0,
  data: [],
  isNew: false,
  isDeleted: false,
  isDirtyCol: [],
  status: 'clean'
};

function rowAt(index: number): CanvasDataGridRow | undefined {
  const entry = visibleRowEntries.value[index];
  if (!entry) {
    return undefined;
  }
  const row = entry.row;
  reusableRowView.id = entry.sourceIndex;
  reusableRowView.displayIndex = offset.value + index + 1;
  reusableRowView.data = row.data;
  reusableRowView.isNew = row.isNew;
  reusableRowView.isDeleted = row.isDeleted;
  reusableRowView.isDirtyCol = row.isDirtyCol;
  reusableRowView.status = row.status;
  return reusableRowView;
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

// Theme lookups hit getComputedStyle; cache until the theme actually changes.
let cachedIsDark: boolean | null = null;

function resolveIsDark(): boolean {
  cachedIsDark ??= isVsCodeDarkTheme();
  return cachedIsDark;
}

// All repaint requests are coalesced into a single rAF per frame.
let paintScheduled = false;
let paintFrameHandle = 0;

function schedulePaint(): void {
  if (paintScheduled) return;
  paintScheduled = true;
  paintFrameHandle = requestAnimationFrame(() => {
    paintScheduled = false;
    paintCanvas();
  });
}

const SCROLL_IDLE_REPAINT_MS = 120;
let isScrolling = false;
let scrollIdleTimer: ReturnType<typeof setTimeout> | null = null;

function paintCanvas(): void {
  const canvas = canvasRef.value;
  const scroller = scrollerRef.value;
  const result = props.result;
  if (!canvas || !scroller || !result) return;

  const width = canvasSurfaceWidth.value;
  const height = canvasViewportHeight.value;
  if (width <= 0 || height <= 0) return;

  const isDark = resolveIsDark();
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
    visibleColumnIndexes: displayedColumns.value.map((d) => d.originalIndex),
    rowNumberWidth: ROW_NUM_WIDTH,
    hoverCell: null,
    isScrolling,
    editingCell: editingCell.value
      ? { rowId: editingCell.value.sourceRow, col: editingCell.value.col }
      : null,
    searchMatchKeys: searchMatchKeys.value,
    searchMatchColumnCount: searchMatchColumnCount.value,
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
  schedulePaint();
}

function updateViewportSize(): void {
  const scroller = scrollerRef.value;
  if (!scroller) return;
  canvasViewportWidth.value = scroller.clientWidth;
  canvasViewportHeight.value = scroller.clientHeight;
  scrollLeft.value = scroller.scrollLeft;
  schedulePaint();
}

function onScrollerScroll(): void {
  const scroller = scrollerRef.value;
  if (!scroller) return;
  scrollLeft.value = scroller.scrollLeft;
  isScrolling = true;
  if (scrollIdleTimer !== null) {
    clearTimeout(scrollIdleTimer);
  }
  scrollIdleTimer = setTimeout(() => {
    scrollIdleTimer = null;
    isScrolling = false;
    // One final detailed frame (search highlights, hover) once scrolling settles.
    schedulePaint();
  }, SCROLL_IDLE_REPAINT_MS);
  schedulePaint();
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
  if (nextLeft !== null) {
    setScrollLeft(nextLeft);
    event.preventDefault();
  }
}

function startHScrollDrag(event: PointerEvent): void {
  const track = hScrollTrackRef.value;
  if (!track || !horizontalScrollbar.value.hasOverflow) return;
  try {
    track.setPointerCapture(event.pointerId);
  } catch {
    // ignore pointer capture errors in unsupported environments
  }
  hScrollDragging.value = true;
  const trackRect = track.getBoundingClientRect();
  const trackWidth = trackRect.width;
  if (trackWidth <= 0) return;
  const pointerX = event.clientX - trackRect.left;
  const thumbWidth = (horizontalScrollbar.value.thumbWidthPercent / 100) * trackWidth;
  const currentThumbLeft = (horizontalScrollbar.value.thumbLeftPercent / 100) * trackWidth;
  const clickedInsideThumb = pointerX >= currentThumbLeft && pointerX <= currentThumbLeft + thumbWidth;

  if (clickedInsideThumb) {
    hScrollDragState = { thumbOffsetPx: pointerX - currentThumbLeft };
    return;
  }

  const thumbOffsetPx = thumbWidth / 2;
  hScrollDragState = { thumbOffsetPx };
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

function onHScrollDragMove(event: PointerEvent): void {
  if (!hScrollDragging.value || !hScrollDragState) return;
  const track = hScrollTrackRef.value;
  if (!track) return;
  const trackRect = track.getBoundingClientRect();
  if (trackRect.width <= 0) return;
  setScrollLeft(
    scrollLeftFromThumbPosition(
      event.clientX,
      trackRect,
      horizontalScrollbar.value.thumbWidthPercent,
      hScrollDragState.thumbOffsetPx,
      horizontalScrollbar.value.maxScrollLeft
    )
  );
}

function stopHScrollDrag(event?: PointerEvent): void {
  if (event && hScrollTrackRef.value?.hasPointerCapture(event.pointerId)) {
    try {
      hScrollTrackRef.value.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  }
  hScrollDragging.value = false;
  hScrollDragState = null;
}

function clearTransientState(): void {
  selection.value = clearSelection();
  editingCell.value = null;
  findOpen.value = false;
  findQuery.value = '';
  findMatches.value = [];
  findIndex.value = 0;
  hideContextMenu();
}

function syncEditableRowsFromResult(nextResult: DbxGridResult | null = props.result): void {
  const res = nextResult ?? props.result;
  if (!res || !res.rows || !res.columns) {
    editableRows.value = [];
    return;
  }
  editableRows.value = createRowsFromResult(
    res.rows,
    res.columns.map((c) => c.name)
  );
}

function resetOnPageChange(): void {
  clearTransientState();
}

function requestPage(): void {
  if (!props.paginated) {
    return;
  }
  resetOnPageChange();
  const payload: {
    offset: number;
    limit: number;
    sort?: { column: string; dir: 'asc' | 'desc' };
    filter?: { column: string; value: string };
    customWhere?: string;
    customOrderBy?: string;
  } = {
    offset: offset.value,
    limit: limit.value,
    customWhere: whereInput.value.trim() || undefined,
    customOrderBy: orderByInput.value.trim() || undefined
  };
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
  emit('update:where', whereInput.value);
  emit('update:orderBy', orderByInput.value);
  requestPage();
}

function onFilterBuilderApply(clause: string): void {
  whereInput.value = clause;
  filterBuilderOpen.value = false;
  applyWhereOrder();
}

function onSortDropdownSelect(clause: string): void {
  orderByInput.value = clause;
  sortDropdownOpen.value = false;
  applyWhereOrder();
}

function toggleSort(column: string): void {
  resetOnPageChange();
  if (sortColumn.value !== column) {
    sortColumn.value = column;
    sortDir.value = 'asc';
    orderByInput.value = `${column} ASC`;
  } else if (sortDir.value === 'asc') {
    sortDir.value = 'desc';
    orderByInput.value = `${column} DESC`;
  } else {
    sortColumn.value = '';
    sortDir.value = '';
    orderByInput.value = '';
  }
  offset.value = 0;
  emit('update:orderBy', orderByInput.value);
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
    CANVAS_DATA_GRID_ROW_HEIGHT,
    columnOffsets.value
  );
}

function onCanvasClick(event: MouseEvent): void {
  const hit = performHitTest(event);
  const bounds = {
    rowCount: visibleRowEntries.value.length,
    colCount: displayedColumns.value.length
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
  schedulePaint();
}

function canCellBeEdited(visibleRow: number, originalCol: number): boolean {
  const column = props.result?.columns[originalCol];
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
  const displayed = displayedColumns.value[hit.col];
  if (hit.kind !== 'cell' || !displayed || !canCellBeEdited(hit.row, displayed.originalIndex)) {
    return;
  }
  const sourceRow = visibleRowEntries.value[hit.row]?.sourceIndex;
  if (sourceRow === undefined) {
    return;
  }
  const current = editableRows.value[sourceRow]?.data[displayed.originalIndex];
  const wasNull = current === null || current === undefined;
  editingCell.value = {
    visibleRow: hit.row,
    sourceRow,
    col: hit.col,
    value: wasNull ? '' : String(current),
    wasNull
  };
  schedulePaint();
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
  const { sourceRow, col, value, wasNull } = editingCell.value;
  const displayed = displayedColumns.value[col];
  if (!displayed) {
    editingCell.value = null;
    return;
  }
  const originalCol = displayed.originalIndex;
  const column = displayed.col.name;

  // TASK-SQL-07: an untouched empty editor on a NULL cell keeps NULL;
  // clearing a non-null cell yields an explicit empty string ''.
  const nextValue: string | null = wasNull && value === '' ? null : value;

  if (canStagedEdit.value) {
    editableRows.value = applyCellEdit(editableRows.value, sourceRow, originalCol, nextValue);
    editingCell.value = null;
    schedulePaint();
    return;
  }

  if (canImmediateEdit.value) {
    if (wasNull && nextValue === null) {
      // No-op: cell was NULL and stays NULL.
      editingCell.value = null;
      schedulePaint();
      return;
    }
    emit('update-cell', {
      requestId: crypto.randomUUID(),
      rowIndex: sourceRow,
      table: props.tableName,
      pk: buildPrimaryKey(sourceRow),
      column,
      value: nextValue
    });
  }
  editingCell.value = null;
  schedulePaint();
}

/** Explicit "Set NULL" from the context menu (TASK-SQL-07). */
function setSelectedCellNull(): void {
  hideContextMenu();
  const sel = selection.value;
  if (!props.result || sel.mode !== 'cell') {
    return;
  }
  const visibleRow = sel.row;
  const col = sel.col;
  const displayed = displayedColumns.value[col];
  if (!displayed || !canCellBeEdited(visibleRow, displayed.originalIndex)) {
    return;
  }
  const sourceRow = visibleRowEntries.value[visibleRow]?.sourceIndex;
  if (sourceRow === undefined) {
    return;
  }
  if (canStagedEdit.value) {
    editableRows.value = applyCellEdit(editableRows.value, sourceRow, displayed.originalIndex, null);
    schedulePaint();
    return;
  }
  if (canImmediateEdit.value) {
    emit('update-cell', {
      requestId: crypto.randomUUID(),
      rowIndex: sourceRow,
      table: props.tableName,
      pk: buildPrimaryKey(sourceRow),
      column: displayed.col.name,
      value: null
    });
  }
}

const canSetNull = computed(() => {
  const sel = selection.value;
  if (sel.mode !== 'cell' || (!canStagedEdit.value && !canImmediateEdit.value)) {
    return false;
  }
  const displayed = displayedColumns.value[sel.col];
  if (!displayed) {
    return false;
  }
  return canCellBeEdited(sel.row, displayed.originalIndex);
});

function cancelEdit(): void {
  editingCell.value = null;
  schedulePaint();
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
    schedulePaint();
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
  schedulePaint();
}

function onWindowKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openFind();
  }
}

function onOutsidePointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null;
  if (exportMenuOpen.value && !target?.closest('.dbx-export-wrap')) {
    exportMenuOpen.value = false;
  }
  if (contextMenu.value && !target?.closest('.dbx-context-menu')) {
    hideContextMenu();
  }
}

function onAddRow(): void {
  if (!canStagedEdit.value) {
    return;
  }
  editableRows.value = addBlankRow(editableRows.value, props.result?.columns.length ?? 0);
  schedulePaint();
}

function onRollback(): void {
  if (!canStagedEdit.value) {
    return;
  }
  editableRows.value = rollbackEdits(editableRows.value);
  clearTransientState();
  schedulePaint();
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

// Results are swapped by reference (stores use shallowRef/markRaw), so a
// plain reference watch is enough — no deep traversal of potentially huge row sets.
watch(
  () => props.result,
  (newResult) => {
    if (props.editMode === 'staged') {
      editableRows.value = rollbackEdits(editableRows.value);
    }
    clearTransientState();
    syncEditableRowsFromResult(newResult);
    requestAnimationFrame(() => updateViewportSize());
  },
  { immediate: true }
);

watch([findQuery, visibleRowEntries, () => props.result?.columns], () => {
  syncFindMatches();
  schedulePaint();
});

watch([editableRows, selection, currentSearchMatch, totalWidth], () => {
  schedulePaint();
});

watch(
  () => props.loading,
  () => schedulePaint()
);

/**
 * Resets pagination, sorting, filters, selection and scroll position. Hosts
 * call this when a brand-new query result replaces the grid content (this
 * used to be achieved by force-remounting the component via `:key`).
 */
function resetView(): void {
  offset.value = 0;
  sortColumn.value = '';
  sortDir.value = '';
  filterColumn.value = '';
  filterValue.value = '';
  rowStatusFilter.value = 'all';
  if (quickFilterTimer !== null) {
    clearTimeout(quickFilterTimer);
    quickFilterTimer = null;
  }
  quickFilterInput.value = '';
  quickFilterText.value = '';
  clearTransientState();
  const scroller = scrollerRef.value;
  if (scroller) {
    scroller.scrollTop = 0;
    scroller.scrollLeft = 0;
  }
  scrollLeft.value = 0;
  schedulePaint();
}

defineExpose({ resetView });

let stopThemeListener: (() => void) | null = null;

onMounted(() => {
  applyThemeBodyClass(resolveIsDark() ? 'vscode-dark' : 'vscode-light');
  stopThemeListener = listenThemeChanges(() => {
    cachedIsDark = null;
    invalidateCanvasRenderStateCache();
    applyThemeBodyClass(resolveIsDark() ? 'vscode-dark' : 'vscode-light');
    schedulePaint();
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
  window.addEventListener('pointermove', onHScrollDragMove);
  window.addEventListener('pointerup', stopHScrollDrag);
});

onUnmounted(() => {
  stopThemeListener?.();
  stopThemeListener = null;
  stopHScrollDrag();
  if (scrollIdleTimer !== null) {
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = null;
  }
  if (quickFilterTimer !== null) {
    clearTimeout(quickFilterTimer);
    quickFilterTimer = null;
  }
  if (paintScheduled) {
    cancelAnimationFrame(paintFrameHandle);
    paintScheduled = false;
  }
  resizeObserver?.disconnect();
  resizeObserver = null;
  window.removeEventListener('resize', updateViewportSize);
  window.removeEventListener('keydown', onWindowKeydown);
  window.removeEventListener('pointerdown', onOutsidePointerDown, true);
  window.removeEventListener('pointermove', onHScrollDragMove);
  window.removeEventListener('pointerup', stopHScrollDrag);
});
</script>

<template>
  <div class="dbx-grid-root">
    <div class="dbx-topbar">
      <!-- When in SQL table mode -->
      <template v-if="context === 'table'">
        <div class="dbx-topbar-section">
          <select v-model="rowStatusFilter" class="dbx-select-compact">
            <option value="all">{{ t('dbxGrid.allRows') }}</option>
            <option value="changed">{{ t('dbxGrid.changedRows') }}</option>
          </select>
        </div>

        <div class="dbx-where-order">
          <div class="dbx-where" style="position: relative; overflow: visible;">
            <button
              type="button"
              class="dbx-icon-btn dbx-filter-btn"
              :class="{ active: filterBuilderOpen || Boolean(whereInput.trim()) }"
              :title="t('dbxGrid.filterBuilder')"
              @click.stop="filterBuilderOpen = !filterBuilderOpen"
            >
              <Filter :size="12" class="dbx-filter-icon" />
            </button>
            <span class="dbx-label-where">WHERE</span>
            <input
              v-model="whereInput"
              class="dbx-inline-input"
              spellcheck="false"
              :placeholder="t('dbxGrid.wherePlaceholder')"
              @keydown.enter.prevent="applyWhereOrder"
            />
            <button v-if="whereInput" type="button" class="dbx-icon-btn" :title="t('dbxGrid.clearWhere')" @click.stop="whereInput = ''; applyWhereOrder()">
              <X :size="12" />
            </button>

            <VisualFilterBuilder
              v-if="filterBuilderOpen"
              :columns="result?.columns ?? []"
              :current-where="whereInput"
              @apply="onFilterBuilderApply"
              @close="filterBuilderOpen = false"
            />
          </div>
          <div class="dbx-splitter" />
          <div class="dbx-order" style="position: relative; overflow: visible;">
            <span class="dbx-label-order">ORDER BY</span>
            <input
              v-model="orderByInput"
              class="dbx-inline-input"
              spellcheck="false"
              :placeholder="t('dbxGrid.orderByPlaceholder')"
              @keydown.enter.prevent="applyWhereOrder"
            />
            <button
              type="button"
              class="dbx-icon-btn dbx-order-btn"
              :class="{ active: sortDropdownOpen }"
              :title="t('dbxGrid.smartSortTitle')"
              @click.stop="sortDropdownOpen = !sortDropdownOpen"
            >
              <ChevronDown :size="12" />
            </button>
            <button v-if="orderByInput" type="button" class="dbx-icon-btn" :title="t('dbxGrid.clearOrderBy')" @click.stop="orderByInput = ''; applyWhereOrder()">
              <X :size="12" />
            </button>

            <SmartSortDropdown
              v-if="sortDropdownOpen"
              :columns="result?.columns ?? []"
              :where-text="whereInput"
              :current-order-by="orderByInput"
              :primary-key-columns="primaryKeyColumns"
              @select="onSortDropdownSelect"
              @close="sortDropdownOpen = false"
            />
          </div>
        </div>
      </template>

      <!-- When in results / Redis mode: show Quick Search / Filter Bar -->
      <template v-else>
        <div class="dbx-quick-filter">
          <Filter :size="12" class="dbx-filter-icon" />
          <input
            v-model="quickFilterInput"
            class="dbx-inline-input"
            spellcheck="false"
            :placeholder="t('dbxGrid.filterPlaceholder')"
          />
          <button v-if="quickFilterInput" type="button" class="dbx-icon-btn" :title="t('dbxGrid.clearFilter')" @click.stop="quickFilterInput = ''">
            <X :size="12" />
          </button>
          <span v-if="quickFilterText && visibleRowEntries.length !== editableRows.length" class="dbx-filter-count">
            {{ t('dbxGrid.filterCount', { filtered: visibleRowEntries.length, total: editableRows.length }) }}
          </span>
        </div>
      </template>

      <div class="dbx-topbar-actions">
        <button type="button" class="dbx-btn" :disabled="loading" @click="emit('reload')">
          <RefreshCcw :size="12" />
          {{ t('dbxGrid.refresh') }}
        </button>
        <div class="dbx-export-wrap">
          <button
            type="button"
            class="dbx-btn"
            :disabled="!canExport"
            :title="t('dbxGrid.export')"
            @click.stop="exportMenuOpen = !exportMenuOpen"
          >
            <Download :size="12" />
            {{ t('dbxGrid.export') }}
            <ChevronDown :size="10" />
          </button>
          <div v-if="exportMenuOpen" class="dbx-export-menu">
            <button type="button" class="dbx-context-menu-item" @click="onExportResults('csv')">
              {{ t('dbxGrid.exportCsv') }}
            </button>
            <button type="button" class="dbx-context-menu-item" @click="onExportResults('json')">
              {{ t('dbxGrid.exportJson') }}
            </button>
          </div>
        </div>
        <template v-if="context === 'table' && resolvedShowEditActions">
          <button v-if="canStagedEdit" type="button" class="dbx-btn" @click="onAddRow">
            <Plus :size="12" />
            {{ t('dbxGrid.addRow') }}
          </button>
          <button v-if="canStagedEdit" type="button" class="dbx-btn dbx-btn-primary" @click="onCommit">
            <Save :size="12" />
            {{ t('dbxGrid.commit') }}
          </button>
          <button v-if="canStagedEdit" type="button" class="dbx-btn" @click="onRollback">
            <RotateCcw :size="12" />
            {{ t('dbxGrid.rollback') }}
          </button>
        </template>
      </div>
    </div>

    <div v-if="loading" class="dbx-state">{{ t('dbxGrid.loading') }}</div>
    <div v-else-if="errorMessage" class="dbx-state dbx-state-error">{{ errorMessage }}</div>
    <div v-else-if="!result?.columns.length" class="dbx-state">{{ t('dbxGrid.noData') }}</div>

    <template v-else>
      <div class="dbx-grid-data">
        <div class="dbx-header-bar">
          <div class="dbx-header-cell dbx-header-rownum">#</div>
          <div class="dbx-header-cols-clip">
            <div class="dbx-header-cols" :style="headerColumnsStyle">
              <div
                v-for="(item, idx) in displayedColumns"
                :key="item.col.name"
                class="dbx-header-cell"
                :style="{ width: `${columnWidths[idx]}px` }"
                @click="colResizing ? undefined : toggleSort(item.col.name)"
              >
                <div class="dbx-header-name">
                  <span class="dbx-col-title">{{ item.col.name }}</span>
                  <component :is="sortIcon(item.col.name)" :size="12" class="dbx-sort-icon" />
                </div>
                <span class="dbx-col-type" :class="typeColorClass(item.col.dataType)">
                  {{ formatHeaderType(item.col.dataType) }}
                </span>
                <div
                  class="dbx-col-resizer"
                  @click.stop
                  @dblclick.stop="resetColWidth(idx)"
                  @pointerdown.stop.prevent="startColResize(idx, $event)"
                  @pointermove="onColResizeMove"
                  @pointerup="stopColResize"
                  @pointercancel="stopColResize"
                />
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
            @pointermove="onHScrollDragMove"
            @pointerup="stopHScrollDrag"
            @pointercancel="stopHScrollDrag"
            @lostpointercapture="stopHScrollDrag"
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
              {{ t('dbxGrid.copy') }}
            </button>
            <button
              v-if="canSetNull"
              type="button"
              class="dbx-context-menu-item"
              @click="setSelectedCellNull"
            >
              <Ban :size="12" />
              {{ t('dbxGrid.setNull') }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="paginated" class="dbx-footer">
        <select v-model.number="limit" class="dbx-select" @change="offset = 0; requestPage()">
          <option :value="25">25</option>
          <option :value="50">50</option>
          <option :value="100">100</option>
        </select>
        <span class="dbx-footer-text">{{ t('dbxGrid.rowsPerPage') }}</span>
        <span class="dbx-footer-spacer" />
        <button type="button" class="dbx-btn" :disabled="offset <= 0" @click="offset = Math.max(0, offset - limit); requestPage()">
          {{ t('dbxGrid.prevPage') }}
        </button>
        <input
          v-model.number="pageInput"
          type="number"
          min="1"
          :max="totalPages"
          class="dbx-page-input"
          :title="t('dbxGrid.jumpToPage')"
          @keydown.enter.prevent="jumpToPage"
          @blur="syncPageInput"
        />
        <span class="dbx-footer-text">/ {{ totalPages }}</span>
        <button
          type="button"
          class="dbx-btn"
          :disabled="result.totalCount !== undefined && offset + limit >= result.totalCount"
          @click="offset += limit; requestPage()"
        >
          {{ t('dbxGrid.nextPage') }}
        </button>
        <span v-if="result.totalCount !== undefined" class="dbx-footer-text">
          {{ t('dbxGrid.totalRows', { count: result.totalCount }) }}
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
  overflow: visible;
  position: relative;
  z-index: 60;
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
  overflow: visible;
  position: relative;
}

.dbx-where,
.dbx-order {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  min-width: 0;
  overflow: visible;
  position: relative;
}

.dbx-where {
  border-right: 1px solid var(--border);
}

.dbx-quick-filter {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  min-width: 0;
}

.dbx-filter-count {
  font-size: 11px;
  color: var(--muted-foreground);
  margin-left: 4px;
  flex-shrink: 0;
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

.dbx-export-wrap {
  position: relative;
}

.dbx-export-menu {
  position: absolute;
  top: calc(100% + 2px);
  right: 0;
  z-index: 70;
  min-width: 110px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--vscode-menu-background, var(--vscode-editor-background, var(--background)));
  color: var(--vscode-menu-foreground, var(--foreground));
  box-shadow: 0 6px 20px color-mix(in srgb, var(--foreground) 30%, transparent);
  padding: 4px;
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
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  position: relative;
}

.dbx-body-scroller::-webkit-scrollbar {
  width: 10px;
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
  position: relative;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  padding: 6px 8px;
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  font-size: 12px;
  font-weight: 600;
}

.dbx-col-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  width: 7px;
  height: 100%;
  cursor: col-resize;
  z-index: 2;
  touch-action: none;
}

.dbx-col-resizer:hover {
  background: color-mix(in srgb, var(--ring, var(--border)) 60%, transparent);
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
  user-select: none;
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
  pointer-events: none;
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

.dbx-page-input {
  width: 52px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--background);
  color: var(--foreground);
  padding: 2px 6px;
  font-size: 12px;
  text-align: center;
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
