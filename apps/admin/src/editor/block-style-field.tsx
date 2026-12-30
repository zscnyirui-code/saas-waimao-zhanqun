// A block's own text color, font, font size and space: the settings in the side panel, and how the canvas shows them. The
// space is set with the buttons on the section (section-toolbar.tsx); here it can be taken back.
import { blockStyleVars } from '@platform/renderer/block-style'
import { FONT_STACK } from '@platform/renderer/storefront-css'
import { type BlockStyle, blockStyleSchema } from '@platform/sitespec'
import type { CustomField } from '@puckeditor/core'
import type { CSSProperties, ReactNode } from 'react'
import type { EditorLocale } from './fields.tsx'

const COPY = {
  en: {
    label: 'Text style',
    color: 'Text color',
    font: 'Font',
    size: 'Font size',
    theme: 'Same as the site',
    reset: 'Reset color',
    system: 'System font',
    space: 'Reset the space above and below',
  },
  'zh-CN': {
    label: '文字样式',
    color: '文字颜色',
    font: '字体',
    size: '字号',
    theme: '跟随整站',
    reset: '恢复颜色',
    system: '系统字体',
    space: '恢复上下留白',
  },
} as const

const SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72]

const row: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--color-ink-muted)' }
const control: CSSProperties = {
  minHeight: 34,
  padding: '6px 8px',
  border: '1px solid var(--color-line)',
  borderRadius: 'var(--radius-control)',
  background: 'var(--color-surface)',
  color: 'var(--color-ink)',
  fontSize: 12,
}

/** The first name in a stack is the font's own */
const fontName = (font: string, system: string): string => (font === 'system' ? system : (/^"([^"]+)"/.exec(FONT_STACK[font] ?? '')?.[1] ?? font))

export function blockStyleField(locale: EditorLocale): CustomField<unknown> {
  const t = COPY[locale]
  return {
    type: 'custom',
    label: t.label,
    render: ({ value, onChange, name, readOnly }) => {
      const parsed = blockStyleSchema.safeParse(value)
      const style: BlockStyle = parsed.success ? parsed.data : {}
      const set = (change: Partial<BlockStyle>): void => {
        const next = Object.fromEntries(Object.entries({ ...style, ...change }).filter(([, v]) => v !== undefined))
        onChange(Object.keys(next).length > 0 ? next : undefined)
      }
      const sizes = style.fontSize && !SIZES.includes(style.fontSize) ? [...SIZES, style.fontSize].sort((a, b) => a - b) : SIZES
      return (
        // biome-ignore lint/a11y/useSemanticElements: Puck puts each field in a flex column, which a fieldset does not take part in
        <div role="group" aria-label={t.label} data-field={name} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong style={{ fontSize: 13, color: 'var(--color-ink)' }}>{t.label}</strong>
          <label style={row}>
            <span>{style.color ? t.color : `${t.color}: ${t.theme}`}</span>
            <input
              type="color"
              value={style.color?.toLowerCase() ?? '#808080'}
              disabled={readOnly}
              onChange={(e) => set({ color: e.target.value })}
              style={{ ...control, width: 56, height: 34, padding: 4, opacity: style.color ? 1 : 0.5 }}
            />
          </label>
          {style.color ? (
            <button type="button" disabled={readOnly} onClick={() => set({ color: undefined })} style={{ ...control, cursor: 'pointer' }}>
              {t.reset}
            </button>
          ) : null}
          <label style={row}>
            <span>{t.font}</span>
            <select
              value={style.font ?? ''}
              disabled={readOnly}
              onChange={(e) => set({ font: (e.target.value || undefined) as BlockStyle['font'] })}
              style={control}
            >
              <option value="">{t.theme}</option>
              {blockStyleSchema.shape.font.unwrap().options.map((font) => (
                <option key={font} value={font}>
                  {fontName(font, t.system)}
                </option>
              ))}
            </select>
          </label>
          <label style={row}>
            <span>{t.size}</span>
            <select
              value={style.fontSize ?? ''}
              disabled={readOnly}
              onChange={(e) => set({ fontSize: e.target.value ? Number(e.target.value) : undefined })}
              style={control}
            >
              <option value="">{t.theme}</option>
              {sizes.map((size) => (
                <option key={size} value={size}>
                  {size} px
                </option>
              ))}
            </select>
          </label>
          {style.space ? (
            <button type="button" disabled={readOnly} onClick={() => set({ space: undefined })} style={{ ...control, cursor: 'pointer' }}>
              {t.space}
            </button>
          ) : null}
        </div>
      )
    },
  }
}

// Most blocks are drawn by renderBlock, which puts the style on them. A section, columns and a grid are drawn around live
// drop zones, so they take it from the element around them.
const CANVAS_COLOR = '[data-block-color] > .ec-block > :not(.ec-badge-row) { color: inherit !important; }'
// These three have a space of their own already: set on the element around them, the two would add up.
const CANVAS_SPACE = '[data-block-space] > .ec-block > :is(.block-section, .block-columns, .block-grid) { padding-block: var(--block-space) !important; }'

/** The block in the canvas with its own style around it; a block without one is returned as it is. */
export function withBlockStyle(block: ReactNode, raw: unknown, baseSize: number): ReactNode {
  const { 'padding-block': space, ...vars } = blockStyleVars(raw, baseSize)
  if (space) vars['--block-space'] = space
  if (Object.keys(vars).length === 0) return block
  const style = Object.fromEntries(
    Object.entries(vars).map(([k, v]) => [k.startsWith('--') ? k : k.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase()), v]),
  )
  const font = blockStyleSchema.parse(raw).font
  return (
    <div data-block-style="" data-block-color={vars.color ? '' : undefined} data-block-space={space ? '' : undefined} style={style as CSSProperties}>
      {font && font !== 'system' ? <link rel="stylesheet" href={`/api/editor-fonts/${font}/site.css`} /> : null}
      {vars.color ? <style>{CANVAS_COLOR}</style> : null}
      {space ? <style>{CANVAS_SPACE}</style> : null}
      {block}
    </div>
  )
}
