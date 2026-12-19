import { ENABLED_ADMIN_LOCALES } from '@platform/i18n'
import { getLocale, getTranslations } from 'next-intl/server'
import { setLocale } from '@/app/actions'

const LOCALE_SHORT: Record<(typeof ENABLED_ADMIN_LOCALES)[number], string> = { 'zh-CN': '中', en: 'EN' }

/** 中英切换：两个提交按钮，不需要脚本也能用（与商户后台同一做法，触控目标 >=44px）；放在深色顶栏里，用半透明白描边而不是白色药丸 */
export async function LanguageSwitcher() {
  const t = await getTranslations()
  const locale = await getLocale()
  return (
    <form
      action={setLocale}
      aria-label={t('common.language')}
      className="flex min-h-10 shrink-0 items-center rounded-[var(--radius-control)] border border-white/15 bg-white/5 p-0.5"
    >
      {ENABLED_ADMIN_LOCALES.map((l) => (
        <button
          key={l}
          type="submit"
          name="locale"
          value={l}
          lang={l}
          aria-pressed={l === locale}
          title={t(`locale.${l}`)}
          className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs font-medium text-sidebar-ink hover:bg-white/10 hover:text-white aria-pressed:bg-white/15 aria-pressed:text-white"
        >
          <span aria-hidden="true">{LOCALE_SHORT[l]}</span>
          <span className="sr-only">{t(`locale.${l}`)}</span>
        </button>
      ))}
    </form>
  )
}
