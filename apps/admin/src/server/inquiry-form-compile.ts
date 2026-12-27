// What a preview or release needs from the saved inquiry form settings (C3-09).
import { extractPersistedInquiryFormFromSiteSettings } from '@platform/db-repositories/c3-inquiry-settings'

/** Drops fields the merchant hid from the block's own extraFields, which the compiler would otherwise still render. */
export function withoutHiddenFields<T>(node: T, settings: unknown): T {
  const designer = (settings as { inquiryFormDesigner?: unknown } | null)?.inquiryFormDesigner
  const hidden = new Set(Array.isArray(designer) ? designer.filter((f) => f?.visibility === 'hidden').map((f) => f.key) : [])
  if (!hidden.size) return node
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const next = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v)]))
    const props = next.props as { extraFields?: unknown } | undefined
    if (next.type === 'InquiryForm' && Array.isArray(props?.extraFields))
      next.props = { ...props, extraFields: props.extraFields.filter((key) => !hidden.has(key)) }
    return next
  }
  return visit(node) as T
}

/** The thank-you text a form gets when the merchant wrote none */
export const DEFAULT_THANKS_ZH = '感谢询盘，我们会通过邮件回复您。'
const DEFAULT_THANKS_ZH_TW = '感謝詢盤，我們會以電子郵件回覆您。'

type DesignerField = { key?: unknown; labels?: Partial<Record<'zh-CN' | 'zh-TW', unknown>> } | null

export function savedInquiryForm(settings: unknown) {
  const form = extractPersistedInquiryFormFromSiteSettings(settings)
  if (!form) return undefined
  const designer = (settings as { inquiryFormDesigner?: unknown } | null)?.inquiryFormDesigner
  const saved = new Map(Array.isArray(designer) ? (designer as DesignerField[]).map((f) => [f?.key, f?.labels]) : [])
  return {
    ...form,
    fields: form.fields.map((field) => {
      const labels = saved.get(field.key)
      // labels changed elsewhere since the designer was saved: its Traditional text no longer belongs to them
      const tw = labels?.['zh-CN'] === field.labelZh ? labels['zh-TW'] : undefined
      return typeof tw === 'string' && tw.trim() ? { ...field, labelZhTw: tw } : field
    }),
    ...(form.postSubmitMessageZh === DEFAULT_THANKS_ZH ? { postSubmitMessageZhTw: DEFAULT_THANKS_ZH_TW } : {}),
  }
}
