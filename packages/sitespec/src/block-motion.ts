// The motion a merchant chose for one block: any block can carry `_motion`. Without it the site's settings and the kind of
// block decide.

import { z } from 'zod'

/** The presets of the storefront's motion layer, and `none` for a block that stands still */
export const BLOCK_MOTIONS = [
  'none',
  'fade-up',
  'stagger',
  'count-up',
  'marquee',
  'parallax',
  'reveal-mask',
  'page-transition',
  'hover-lift',
] as const
export const blockMotionSchema = z.enum(BLOCK_MOTIONS)
export type BlockMotion = z.infer<typeof blockMotionSchema>
