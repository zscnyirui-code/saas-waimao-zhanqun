/** Text sized in rem would ignore the block's own size; it follows `--block-font-scale`, which is 1 where none is set. */
export function scaleFontSizes(css: string): string {
  return css.replace(/font-size:\s*(clamp\([^;]*\)|[\d.]+rem)(?=[;\s])/g, 'font-size: calc($1 * var(--block-font-scale, 1))')
}
