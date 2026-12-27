// What a preview or release needs from the saved inquiry form settings (C3-09).
import { extractPersistedInquiryFormFromSiteSettings } from '@platform/db-repositories/c3-inquiry-settings'
import { createDefaultInquiryDesignerFields } from '@/app/editor/form-designer/form-designer-model'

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

type DesignerField = { key?: unknown; visibility?: unknown; labels?: { 'zh-CN'?: string; 'zh-TW'?: string } }
const designerFields = (settings: unknown): DesignerField[] => {
  const designer = (settings as { inquiryFormDesigner?: unknown } | null)?.inquiryFormDesigner
  return Array.isArray(designer) ? designer.filter(Boolean) : []
}

export function savedInquiryForm(settings: unknown) {
  const form = extractPersistedInquiryFormFromSiteSettings(settings)
  if (!form) return undefined
  // Traditional Chinese pages never borrow the Simplified label: the designer's own zh-TW one, else the built-in one.
  const builtin = createDefaultInquiryDesignerFields()
  const saved = designerFields(settings)
  const zhTw = (key: string) => saved.find((f) => f.key === key)?.labels?.['zh-TW']?.trim() || builtin.find((f) => f.key === key)?.labels['zh-TW']
  return { ...form, fields: form.fields.map((f) => ({ ...f, labelZhTw: zhTw(f.key) })) }
}

/** Shown labels the merchant wrote in Simplified and has not yet written in Traditional. */
export function formLabelsWithoutTraditional(settings: unknown): string[] {
  const builtin = createDefaultInquiryDesignerFields()
  return designerFields(settings).flatMap((f) => {
    const defaults = builtin.find((b) => b.key === f.key)?.labels
    const [cn, tw] = [f.labels?.['zh-CN']?.trim(), f.labels?.['zh-TW']?.trim()]
    return f.visibility !== 'hidden' && cn && cn !== defaults?.['zh-CN'] && (!tw || tw === defaults?.['zh-TW']) ? [cn] : []
  })
}
