// A block's own color, font, font size and space (`_style`), as CSS. No Node imports: the editor's canvas uses this too.
import { type BlockRegistry, type BlockSpace, type BlockStyle, blockStyleSchema, type SitePageInput, walkBlocks } from '@platform/sitespec'
import { FONT_STACK } from './storefront-css.ts'

const SPACE: Record<BlockSpace, string> = { none: '0', small: '1rem', medium: 'var(--section-pad)', large: 'calc(var(--section-pad) * 1.6)' }

/**
 * The declarations for the block's root element. `--color-text` stays the theme's, because secondary buttons and form
 * fields use it on a background of their own. `baseSize` is the theme's running text size in pixels.
 */
export function blockStyleVars(raw: unknown, baseSize: number): Record<string, string> {
  const parsed = blockStyleSchema.safeParse(raw)
  const style: BlockStyle = parsed.success ? parsed.data : {}
  const stack = style.font ? (FONT_STACK[style.font] ?? '') : ''
  return {
    ...(style.color ? { color: style.color, '--color-text-muted': style.color } : {}),
    ...(stack ? { 'font-family': stack, '--font-heading': stack, '--font-body': stack } : {}),
    ...(style.fontSize ? { 'font-size': `${style.fontSize}px`, '--block-font-scale': String(Math.round((style.fontSize / baseSize) * 1000) / 1000) } : {}),
    ...(style.space ? { 'padding-block': SPACE[style.space] } : {}),
  }
}

/** Puts the block's own style on the root tag of its HTML, where it wins over the block's stylesheet rules. */
export function applyBlockStyle(html: string, raw: unknown, baseSize: number): string {
  const css = Object.entries(blockStyleVars(raw, baseSize))
    .map(([name, value]) => `${name}:${value.replaceAll('"', "'")}`)
    .join(';')
  const end = html.indexOf('>')
  if (!css || !html.startsWith('<') || end < 0) return html
  const tag = html.slice(0, end)
  const own = / style="([^"]*)"/.exec(tag)
  // A root that only carries layout variables (Columns' --columns) keeps them after the block's own style.
  const varsOnly = own?.[1] ? own[1].split(';').every((d) => !d.trim() || d.trim().startsWith('--')) : false
  return (own ? tag.replace(own[0], () => ` style="${varsOnly ? `${css};${own[1]}` : `${own[1]};${css}`}"`) : `${tag} style="${css}"`) + html.slice(end)
}

/** What the site's blocks set for themselves, so that the build adds only what they need. */
export function blockStylesInUse(
  pages: readonly SitePageInput[],
  registry: BlockRegistry,
): { readonly fonts: readonly string[]; readonly sized: boolean; readonly devices: boolean } {
  const fonts = new Set<string>()
  let sized = false
  let devices = false
  for (const page of pages) {
    const locales = (page.document as { locales?: Record<string, Parameters<typeof walkBlocks>[0]> } | null)?.locales ?? {}
    for (const data of Object.values(locales)) {
      walkBlocks(
        data,
        (type) => registry.get(type)?.slots ?? [],
        ({ block }) => {
          if (block.props._style?.font) fonts.add(block.props._style.font)
          if (block.props._style?.fontSize) sized = true
          if (block.props._devices) devices = true
        },
      )
    }
  }
  return { fonts: [...fonts].sort(), sized, devices }
}
