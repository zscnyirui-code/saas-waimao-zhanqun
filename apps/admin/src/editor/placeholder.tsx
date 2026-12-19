// 画布里的区块占位渲染：区块名 + 主要文字（真实样式由发布用的渲染器负责，预览按钮看实际效果）。
import type { ReactNode } from 'react'

type RenderProps = Record<string, unknown>
const SLOT_STYLE = { padding: 6, border: '1px dashed var(--color-ink-subtle)', borderRadius: 4, marginTop: 6, minHeight: 24 } as const

function mainText(props: RenderProps): string {
  for (const key of ['headline', 'title', 'heading', 'label', 'caption', 'text']) {
    const v = props[key]
    if (typeof v === 'string' && v !== '') return v
  }
  for (const v of Object.values(props)) if (typeof v === 'string' && v !== '' && v.length < 120) return v
  return ''
}

export function renderPlaceholder(label: string, slots: readonly string[], props: RenderProps): ReactNode {
  const hidden = props.hidden === true
  return (
    <section
      style={{
        padding: 12,
        margin: 4,
        border: '1px solid var(--color-line-strong)',
        borderRadius: 'var(--radius-control)',
        background: 'var(--color-surface)',
        opacity: hidden ? 0.45 : 1,
      }}
    >
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-ink-muted)', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 15 }}>{mainText(props)}</div>
      {slots.map((key) => {
        const Slot = props[key] as ((p: Record<string, unknown>) => ReactNode) | undefined
        return typeof Slot === 'function' ? (
          <div key={key} style={SLOT_STYLE}>
            <Slot />
          </div>
        ) : null
      })}
    </section>
  )
}

export function RootRender({ children }: { children?: ReactNode }): ReactNode {
  return <div style={{ padding: 8, fontFamily: 'var(--font-sans)' }}>{children}</div>
}
