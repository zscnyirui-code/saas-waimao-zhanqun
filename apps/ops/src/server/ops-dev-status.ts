// 运营台 /dev-status 的现状读取：服务走各自的健康检查，平台设置读数据库，本进程密钥只报有无，绝不带出值。

import http from 'node:http'
import https from 'node:https'
import type { getOpsDb } from './db'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type Env = Readonly<Record<string, string | undefined>>

export type ServiceState =
  | { readonly id: 'www' | 'admin' | 'ops' | 'storefront'; readonly state: 'ok' | 'error' | 'unreachable'; readonly httpStatus: number | null }
  | { readonly id: 'www' | 'admin' | 'ops' | 'storefront'; readonly state: 'not_configured'; readonly httpStatus: null }

export type SettingState =
  | { readonly id: 'commission'; readonly state: 'off' | 'on'; readonly bps: number }
  | { readonly id: 'referral'; readonly state: 'set'; readonly bps: number }
  | { readonly id: 'priceList'; readonly state: 'set'; readonly version: number }
  | { readonly id: 'models' | 'flags'; readonly state: 'count'; readonly enabled: number; readonly total: number }
  | { readonly id: 'automation'; readonly state: 'pausedAll' | 'pausedSome' | 'noPause'; readonly count: number }
  | { readonly id: SettingId; readonly state: 'not_configured' | 'unreadable' }
  | { readonly id: SecretId; readonly state: 'configured' | 'localDefault' | 'not_configured' }

type SettingId = 'commission' | 'referral' | 'priceList' | 'models' | 'flags' | 'automation'
type SecretId = 'accessGate' | 'sessionKey' | 'totpKey'

function probe(url: string, host?: string): Promise<{ status: number; dbDown: boolean }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const req = (target.protocol === 'https:' ? https : http).request(target, { timeout: 2000, headers: host ? { Host: host } : {} }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        body += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, dbDown: /"ok"\s*:\s*false|"db"\s*:\s*"(?!ok")/.test(body) }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end()
  })
}

/** 地址与官网状态页（apps/www live-status）一致；官网地址没配就说没配。 */
export async function probeServices(env: Env = process.env): Promise<ServiceState[]> {
  const targets = [
    { id: 'www', url: env.WWW_HEALTH_URL?.trim() },
    { id: 'admin', url: env.ADMIN_HEALTH_URL?.trim() || 'http://127.0.0.1:3100/api/health' },
    { id: 'ops', url: env.OPS_HEALTH_URL?.trim() || 'http://127.0.0.1:3300/api/health' },
    {
      id: 'storefront',
      url: env.STOREFRONT_HEALTH_URL?.trim() || 'http://127.0.0.1:3400/_api/health',
      host: env.STOREFRONT_HEALTH_HOST?.trim() || 'storefront.residential-agent.com',
    },
  ] as const
  return Promise.all(
    targets.map(async (t): Promise<ServiceState> => {
      if (!t.url) return { id: t.id, state: 'not_configured', httpStatus: null }
      try {
        const res = await probe(t.url, 'host' in t ? t.host : undefined)
        return { id: t.id, state: res.status >= 200 && res.status < 300 && !res.dbDown ? 'ok' : 'error', httpStatus: res.status }
      } catch {
        return { id: t.id, state: 'unreachable', httpStatus: null }
      }
    }),
  )
}

export async function readPlatformSettings(db: OpsDb, staffId: string): Promise<SettingState[]> {
  const one = async (id: SettingId, sql: string, map: (row: Record<string, unknown>) => SettingState): Promise<SettingState> => {
    try {
      const row = await db.asPlatform({ staffId, reason: '运营台查看平台设置现状' }, async (tx) => (await tx.query<Record<string, unknown>>(sql)).rows[0])
      return row ? map(row) : { id, state: 'not_configured' }
    } catch {
      return { id, state: 'unreadable' }
    }
  }
  const counted =
    (id: 'models' | 'flags') =>
    (row: Record<string, unknown>): SettingState =>
      Number(row.total) ? { id, state: 'count', enabled: Number(row.enabled), total: Number(row.total) } : { id, state: 'not_configured' }
  return Promise.all([
    one('commission', 'SELECT commission_enabled, default_rate_bps FROM platform_commission_config LIMIT 1', (r) => ({
      id: 'commission',
      state: r.commission_enabled ? 'on' : 'off',
      bps: Number(r.default_rate_bps),
    })),
    one('referral', 'SELECT share_bps FROM referral_share_config WHERE effective_from <= now() ORDER BY effective_from DESC LIMIT 1', (r) => ({
      id: 'referral',
      state: 'set',
      bps: Number(r.share_bps),
    })),
    one('priceList', "SELECT version FROM price_list WHERE status = 'PUBLISHED' AND effective_from <= now() ORDER BY effective_from DESC LIMIT 1", (r) => ({
      id: 'priceList',
      state: 'set',
      version: Number(r.version),
    })),
    one('models', 'SELECT count(*) FILTER (WHERE enabled) AS enabled, count(*) AS total FROM model_endpoint', counted('models')),
    one('flags', 'SELECT count(*) FILTER (WHERE enabled) AS enabled, count(*) AS total FROM feature_flag', counted('flags')),
    one(
      'automation',
      "SELECT count(*) FILTER (WHERE scope_type = 'ALL') AS all_count, count(*) AS total FROM platform_automation_switch WHERE resumed_at IS NULL",
      (r) => ({
        id: 'automation',
        state: Number(r.all_count) ? 'pausedAll' : Number(r.total) ? 'pausedSome' : 'noPause',
        count: Number(r.total),
      }),
    ),
  ])
}

export function readProcessSecrets(env: Env = process.env): SettingState[] {
  const local = env.APP_PROFILE?.trim().toLowerCase() === 'local'
  const keyState = (value: string | undefined) => (value?.trim() ? 'configured' : local ? 'localDefault' : 'not_configured')
  return [
    { id: 'accessGate', state: env.ACCESS_GATE_PASSWORD?.trim() ? 'configured' : 'not_configured' },
    { id: 'sessionKey', state: keyState(env.OPS_SESSION_SECRET) },
    { id: 'totpKey', state: keyState(env.OPS_TOTP_ENCRYPTION_KEY) },
  ]
}
