// What a preview or release needs from the saved inquiry form settings (C3-09).
import { extractPersistedInquiryFormFromSiteSettings } from '@platform/db-repositories/c3-inquiry-settings'
import { createDefaultInquiryDesignerFields } from '@/app/editor/form-designer/form-designer-model'
import { ownTextTranslation } from './site-own-texts.ts'

/** The built-in field labels on Arabic pages. */
const BUILTIN_AR: Readonly<Record<string, string>> = {
  name: 'اسم جهة الاتصال',
  email: 'البريد الإلكتروني للعمل',
  company: 'اسم الشركة',
  country: 'البلد أو المنطقة',
  phone: 'الهاتف أو تطبيق المراسلة',
  quantity: 'الكمية المطلوبة',
  attachment: 'الملفات (رسومات وصور)',
  message: 'تفاصيل الاستفسار والمواصفات',
}

/** Drops fields the merchant hid from the block's own extraFields, which the compiler would otherwise still render. */
export function withoutHiddenFields<T>(node: T, settings: unknown): T {
  const designer = (settings as { inquiryFormDesigner?: unknown } | null)?.inquiryFormDesigner
  const hidden = new Set(Array.isArray(designer) ? designer.filter((f) => f?.visibility === 'hidden').map((f) => f.key) : [])
  if (!hidden.size) return node
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const next = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v)]))
    const props = next.props as { id?: unknown; extraFields?: unknown } | undefined
    if (next.type === 'InquiryForm' && Array.isArray(props?.extraFields))
      // the product page's generated form is not one the merchant composes, so it keeps the file field
      next.props = { ...props, extraFields: props.extraFields.filter((key) => !hidden.has(key) || (key === 'attachment' && props.id === 'product-inquiry')) }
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
  const ar = (text: string) => ownTextTranslation(settings, 'ar', text)
  return {
    ...form,
    fields: form.fields.map((f) => ({ ...f, labelZhTw: zhTw(f.key), labelAr: ar(f.labelEn) ?? BUILTIN_AR[f.key] })),
    postSubmitMessageAr: ar(form.postSubmitMessageEn),
  }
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

/** Wording of the shown fields, and the thank-you text, that the merchant wrote: each with the text it is filed under. */
export function ownFormTexts(settings: unknown, defaultLocale: string): { key: string; source: string }[] {
  const builtin = createDefaultInquiryDesignerFields()
  const own = designerFields(settings).flatMap((f) => {
    const labels = f.labels as Partial<Record<string, string>> | undefined
    const defaults = builtin.find((b) => b.key === f.key)?.labels as Partial<Record<string, string>> | undefined
    const changed = (l: string) => Boolean(labels?.[l]?.trim()) && labels?.[l]?.trim() !== defaults?.[l]
    const key = labels?.en?.trim()
    return f.visibility !== 'hidden' && key && (changed('en') || changed('zh-CN')) ? [{ key, source: labels?.[defaultLocale]?.trim() || key }] : []
  })
  const form = extractPersistedInquiryFormFromSiteSettings(settings)
  const thanks = form?.postSubmitMessageEn?.trim()
  if (thanks && thanks !== 'Thank you. We will reply by email.')
    own.push({ key: thanks, source: (defaultLocale.startsWith('zh') && form?.postSubmitMessageZh?.trim()) || thanks })
  return own
}
