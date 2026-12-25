import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { microsPerMinorUnit, readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../../api/wallet/_shared'

/** Available balance in the wallet currency's minor unit; null while no wallet is open */
export async function readCostCapBalance(session: AdminSession) {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const { currency, availableMicros } = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    return currency && availableMicros !== null ? { currency, minor: availableMicros / microsPerMinorUnit(currency) } : null
  })
}
