import { loadOwnDealWorkspaceInDb, type OwnDealWorkspace } from '@platform/db-repositories/own-deal-create'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'

/** Deal names and pickable contacts. null without a database or deal access; the list itself reports its own errors. */
export async function loadDealWorkspace(session: { tenantId: string; userId: string }): Promise<OwnDealWorkspace | null> {
  if (!hasConfiguredDatabaseUrl()) return null
  try {
    return await loadOwnDealWorkspaceInDb(await getDb(), session.tenantId, session.userId)
  } catch (error) {
    console.error('customers: deal names unavailable', error)
    return null
  }
}
