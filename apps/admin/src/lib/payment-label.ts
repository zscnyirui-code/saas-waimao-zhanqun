// The stored label of a whole-amount milestone is fixed text in the plan: everything a person reads goes through here.
export const FULL_PAYMENT_LABEL = '100% Order Settlement'

const WORDS: Readonly<Record<string, string>> = { en: 'Full payment', 'zh-CN': '全款', zh: '全款', 'zh-TW': '全款', ar: 'كامل المبلغ' }

/** The label itself, or a line that carries it, with the fixed text put into words */
export const shownPaymentLabel = (text: string, locale: string): string => text.replaceAll(FULL_PAYMENT_LABEL, WORDS[locale] ?? 'Full payment')
