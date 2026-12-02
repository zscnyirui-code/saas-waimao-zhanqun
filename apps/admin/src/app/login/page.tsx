import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { Icon } from '@/components/icons'
import { LanguageSwitcher } from '@/components/language-switcher'
import { isLoginAvailable } from '@/server/auth'
import { currentSession } from '@/server/session'
import { LoginForm } from './login-form'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth')
  return { title: t('title') }
}

/** 登录页，按 Figma L01：桌面左侧深色品牌区、右侧表单；手机只显示表单 */
export default async function LoginPage() {
  if (await currentSession()) redirect('/')
  const t = await getTranslations()
  const points = ['heroPoint1', 'heroPoint2', 'heroPoint3'] as const

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[minmax(0,43%)_1fr]">
      <aside className="hidden flex-col justify-between bg-sidebar p-16 text-sidebar-ink md:flex">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
          <span className="text-base font-semibold text-white">{t('common.appName')}</span>
        </div>
        <div>
          <p className="text-3xl font-semibold leading-snug text-white">{t('auth.heroTitle')}</p>
          <ul className="mt-8 space-y-4 text-sm">
            {points.map((p) => (
              <li key={p} className="flex items-start gap-2">
                <Icon name="check" size={16} className="mt-0.5 shrink-0" />
                {t(`auth.${p}`)}
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <main id="main" className="flex min-h-dvh flex-col bg-surface px-4 py-6 md:px-16">
        <div className="flex items-center justify-between gap-3 md:justify-end">
          <span className="flex items-center gap-2 md:hidden">
            <span aria-hidden="true" className="size-7 shrink-0 rounded-[var(--radius-control)] bg-brand" />
            <span className="text-sm font-semibold">{t('common.appName')}</span>
          </span>
          <LanguageSwitcher />
        </div>
        <div className="mx-auto flex w-full max-w-[36rem] flex-1 flex-col py-8 md:justify-center md:py-10">
          <h1 className="text-3xl font-semibold">{t('auth.title')}</h1>
          <p className="mt-3 text-sm text-ink-muted">{t('auth.subtitle')}</p>
          <LoginForm available={isLoginAvailable()} />
          <p className="mt-6 text-xs text-ink-muted">{t('auth.legalNotice')}</p>
        </div>
      </main>
    </div>
  )
}
