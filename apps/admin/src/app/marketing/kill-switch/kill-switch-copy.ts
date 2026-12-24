import type { EnabledAdminLocale } from '@platform/i18n'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

/** On the live page the text names only what reads the stored switch: social replies and scheduled social posts. */
export function killSwitchCopy(locale: EnabledAdminLocale, live: boolean) {
  const copy = locale === 'en' ? enMessages : zhMessages
  if (!live) return copy
  const { options } = copy.scopeSection
  const over = copy.live
  return {
    ...copy,
    pageSubtitle: over.pageSubtitle,
    scopeSection: {
      ...copy.scopeSection,
      options: {
        social_dispatch: { ...options.social_dispatch, ...over.scopeSection.options.social_dispatch },
        all_automation: { ...options.all_automation, ...over.scopeSection.options.all_automation },
      },
    },
    resumeFailure: { ...copy.resumeFailure, ...over.resumeFailure },
  }
}
