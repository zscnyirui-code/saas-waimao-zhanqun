'use client'

import { ENABLED_ADMIN_LOCALES } from '@platform/i18n'
import { useLocale, useTranslations } from 'next-intl'
import { useTransition } from 'react'
import { setLocale } from '@/app/actions'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

/** 语言切换上的简写：用各语言自己的写法，不随界面语言翻译 */
const LOCALE_SHORT: Record<(typeof ENABLED_ADMIN_LOCALES)[number], string> = { 'zh-CN': '中', en: 'EN' }

/** 中英切换：下拉菜单（Radix），当前语言项带选中态；切换仍走 setLocale server action（Cookie），不用客户端存储。页头与登录页共用。 */
export function LanguageSwitcher() {
  const t = useTranslations()
  const locale = useLocale() as (typeof ENABLED_ADMIN_LOCALES)[number]
  const [pending, startTransition] = useTransition()

  const choose = (next: string): void => {
    if (next === locale) return
    const fd = new FormData()
    fd.set('locale', next)
    startTransition(() => setLocale(fd))
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="ui-press-outline min-h-10 min-w-10" aria-label={t('common.language')} aria-busy={pending || undefined}>
          <span aria-hidden="true">{LOCALE_SHORT[locale] ?? locale}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={locale} onValueChange={choose}>
          {ENABLED_ADMIN_LOCALES.map((l) => (
            <DropdownMenuRadioItem key={l} value={l} lang={l}>
              {t(`locale.${l}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
