import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { Icon } from '@/components/icons'
import { LanguageSwitcher } from '@/components/language-switcher'
import { isLoginAvailable, SESSION_COOKIE, suspendedSessionCategory } from '@/server/auth'
import { isLocalProfile } from '@/server/profile'
import { currentSession } from '@/server/session'
import { LoginForm } from './login-form'
import { buildSignupHref, parseLoginReason, resolveSmsChannelMode, sanitizeLoginNextPath } from './login-guard-model'
import { PasskeySignIn } from './passkey-sign-in'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth')
  return { title: t('title') }
}

export interface LoginPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

// a lookup that fails only costs the explanation; the form still works
async function heldSessionSuspension(): Promise<string | null> {
  try {
    return await suspendedSessionCategory((await cookies()).get(SESSION_COOKIE)?.value)
  } catch {
    return null
  }
}

/** 登录页，按 Figma L01 / UI-AU-01：桌面左侧深色品牌区、右侧表单；手机 390px 单栏只显示表单 */
export default async function LoginPage({ searchParams }: LoginPageProps = {}) {
  const params = searchParams ? await searchParams : {}
  const reason = parseLoginReason(params.reason)
  const nextPath = sanitizeLoginNextPath(params.next)

  if (await currentSession()) redirect(nextPath ?? '/')
  const suspendedCategory = await heldSessionSuspension()

  const t = await getTranslations()
  const signupHref = buildSignupHref(params)
  const points = ['heroPoint1', 'heroPoint2', 'heroPoint3'] as const
  // The interactive fallback sends no message, so only the local profile offers it
  const configuredSmsMode = resolveSmsChannelMode(process.env.SMS_PROVIDER_MODE)
  const smsChannelMode = configuredSmsMode === 'interactive-fallback' && !isLocalProfile() ? 'b008-disabled' : configuredSmsMode

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[minmax(0,43%)_1fr]">
      <aside className="hidden flex-col justify-between bg-sidebar p-16 text-sidebar-ink md:flex">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
          <span className="text-base font-semibold text-on-brand">{t('common.appName')}</span>
        </div>
        <div>
          <p className="text-3xl font-semibold leading-snug text-on-brand">{t('auth.heroTitle')}</p>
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

      <main id="main" className="flex min-h-dvh min-w-0 flex-col bg-surface px-4 py-6 md:px-16">
        <div className="flex items-center justify-between gap-3 md:justify-end">
          <span className="flex min-w-0 items-center gap-2 md:hidden">
            <span aria-hidden="true" className="size-7 shrink-0 rounded-[var(--radius-control)] bg-brand" />
            <span className="truncate text-sm font-semibold">{t('common.appName')}</span>
          </span>
          <LanguageSwitcher />
        </div>
        <div className="mx-auto flex w-full max-w-[36rem] min-w-0 flex-1 flex-col py-8 md:justify-center md:py-10">
          <h1 className="text-3xl font-semibold">{t('auth.title')}</h1>
          <LoginForm
            available={isLoginAvailable()}
            reason={reason}
            nextPath={nextPath}
            smsChannelMode={smsChannelMode}
            signupHref={signupHref}
            suspendedCategory={suspendedCategory}
          />
          {isLoginAvailable() ? <PasskeySignIn nextPath={nextPath} /> : null}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-sm">
            <span className="text-ink-muted">{t('auth.signupPrompt')}</span>
            <a
              href={signupHref}
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 font-medium text-brand hover:bg-brand-soft hover:text-brand-strong"
            >
              {t('auth.signupCta')}
            </a>
          </div>
          <p className="mt-4 text-xs text-ink-muted break-words">{t('auth.legalNotice')}</p>
        </div>
      </main>
    </div>
  )
}
