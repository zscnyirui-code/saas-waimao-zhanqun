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

export function savedInquiryForm(settings: unknown) {
  return extractPersistedInquiryFormFromSiteSettings(settings) ?? undefined
}
