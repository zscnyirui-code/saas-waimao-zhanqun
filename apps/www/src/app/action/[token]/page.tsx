import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy, WwwShell } from '@/components/www-shell'
import { resolveActionLinkState } from './action-link-state'
import { ActionConfirmClient, type ActionKind } from './confirm-client'

const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).pages.actionConfirm
  return {
    title: copy.title,
    description: copy.subtitle,
    robots: { index: false, follow: false },
  }
}

/**
 * W08 邮件/推送 15 分钟一次性签名短链确认页（/action/[token]）：
 * 严格遵守 A6-08：GET 访问绝不执行任何业务变更，仅渲染确认页并等待用户显式 POST 确认。
 */
export default async function ActionConfirmRoute({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams?: Promise<{ state?: string; action?: string }>
}) {
  const [locale, t, resolvedParams, resolvedSearch] = await Promise.all([
    getLocale(),
    getTranslations(),
    params,
    searchParams ?? Promise.resolve({} as { state?: string; action?: string }),
  ])

  const token = decodeURIComponent(resolvedParams.token ?? '')
  const initialState = resolveActionLinkState(token, resolvedSearch.state)
  const actionKind: ActionKind | undefined =
    resolvedSearch.action === 'POST_CANCEL' || resolvedSearch.action === 'POST_CONFIRM' ? resolvedSearch.action : undefined

  return (
    <WwwShell locale={locale} activePath="/action" adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <div className="px-4 py-10 md:px-8 md:py-14">
        <ActionConfirmClient locale={locale} token={token} adminUrl={ADMIN_URL} initialState={initialState} actionKind={actionKind} />
      </div>
    </WwwShell>
  )
}
