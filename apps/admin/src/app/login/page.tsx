import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { Icon } from '@/components/icons'
import { LanguageSwitcher } from '@/components/language-switcher'
import { isLoginAvailable } from '@/server/auth'
import { currentSession } from '@/server/session'
import { LoginForm } from './login-form'
import { parseLoginReason, resolveSmsChannelMode, sanitizeLoginNextPath } from './login-guard-model'
import { PasskeySignIn } from './passkey-sign-in'

export const dynamic = 'force-dynamic'

const FORWARDED_SIGNUP_QUERY_KEYS = ['referral', 'ref', 'invite', 'industry', 'plan', 'locale', 'utm_source', 'utm_medium', 'utm_campaign'] as const

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/

function readFirstSearchParam(raw: string | string[] | undefined): string | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? first : undefined
}

function parseLoginQueryLocale(raw: string | undefined): 'en' | 'zh-CN' | null {
  if (!raw) return null
  const cleaned = raw.trim().toLowerCase()
  if (!cleaned) return null
  if (cleaned === 'en' || cleaned.startsWith('en-')) return 'en'
  if (cleaned === 'zh-cn' || cleaned === 'zh' || cleaned === 'zh-hans' || cleaned.startsWith('zh-cn-')) return 'zh-CN'
  return null
}

function sanitizeSignupHandoffValue(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 128) return null
  if (RAW_UUID_RE.test(trimmed)) return null
  if (/[<>'"`]/.test(trimmed)) return null
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code < 32 || code === 127) return null
  }
  return trimmed
}

function buildLoginSignupHref(params: Record<string, string | string[] | undefined>): string {
  const search = new URLSearchParams()
  for (const key of FORWARDED_SIGNUP_QUERY_KEYS) {
    const rawVal = readFirstSearchParam(params[key])
    if (!rawVal) continue
    const cleanVal = sanitizeSignupHandoffValue(rawVal)
    if (cleanVal) {
      search.set(key, cleanVal)
    }
  }
  const qs = search.toString()
  return qs ? `/signup?${qs}` : '/signup'
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth')
  return { title: t('title') }
}

export interface LoginPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

/** 登录页，按 Figma L01 / UI-AU-01：桌面左侧深色品牌区、右侧表单；手机 390px 单栏只显示表单 */
export default async function LoginPage({ searchParams }: LoginPageProps = {}) {
  const params = searchParams ? await searchParams : {}
  const reason = parseLoginReason(params.reason)
  const nextPath = sanitizeLoginNextPath(params.next)

  if (await currentSession()) redirect(nextPath ?? '/')

  const t = await getTranslations()
  const points = ['heroPoint1', 'heroPoint2', 'heroPoint3'] as const
  const rawSmsMode = process.env.SMS_PROVIDER_MODE?.trim()
  const rawAppProfile = process.env.APP_PROFILE?.trim()
  const smsChannelMode = rawAppProfile && rawAppProfile !== 'local' && !rawSmsMode ? 'b008-disabled' : resolveSmsChannelMode(process.env.SMS_PROVIDER_MODE)
  const explicitLocale = parseLoginQueryLocale(readFirstSearchParam(params.locale) ?? readFirstSearchParam(params.lang))
  const isEn = explicitLocale ? explicitLocale === 'en' : !CJK_RE.test(t('auth.title'))
  const signupHref = buildLoginSignupHref(params)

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
          <LoginForm available={isLoginAvailable()} reason={reason} nextPath={nextPath} smsChannelMode={smsChannelMode} />
          {isLoginAvailable() ? <PasskeySignIn nextPath={nextPath} /> : null}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-sm">
            <span className="text-ink-muted">{isEn ? "Don't have a workspace yet?" : '还没有企业工作台？'}</span>
            <a
              href={signupHref}
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 font-medium text-brand hover:bg-brand-soft hover:text-brand-strong"
            >
              {isEn ? 'Sign up free and launch now →' : '免费注册并立即开通 →'}
            </a>
          </div>
          <p className="mt-4 text-xs text-ink-muted break-words">{t('auth.legalNotice')}</p>
        </div>
      </main>
    </div>
  )
}
