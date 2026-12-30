// A block's own text style: any block can carry `_style`, and what it leaves out follows the site theme.

import { z } from 'zod'
import { FONT_FAMILIES, themeTokensSchema } from './theme.ts'

/** Pixels, for the block's running text; headings and small print keep their proportion to it */
export const BLOCK_FONT_SIZE = { min: 12, max: 72 } as const

export const blockStyleSchema = z.strictObject({
  /** Text color. Buttons, form fields and other parts with a background of their own keep the theme's */
  color: themeTokensSchema.shape.color.shape.text.optional(),
  font: z.enum(FONT_FAMILIES).optional(),
  fontSize: z.number().int().min(BLOCK_FONT_SIZE.min).max(BLOCK_FONT_SIZE.max).optional(),
})
export type BlockStyle = z.infer<typeof blockStyleSchema>
