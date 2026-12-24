// Sandbox payments: a test payment credits the wallet without any money moving. Off unless the server sets both
// payment_sandbox_enabled and payment_sandbox_workspaces in secrets.json (infra/deploy/run-admin.mjs turns them into these variables).
import type { Tx } from '@platform/db'
import { requireActiveWalletMemberRole } from '@/app/api/wallet/_shared'
import { NO_STORE_HEADERS } from '@/server/api-http'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

export const SANDBOX_PROVIDER = 'sandbox'
export const SANDBOX_NOTE = 'SANDBOX test payment, no real money collected'
/** usage_charge.task_key of a test charge */
export const SANDBOX_TASK_KEY = 'sandbox.test_charge'

/** Only the listed test workspaces may use sandbox payments; without a list nobody may. */
export async function paymentSandboxAllowed(tx: Tx, tenantId: string): Promise<boolean> {
  if (process.env.PAYMENT_SANDBOX_ENABLED !== '1') return false
  const listed = (process.env.PAYMENT_SANDBOX_WORKSPACES ?? '').split(',').filter(Boolean)
  if (listed.length === 0) return false
  const res = await tx.query<{ slug: string }>('SELECT slug FROM tenant WHERE id = $1::uuid', [tenantId])
  return listed.includes(res.rows[0]?.slug ?? '')
}

/** Same answer whether the sandbox is off or this workspace is not on the list */
export const paymentUnavailable = () => Response.json({ code: 'service_unavailable', pspConnected: false }, { status: 503, headers: NO_STORE_HEADERS })

export async function loadWalletRole(session: AdminSession): Promise<string> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => requireActiveWalletMemberRole(tx, session))
}
