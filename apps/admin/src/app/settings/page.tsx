// /settings：有成员管理权限的进“成员与权限”，其余进“通知”
import { redirect } from 'next/navigation'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { settingsCapabilities } from '@/server/settings'

export const dynamic = 'force-dynamic'

export default async function SettingsIndex() {
  const session = await requireSession()
  const res = await load((db) => settingsCapabilities(db, session))
  redirect(res.ok && res.data.canManageMembers ? '/settings/members' : '/settings/notifications')
}
