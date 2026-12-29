// A7-03 自助诊断：一次按钮，四项当场核对（域名解析、表单投递、社媒连接、收款账户）。结果记在本工作区的审计日志里，刷新后仍在。
import { createHmac, randomUUID } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { listSiteCustomDomainsFromDb } from '@platform/db-repositories/site-domain-rollback'
import { paymentSandboxAllowed } from './payment-sandbox'
import type { AdminSession } from './session'

const AUDIT_ACTION = 'help.self_check_run'

export interface DnsLookup {
  resolveCname(host: string): Promise<string[]>
  resolve4(host: string): Promise<string[]>
  resolveTxt(host: string): Promise<string[][]>
}

export interface DnsRecordCheck {
  type: 'CNAME' | 'TXT' | 'A'
  name: string
  /** null: any address is fine (platform address) */
  expected: string | null
  found: string[]
  result: 'OK' | 'MISMATCH' | 'NOT_FOUND' | 'LOOKUP_FAILED'
}

export interface SelfCheckReport {
  checkedAt: string
  domains: { hostname: string; kind: 'platform' | 'custom'; status: string | null; records: DnsRecordCheck[] }[]
  form: {
    result: 'OK' | 'NO_LIVE_SITE' | 'NOT_CONFIGURED' | 'UNREACHABLE' | 'REJECTED' | 'NOT_STORED'
    hostname: string | null
    httpStatus: number | null
    /** false: the site service has no bot-check key, so buyers' own submissions may be refused */
    botCheck: boolean | null
    mailConfigured: boolean
  }
  social: { platform: string; status: string; paused: boolean }[]
  payment: {
    providers: { provider: string; mode: string; status: string; canCollect: boolean }[]
    bankAccounts: { active: number; pending: number }
    paymentLinks: number
    sandbox: boolean
  }
}

const clean = (name: string) => name.trim().toLowerCase().replace(/\.$/, '')

async function lookup(run: () => Promise<string[]>): Promise<string[] | null> {
  try {
    return await run()
  } catch (error) {
    const code = (error as { code?: string }).code
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null
  }
}

async function record(
  type: DnsRecordCheck['type'],
  name: string,
  expected: string | null,
  found: string[] | null,
  matches: (values: string[]) => boolean,
): Promise<DnsRecordCheck> {
  const values = (found ?? []).slice(0, 8)
  const result = found === null ? 'LOOKUP_FAILED' : found.length === 0 ? 'NOT_FOUND' : matches(found) ? 'OK' : 'MISMATCH'
  return { type, name, expected, found: values, result }
}

/** Only ever called with hostnames stored for the signed-in workspace */
async function checkDomains(dns: DnsLookup, stored: Awaited<ReturnType<typeof listSiteCustomDomainsFromDb>>): Promise<SelfCheckReport['domains']> {
  const platform = stored.platformSite
    ? [
        (async () => {
          const hostname = stored.platformSite?.hostname ?? ''
          const found = await lookup(() => dns.resolve4(hostname))
          return { hostname, kind: 'platform' as const, status: null, records: [await record('A', hostname, null, found, () => true)] }
        })(),
      ]
    : []
  const custom = stored.domains.slice(0, 10).map(async (domain) => {
    const { cnameTarget, txtRecordName, txtRecordValue } = domain.verification
    const cname = await lookup(async () => (await dns.resolveCname(domain.hostname)).map(clean))
    let routing: DnsRecordCheck
    if (cname && cname.length === 0) {
      // An apex domain cannot carry a CNAME: providers flatten it to the target's addresses
      const [own, target] = await Promise.all([lookup(() => dns.resolve4(domain.hostname)), lookup(() => dns.resolve4(cnameTarget))])
      routing = await record('CNAME', domain.hostname, cnameTarget, own, (ips) => ips.some((ip) => target?.includes(ip)))
    } else {
      routing = await record('CNAME', domain.hostname, cnameTarget, cname, (names) => names.includes(clean(cnameTarget)))
    }
    const txt = await lookup(async () => (await dns.resolveTxt(txtRecordName)).map((parts) => parts.join('')))
    return {
      hostname: domain.hostname,
      kind: 'custom' as const,
      status: domain.status,
      records: [routing, await record('TXT', txtRecordName, txtRecordValue, txt, (values) => values.includes(txtRecordValue))],
    }
  })
  return Promise.all([...platform, ...custom])
}

type SiteAnswer = { status: number; botCheck: boolean | null }

/** POST to the public site service on this server with the workspace's own hostname, as the edge proxy does for buyers */
function postToSite(origin: string, hostname: string, signature: string, body: string): Promise<SiteAnswer> {
  const url = new URL('/_api/form-selftest', origin)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: 'POST',
        headers: { host: hostname, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-selftest-signature': signature },
        timeout: 5000,
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          if (text.length < 4096) text += chunk
        })
        res.on('end', () => {
          let botCheck: boolean | null = null
          try {
            const value = (JSON.parse(text) as { botCheck?: unknown }).botCheck
            if (typeof value === 'boolean') botCheck = value
          } catch {}
          resolve({ status: res.statusCode ?? 0, botCheck })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(body)
  })
}

/** Whether the public site service can accept a buyer's form now; null when it could not be asked */
export async function probeBuyerForm(env: NodeJS.ProcessEnv = process.env): Promise<boolean | null> {
  const secret = env.SESSION_SECRET?.trim()
  if (!secret) return null
  // no site has this name, so a service that does not know the question stores nothing
  const hostname = 'form-probe.invalid'
  const idempotencyKey = `probe-${randomUUID()}`
  const expiresAt = Date.now() + 60_000
  const signature = createHmac('sha256', secret).update(`form-selftest:v1\n${hostname}\n${idempotencyKey}\n${expiresAt}`).digest('hex')
  const body = JSON.stringify({ probe: true, idempotencyKey, expiresAt })
  try {
    const answer = await postToSite(env.STOREFRONT_INTERNAL_ORIGIN || 'http://127.0.0.1:3400', hostname, signature, body)
    return answer.status === 200 ? answer.botCheck : null
  } catch {
    return null
  }
}

async function checkForm(
  db: Db,
  session: AdminSession,
  stored: Awaited<ReturnType<typeof listSiteCustomDomainsFromDb>>,
  env: NodeJS.ProcessEnv,
): Promise<SelfCheckReport['form']> {
  const base = { hostname: null, httpStatus: null, botCheck: null, mailConfigured: Boolean(env.RESEND_API_KEY?.trim()) }
  const live = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(
      `SELECT 1 FROM site s JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
               WHERE s.tenant_id = $1::uuid LIMIT 1`,
      [session.tenantId],
    ),
  )
  const hostname = live.rows.length > 0 ? (stored.platformSite?.hostname ?? null) : null
  if (!hostname) return { ...base, result: 'NO_LIVE_SITE' }
  const secret = env.SESSION_SECRET?.trim()
  if (!secret) return { ...base, hostname, result: 'NOT_CONFIGURED' }
  const idempotencyKey = `selftest-${randomUUID()}`
  const expiresAt = Date.now() + 60_000
  // Same text as apps/storefront-worker/src/form-selftest.ts
  const signature = createHmac('sha256', secret).update(`form-selftest:v1\n${hostname}\n${idempotencyKey}\n${expiresAt}`).digest('hex')
  let answer: SiteAnswer
  try {
    answer = await postToSite(env.STOREFRONT_INTERNAL_ORIGIN || 'http://127.0.0.1:3400', hostname, signature, JSON.stringify({ idempotencyKey, expiresAt }))
  } catch {
    return { ...base, hostname, result: 'UNREACHABLE' }
  }
  const seen = { ...base, hostname, httpStatus: answer.status, botCheck: answer.botCheck }
  if (answer.status !== 202) return { ...seen, result: 'REJECTED' }
  // Read it back as this workspace, then remove it so it never shows up in lists or counts
  const removed = await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
    tx.query(`DELETE FROM inquiry WHERE tenant_id = $1::uuid AND idempotency_key = $2 AND is_test RETURNING id`, [session.tenantId, idempotencyKey]),
  )
  return { ...seen, result: removed.rows.length === 1 ? 'OK' : 'NOT_STORED' }
}

async function requireOwnerOrAdmin(db: Db, session: AdminSession): Promise<void> {
  const member = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ role: string }>(`SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'`, [
      session.tenantId,
      session.userId,
    ]),
  )
  const role = member.rows[0]?.role
  if (role !== 'OWNER' && role !== 'ADMIN') throw new AppError('forbidden', 'Only an owner or administrator can run the self-check')
}

export async function runSelfCheck(db: Db, session: AdminSession, deps: { dns?: DnsLookup; env?: NodeJS.ProcessEnv } = {}): Promise<SelfCheckReport> {
  await requireOwnerOrAdmin(db, session)
  const env = deps.env ?? process.env
  const dns = deps.dns ?? new Resolver({ timeout: 2000, tries: 1 })
  const stored = await listSiteCustomDomainsFromDb(db, { tenantId: session.tenantId, userId: session.userId })
  const [domains, form, accounts] = await Promise.all([
    checkDomains(dns, stored),
    checkForm(db, session, stored, env),
    db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const social = await tx.query<{ platform: string; status: string; paused: boolean }>(
        `SELECT platform, status, paused_at IS NOT NULL AS paused FROM social_account
          WHERE tenant_id = $1::uuid AND status <> 'DISCONNECTED' ORDER BY platform, created_at`,
        [session.tenantId],
      )
      const providers = await tx.query<{ provider: string; mode: string; status: string; canCollect: boolean }>(
        `SELECT c.provider, c.mode, c.status,
                (c.status = 'ACTIVE' AND c.mode = 'LIVE' AND EXISTS (
                   SELECT 1 FROM psp_capability k WHERE k.tenant_id = c.tenant_id AND k.psp_connection_id = c.id
                      AND k.capability = 'PAYMENTS' AND k.status = 'ACTIVE')) AS "canCollect"
           FROM psp_connection c WHERE c.tenant_id = $1::uuid AND c.status <> 'DISCONNECTED' ORDER BY c.provider`,
        [session.tenantId],
      )
      const own = await tx.query<{ active: number; pending: number; links: number }>(
        `SELECT count(*) FILTER (WHERE status = 'ACTIVE')::int AS active, count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
                (SELECT count(*)::int FROM payment_link WHERE tenant_id = $1::uuid AND status = 'ACTIVE') AS links
           FROM payout_account WHERE tenant_id = $1::uuid`,
        [session.tenantId],
      )
      return {
        social: social.rows,
        payment: {
          providers: providers.rows,
          bankAccounts: { active: own.rows[0]?.active ?? 0, pending: own.rows[0]?.pending ?? 0 },
          paymentLinks: own.rows[0]?.links ?? 0,
          sandbox: await paymentSandboxAllowed(tx, session.tenantId),
        },
      }
    }),
  ])
  const report: SelfCheckReport = { checkedAt: new Date().toISOString(), domains, form, ...accounts }
  await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, $3, 'tenant', $1::uuid, $4::jsonb)`,
      [session.tenantId, session.userId, AUDIT_ACTION, JSON.stringify(report)],
    ),
  )
  return report
}

export async function readLastSelfCheck(db: Db, session: AdminSession): Promise<SelfCheckReport | null> {
  await requireOwnerOrAdmin(db, session)
  const found = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ metadata: SelfCheckReport }>(
      `SELECT metadata FROM audit_log WHERE tenant_id = $1::uuid AND action = $2 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [session.tenantId, AUDIT_ACTION],
    ),
  )
  return found.rows[0]?.metadata ?? null
}
