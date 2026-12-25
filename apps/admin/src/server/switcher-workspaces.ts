import { buildSearchWorkspaceSummary } from '@/app/search/command-palette/command-palette-model'
import { toOrgShortCode } from '@/app/settings/switch-org/org-switch-model'
import type { RecentScope } from '@/lib/recent-visits'
import { hasConfiguredDatabaseUrl } from './api-http'
import { getDb } from './db'
import { loadMyWorkspaces } from './my-workspaces-pg'
import { currentSession } from './session'

export interface SwitcherWorkspace {
  readonly orgCode: string
  readonly name: string
  readonly frozen: boolean
  readonly isCurrent: boolean
}

/** A2-05: what the top-bar switcher offers; read on the server so the page makes no extra request. */
export async function loadSwitcherWorkspaces(): Promise<readonly SwitcherWorkspace[]> {
  try {
    if (!hasConfiguredDatabaseUrl()) return []
    const session = await currentSession()
    if (!session) return []
    const workspaces = await loadMyWorkspaces(await getDb(), session)
    return workspaces.map((w) => ({
      orgCode: toOrgShortCode(w.tenantId),
      name: w.name,
      frozen: w.siteStatus === 'frozen',
      isCurrent: w.tenantId === session.tenantId,
    }))
  } catch {
    // the switcher is an extra in the header: a failed read hides it and leaves the page usable
    return []
  }
}

/** #86: whose recent pages the command palette lists. Short references only, no identifiers. */
export async function loadRecentScope(): Promise<RecentScope | undefined> {
  try {
    if (!hasConfiguredDatabaseUrl()) return undefined
    const session = await currentSession()
    if (!session) return undefined
    return buildSearchWorkspaceSummary({ rawTenantId: session.tenantId, rawUserId: session.userId, locale: 'en' })
  } catch {
    return undefined
  }
}
