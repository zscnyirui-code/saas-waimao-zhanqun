// The words for inquiry.channel, shared by the desktop and phone inquiry screens.
type Channel = 'WEB_FORM' | 'WEB_CHAT' | 'EMAIL' | 'WHATSAPP' | 'TELEGRAM' | 'ZALO' | 'TRADE_SHOW' | 'MANUAL'

export const INQUIRY_CHANNEL_LABELS: Record<'zh-CN' | 'en', Record<Channel, string>> = {
  'zh-CN': {
    WEB_FORM: '网站表单',
    WEB_CHAT: '网站聊天',
    EMAIL: '邮件',
    WHATSAPP: 'WhatsApp',
    TELEGRAM: 'Telegram',
    ZALO: 'Zalo',
    TRADE_SHOW: '展会',
    MANUAL: '手动录入',
  },
  en: {
    WEB_FORM: 'Web form',
    WEB_CHAT: 'Web chat',
    EMAIL: 'Email',
    WHATSAPP: 'WhatsApp',
    TELEGRAM: 'Telegram',
    ZALO: 'Zalo',
    TRADE_SHOW: 'Trade show',
    MANUAL: 'Manual entry',
  },
}

export function inquiryChannelLabel(channel: string, locale: string): string {
  const labels = INQUIRY_CHANNEL_LABELS[locale === 'en' ? 'en' : 'zh-CN']
  return Object.hasOwn(labels, channel) ? labels[channel as Channel] : '—'
}

/** The stored code where it has words, otherwise the value as it is (sample rows already carry words). */
export function inquiryChannelText(channel: string, locale: string): string {
  const label = inquiryChannelLabel(channel, locale)
  return label === '—' ? channel : label
}

// contact.source; a data source the merchant typed at import is shown as typed
const CONTACT_SOURCES: Record<string, readonly [string, string]> = {
  INQUIRY: ['询盘', 'Inquiry'],
  CHAT: ['网站聊天', 'Web chat'],
  IMPORT: ['导入', 'Import'],
  MANUAL: ['手动录入', 'Manual entry'],
}

export function contactSourceLabel(source: string, locale: string): string {
  const words = Object.hasOwn(CONTACT_SOURCES, source) ? CONTACT_SOURCES[source] : undefined
  return words ? words[locale === 'en' ? 1 : 0] : source
}
