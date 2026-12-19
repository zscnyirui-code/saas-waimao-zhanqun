import type { EnabledAdminLocale } from '@platform/i18n'
import { getLocale } from 'next-intl/server'
import { currentSession } from '@/server/session'
import { isSafeInviteToken } from './invite-accept-model'
import { InviteAcceptWorkbench } from './invite-accept-workbench'

export const dynamic = 'force-dynamic'

export default async function InviteAcceptPage({ params }: { params: Promise<{ token: string }> }) {
  const [session, rawLocale, resolvedParams] = await Promise.all([currentSession(), getLocale(), params])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const rawParam = typeof resolvedParams?.token === 'string' ? resolvedParams.token : ''
  // 若 URL 传入非法或含原始 UUID 的片段，服务端立即净化为空串交由客户端 invalid_token 态处理，确保全 DOM 零 UUID 泄漏。
  const sanitizedInviteParam = isSafeInviteToken(rawParam) ? rawParam.trim() : ''

  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <InviteAcceptWorkbench locale={locale} token={sanitizedInviteParam} hasSession={Boolean(session)} autoFetch />
    </main>
  )
}
