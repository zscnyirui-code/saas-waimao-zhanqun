// The stored reason of an information request lists the ticked items by their codes: staff read the labels.
import { KYB_SUPPLEMENT_CHECKLIST_CODES } from './kyb-review-model'
import en from './messages.en.json'
import zh from './messages.zh-CN.json'

export function withItemLabels(text: string, locale: string): string {
  const labels: Readonly<Record<string, string>> = (locale === 'en' ? en : zh).decisions.supplementItems
  return KYB_SUPPLEMENT_CHECKLIST_CODES.reduce((out, code) => out.replaceAll(code, labels[code] ?? code), text)
}
