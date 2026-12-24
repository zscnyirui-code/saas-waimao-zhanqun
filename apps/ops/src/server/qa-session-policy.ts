// This is a distinct, owner-opted-in, test-data-only *restriction* on a normal
// staff session. It grants no privileges and is never active on other origins.
import { isValidStaffEmail, isValidStaffUuid, type OpsStaffSession } from './staff-session'

export const OPS_QA_ORIGIN = 'https://ops.residential-agent.com'
export const OPS_QA_SESSION_SECONDS = 15 * 60

export function resolveOpsQaConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  if (env.APP_PROFILE !== 'local' || env.NODE_ENV !== 'production' || env.OPS_QA_READONLY_SESSION_ENABLED !== '1') return null
  const email = env.OPS_QA_READONLY_EMAIL?.trim().toLowerCase() ?? ''
  const signingKey = env.OPS_SESSION_SECRET?.trim() ?? ''
  const gatePassword = env.ACCESS_GATE_PASSWORD?.trim() ?? ''
  const tenantIds = (env.OPS_QA_READONLY_TENANT_IDS ?? '')
    .split(',')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean)
  if (
    !isValidStaffEmail(email) ||
    signingKey.length < 16 ||
    !gatePassword ||
    tenantIds.length < 1 ||
    tenantIds.length > 2 ||
    new Set(tenantIds).size !== tenantIds.length ||
    tenantIds.some((id) => !isValidStaffUuid(id))
  )
    return null
  return { email, signingKey, gatePassword, tenantIds }
}

export function isOpsQaSessionAllowed(session: OpsStaffSession): boolean {
  if (!session.qaTenantIds) return true
  const cfg = resolveOpsQaConfig()
  return (
    cfg !== null &&
    session.email.toLowerCase() === cfg.email &&
    (session.staffRole === 'REVIEWER' || session.staffRole === 'SUPPORT') &&
    session.qaTenantIds.every((id) => cfg.tenantIds.includes(id))
  )
}

const QA_READ_PATHS = new Set([
  '/',
  '/staff-audit',
  '/tenant-directory',
  '/api/ops/session',
  '/api/ops/audit',
  '/api/ops/tenants',
  '/api/ops/queues',
  '/api/health',
])

export function isOpsQaRequestAllowed(pathname: string, method: string): boolean {
  if (pathname === '/login/qa-session' && method === 'DELETE') return true
  if (method !== 'GET' && method !== 'HEAD') return false
  return QA_READ_PATHS.has(pathname) || pathname.startsWith('/_next/') || pathname === '/favicon.ico' || pathname === '/icon.svg' || pathname === '/robots.txt'
}
