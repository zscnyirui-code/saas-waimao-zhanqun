import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy, WwwShell } from '@/components/www-shell'
import type { QuickActionTokenKind } from '@/lib/quick-action-token'
import { resolveWwwAdminUrl } from '@/server/admin-url'
import { inspectActionLinkState } from './action-link-state'
import { ActionConfirmClient, type ActionKind } from './confirm-client'

const ADMIN_URL = resolveWwwAdminUrl()

function resolveUiActionKind(signedKind?: QuickActionTokenKind, queryAction?: string, isProduction = false): ActionKind | undefined {
  if (signedKind === 'POST_CONFIRM' || signedKind === 'APPROVE_SOCIAL_DRAFT') {
    return 'POST_CONFIRM'
  }
  if (signedKind === 'POST_CANCEL') {
    return 'POST_CANCEL'
  }
  if (!isProduction && (queryAction === 'POST_CANCEL' || queryAction === 'POST_CONFIRM')) {
    return queryAction
  }
  return undefined
}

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
 * - 严格遵守 A6-08 与 UI-WW-01：GET 访问只校验签名与时效、绝不消费 nonce；
 * - 生产环境（NODE_ENV=production）严格忽略 `?state=` 与 `?action=` 查询覆盖，未配置密钥时 fail-closed。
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

  const isProduction = process.env.NODE_ENV === 'production'
  const token = decodeURIComponent(resolvedParams.token ?? '')
  const inspection = inspectActionLinkState(token, isProduction ? undefined : resolvedSearch.state)
  const actionKind = resolveUiActionKind(inspection.actionKind, resolvedSearch.action, isProduction)

  return (
    <WwwShell locale={locale} activePath="/action" adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <div className="px-4 py-10 md:px-8 md:py-14">
        <ActionConfirmClient
          locale={locale}
          token={token}
          adminUrl={ADMIN_URL}
          initialState={inspection.state}
          actionKind={actionKind}
          targetSummary={inspection.targetSummary}
          expiresAtIso={inspection.expiresAtIso}
        />
      </div>
    </WwwShell>
  )
}
