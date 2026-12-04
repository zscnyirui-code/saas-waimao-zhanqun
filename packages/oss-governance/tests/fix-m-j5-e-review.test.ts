// FIX-M-J5-E 预审补充验收测试（非实现方编写，J2-03）：对应预审发现 M1、M2、L1–L6。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证。
//
// 对实现者的约定（本文件定义）：
// - M1：受管 9 个系统（logto、litellm、lago、novu、chatwoot、trigger-dev、umami、langfuse、hyperswitch）以 ADOPTED 登记时，
//   version / versionReleasedAt / versionReleaseUrl 必须与 infra/selfhosted/selfhosted-stack.json 的
//   upstreamVersion / upstreamReleasedAt / upstreamReleaseUrl 一致（时间按毫秒相等，URL 按字符串相等），否则 AppError('invalid_input')，不写库。
// - M2：registerComponentDecision 的发布页白名单：主机必须正好是 github.com，路径 /<org>/<repo>/releases/tag/<tag>，
//   <org>/<repo> 与该组件 repoUrl 的 org/repo 相同（大小写不敏感）；（PyPI 包另可用 https://pypi.org/project/<name>/<version>/，本文件不测）。
//   相似域名、其他域名、别人的 fork、IP 主机、github.com 的子域名伪装都 invalid_input，不写库。受管与非受管组件同样适用。
// - L1：形如 HTTPS://…、https:github.com/… 的发布页，要么 invalid_input，要么规范化后存 new URL(x).href；绝不抛数据库原始错误（23514）。
// - L2：同版本重放时传入不同的 versionReleasedAt、与已记录的锁定时间冲突：抛 AppError（invalid_input 或 validation_failed），
//   不抛原始 23514，已记录的发布时间不变。
// - L3：同版本但 imageDigest 变化 → 重新锁定（pinned_at 取数据库 now()）；审计 j5.component.decided 的 metadata 含
//   version、imageDigest、versionReleasedAt（ISO 字符串，与 toISOString() 相同）、versionReleaseUrl。
// - L4：版本必须出现在 tag 段（/releases/tag/<tag> 的最后一段），且 tag 解码后以版本号结尾、版本号前面是 tag 开头、v/V 或 @：
//   接受 v1.2.3、1.2.3、trigger.dev@3.3.0；拒绝 1.2 对 v1.2.3、1.55.0 对 v1.55.0-rc1 / v1.55.0.dev3、版本只出现在仓库名或别的路径段。
//   这条同时作用于 auditSelfHostedSpecs（记 J5-05 违规）与 registerComponentDecision（invalid_input）。
// - L5：upstreamReleasedAt（以及字符串形式的 versionReleasedAt）必须带 Z 或显式时区偏移，否则视为无效。
// - L6：种子里 puck 0.18.2 的发布时间是 npm 发布时间 2025-01-31T12:47:48.363Z，发布页 https://github.com/measuredco/puck/releases/tag/v0.18.2。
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
const STAFF = 'e8e10000-2222-4000-8000-00000000001e'
const P = { staffId: STAFF, reason: 'FIX-M-J5-E 预审补充验收核验' }
const DIGEST_A = `sha256:${'1a2b3c4d'.repeat(8)}`
const DIGEST_B = `sha256:${'5e6f7a8b'.repeat(8)}`

type StackService = { key: string; upstreamVersion: string; upstreamReleasedAt: string; upstreamReleaseUrl: string; imageWithDigest: string }
const STACK = (JSON.parse(fs.readFileSync(STACK_JSON_PATH, 'utf8')) as { services: StackService[] }).services
const dbKey = (k: string) => (k === 'trigger_dev' ? 'trigger-dev' : k)
const repoOf = (releaseUrl: string) => {
  const m = /^\/([^/]+)\/([^/]+)\//.exec(new URL(releaseUrl).pathname)
  return `https://github.com/${m?.[1]}/${m?.[2]}`
}

type AuditFn = (specs: readonly SelfHostedContainerSpec[], opts?: { now?: Date }) => GovernanceAuditResult
const audit = auditSelfHostedSpecs as unknown as AuditFn
const j505 = (r: GovernanceAuditResult, key: string) => r.violations.some((v) => v.ruleId === 'J5-05' && v.serviceKey === key)
const patchSpec = (key: string, p: Record<string, unknown>) =>
  loadDefaultSelfHostedSpecs().map((s) => (s.key === key ? ({ ...s, ...p } as unknown as SelfHostedContainerSpec) : s))

describe('FIX-M-J5-E 预审 L4 / L5：auditSelfHostedSpecs 的版本边界与时区', () => {
  const NOW = new Date('2026-12-01T00:00:00.000Z')
  const OLD = '2024-12-12T19:40:00Z'

  it('对照：默认清单在注入时钟下全绿，trigger.dev@3.3.0 形式的 tag 被接受', () => {
    const r = audit(loadDefaultSelfHostedSpecs(), { now: NOW })
    expect(r.violations).toEqual([])
    const trig = STACK.find((s) => s.key === 'trigger_dev')
    expect(trig?.upstreamReleaseUrl).toContain('/releases/tag/')
  })

  it.each([
    ['1.55.0 对 v1.55.0-rc1', '1.55.0', 'https://github.com/berriai/litellm/releases/tag/v1.55.0-rc1'],
    ['1.55.0 对 v1.55.0.dev3', '1.55.0', 'https://github.com/berriai/litellm/releases/tag/v1.55.0.dev3'],
    ['1.2 对 v1.2.3', '1.2', 'https://github.com/berriai/litellm/releases/tag/v1.2.3'],
    ['版本只在仓库名里', '1.55.0', 'https://github.com/berriai/litellm-1.55.0/releases/tag/latest'],
    ['版本只在 tag 之后的路径段', '1.55.0', 'https://github.com/berriai/litellm/releases/tag/latest/1.55.0'],
    ['版本只在查询串里', '1.55.0', 'https://github.com/berriai/litellm/releases/tag/latest?v=1.55.0'],
  ])('%s：记 J5-05 违规', (_l, version, url) => {
    const r = audit(patchSpec('litellm', { upstreamVersion: version, upstreamReleaseUrl: url, upstreamReleasedAt: OLD }), { now: NOW })
    expect(j505(r, 'litellm')).toBe(true)
  })

  it.each([
    ['不带时区', '2024-12-12T19:40:00'],
    ['只有日期', '2024-12-12'],
    ['自然语言日期', 'Dec 12 2024 19:40:00'],
  ])('upstreamReleasedAt %s：记 J5-05 违规', (_l, at) => {
    const r = audit(patchSpec('litellm', { upstreamReleasedAt: at }), { now: NOW })
    expect(j505(r, 'litellm')).toBe(true)
  })

  it('upstreamReleasedAt 带显式偏移 +08:00 视为有效', () => {
    const r = audit(patchSpec('litellm', { upstreamReleasedAt: '2024-12-13T03:40:00+08:00' }), { now: NOW })
    expect(j505(r, 'litellm')).toBe(false)
  })
})

describe('FIX-M-J5-E 预审 M1 / M2 / L1–L6：registerComponentDecision 与种子（PGlite）', () => {
  let t: TestDb
  let gov: ReturnType<typeof createPgOssGovernanceService>
  let m2Seq = 0
  let l4Seq = 0
  let l5Seq = 0

  const dbNowMinus = async (ms: number): Promise<Date> => {
    const r = await t.admin.query<{ ts: string }>(
      `SELECT to_char((now() - make_interval(secs => $1::float8 / 1000)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts`,
      [ms],
    )
    return new Date(r.rows[0]?.ts ?? '')
  }
  // oss_component 是 FORCE RLS 的平台表，只有 app_platform 有策略，所以先 SET ROLE 再查/改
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
      version: string | null
      released_ms: number | null
      release_url: string | null
      image_digest: string | null
      pinned_age_s: number | null
    }>(
      `SELECT version, (extract(epoch FROM version_released_at) * 1000)::float8 AS released_ms,
              version_release_url AS release_url, image_digest,
              extract(epoch FROM (now() - pinned_at))::float8 AS pinned_age_s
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
    purpose: 'FIX-M-J5-E 预审补充',
    repoUrl: `https://github.com/example/${key}`,
    licenseSpdx: 'MIT',
    decisionReason: '验收测试',
    version,
    versionReleasedAt: releasedAt,
    versionReleaseUrl: `https://github.com/example/${key}/releases/tag/v${version}`,
    imageDigest: DIGEST_A,
    stateful: true,
    maxDataLevel: 'INTERNAL',
    owner: 'platform-arch',
    exitPlan: '回退至内置实现',
    ...extra,
  })
  const codeOf = async (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => 'resolved',
      (e: unknown) => (e as { code?: unknown }).code,
    )

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5e-review@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite: createAdapterSuite({ signingSecret: 'fix-m-j5-e-review-secret' }) })
  })
  afterAll(async () => {
    await t.close()
  })

  it('M1 复现：logto 以 9.9.9 / 2020-01-01 / https://evil.example/9.9.9 登记 → invalid_input，不写库', async () => {
    const input = adopted('logto', '9.9.9', new Date('2020-01-01T00:00:00Z'), {
      repoUrl: 'https://github.com/logto-io/logto',
      versionReleaseUrl: 'https://evil.example/9.9.9',
    })
    expect(await codeOf(register(input))).toBe('invalid_input')
    expect(await row('logto')).toBeNull()
  })

  it('M1：受管系统的版本、发布时间（差 1 毫秒）或发布页任一项与 stack 不一致 → invalid_input，不写库', async () => {
    const s = STACK.find((x) => x.key === 'logto') as StackService
    const base = { repoUrl: repoOf(s.upstreamReleaseUrl), versionReleaseUrl: s.upstreamReleaseUrl }
    const released = new Date(Date.parse(s.upstreamReleasedAt))
    // 版本不同（发布页随之对应）
    expect(
      await codeOf(register(adopted('logto', '1.21.0', released, { ...base, versionReleaseUrl: 'https://github.com/logto-io/logto/releases/tag/v1.21.0' }))),
    ).toBe('invalid_input')
    // 发布时间差 1 毫秒
    expect(await codeOf(register(adopted('logto', s.upstreamVersion, new Date(released.getTime() + 1), base)))).toBe('invalid_input')
    // 发布页是同仓库、同版本的另一种合法 tag 写法，但与 stack 不同
    expect(
      await codeOf(
        register(
          adopted('logto', s.upstreamVersion, released, {
            ...base,
            versionReleaseUrl: `https://github.com/logto-io/logto/releases/tag/%40logto%2Fcore%40${s.upstreamVersion}`,
          }),
        ),
      ),
    ).toBe('invalid_input')
    expect(await row('logto')).toBeNull()
  })

  it('M1 对照：9 个受管系统按 stack 的版本、发布时间、发布页登记都成功并落库', async () => {
    for (const s of STACK) {
      const key = dbKey(s.key)
      await register(
        adopted(key, s.upstreamVersion, new Date(Date.parse(s.upstreamReleasedAt)), {
          repoUrl: repoOf(s.upstreamReleaseUrl),
          versionReleaseUrl: s.upstreamReleaseUrl,
        }),
      )
      const r = await row(key)
      expect(r?.version, key).toBe(s.upstreamVersion)
      expect(r?.released_ms, key).toBe(Date.parse(s.upstreamReleasedAt))
      expect(r?.release_url, key).toBe(s.upstreamReleaseUrl)
    }
  })

  it.each([
    ['相似域名 githuh.com', 'https://githuh.com/example/e-m2-a/releases/tag/v1.2.3'],
    ['其他域名', 'https://evil.example/example/e-m2-a/releases/tag/v1.2.3'],
    ['别人的 fork', 'https://github.com/attacker/e-m2-a/releases/tag/v1.2.3'],
    ['同 org 别的仓库', 'https://github.com/example/other-repo/releases/tag/v1.2.3'],
    ['IP 主机', 'https://140.82.112.3/example/e-m2-a/releases/tag/v1.2.3'],
    ['github.com 前缀伪装', 'https://github.com.evil.example/example/e-m2-a/releases/tag/v1.2.3'],
    ['不是发布页路径', 'https://github.com/example/e-m2-a/blob/v1.2.3/README.md'],
  ])('M2：发布页 %s → invalid_input，不写库', async (_l, url) => {
    const released = await dbNowMinus(60 * DAY_MS)
    // 每个用例用独立的组件 key（发布页里的仓库名随之替换），避免前一个用例误写库影响后一个
    const key = `e-m2-${++m2Seq}`
    const u = url.replaceAll('e-m2-a', key)
    expect(await codeOf(register(adopted(key, '1.2.3', released, { repoUrl: `https://github.com/example/${key}`, versionReleaseUrl: u })))).toBe(
      'invalid_input',
    )
    expect(await row(key)).toBeNull()
  })

  it('M2 对照：repoUrl 与发布页的 org/repo 大小写不同仍接受', async () => {
    const released = await dbNowMinus(60 * DAY_MS)
    await register(
      adopted('e-m2-case', '1.2.3', released, {
        repoUrl: 'https://github.com/example/e-m2-case',
        versionReleaseUrl: 'https://github.com/Example/E-M2-Case/releases/tag/v1.2.3',
      }),
    )
    expect((await row('e-m2-case'))?.version).toBe('1.2.3')
  })

  it('M2：非受管的嵌入库（puck 式 LIBRARY）同样按其 repoUrl 校验', async () => {
    const released = await dbNowMinus(60 * DAY_MS)
    const lib = adopted('e-m2-lib', '0.18.2', released, {
      kind: 'LIBRARY',
      imageDigest: null,
      stateful: false,
      repoUrl: 'https://github.com/measuredco/puck',
      versionReleaseUrl: 'https://github.com/attacker/puck/releases/tag/v0.18.2',
    })
    expect(await codeOf(register(lib))).toBe('invalid_input')
    expect(await row('e-m2-lib')).toBeNull()
  })

  it.each([
    ['大写协议 HTTPS://', 'HTTPS://github.com/example/e-l1-a/releases/tag/v1.2.3', 'e-l1-a'],
    ['省略斜杠 https:github.com', 'https:github.com/example/e-l1-b/releases/tag/v1.2.3', 'e-l1-b'],
  ])('L1：%s 要么 invalid_input，要么规范化后存 url.href，绝不抛原始 23514', async (_l, url, key) => {
    const released = await dbNowMinus(60 * DAY_MS)
    const code = await codeOf(register(adopted(key, '1.2.3', released, { versionReleaseUrl: url })))
    expect(code).not.toBe('23514')
    if (code === 'resolved') {
      expect((await row(key))?.release_url).toBe(new URL(url).href)
    } else {
      expect(code).toBe('invalid_input')
      expect(await row(key)).toBeNull()
    }
  })

  it('L2：同版本重放时传入不同的发布时间、与已记录锁定时间冲突 → AppError（invalid_input / validation_failed），不抛 23514，发布时间不变', async () => {
    const releasedA = await dbNowMinus(90 * DAY_MS)
    await register(adopted('e-l2', '1.0.0', releasedA))
    await asPlatformSql(`UPDATE oss_component SET pinned_at = now() - interval '30 days' WHERE key = 'e-l2'`)
    const releasedB = await dbNowMinus(20 * DAY_MS)
    const code = await codeOf(register(adopted('e-l2', '1.0.0', releasedB)))
    expect(['invalid_input', 'validation_failed']).toContain(code)
    expect((await row('e-l2'))?.released_ms).toBe(releasedA.getTime())
  })

  it('L3：同版本但 imageDigest 变化 → 按数据库 now() 重新锁定；审计 metadata 含 version、imageDigest、versionReleasedAt、versionReleaseUrl', async () => {
    const released = await dbNowMinus(90 * DAY_MS)
    await register(adopted('e-l3', '2.0.0', released))
    await asPlatformSql(`UPDATE oss_component SET pinned_at = now() - interval '30 days' WHERE key = 'e-l3'`)
    await register(adopted('e-l3', '2.0.0', released, { imageDigest: DIGEST_B }))
    const r = await row('e-l3')
    expect(r?.image_digest).toBe(DIGEST_B)
    expect(Math.abs(r?.pinned_age_s ?? 1e9)).toBeLessThan(60)

    const meta = await t.db.asPlatform(P, (tx) =>
      tx.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_log WHERE action = 'j5.component.decided' AND metadata->>'key' = 'e-l3' ORDER BY created_at DESC, id DESC LIMIT 1`,
      ),
    )
    expect(meta.rows[0]?.metadata).toMatchObject({
      version: '2.0.0',
      imageDigest: DIGEST_B,
      versionReleasedAt: released.toISOString(),
      versionReleaseUrl: 'https://github.com/example/e-l3/releases/tag/v2.0.0',
    })
  })

  it.each([
    ['1.2 对 v1.2.3', '1.2', 'https://github.com/example/e-l4/releases/tag/v1.2.3'],
    ['1.55.0 对 v1.55.0-rc1', '1.55.0', 'https://github.com/example/e-l4/releases/tag/v1.55.0-rc1'],
    ['1.55.0 对 v1.55.0.dev3', '1.55.0', 'https://github.com/example/e-l4/releases/tag/v1.55.0.dev3'],
    ['版本只在 tag 之后的路径段', '1.55.0', 'https://github.com/example/e-l4/releases/tag/latest/1.55.0'],
    ['版本只在片段里', '1.55.0', 'https://github.com/example/e-l4/releases/tag/latest#1.55.0'],
  ])('L4：%s → invalid_input，不写库', async (_l, version, url) => {
    const released = await dbNowMinus(60 * DAY_MS)
    const key = `e-l4-${++l4Seq}`
    const u = url.replaceAll('e-l4', key)
    expect(await codeOf(register(adopted(key, version, released, { repoUrl: `https://github.com/example/${key}`, versionReleaseUrl: u })))).toBe(
      'invalid_input',
    )
    expect(await row(key)).toBeNull()
  })

  it('L4 对照：trigger.dev@3.3.0 形式（%40 编码）的 tag 被接受', async () => {
    const released = await dbNowMinus(60 * DAY_MS)
    await register(adopted('e-l4-ok', '3.3.0', released, { versionReleaseUrl: 'https://github.com/example/e-l4-ok/releases/tag/e-l4-ok%403.3.0' }))
    expect((await row('e-l4-ok'))?.version).toBe('3.3.0')
  })

  it.each([
    ['不带时区', '2024-11-19T10:31:09'],
    ['只有日期', '2024-11-19'],
  ])('L5：versionReleasedAt 字符串%s → invalid_input，不写库', async (_l, at) => {
    const key = `e-l5-${++l5Seq}`
    expect(await codeOf(register(adopted(key, '1.2.3', at)))).toBe('invalid_input')
    expect(await row(key)).toBeNull()
  })

  it('L6：种子写入的 puck 0.18.2 发布时间为 npm 发布时间 2025-01-31T12:47:48.363Z，发布页为 v0.18.2', async () => {
    await gov.seedComponentRegistry(P)
    const r = await row('puck')
    expect(r?.version).toBe('0.18.2')
    expect(r?.released_ms).toBe(Date.parse('2025-01-31T12:47:48.363Z'))
    expect(r?.release_url).toBe('https://github.com/measuredco/puck/releases/tag/v0.18.2')
  })
})
