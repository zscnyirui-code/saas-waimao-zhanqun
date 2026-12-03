// FIX-M-J5-E 独立验收测试（非实现方编写，J2-03）：J5-05 “14 天闸门”改用有来源的上游发布时间，锁定时间由数据库记录。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证。
//
// 对实现者的接口约定（本文件定义，实现按此对齐）：
// 1) infra/selfhosted/selfhosted-stack.json 每个服务新增
//      upstreamReleaseUrl  string：上游项目自己站点上、恰好对应 upstreamVersion 的发布页，https；
//                          只认 https://github.com/<org>/<repo>/releases/tag/<tag> 或 https://pypi.org/project/<name>/<version>/，
//                          <org>/<repo>（或 pypi 名）必须是该服务的上游仓库；URL 解码后的 tag 必须包含 upstreamVersion（版本号边界匹配）。
//      upstreamReleasedAt  string：ISO 8601 UTC，形如 2024-11-19T10:31:09Z（可带毫秒），合法、不晚于现在，且距现在满 14 天。
//    手填的 releaseAgeDays 不再是依据：可以删掉；保留的话闸门不得读取它。
//    loadDefaultSelfHostedSpecs() 原样带出这两个字段。
// 2) auditSelfHostedSpecs(specs, opts?: { now?: Date })：J5-05 冷静期按 (opts.now ?? 当前时间) - upstreamReleasedAt 计算，
//    满 14 天（>=）通过；upstreamReleaseUrl 缺失、非 https、不含版本号，或 upstreamReleasedAt 无法解析、晚于 now，都记 J5-05 违规。
// 3) PgOssGovernanceService.registerComponentDecision(ctx, input)：RegisterComponentDecisionInput 新增
//      versionReleaseUrl?: string | null   （版本发布页，https，且包含 version）
//    status 为 ADOPTED 时必须给 versionReleasedAt 与 versionReleaseUrl：缺失、空白、非 https、URL 不含版本号，
//    或 versionReleasedAt 无法解析、晚于数据库 now()，抛 AppError('invalid_input')，不写库。
//    冷静期按数据库 now() - versionReleasedAt 判定：不满 14 天抛 AppError('validation_failed')，不写库；满 14 天通过。
//    锁定时间 oss_component.pinned_at 取数据库 now()，忽略调用方传入的 pinnedAt / lockedAt / decidedAt。
//    发布页落库到新列 oss_component.version_release_url。
//    同一组件同一版本重复登记（重放）不改动已记录的 pinned_at；版本变化（升级）才按数据库 now() 重新锁定。
//    CANDIDATE / REJECTED 不要求发布时间与来源（选型记录照常登记）。
// 4) seedComponentRegistry：9 个自托管系统的 version / version_released_at / version_release_url 取自 selfhosted-stack.json 的
//    upstreamVersion / upstreamReleasedAt / upstreamReleaseUrl；pinned_at 取数据库 now()；重复初始化不改动已记录的 pinned_at。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAdapterSuite } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  auditSelfHostedSpecs,
  createPgOssGovernanceService,
  type GovernanceAuditResult,
  loadDefaultSelfHostedSpecs,
  type RegisterComponentDecisionInput,
  type SelfHostedContainerSpec,
} from '../src/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STACK_JSON_PATH = path.resolve(HERE, '../../../infra/selfhosted/selfhosted-stack.json')
const DAY_MS = 24 * 60 * 60 * 1000

const STAFF = 'e8e00000-2222-4000-8000-00000000000e'
const P = { staffId: STAFF, reason: 'FIX-M-J5-E 独立验收核验' }
const DIGEST = `sha256:${'0e1f2a3b'.repeat(8)}`

// 每个服务的上游项目：github 仓库（org/repo，大小写不敏感）或 pypi 包名
const UPSTREAM: Record<string, { readonly github: readonly string[]; readonly pypi?: string }> = {
  logto: { github: ['logto-io/logto'] },
  litellm: { github: ['berriai/litellm'], pypi: 'litellm' },
  lago: { github: ['getlago/lago', 'getlago/lago-api'] },
  novu: { github: ['novuhq/novu'] },
  chatwoot: { github: ['chatwoot/chatwoot'] },
  trigger_dev: { github: ['triggerdotdev/trigger.dev'] },
  umami: { github: ['umami-software/umami'] },
  langfuse: { github: ['langfuse/langfuse'] },
  hyperswitch: { github: ['juspay/hyperswitch'] },
}
const SERVICE_KEYS = Object.keys(UPSTREAM)

const ISO_UTC = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?Z$/

function containsVersion(text: string, version: string): boolean {
  const esc = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^0-9.])${esc}($|[^0-9])`).test(text)
}

type StackService = Record<string, unknown> & { key: string; upstreamVersion: string }

function readStack(): StackService[] {
  const parsed = JSON.parse(fs.readFileSync(STACK_JSON_PATH, 'utf8')) as { services: StackService[] }
  return parsed.services
}

// 发布时间与来源字段是新增的，类型里可能还没有；用宽松类型调用，避免把类型名写死成实现细节
type SpecWithRelease = SelfHostedContainerSpec & {
  readonly upstreamReleasedAt?: unknown
  readonly upstreamReleaseUrl?: unknown
  readonly releaseAgeDays?: unknown
}
type AuditFn = (specs: readonly SpecWithRelease[], opts?: { now?: Date }) => GovernanceAuditResult
const audit = auditSelfHostedSpecs as unknown as AuditFn

function patch(specs: readonly SelfHostedContainerSpec[], key: string, p: Record<string, unknown>): SpecWithRelease[] {
  return specs.map((s) => (s.key === key ? ({ ...s, ...p } as SpecWithRelease) : (s as SpecWithRelease)))
}
function j505(result: GovernanceAuditResult, key: string): boolean {
  return result.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === key)
}

describe('FIX-M-J5-E 1) selfhosted-stack.json：9 个系统都带可核对来源的上游发布页与发布时间', () => {
  const services = readStack()

  it('恰好 9 个服务，且每个都带 upstreamReleaseUrl 与 upstreamReleasedAt', () => {
    expect(services.map((s) => s.key).sort()).toEqual([...SERVICE_KEYS].sort())
    for (const s of services) {
      expect(typeof s.upstreamReleaseUrl, `${s.key} 缺 upstreamReleaseUrl`).toBe('string')
      expect(typeof s.upstreamReleasedAt, `${s.key} 缺 upstreamReleasedAt`).toBe('string')
    }
  })

  it('upstreamReleaseUrl 是上游项目自己站点上、恰好对应 upstreamVersion 的 https 发布页', () => {
    for (const s of services) {
      const raw = String(s.upstreamReleaseUrl ?? '')
      expect(raw.startsWith('https://'), `${s.key}: ${raw}`).toBe(true)
      const url = new URL(raw)
      expect(url.protocol).toBe('https:')
      expect(url.username + url.password, `${s.key} URL 不得带凭据`).toBe('')
      const up = UPSTREAM[s.key]
      expect(up, `未知服务 ${s.key}`).toBeDefined()
      if (url.hostname === 'github.com') {
        const m = /^\/([^/]+)\/([^/]+)\/releases\/tag\/(.+?)\/?$/.exec(url.pathname)
        expect(m, `${s.key} 不是 github 发布页：${raw}`).not.toBeNull()
        const repo = `${m?.[1]}/${m?.[2]}`.toLowerCase()
        expect(up?.github, `${s.key} 的发布页不在上游仓库：${repo}`).toContain(repo)
        const tag = decodeURIComponent(m?.[3] ?? '')
        expect(containsVersion(tag, s.upstreamVersion), `${s.key} tag ${tag} 不对应版本 ${s.upstreamVersion}`).toBe(true)
      } else if (url.hostname === 'pypi.org') {
        const m = /^\/project\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname)
        expect(m, `${s.key} 不是 pypi 版本页：${raw}`).not.toBeNull()
        expect(up?.pypi, `${s.key} 不应使用 pypi 来源`).toBeDefined()
        expect(m?.[1]?.toLowerCase()).toBe(up?.pypi)
        expect(m?.[2]).toBe(s.upstreamVersion)
      } else {
        throw new Error(`${s.key} 的发布页不在上游项目站点（只认 github.com / pypi.org）：${raw}`)
      }
    }
  })

  it('upstreamReleasedAt 是合法的 ISO 8601 UTC 时间，不晚于现在，且已满 14 天冷静期', () => {
    const now = Date.now()
    for (const s of services) {
      const raw = String(s.upstreamReleasedAt ?? '')
      const m = ISO_UTC.exec(raw)
      expect(m, `${s.key} 不是 ISO 8601 UTC：${raw}`).not.toBeNull()
      const t = Date.parse(raw)
      expect(Number.isFinite(t), `${s.key} 无法解析：${raw}`).toBe(true)
      // 日历上真实存在（例如不能是 2 月 30 日）
      expect(new Date(t).toISOString().slice(0, 19)).toBe(m?.[1])
      expect(t, `${s.key} 发布时间在未来：${raw}`).toBeLessThanOrEqual(now)
      expect(now - t, `${s.key} 发布未满 14 天：${raw}`).toBeGreaterThanOrEqual(14 * DAY_MS)
    }
  })

  it('loadDefaultSelfHostedSpecs 原样带出发布页与发布时间', () => {
    const byKey = new Map(services.map((s) => [s.key, s]))
    for (const spec of loadDefaultSelfHostedSpecs() as readonly SpecWithRelease[]) {
      expect(spec.upstreamReleaseUrl).toBe(byKey.get(spec.key)?.upstreamReleaseUrl)
      expect(spec.upstreamReleasedAt).toBe(byKey.get(spec.key)?.upstreamReleasedAt)
    }
  })
})

describe('FIX-M-J5-E 2) auditSelfHostedSpecs：冷静期按发布时间与时钟计算，不读手填天数', () => {
  const NOW = new Date('2026-12-01T00:00:00.000Z')
  const base = loadDefaultSelfHostedSpecs()
  const v = (key: string) => base.find((s) => s.key === key)?.upstreamVersion ?? ''
  const okUrl = (key: string) => `https://github.com/berriai/litellm/releases/tag/v${v(key)}`
  const iso = (msBeforeNow: number) => new Date(NOW.getTime() - msBeforeNow).toISOString()

  it('默认 9 个系统按当前时间审计全绿', () => {
    const r = audit(base as readonly SpecWithRelease[])
    expect(r.violations).toEqual([])
    expect(r.compliant).toBe(true)
  })

  it('发布 3 天、手填 releaseAgeDays=999：仍判 J5-05 违规（闸门不读手填天数）', () => {
    const r = audit(patch(base, 'litellm', { upstreamReleasedAt: iso(3 * DAY_MS), upstreamReleaseUrl: okUrl('litellm'), releaseAgeDays: 999 }), {
      now: NOW,
    })
    expect(r.compliant).toBe(false)
    expect(j505(r, 'litellm')).toBe(true)
  })

  it('发布 30 天、手填 releaseAgeDays=0：不判 J5-05 违规', () => {
    const specs = patch(base, 'litellm', { upstreamReleasedAt: iso(30 * DAY_MS), upstreamReleaseUrl: okUrl('litellm'), releaseAgeDays: 0 })
    const r = audit(specs, { now: NOW })
    expect(j505(r, 'litellm')).toBe(false)
  })

  it('边界：恰好 14 天通过，差 1 秒不满 14 天判违规', () => {
    const at14 = audit(patch(base, 'litellm', { upstreamReleasedAt: iso(14 * DAY_MS), upstreamReleaseUrl: okUrl('litellm') }), { now: NOW })
    expect(j505(at14, 'litellm')).toBe(false)
    const under = audit(patch(base, 'litellm', { upstreamReleasedAt: iso(14 * DAY_MS - 1000), upstreamReleaseUrl: okUrl('litellm') }), { now: NOW })
    expect(j505(under, 'litellm')).toBe(true)
  })

  it('不注入时钟时按当前时间：发布 3 天判违规', () => {
    const specs = patch(base, 'umami', {
      upstreamReleasedAt: new Date(Date.now() - 3 * DAY_MS).toISOString(),
      upstreamReleaseUrl: `https://github.com/umami-software/umami/releases/tag/v${v('umami')}`,
      releaseAgeDays: 999,
    })
    expect(j505(audit(specs), 'umami')).toBe(true)
  })

  it.each([
    ['发布页缺失', { upstreamReleaseUrl: undefined }],
    ['发布页空白', { upstreamReleaseUrl: '   ' }],
    ['发布页是 http', { upstreamReleaseUrl: 'http://github.com/berriai/litellm/releases/tag/v1.55.0' }],
    ['发布页不含版本号', { upstreamReleaseUrl: 'https://github.com/berriai/litellm/releases/tag/v9.9.9' }],
    ['发布时间缺失', { upstreamReleasedAt: undefined }],
    ['发布时间无法解析', { upstreamReleasedAt: 'not-a-date' }],
    ['发布时间在未来', { upstreamReleasedAt: '2026-12-20T00:00:00Z' }],
  ])('%s：判 J5-05 违规（即使 releaseAgeDays=999）', (_label, p) => {
    const good = { upstreamReleasedAt: iso(60 * DAY_MS), upstreamReleaseUrl: okUrl('litellm'), releaseAgeDays: 999 }
    const r = audit(patch(base, 'litellm', { ...good, ...p }), { now: NOW })
    expect(r.compliant).toBe(false)
    expect(j505(r, 'litellm')).toBe(true)
  })
})

describe('FIX-M-J5-E 3) registerComponentDecision / seedComponentRegistry：发布来源必填，冷静期与锁定时间按数据库 now()（PGlite）', () => {
  let t: TestDb
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const dbNowMinus = async (ms: number): Promise<Date> => {
    const r = await t.admin.query<{ ts: string }>(
      `SELECT to_char((now() - make_interval(secs => $1::float8 / 1000)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts`,
      [ms],
    )
    return new Date(r.rows[0]?.ts ?? '')
  }
  // oss_component 是 FORCE RLS 的平台表，只有 app_platform 有策略；表属主（t.admin）直接查恒为 0 行，所以先 SET ROLE 再查/改
  const asPlatformSql = async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
    await t.admin.exec('SET ROLE app_platform')
    try {
      return await t.admin.query<R>(sql, params)
    } finally {
      await t.admin.exec('RESET ROLE')
    }
  }
  const row = async (key: string) => {
    const r = await asPlatformSql<{
      status: string
      version: string | null
      released_ms: number | null
      release_url: string | null
      pinned_age_s: number | null
      pinned_ms: number | null
    }>(
      `SELECT status, version,
              (extract(epoch FROM version_released_at) * 1000)::float8 AS released_ms,
              version_release_url AS release_url,
              extract(epoch FROM (now() - pinned_at))::float8 AS pinned_age_s,
              (extract(epoch FROM pinned_at) * 1000)::float8 AS pinned_ms
         FROM oss_component WHERE key = $1`,
      [key],
    )
    return r.rows[0] ?? null
  }
  const register = (input: Record<string, unknown>) => gov.registerComponentDecision(P, input as unknown as RegisterComponentDecisionInput)
  const adopted = (key: string, version: string, releasedAt: unknown, extra: Record<string, unknown> = {}) => ({
    key,
    name: `Comp ${key}`,
    capability: '验收用组件',
    kind: 'SYSTEM',
    status: 'ADOPTED',
    phase: 'R1',
    purpose: 'FIX-M-J5-E 冷静期与来源校验',
    repoUrl: `https://github.com/example/${key}`,
    licenseSpdx: 'MIT',
    decisionReason: '验收测试',
    version,
    versionReleasedAt: releasedAt,
    versionReleaseUrl: `https://github.com/example/${key}/releases/tag/v${version}`,
    imageDigest: DIGEST,
    stateful: true,
    maxDataLevel: 'INTERNAL',
    owner: 'platform-arch',
    exitPlan: '回退至内置实现',
    ...extra,
  })

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5e-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite: createAdapterSuite({ signingSecret: 'fix-m-j5-e-test-secret' }) })
  })
  afterAll(async () => {
    await t.close()
  })

  it('采用时缺发布页、空白、非 https、不含版本号：抛 invalid_input，不写库', async () => {
    const released = await dbNowMinus(60 * DAY_MS)
    const cases: [string, Record<string, unknown>][] = [
      ['e-url-missing', { versionReleaseUrl: undefined }],
      ['e-url-null', { versionReleaseUrl: null }],
      ['e-url-blank', { versionReleaseUrl: '   ' }],
      ['e-url-http', { versionReleaseUrl: 'http://github.com/example/e-url-http/releases/tag/v1.2.3' }],
      ['e-url-ftp', { versionReleaseUrl: 'ftp://github.com/example/e-url-ftp/releases/tag/v1.2.3' }],
      ['e-url-noversion', { versionReleaseUrl: 'https://github.com/example/e-url-noversion/releases/tag/v9.9.9' }],
    ]
    for (const [key, extra] of cases) {
      await expect(register(adopted(key, '1.2.3', released, extra)), key).rejects.toMatchObject({ code: 'invalid_input' })
      expect(await row(key), key).toBeNull()
    }
  })

  it('采用时发布时间缺失、无法解析、晚于数据库 now()：抛 invalid_input，不写库', async () => {
    const future = await dbNowMinus(-1 * DAY_MS)
    const cases: [string, unknown][] = [
      ['e-rel-missing', undefined],
      ['e-rel-null', null],
      ['e-rel-invalid', new Date('not-a-date')],
      ['e-rel-future', future],
    ]
    for (const [key, releasedAt] of cases) {
      await expect(register(adopted(key, '1.2.3', releasedAt)), key).rejects.toMatchObject({ code: 'invalid_input' })
      expect(await row(key), key).toBeNull()
    }
  })

  it('发布 13 天（按数据库 now()）即使调用方传的 pinnedAt 比发布晚 30 天：抛 validation_failed，不写库', async () => {
    const released = await dbNowMinus(13 * DAY_MS)
    const fakePinned = new Date(released.getTime() + 30 * DAY_MS)
    await expect(register(adopted('e-fresh-13d', '2.0.0', released, { pinnedAt: fakePinned }))).rejects.toMatchObject({
      code: 'validation_failed',
    })
    expect(await row('e-fresh-13d')).toBeNull()
  })

  it('发布满 14 天（按数据库 now()）即使调用方传的 pinnedAt 只比发布晚 1 天：通过；锁定时间取数据库 now()，来源落库', async () => {
    const released = await dbNowMinus(14 * DAY_MS + 60_000)
    const res = await register(adopted('e-aged-14d', '3.1.4', released, { pinnedAt: new Date(released.getTime() + DAY_MS) }))
    expect(res.id).toMatch(/^[0-9a-f-]{36}$/i)
    const r = await row('e-aged-14d')
    expect(r?.status).toBe('ADOPTED')
    expect(r?.version).toBe('3.1.4')
    expect(r?.released_ms).toBe(released.getTime())
    expect(r?.release_url).toBe('https://github.com/example/e-aged-14d/releases/tag/v3.1.4')
    expect(Math.abs(r?.pinned_age_s ?? 1e9)).toBeLessThan(60)
  })

  it('调用方传入伪造的旧 pinnedAt / lockedAt / decidedAt：一律忽略，pinned_at 与数据库 now() 相差不到 60 秒', async () => {
    const released = await dbNowMinus(40 * DAY_MS)
    const fakeOld = new Date('2001-01-01T00:00:00.000Z')
    await register(adopted('e-fake-lock', '1.0.0', released, { pinnedAt: fakeOld, lockedAt: fakeOld, decidedAt: fakeOld }))
    const r = await row('e-fake-lock')
    expect(r?.pinned_ms).not.toBe(fakeOld.getTime())
    expect(Math.abs(r?.pinned_age_s ?? 1e9)).toBeLessThan(60)
  })

  it('同一版本重放 3 次只锁定一次：pinned_at 保持首次记录；升级到新版本才按数据库 now() 重新锁定', async () => {
    const released = await dbNowMinus(90 * DAY_MS)
    await register(adopted('e-replay', '1.0.0', released))
    // 把首次锁定时间挪到 30 天前（仍满足发布后 14 天），用来分辨重放是否改写了锁定时间
    await asPlatformSql(`UPDATE oss_component SET pinned_at = now() - interval '30 days' WHERE key = 'e-replay'`)
    const locked = (await row('e-replay'))?.pinned_ms
    expect(locked).toBeTypeOf('number')
    for (let i = 0; i < 3; i++) {
      await register(adopted('e-replay', '1.0.0', released, { pinnedAt: new Date() }))
    }
    expect((await row('e-replay'))?.pinned_ms).toBe(locked)
    const cnt = await asPlatformSql<{ c: number }>(`SELECT count(*)::int AS c FROM oss_component WHERE key = 'e-replay'`)
    expect(cnt.rows[0]?.c).toBe(1)

    const released2 = await dbNowMinus(20 * DAY_MS)
    await register(
      adopted('e-replay', '1.1.0', released2, {
        versionReleaseUrl: 'https://github.com/example/e-replay/releases/tag/v1.1.0',
        pinnedAt: new Date('2001-01-01T00:00:00Z'),
      }),
    )
    const after = await row('e-replay')
    expect(after?.version).toBe('1.1.0')
    expect(after?.release_url).toBe('https://github.com/example/e-replay/releases/tag/v1.1.0')
    expect(Math.abs(after?.pinned_age_s ?? 1e9)).toBeLessThan(60)
  })

  it('CANDIDATE / REJECTED 选型记录不要求发布时间与来源', async () => {
    await register({
      key: 'e-candidate',
      name: 'Cand',
      capability: '候选',
      kind: 'SYSTEM',
      status: 'CANDIDATE',
      repoUrl: 'https://github.com/example/e-candidate',
      licenseSpdx: 'MIT',
    })
    await register({
      key: 'e-rejected',
      name: 'Rej',
      capability: '不用',
      kind: 'SYSTEM',
      status: 'REJECTED',
      repoUrl: 'https://github.com/example/e-rejected',
      licenseSpdx: 'MIT',
      decisionReason: '验收：不采用',
    })
    expect((await row('e-candidate'))?.status).toBe('CANDIDATE')
    expect((await row('e-rejected'))?.status).toBe('REJECTED')
  })

  it('seedComponentRegistry：9 个系统的版本、发布时间、发布页取自 selfhosted-stack.json，锁定时间取数据库 now()；重复初始化不改锁定时间', async () => {
    const stack = readStack()
    const dbKey = (k: string) => (k === 'trigger_dev' ? 'trigger-dev' : k)
    await gov.seedComponentRegistry(P)
    for (const s of stack) {
      const r = await row(dbKey(s.key))
      expect(r?.status, s.key).toBe('ADOPTED')
      expect(r?.version, s.key).toBe(s.upstreamVersion)
      expect(r?.released_ms, s.key).toBe(Date.parse(String(s.upstreamReleasedAt)))
      expect(r?.release_url, s.key).toBe(s.upstreamReleaseUrl)
      expect(Math.abs(r?.pinned_age_s ?? 1e9), s.key).toBeLessThan(60)
    }

    await asPlatformSql(`UPDATE oss_component SET pinned_at = pinned_at - interval '1 day' WHERE key = 'logto'`)
    const before = (await row('logto'))?.pinned_ms
    await gov.seedComponentRegistry(P)
    await gov.seedComponentRegistry(P)
    expect((await row('logto'))?.pinned_ms).toBe(before)
  })
})
