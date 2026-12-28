import { detectMessageLanguage } from '@platform/crm-inquiries/inquiry-insight'

/** The languages the reply path has wording for. */
export const REPLY_LANGUAGES = [
  { value: 'en', label: 'English (en)' },
  // the English interface shows no Han text, so the Chinese names follow the interface language
  { value: 'zh-CN', label: 'Chinese, Simplified (zh-CN)', zhLabel: '简体中文 (zh-CN)' },
  { value: 'zh-TW', label: 'Chinese, Traditional (zh-TW)', zhLabel: '繁體中文 (zh-TW)' },
  { value: 'es', label: 'Español (es)' },
  { value: 'de', label: 'Deutsch (de)' },
  { value: 'fr', label: 'Français (fr)' },
  { value: 'ar', label: 'العربية (ar)' },
] as const

/** What the buyer wrote in, else the language stored with the inquiry; English when neither has a wording. */
export function replyLanguageFor(message: string, stored: string | null | undefined): string {
  const detected = detectMessageLanguage(message)
  // Han script alone does not say which Chinese: the stored tag may
  if (detected === 'zh') return /^zh[-_](tw|hk)/i.test(stored ?? '') ? 'zh-TW' : 'zh-CN'
  const code = detected ?? stored ?? 'en'
  const short = code.toLowerCase().split('-')[0]
  if (short === 'zh') return /^zh[-_](tw|hk)/i.test(code) ? 'zh-TW' : 'zh-CN'
  return REPLY_LANGUAGES.find((option) => option.value === short)?.value ?? 'en'
}
