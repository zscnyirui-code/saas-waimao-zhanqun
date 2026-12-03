// 编辑器里的两类只读自定义字段（C3-03）：事实绑定字段与只读 JSON 摘要。onChange 永不被调用。
import type { CustomField } from '@puckeditor/core'

export type EditorLocale = 'zh-CN' | 'en'
export type PlatformKind = 'fact' | 'readonly-json'
export type PlatformField = CustomField<unknown> & { platformKind: PlatformKind }

const TEXT = {
  'zh-CN': {
    editFact: '去事实账本修改',
    factMissing: '未找到事实',
    items: (n: number) => `${n} 项`,
    image: '图片',
    object: '结构化内容（暂不支持在此编辑）',
    empty: '空',
    fact: '事实',
  },
  en: {
    editFact: 'Edit in fact ledger',
    factMissing: 'Fact not found',
    items: (n: number) => `${n} items`,
    image: 'Image',
    object: 'Structured content (not editable here yet)',
    empty: 'Empty',
    fact: 'Fact',
  },
} as const

/** 一份只读值的摘要，如“3 项”“图片：<alt>” */
export function summarizeValue(value: unknown, locale: EditorLocale): string {
  const t = TEXT[locale]
  if (value === undefined || value === null) return t.empty
  if (Array.isArray(value)) return t.items(value.length)
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if (typeof v.assetId === 'string') return `${t.image}：${typeof v.alt === 'string' ? v.alt : ''}`
    if (Array.isArray(v.blocks)) return t.items(v.blocks.length)
    if (typeof v.kind === 'string') return String(v.kind)
    return t.object
  }
  return String(value)
}

const boxStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '6px 8px',
  border: '1px solid #c7ccd4',
  borderRadius: 6,
  background: '#f6f7f9',
  fontSize: 13,
} as const

export function makeFactField(locale: EditorLocale, factValues: Readonly<Record<string, string>> = {}): PlatformField {
  const t = TEXT[locale]
  return {
    type: 'custom',
    platformKind: 'fact',
    render: ({ value, name }) => {
      const factId = value !== null && typeof value === 'object' ? (value as { $fact?: unknown }).$fact : undefined
      const id = typeof factId === 'string' ? factId : ''
      const shown = id !== '' ? factValues[id] : undefined
      return (
        <div style={boxStyle} data-field={name} data-kind="fact">
          <span>{shown ?? (id !== '' ? `${id} · ${t.factMissing}` : t.factMissing)}</span>
          <a href={`/facts?focus=${encodeURIComponent(id)}`} style={{ color: '#0b57d0', textDecoration: 'underline' }}>
            {t.editFact}
          </a>
        </div>
      )
    },
  }
}

export function makeReadonlyJsonField(locale: EditorLocale): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    render: ({ value, name }) => (
      <div style={boxStyle} data-field={name} data-kind="readonly-json">
        {summarizeValue(value, locale)}
      </div>
    ),
  }
}
