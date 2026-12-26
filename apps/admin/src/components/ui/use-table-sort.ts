'use client'

// 表格排序状态与排序行模型统一交给 TanStack Table；表头仍用 SortableHeader。
import { createColumnHelper, createSortedRowModel, type RowData, rowSortingFeature, tableFeatures, useTable } from '@tanstack/react-table'
import { useMemo } from 'react'
import type { SortDirection } from './sortable-header'

const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel() })
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const NO_ROWS: never[] = []

export type SortAccessor<TRow> = (row: TRow) => string | number

export interface TableSortOptions<TRow, TKey extends string> {
  /** 各可排序列取值；须是稳定引用（模块级常量） */
  readonly columns: Readonly<Record<TKey, SortAccessor<TRow>>> | readonly TKey[]
  readonly rows?: readonly TRow[]
  /** true：升序、降序、取消三态；默认只在升降序间切换 */
  readonly removable?: boolean
}

export function useTableSort<TRow extends RowData, TKey extends string>({ columns, rows = NO_ROWS, removable = false }: TableSortOptions<TRow, TKey>) {
  // 只给列名时（数据已由调用方排序），TanStack 只管排序状态
  const manual = Array.isArray(columns)
  const columnDefs = useMemo(() => {
    const helper = createColumnHelper<typeof features, TRow>()
    const entries: [string, SortAccessor<TRow>][] = Array.isArray(columns) ? columns.map((key) => [key, () => 0]) : Object.entries(columns)
    return helper.columns(
      entries.map(([id, accessor]) => helper.accessor(accessor, { id, sortFn: (a, b, columnId) => compare(a.getValue(columnId), b.getValue(columnId)) })),
    )
  }, [columns])

  const table = useTable({
    features,
    columns: columnDefs,
    data: rows as TRow[],
    manualSorting: manual,
    sortDescFirst: false,
    enableSortingRemoval: removable,
    enableMultiSort: false,
  })

  const active = table.state.sorting[0]
  const sortKey = (active?.id ?? null) as TKey | null
  const direction: SortDirection = active ? (active.desc ? 'desc' : 'asc') : 'none'

  return {
    rows: table.getRowModel().rows.map((row) => row.original),
    sortKey,
    direction,
    dirFor: (key: TKey): SortDirection => (sortKey === key ? direction : 'none'),
    toggle: (key: TKey) => table.getColumn(key)?.toggleSorting(),
    setSort: (key: TKey | null, next: 'asc' | 'desc' = 'asc') => table.setSorting(key ? [{ id: key, desc: next === 'desc' }] : []),
  }
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return collator.compare(String(a), String(b))
}
