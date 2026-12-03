// FIX-M-I6-DNS 独立验收测试（J2-03，非实现方编写）：CRM 出站 Webhook 未注入解析器时默认做 DNS 解析复核（fail-closed）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“对用户填写的网址做服务端请求伪造防护（只允许公网地址，解析后复核）”；
// 所有者 2026-12-03 裁定：未注入 resolveWebhookHostIps 时默认做 DNS 解析复核，解析服务器 8.8.8.8；解析失败、结果为空、
// 任一 IP 非公网（@platform/core assertResolvedIpsPublic / isDisallowedIpAddress）都拒绝投递，永远不把空 pinnedIps 交给发送器。
//
// 实现契约（实现者照此写）：
//   1. '@platform/crm-inquiries'（src/index.ts）导出
//        createDefaultWebhookHostResolver(opts?: {
//          servers?: readonly string[]                      // 默认 ['8.8.8.8']
//          resolve4?: (host: string) => Promise<string[]>   // 注入时代替解析器实例的 resolve4
//          resolve6?: (host: string) => Promise<string[]>   // 注入时代替解析器实例的 resolve6
//          createResolver?: () => { setServers(servers: string[]): void; resolve4(host: string): Promise<string[]>; resolve6(host: string): Promise<string[]> }
//                                                            // 默认 () => new Resolver()，Resolver 取自 node:dns/promises（即 dns.promises.Resolver）
//        }): (hostname: string) => Promise<readonly string[]>
//      - 必须在独立的 Resolver 实例上 setServers(servers)（不改进程级全局 DNS 设置，不走 dns.lookup / 系统解析）。
//        setServers 可以在创建时或首次解析时调用，测试只在完成一次解析后检查。
//      - 同时查 A（resolve4）与 AAAA（resolve6），合并两族结果；单个族失败（ENODATA/ENOTFOUND 等）不致命；
//        两族都失败、或合并后为空，返回被拒的 Promise。
//      - 工厂本身不做公网判定；公网复核仍由投递路径的 assertResolvedIpsPublic 完成。
//   2. createNotificationsAndCrmProHub：deps.resolveWebhookHostIps 未注入时，主机名端点改用 createDefaultWebhookHostResolver()
//      （无参数，即 8.8.8.8）解析；注入时只用注入的解析器，不得触碰默认解析器 / node:dns。IP 字面量端点不做任何解析。
//   3. 失败形状沿用现有实现：该端点本次不投递、发送器不被调用、delivered 不计数，
//      并写审计 { tenantId, action: 'crm.webhook.delivery_blocked', metadata: { host, reason } }。
//      解析到非公网 IP 时 reason === 'forbidden'（assertResolvedIpsPublic 的 AppError code）；
//      解析失败或结果为空时 reason 为 'resolve_failed' 或 'forbidden'（取决于实现抛普通 Error 还是 AppError，两者都接受）。
//   4. 成功投递时发送器第 4 个参数 pinnedIps 非空且等于本次解析结果。
//
// 测试不联网：用 vi.mock 替换 node:dns 与 node:dns/promises 的 Resolver / resolve4 / resolve6 / lookup，
// 默认路径的解析结果全部来自下方 dnsState。合成夹具，零真实商户或买家信息（J2-08）。签名材料运行时拼接，避免密钥扫描误报。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as crmModule from '../src/index.ts'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const dnsState = vi.hoisted(() => ({
  setServersCalls: [] as string[][],
  resolve4Calls: [] as string[],
  resolve6Calls: [] as string[],
  lookupCalls: [] as string[],
  globalSetServersCalls: [] as string[][],
  a: new Map<string, string[] | string>(),
  aaaa: new Map<string, string[] | string>(),
}))

vi.mock('node:dns/promises', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>
  const mkErr = (code: string, host: string) => Object.assign(new Error(`${code} ${host}`), { code, hostname: host })
  const answer = (table: Map<string, string[] | string>, host: string): Promise<string[]> => {
    const v = table.get(host)
    if (v === undefined) return Promise.reject(mkErr('ENOTFOUND', host))
    if (typeof v === 'string') return Promise.reject(mkErr(v, host))
    return Promise.resolve([...v])
  }
  class FakeResolver {
    setServers(servers: string[]) {
      dnsState.setServersCalls.push([...servers])
    }
    getServers() {
      return dnsState.setServersCalls.at(-1) ?? []
    }
    cancel() {}
    resolve4(host: string) {
      dnsState.resolve4Calls.push(host)
      return answer(dnsState.a, host)
    }
    resolve6(host: string) {
      dnsState.resolve6Calls.push(host)
      return answer(dnsState.aaaa, host)
    }
  }
  const blocked = (host: string) => {
    dnsState.lookupCalls.push(String(host))
    return Promise.reject(mkErr('ECONNREFUSED', String(host)))
  }
  const mocked = {
    ...orig,
    Resolver: FakeResolver,
    lookup: blocked,
    resolve: blocked,
    resolve4: blocked,
    resolve6: blocked,
    resolveAny: blocked,
    setServers: (servers: string[]) => {
      dnsState.globalSetServersCalls.push([...servers])
    },
  }
  return { ...mocked, default: mocked }
})

vi.mock('node:dns', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>
  const promisesMod = (await import('node:dns/promises')) as Record<string, unknown>
  const mkErr = (code: string, host: string) => Object.assign(new Error(`${code} ${host}`), { code, hostname: host })
  const blockedCb = (host: unknown, ...rest: unknown[]) => {
    dnsState.lookupCalls.push(String(host))
    const cb = rest.find((x) => typeof x === 'function') as ((err: Error) => void) | undefined
    if (cb) queueMicrotask(() => cb(mkErr('ECONNREFUSED', String(host))))
  }
  class FakeCallbackResolver {
    setServers(servers: string[]) {
      dnsState.setServersCalls.push([...servers])
    }
    getServers() {
      return dnsState.setServersCalls.at(-1) ?? []
    }
    cancel() {}
    resolve4(host: string, ...rest: unknown[]) {
      dnsState.resolve4Calls.push(host)
      const cb = rest.find((x) => typeof x === 'function') as (err: Error | null, v?: string[]) => void
      const v = dnsState.a.get(host)
      queueMicrotask(() => (Array.isArray(v) ? cb(null, [...v]) : cb(mkErr(typeof v === 'string' ? v : 'ENOTFOUND', host))))
    }
    resolve6(host: string, ...rest: unknown[]) {
      dnsState.resolve6Calls.push(host)
      const cb = rest.find((x) => typeof x === 'function') as (err: Error | null, v?: string[]) => void
      const v = dnsState.aaaa.get(host)
      queueMicrotask(() => (Array.isArray(v) ? cb(null, [...v]) : cb(mkErr(typeof v === 'string' ? v : 'ENOTFOUND', host))))
    }
  }
  const mocked = {
    ...orig,
    promises: promisesMod,
    Resolver: FakeCallbackResolver,
    lookup: blockedCb,
    resolve: blockedCb,
    resolve4: blockedCb,
    resolve6: blockedCb,
    resolveAny: blockedCb,
    setServers: (servers: string[]) => {
      dnsState.globalSetServersCalls.push([...servers])
    },
  }
  return { ...mocked, default: mocked }
})

type DefaultResolverFactory = (opts?: {
  readonly servers?: readonly string[]
  readonly resolve4?: (host: string) => Promise<string[]>
  readonly resolve6?: (host: string) => Promise<string[]>
  readonly createResolver?: () => {
    setServers(servers: string[]): void
    resolve4(host: string): Promise<string[]>
    resolve6(host: string): Promise<string[]>
  }
}) => (hostname: string) => Promise<readonly string[]>

function getFactory(): DefaultResolverFactory {
  const f = (crmModule as Record<string, unknown>).createDefaultWebhookHostResolver
  expect(typeof f, '@platform/crm-inquiries 未导出 createDefaultWebhookHostResolver').toBe('function')
  return f as DefaultResolverFactory
}

const SIGNING = ['fix', 'm', 'i6', 'dns', 'webhook', 'signing', '0123456789'].join('-')
const PUBLIC_IP = '93.184.216.34'
const PUBLIC_IP6 = '2606:2800:220:1:248:1893:25c8:1946'
const BLOCKED_ACTION = 'crm.webhook.delivery_blocked'
const RESOLVE_FAILURE_REASONS = ['resolve_failed', 'forbidden']

const dnsErr = (code: string) => Object.assign(new Error(`${code} synthetic`), { code })

function walletForTenant(): WalletGate {
  return {
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold-dns', amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle() {},
    async release() {},
    async charge() {},
    async available() {
      return { availableMicros: 10_000_000, currency: 'USD' }
    },
  }
}

function factsForTenant(): FactReader {
  return {
    async getMany() {
      return new Map()
    },
    async confirmedFor() {
      return []
    },
  }
}

function ctxFor(tenantId: string): TenantContext {
  return {
    tenantId,
    userId: `user-owner-${tenantId}`,
    membershipId: `mem-owner-${tenantId}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-dns-${tenantId}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

interface SentCall {
  readonly url: string
  readonly bodyJson: string
  readonly target: { readonly href?: string; readonly pinnedIps?: readonly string[] } | undefined
}

function harness(opts?: { readonly resolveWebhookHostIps?: (host: string) => Promise<readonly string[]> }) {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: SIGNING })
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      entries.push(entry)
    },
  }
  const now = () => new Date('2026-12-03T10:00:00.000Z')
  const crm = createCrmInquiriesService({ mail: suite.mail, audit, walletForTenant, factsForTenant, now })
  const sent: SentCall[] = []
  const sender = async (...args: unknown[]) => {
    const [url, bodyJson, , target] = args as [string, string, string, SentCall['target']]
    sent.push({ url, bodyJson, target })
    return { status: 200 }
  }
  const hub = createNotificationsAndCrmProHub({
    crm,
    mail: suite.mail,
    audit,
    walletForTenant,
    factsForTenant,
    signingSecret: SIGNING,
    channelSender: async () => ({ ok: true }),
    outboundWebhookSender: sender as (url: string, bodyJson: string, signatureHeader: string) => Promise<{ status: number }>,
    ...(opts?.resolveWebhookHostIps ? { resolveWebhookHostIps: opts.resolveWebhookHostIps } : {}),
    now,
  })
  return { hub, sent, entries }
}

const material = (tag: string) => ['whsec', 'dns', tag, '424242'].join('-')

beforeEach(() => {
  dnsState.setServersCalls.length = 0
  dnsState.resolve4Calls.length = 0
  dnsState.resolve6Calls.length = 0
  dnsState.lookupCalls.length = 0
  dnsState.globalSetServersCalls.length = 0
  dnsState.a.clear()
  dnsState.aaaa.clear()
})

describe('FIX-M-I6-DNS · createDefaultWebhookHostResolver 工厂（注入钩子，无网络）', () => {
  function fakeResolver(a: () => Promise<string[]>, aaaa: () => Promise<string[]>) {
    const calls = { setServers: [] as string[][], r4: [] as string[], r6: [] as string[] }
    const instance = {
      setServers(servers: string[]) {
        calls.setServers.push([...servers])
      },
      resolve4(host: string) {
        calls.r4.push(host)
        return a()
      },
      resolve6(host: string) {
        calls.r6.push(host)
        return aaaa()
      },
    }
    return { instance, calls }
  }

  it('默认解析服务器为 8.8.8.8：在 createResolver 返回的实例上 setServers([8.8.8.8])，并用该实例查 A 与 AAAA', async () => {
    const { instance, calls } = fakeResolver(
      async () => [PUBLIC_IP],
      async () => [PUBLIC_IP6],
    )
    const resolve = getFactory()({ createResolver: () => instance })
    const ips = await resolve('hook.partner.example')
    expect(calls.setServers).toEqual([['8.8.8.8']])
    expect(calls.r4).toEqual(['hook.partner.example'])
    expect(calls.r6).toEqual(['hook.partner.example'])
    expect([...ips].sort()).toEqual([PUBLIC_IP, PUBLIC_IP6].sort())
  })

  it('无参数调用：经 node:dns/promises 的 Resolver 实例 setServers([8.8.8.8])，不改全局 DNS、不走 lookup', async () => {
    dnsState.a.set('hook.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('hook.partner.example', 'ENODATA')
    const ips = await getFactory()()('hook.partner.example')
    expect([...ips]).toEqual([PUBLIC_IP])
    expect(dnsState.setServersCalls).toContainEqual(['8.8.8.8'])
    expect(dnsState.setServersCalls.every((s) => s.length === 1 && s[0] === '8.8.8.8')).toBe(true)
    expect(dnsState.globalSetServersCalls).toEqual([])
    expect(dnsState.lookupCalls).toEqual([])
  })

  it('servers 可覆盖：setServers 收到传入的服务器列表', async () => {
    const { instance, calls } = fakeResolver(
      async () => [PUBLIC_IP],
      async () => [],
    )
    await getFactory()({ servers: ['1.1.1.1'], createResolver: () => instance })('hook.partner.example')
    expect(calls.setServers).toEqual([['1.1.1.1']])
  })

  it('注入 resolve4/resolve6：合并 A 与 AAAA 结果，两者都以主机名调用', async () => {
    const r4: string[] = []
    const r6: string[] = []
    const resolve = getFactory()({
      resolve4: async (h) => {
        r4.push(h)
        return [PUBLIC_IP, '93.184.216.35']
      },
      resolve6: async (h) => {
        r6.push(h)
        return [PUBLIC_IP6]
      },
    })
    const ips = await resolve('hook.partner.example')
    expect(r4).toEqual(['hook.partner.example'])
    expect(r6).toEqual(['hook.partner.example'])
    expect([...ips].sort()).toEqual([PUBLIC_IP, '93.184.216.35', PUBLIC_IP6].sort())
    expect(dnsState.resolve4Calls).toEqual([])
    expect(dnsState.lookupCalls).toEqual([])
  })

  it('只有 A 记录（AAAA 报 ENODATA）：返回 A 结果，不抛错', async () => {
    const resolve = getFactory()({
      resolve4: async () => [PUBLIC_IP],
      resolve6: async () => {
        throw dnsErr('ENODATA')
      },
    })
    expect([...(await resolve('hook.partner.example'))]).toEqual([PUBLIC_IP])
  })

  it('只有 AAAA 记录（A 报 ENOTFOUND）：返回 AAAA 结果，不抛错', async () => {
    const resolve = getFactory()({
      resolve4: async () => {
        throw dnsErr('ENOTFOUND')
      },
      resolve6: async () => [PUBLIC_IP6],
    })
    expect([...(await resolve('hook.partner.example'))]).toEqual([PUBLIC_IP6])
  })

  const fatal: Array<[string, () => Promise<string[]>, () => Promise<string[]>]> = [
    [
      '两族都 ENOTFOUND',
      async () => {
        throw dnsErr('ENOTFOUND')
      },
      async () => {
        throw dnsErr('ENOTFOUND')
      },
    ],
    [
      'A 超时、AAAA ENODATA',
      async () => {
        throw dnsErr('ETIMEOUT')
      },
      async () => {
        throw dnsErr('ENODATA')
      },
    ],
    ['两族都返回空数组', async () => [], async () => []],
    [
      'A 为空、AAAA 失败',
      async () => [],
      async () => {
        throw dnsErr('ENODATA')
      },
    ],
  ]
  for (const [label, a, aaaa] of fatal) {
    it(`${label}：返回被拒的 Promise（不得返回空数组）`, async () => {
      const resolve = getFactory()({ resolve4: a, resolve6: aaaa })
      await expect(resolve('hook.partner.example')).rejects.toBeDefined()
    })
  }
})

describe('FIX-M-I6-DNS · 未注入 resolveWebhookHostIps 时投递路径默认做 DNS 复核（8.8.8.8，fail-closed）', () => {
  it('解析成功：发送器拿到非空 pinnedIps，等于解析结果；解析服务器为 8.8.8.8，不走系统 lookup', async () => {
    dnsState.a.set('hook.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('hook.partner.example', 'ENODATA')
    const { hub, sent, entries } = harness()
    const endpointUrl = 'https://hook.partner.example/crm'
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl, secret: material('ok') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-ok' })
    expect(res.delivered).toBe(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(endpointUrl)
    expect(sent[0]?.target?.href).toBe(new URL(endpointUrl).href)
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(dnsState.resolve4Calls).toContain('hook.partner.example')
    expect(dnsState.setServersCalls).toContainEqual(['8.8.8.8'])
    expect(dnsState.globalSetServersCalls).toEqual([])
    expect(dnsState.lookupCalls).toEqual([])
    expect(entries.filter((e) => e.action === BLOCKED_ACTION)).toHaveLength(0)
  })

  it('A 与 AAAA 都有公网记录：pinnedIps 为两族合并结果', async () => {
    dnsState.a.set('dual.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('dual.partner.example', [PUBLIC_IP6])
    const { hub, sent } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://dual.partner.example/hook', secret: material('dual') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-dual' })
    expect(res.delivered).toBe(1)
    expect([...(sent[0]?.target?.pinnedIps ?? [])].sort()).toEqual([PUBLIC_IP, PUBLIC_IP6].sort())
  })

  const resolveFailures: Array<[string, () => void]> = [
    [
      '两族都解析失败（ENOTFOUND）',
      () => {
        dnsState.a.set('hook.partner.example', 'ENOTFOUND')
        dnsState.aaaa.set('hook.partner.example', 'ENOTFOUND')
      },
    ],
    [
      '解析超时（ETIMEOUT / ENODATA）',
      () => {
        dnsState.a.set('hook.partner.example', 'ETIMEOUT')
        dnsState.aaaa.set('hook.partner.example', 'ENODATA')
      },
    ],
    [
      '两族结果都为空',
      () => {
        dnsState.a.set('hook.partner.example', [])
        dnsState.aaaa.set('hook.partner.example', [])
      },
    ],
  ]
  for (const [label, arrange] of resolveFailures) {
    it(`${label}：拒绝投递，发送器不被调用，审计 delivery_blocked`, async () => {
      arrange()
      const { hub, sent, entries } = harness()
      await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://hook.partner.example/crm', secret: material('fail') })
      const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-fail' })
      expect(res.delivered, label).toBe(0)
      expect(sent, label).toHaveLength(0)
      const blocked = entries.filter((e) => e.action === BLOCKED_ACTION)
      expect(blocked, label).toHaveLength(1)
      expect(blocked[0]?.tenantId).toBe('tenant-dns-a')
      const meta = (blocked[0]?.metadata ?? {}) as Record<string, unknown>
      expect(meta.host).toBe('hook.partner.example')
      expect(RESOLVE_FAILURE_REASONS).toContain(meta.reason)
      expect(dnsState.lookupCalls).toEqual([])
    })
  }

  const privateAnswers: Array<[string, string[] | string, string[] | string]> = [
    ['A 记录 10.0.0.8', ['10.0.0.8'], 'ENODATA'],
    ['A 记录 127.0.0.1', ['127.0.0.1'], 'ENODATA'],
    ['AAAA 记录 ::1', 'ENODATA', ['::1']],
    ['A 记录云元数据 169.254.169.254', ['169.254.169.254'], 'ENODATA'],
    ['AAAA 记录 IPv4 映射回环 ::ffff:127.0.0.1', 'ENODATA', ['::ffff:127.0.0.1']],
    ['A 公网 + AAAA 回环混合', [PUBLIC_IP], ['::1']],
    ['A 公网与私网混合', [PUBLIC_IP, '192.168.1.20'], 'ENODATA'],
  ]
  for (const [label, a, aaaa] of privateAnswers) {
    it(`解析到非公网（${label}）：拒绝投递，发送器不被调用，审计 reason=forbidden`, async () => {
      dnsState.a.set('hook.partner.example', a)
      dnsState.aaaa.set('hook.partner.example', aaaa)
      const { hub, sent, entries } = harness()
      await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://hook.partner.example/crm', secret: material('priv') })
      const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-priv' })
      expect(res.delivered, label).toBe(0)
      expect(sent, label).toHaveLength(0)
      const blocked = entries.filter((e) => e.action === BLOCKED_ACTION)
      expect(blocked, label).toHaveLength(1)
      const meta = (blocked[0]?.metadata ?? {}) as Record<string, unknown>
      expect(meta.host).toBe('hook.partner.example')
      expect(meta.reason).toBe('forbidden')
    })
  }

  it('IP 字面量端点：不触发任何 DNS 解析，pinnedIps 就是该 IP', async () => {
    const { hub, sent } = harness()
    const endpointUrl = `https://${PUBLIC_IP}/crm-hook`
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl, secret: material('lit') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-lit' })
    expect(res.delivered).toBe(1)
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(dnsState.resolve4Calls).toEqual([])
    expect(dnsState.resolve6Calls).toEqual([])
    expect(dnsState.lookupCalls).toEqual([])
  })

  it('注入了 resolveWebhookHostIps：只用注入的解析器，不触碰默认 DNS 解析', async () => {
    dnsState.a.set('hook.partner.example', ['10.9.9.9'])
    const injectedCalls: string[] = []
    const { hub, sent } = harness({
      resolveWebhookHostIps: async (host) => {
        injectedCalls.push(host)
        return [PUBLIC_IP]
      },
    })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://hook.partner.example/crm', secret: material('inj') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-inj' })
    expect(res.delivered).toBe(1)
    expect(injectedCalls).toEqual(['hook.partner.example'])
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(dnsState.resolve4Calls).toEqual([])
    expect(dnsState.resolve6Calls).toEqual([])
    expect(dnsState.lookupCalls).toEqual([])
  })

  it('永不交出空 pinnedIps：多个主机名端点混合成功与失败，发送器收到的每次调用 pinnedIps 都非空', async () => {
    dnsState.a.set('ok.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('ok.partner.example', 'ENODATA')
    dnsState.a.set('empty.partner.example', [])
    dnsState.aaaa.set('empty.partner.example', [])
    // nx.partner.example 不在表里：两族 ENOTFOUND
    const { hub, sent } = harness()
    const owner = ctxFor('tenant-dns-a')
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://ok.partner.example/hook', secret: material('m1') })
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://empty.partner.example/hook', secret: material('m2') })
    await hub.registerOutboundCrmWebhook(owner, { endpointUrl: 'https://nx.partner.example/hook', secret: material('m3') })
    const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-mix' })
    expect(res.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://ok.partner.example/hook'])
    for (const call of sent) {
      expect(call.target?.pinnedIps?.length ?? 0).toBeGreaterThan(0)
    }
  })

  it('跨租户：B 租户端点解析到私网被拒，不影响 A 租户；A 的事件不发到 B 的端点', async () => {
    dnsState.a.set('a.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('a.partner.example', 'ENODATA')
    dnsState.a.set('b.partner.example', ['172.16.5.5'])
    dnsState.aaaa.set('b.partner.example', 'ENODATA')
    const { hub, sent, entries } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://a.partner.example/hook', secret: material('ta') })
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-b'), { endpointUrl: 'https://b.partner.example/hook', secret: material('tb') })

    const resB = await hub.dispatchCrmWebhookEvent('tenant-dns-b', 'inquiry.created', { inquiryId: 'inq-dns-b' })
    expect(resB.delivered).toBe(0)
    expect(sent).toHaveLength(0)
    const blockedB = entries.filter((e) => e.action === BLOCKED_ACTION)
    expect(blockedB).toHaveLength(1)
    expect(blockedB[0]?.tenantId).toBe('tenant-dns-b')

    const resA = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-a' })
    expect(resA.delivered).toBe(1)
    expect(sent.map((s) => s.url)).toEqual(['https://a.partner.example/hook'])
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])
    expect(sent[0]?.bodyJson).toContain('tenant-dns-a')
    expect(sent[0]?.bodyJson).not.toContain('tenant-dns-b')
  })

  it('重放：同一端点重复注册 3 次，一次投递只发送一次、该主机 A 记录只查一次', async () => {
    dnsState.a.set('hook.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('hook.partner.example', 'ENODATA')
    const { hub, sent } = harness()
    for (let i = 0; i < 3; i += 1) {
      try {
        await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://hook.partner.example/replay', secret: material('rp') })
      } catch {
        // 允许对重复注册返回 conflict
      }
    }
    const res = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-replay' })
    expect(res.delivered).toBe(1)
    expect(sent).toHaveLength(1)
    expect(dnsState.resolve4Calls.filter((h) => h === 'hook.partner.example')).toHaveLength(1)
  })

  it('DNS 重绑定：第一次投递解析到公网，第二次解析到回环，第二次不投递', async () => {
    dnsState.a.set('rebind.partner.example', [PUBLIC_IP])
    dnsState.aaaa.set('rebind.partner.example', 'ENODATA')
    const { hub, sent } = harness()
    await hub.registerOutboundCrmWebhook(ctxFor('tenant-dns-a'), { endpointUrl: 'https://rebind.partner.example/hook', secret: material('rb') })
    const res1 = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-rb1' })
    expect(res1.delivered).toBe(1)
    expect(sent[0]?.target?.pinnedIps).toEqual([PUBLIC_IP])

    dnsState.a.set('rebind.partner.example', ['127.0.0.1'])
    const res2 = await hub.dispatchCrmWebhookEvent('tenant-dns-a', 'inquiry.created', { inquiryId: 'inq-dns-rb2' })
    expect(res2.delivered).toBe(0)
    expect(sent).toHaveLength(1)
  })
})
