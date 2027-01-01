import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast } from '@platform/sitespec'
import type { SavedWizardState } from '@/server/onboarding-wizard'

const COPY = {
  en: {
    page: 'Page',
    primary: 'Buttons',
    accent: 'Accent',
    dark: 'Dark background: check that your logo can still be read.',
    own: 'Your own saved colours stay; the theme does not replace them.',
    ownGo: 'Your own saved colours would be hard to read with this design, so its colours replace them.',
  },
  'zh-CN': {
    page: '页面底色',
    primary: '按钮色',
    accent: '强调色',
    dark: '深色背景：请确认你的标志仍然看得清。',
    own: '你自己保存过的颜色会保留，不会被主题替换。',
    ownGo: '你保存的颜色在这套设计里看不清，会换用设计自带的颜色。',
  },
} as const

/** A choice's name is the built-in theme's own, the one /site/theme shows. */
export const themeChoiceName = (scheme: string, themeId: string, locale: 'en' | 'zh-CN') => {
  const name = getBuiltinThemeById(themeId)?.name[locale]
  return locale === 'en' ? `Theme ${scheme}: ${name}` : `主题 ${scheme}：${name}`
}

/** The rule the design's save goes by (site-template-switch) */
export function readableIn(themeId: string, ownColors: SavedWizardState['ownColors']): boolean {
  const theme = getBuiltinThemeById(themeId)
  return !theme || !ownColors || checkContrast(applyOverrides(theme.tokens, { color: ownColors })).length === 0
}

const isDark = (hex: string) => [1, 3, 5].reduce((sum, at) => sum + Number.parseInt(hex.slice(at, at + 2), 16), 0) < 384

/** The colours the site will really have with this theme: the theme's, under the merchant's own saved ones. */
export function ThemeLook({
  themeId,
  ownColors,
  locale,
  design = false,
}: {
  themeId: string
  ownColors: SavedWizardState['ownColors']
  locale: 'en' | 'zh-CN'
  /** a demo design replaces colours that cannot be read in it; a plain theme never does */
  design?: boolean
}) {
  const theme = getBuiltinThemeById(themeId)
  if (!theme) return null
  const replaced = design && !readableIn(themeId, ownColors)
  const colors = { ...theme.tokens.color, ...(replaced ? null : ownColors) }
  const t = COPY[locale]
  return (
    <span className="flex flex-col gap-1 text-xs text-ink-muted">
      <span className="flex flex-wrap gap-x-3 gap-y-1">
        {(
          [
            [t.page, colors.background],
            [t.primary, colors.primary],
            [t.accent, colors.accent],
          ] as const
        ).map(([label, color]) => (
          <span key={label} className="inline-flex items-center gap-1">
            <span aria-hidden="true" data-theme-color={color} className="size-4 rounded-full border border-line-strong" style={{ backgroundColor: color }} />
            {label}
          </span>
        ))}
      </span>
      {isDark(colors.background) ? <span>{t.dark}</span> : null}
      {ownColors && Object.keys(ownColors).length > 0 ? <span className="font-medium text-ink">{replaced ? t.ownGo : t.own}</span> : null}
    </span>
  )
}
