// How much room a block takes inside a Grid: any block can carry `_place`. Outside a Grid it is kept and draws nothing.

import { z } from 'zod'

/** The most columns and rows one block can take: a Grid has at most four columns */
export const MAX_PLACE = { cols: 4, rows: 3 } as const

/** What is left out is one column, one row */
export const blockPlaceSchema = z.strictObject({
  cols: z.number().int().min(1).max(MAX_PLACE.cols).optional(),
  rows: z.number().int().min(1).max(MAX_PLACE.rows).optional(),
})
export type BlockPlace = z.infer<typeof blockPlaceSchema>

/** The columns and rows the block takes in a grid of `columns`; a value that is not a place is one cell */
export function placeInGrid(raw: unknown, columns: number): { cols: number; rows: number } {
  const parsed = blockPlaceSchema.safeParse(raw)
  const { cols = 1, rows = 1 } = parsed.success ? parsed.data : {}
  return { cols: Math.min(cols, columns), rows }
}
