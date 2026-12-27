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
