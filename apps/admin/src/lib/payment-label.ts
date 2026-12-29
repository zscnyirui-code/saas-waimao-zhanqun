// The stored label of a whole-amount milestone is fixed text in the plan: people read this instead.
export const FULL_PAYMENT_LABEL = '100% Order Settlement'

const WORDS: Readonly<Record<string, string>> = { en: 'Full payment', 'zh-CN': '全款', zh: '全款', 'zh-TW': '全款', ar: 'كامل المبلغ' }

export const shownPaymentLabel = (label: string, locale: string): string => (label === FULL_PAYMENT_LABEL ? (WORDS[locale] ?? 'Full payment') : label)
