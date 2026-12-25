// What a preview or release needs from the saved inquiry form settings (C3-09).
import { extractPersistedInquiryFormFromSiteSettings } from '@platform/db-repositories/c3-inquiry-settings'
import { siteChrome } from '@platform/renderer/compiler'
import { coreRegistry } from '@platform/sitespec'
import { demoHomePage } from '@/app/editor/demo-page'

// Stored when the merchant configured no thank-you text, because the settings store rejects an empty one.
export const UNSET_THANKS_EN = 'Thank you. We will reply by email.'
export const UNSET_THANKS_ZH = '感谢询盘，我们会通过邮件回复您。'

/** Thank-you texts the platform itself puts on a form block; the merchant did not write them. */
function readyMadeThanks(): ReadonlySet<unknown> {
  return new Set([
    (coreRegistry.get('InquiryForm')?.defaults as { successMessage?: unknown } | undefined)?.successMessage,
    ...(['en', 'zh-CN'] as const).flatMap((l) => demoHomePage(l).content.map((b) => (b.props as { successMessage?: unknown }).successMessage)),
    ...(['en', 'zh-CN', 'zh-TW'] as const).map((l) => siteChrome(l).productSuccess),
    // buildDefaultCompliancePage
    'Thank you. Our team will respond shortly.',
    '感谢联系，我们将尽快回复。',
    'Inquiry submitted.',
    '询盘已提交。',
  ])
}

/**
 * Drops fields the merchant hid from the block's own extraFields, which the compiler would otherwise still render.
 * On a site whose designer stored no thank-you text of the merchant, the stored one also replaces the ready-made block texts.
 */
export function withoutHiddenFields<T>(node: T, settings: unknown): T {
  const designer = (settings as { inquiryFormDesigner?: unknown } | null)?.inquiryFormDesigner
  const hidden = new Set(Array.isArray(designer) ? designer.filter((f) => f?.visibility === 'hidden').map((f) => f.key) : [])
  const stored = extractPersistedInquiryFormFromSiteSettings(settings)
  const keptEn = stored?.postSubmitMessageEn === UNSET_THANKS_EN
  const keptZh = stored?.postSubmitMessageZh === UNSET_THANKS_ZH
  if (!hidden.size && !keptEn && !keptZh) return node
  const readyMade = readyMadeThanks()
  const visit = (value: unknown, locale?: string): unknown => {
    if (Array.isArray(value)) return value.map((v) => visit(v, locale))
    if (!value || typeof value !== 'object') return value
    const next = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, /^(en|ar|zh-CN|zh-TW)$/.test(k) ? k : locale)]))
    const props = next.props as { extraFields?: unknown; successMessage?: unknown } | undefined
    if (next.type !== 'InquiryForm' || !props) return next
    if (Array.isArray(props.extraFields)) next.props = { ...props, extraFields: props.extraFields.filter((key) => !hidden.has(key)) }
    if (readyMade.has(props.successMessage) && locale !== 'ar') {
      // The preview passes a single page without a locale key: the text tells its language
      const zh = locale ? locale.startsWith('zh') : /[\u3400-\u9fff]/.test(String(props.successMessage))
      if (zh ? keptZh : keptEn) next.props = { ...(next.props as object), successMessage: zh ? UNSET_THANKS_ZH : UNSET_THANKS_EN }
    }
    return next
  }
  return visit(node) as T
}

/** An unset thank-you text reads back as '', so the text on the form block applies. */
export function savedInquiryForm(settings: unknown) {
  const form = extractPersistedInquiryFormFromSiteSettings(settings)
  if (!form) return undefined
  return {
    ...form,
    postSubmitMessageEn: form.postSubmitMessageEn === UNSET_THANKS_EN ? '' : form.postSubmitMessageEn,
    postSubmitMessageZh: form.postSubmitMessageZh === UNSET_THANKS_ZH ? '' : form.postSubmitMessageZh,
  }
}
