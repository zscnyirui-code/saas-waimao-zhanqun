// Tokens v2 单一来源（01 Slate Daylight），与 Figma 变量集合 VariableCollectionId:2:8 1:1 对应。
// 依据：docs/engineering/DESIGN-STANDARD-UNIFY-2026-12-11.md 与 DISPATCH-2026-12-15.md §4。
// Apple HIG 对比度升级（Wave 1 PR-03）：--color-ink-subtle 提升至 #526075（对 #ffffff 对比度 6.35:1，对 #f8fafc 对比度 5.96:1，满足 >= 4.5:1）。

export const FONT_TOKENS = {
  '--font-sans': '"Inter", ui-sans-serif, system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
} as const

export const COLOR_TOKENS = {
  // 表面与文字（shadcn/ui Slate · WCAG AA >= 4.5:1）
  '--color-canvas': '#f8fafc',
  '--color-surface': '#ffffff',
  '--color-surface-muted': '#f1f5f9',
  '--color-surface-hover': 'rgb(15 23 42 / 0.04)',
  '--color-line': 'rgb(15 23 42 / 0.09)',
  '--color-line-strong': 'rgb(15 23 42 / 0.16)',
  '--color-ink': '#0f172a',
  '--color-ink-muted': '#475569',
  '--color-ink-subtle': '#526075',
  '--color-sidebar': '#090d16',
  '--color-sidebar-ink': '#cbd5e1',

  // 品牌色 Indigo
  '--color-brand': '#4f46e5',
  '--color-brand-strong': '#4338ca',
  '--color-on-brand': '#ffffff',
  '--color-brand-soft': 'rgb(79 70 229 / 0.1)',
  '--color-focus-ring': 'rgb(79 70 229 / 0.35)',

  // 状态色
  '--color-ok': '#059669',
  '--color-ok-soft': 'rgb(5 150 105 / 0.11)',
  '--color-warn': '#b45309',
  '--color-warn-soft': 'rgb(217 119 6 / 0.12)',
  '--color-danger': '#dc2626',
  '--color-danger-soft': 'rgb(220 38 38 / 0.1)',
  '--color-info': '#2563eb',
  '--color-info-soft': 'rgb(37 99 235 / 0.1)',

  // 弹窗、抽屉下面的遮罩
  '--color-scrim': 'rgb(15 23 42 / 0.4)',
} as const

export const RADIUS_TOKENS = {
  '--radius-card': '0.75rem',
  '--radius-control': '0.5rem',
  '--radius-pill': '9999px',
} as const

export const SHADOW_TOKENS = {
  '--shadow-card': '0 1px 2px 0 rgb(15 23 42 / 0.04), 0 1px 3px 0 rgb(15 23 42 / 0.06)',
  '--shadow-floating': '0 4px 12px -2px rgb(15 23 42 / 0.08), 0 24px 48px -12px rgb(15 23 42 / 0.18)',
} as const

export const MOTION_TOKENS = {
  '--motion-overlay-enter': '320ms',
  '--motion-overlay-exit': '240ms',
  '--motion-ease-enter': 'cubic-bezier(0, 0, 0, 1)',
  '--motion-ease-exit': 'cubic-bezier(0.3, 0, 1, 1)',
} as const

export const THEME_TOKENS = {
  ...FONT_TOKENS,
  ...COLOR_TOKENS,
  ...RADIUS_TOKENS,
  ...SHADOW_TOKENS,
  ...MOTION_TOKENS,
} as const

export const RESPONSIVE_TARGET_SIZE_TOKENS = {
  default: '24px',
  coarsePointer: '44px',
} as const

/** 35 个 @theme 令牌 + 2 条响应式 --target-size 声明 = 37 条 Tokens v2 声明 */
export const TOKEN_DECLARATION_COUNT = Object.keys(THEME_TOKENS).length + 2

export type ColorTokenName = keyof typeof COLOR_TOKENS
export type ThemeTokenName = keyof typeof THEME_TOKENS

/** 供 Tailwind CSS preset / js 工具读取的语义映射 */
export const tailwindPreset = {
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
      },
      colors: {
        canvas: 'var(--color-canvas)',
        surface: 'var(--color-surface)',
        'surface-muted': 'var(--color-surface-muted)',
        'surface-hover': 'var(--color-surface-hover)',
        line: 'var(--color-line)',
        'line-strong': 'var(--color-line-strong)',
        ink: 'var(--color-ink)',
        'ink-muted': 'var(--color-ink-muted)',
        'ink-subtle': 'var(--color-ink-subtle)',
        sidebar: 'var(--color-sidebar)',
        'sidebar-ink': 'var(--color-sidebar-ink)',
        brand: 'var(--color-brand)',
        'brand-strong': 'var(--color-brand-strong)',
        'on-brand': 'var(--color-on-brand)',
        'brand-soft': 'var(--color-brand-soft)',
        'focus-ring': 'var(--color-focus-ring)',
        ok: 'var(--color-ok)',
        'ok-soft': 'var(--color-ok-soft)',
        warn: 'var(--color-warn)',
        'warn-soft': 'var(--color-warn-soft)',
        danger: 'var(--color-danger)',
        'danger-soft': 'var(--color-danger-soft)',
        info: 'var(--color-info)',
        'info-soft': 'var(--color-info-soft)',
        scrim: 'var(--color-scrim)',
      },
      borderRadius: {
        card: 'var(--radius-card)',
        control: 'var(--radius-control)',
        pill: 'var(--radius-pill)',
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        floating: 'var(--shadow-floating)',
      },
    },
  },
} as const
