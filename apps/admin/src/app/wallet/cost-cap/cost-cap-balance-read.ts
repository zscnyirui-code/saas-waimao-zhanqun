import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { type CostCapPolicySnapshot, deserializeCostCapJobInput, readCostCapWorkspaceInTx } from '@/server/wallet-medium-pg'
import { microsPerMinorUnit, readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../../api/wallet/_shared'

/** Available balance in the wallet currency's minor unit; null while no wallet is open */
export async function readCostCapBalance(session: AdminSession) {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const { currency, availableMicros } = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    return currency && availableMicros !== null
      ? {
          currency,
          minor: availableMicros / microsPerMinorUnit(currency),
          ...(availableMicros % microsPerMinorUnit(currency) ? { micros: String(availableMicros) } : {}),
        }
      : null
  })
}

/** Full PostgreSQL cost-cap workspace (balance, saved single-task & daily thresholds, and hold queue); null while unavailable */
export async function readCostCapWorkspace(session: AdminSession): Promise<CostCapPolicySnapshot | 'not_opened' | null> {
  try {
    const db = await getDb()
    const snapshot = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => readCostCapWorkspaceInTx(tx, session))
    return snapshot.walletOpened ? snapshot : 'not_opened'
  } catch {
    return null
  }
}

export { deserializeCostCapJobInput }
