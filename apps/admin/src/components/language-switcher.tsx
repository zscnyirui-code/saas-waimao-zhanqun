import { ENABLED_ADMIN_LOCALES } from '@platform/i18n'
import { getLocale, getTranslations } from 'next-intl/server'
import { setLocale } from '@/app/actions'

/** 语言切换上的简写：用各语言自己的写法，不随界面语言翻译 */
const LOCALE_SHORT: Record<(typeof ENABLED_ADMIN_LOCALES)[number], string> = { 'zh-CN': '中', en: 'EN' }

/** 中英切换：两个提交按钮，不需要脚本也能用（页头与登录页共用） */
export async function LanguageSwitcher() {
  const t = await getTranslations()
  const locale = await getLocale()
  return (
    <form
      action={setLocale}
      aria-label={t('common.language')}
      className="flex shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-surface-muted p-0.5"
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
          className="ui-interactive rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)]"
        >
          <span aria-hidden="true">{LOCALE_SHORT[l]}</span>
          <span className="sr-only">{t(`locale.${l}`)}</span>
        </button>
      ))}
    </form>
  )
}
