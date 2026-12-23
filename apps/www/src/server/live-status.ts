import http from 'node:http'
import https from 'node:https'

export type LiveComponentKey = 'comp1' | 'comp2' | 'comp3' | 'comp4'
export type LiveComponentStatus = 'ok' | 'degraded' | 'unreachable' | 'unknown'

export interface LiveServiceProbe {
  key: LiveComponentKey
  service: 'www' | 'admin' | 'ops' | 'storefront'
  status: LiveComponentStatus
  httpStatus: number | null
  latencyMs: number | null
  checkedAt: string
  dbOk: boolean | null
}

export interface LiveStatusSnapshot {
  source: 'live-health-probe'
  checkedAt: string
  overall: 'operational' | 'degraded' | 'outage' | 'unknown'
  probes: Record<LiveComponentKey, LiveServiceProbe>
}

interface ProbeConfig {
  key: LiveComponentKey
  service: 'www' | 'admin' | 'ops' | 'storefront'
  url: string
  hostHeader?: string
}

const DEFAULT_TIMEOUT_MS = 2000

function probeHttpJson(
  urlStr: string,
  hostHeader?: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ httpStatus: number; latencyMs: number; dbOk: boolean | null }> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    let parsed: URL
    try {
      parsed = new URL(urlStr)
    } catch (err) {
      reject(err)
      return
    }
    const client = parsed.protocol === 'https:' ? https : http
    const req = client.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: hostHeader ? { Host: hostHeader } : undefined,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const latencyMs = Math.max(0, Date.now() - start)
          const httpStatus = res.statusCode ?? 0
          let dbOk: boolean | null = null
          try {
            const body = Buffer.concat(chunks).toString('utf8')
            const json = JSON.parse(body) as { ok?: unknown; db?: unknown }
            if (typeof json.db === 'string') {
              dbOk = json.db === 'ok'
            } else if (typeof json.ok === 'boolean') {
              dbOk = json.ok
            }
          } catch {
            dbOk = null
          }
          resolve({ httpStatus, latencyMs, dbOk })
        })
      },
    )
    req.on('timeout', () => {
      req.destroy(new Error('timeout'))
    })
    req.on('error', reject)
    req.end()
  })
}

async function runSingleProbe(config: ProbeConfig, checkedAt: string): Promise<LiveServiceProbe> {
  if (config.service === 'www' && !process.env.WWW_HEALTH_URL?.trim()) {
    // 严禁在未配置 WWW_HEALTH_URL 时伪造 HTTP 200 / ok，必须诚实返回 unknown 并触发告警
    return {
      key: config.key,
      service: 'www',
      status: 'unknown',
      httpStatus: null,
      latencyMs: null,
      checkedAt,
      dbOk: null,
    }
  }
  try {
    const res = await probeHttpJson(config.url, config.hostHeader)
    const isOk = res.httpStatus >= 200 && res.httpStatus < 300 && res.dbOk !== false
    return {
      key: config.key,
      service: config.service,
      status: isOk ? 'ok' : 'degraded',
      httpStatus: res.httpStatus,
      latencyMs: res.latencyMs,
      checkedAt,
      dbOk: res.dbOk,
    }
  } catch {
    return {
      key: config.key,
      service: config.service,
      status: 'unreachable',
      httpStatus: null,
      latencyMs: null,
      checkedAt,
      dbOk: null,
    }
  }
}

export async function probeLiveServices(): Promise<LiveStatusSnapshot> {
  const checkedAt = new Date().toISOString()
  const configs: ProbeConfig[] = [
    {
      key: 'comp1',
      service: 'www',
      url: process.env.WWW_HEALTH_URL?.trim() || 'http://127.0.0.1:3200/api/health',
    },
    {
      key: 'comp2',
      service: 'admin',
      url: process.env.ADMIN_HEALTH_URL?.trim() || 'http://127.0.0.1:3100/api/health',
    },
    {
      key: 'comp3',
      service: 'ops',
      url: process.env.OPS_HEALTH_URL?.trim() || 'http://127.0.0.1:3300/api/health',
    },
    {
      key: 'comp4',
      service: 'storefront',
      url: process.env.STOREFRONT_HEALTH_URL?.trim() || 'http://127.0.0.1:3400/_api/health',
      hostHeader: process.env.STOREFRONT_HEALTH_HOST?.trim() || 'storefront.residential-agent.com',
    },
  ]

  const [comp1, comp2, comp3, comp4] = await Promise.all([
    runSingleProbe(configs[0] as ProbeConfig, checkedAt),
    runSingleProbe(configs[1] as ProbeConfig, checkedAt),
    runSingleProbe(configs[2] as ProbeConfig, checkedAt),
    runSingleProbe(configs[3] as ProbeConfig, checkedAt),
  ])
  const probes: Record<LiveComponentKey, LiveServiceProbe> = { comp1, comp2, comp3, comp4 }
  const statuses = [comp1, comp2, comp3, comp4].map((r) => r.status)
  const hasFailure = statuses.some((s) => s === 'degraded' || s === 'unreachable')
  const hasUnknown = statuses.some((s) => s === 'unknown')
  const overall: LiveStatusSnapshot['overall'] = statuses.every((s) => s === 'ok')
    ? 'operational'
    : statuses.every((s) => s === 'unreachable')
      ? 'outage'
      : hasFailure
        ? 'degraded'
        : hasUnknown
          ? 'unknown'
          : 'degraded'

  return {
    source: 'live-health-probe',
    checkedAt,
    overall,
    probes,
  }
}
