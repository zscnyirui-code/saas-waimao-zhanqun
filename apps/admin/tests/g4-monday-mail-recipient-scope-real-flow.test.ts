// G4-01 / G4-03 / A2-06：周报邮件和后台周报页只算收件人自己打得开的询盘；响应时效写明样本；热门产品和社媒浏览只给对应分析接口放行的角色；
// 读某个收件人的数据出错时，其他人照样收到且只收到一次。第二个工作区（开关关闭）作对照。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import en from '@/app/analytics/weekly/messages.en.json'
import zhCN from '@/app/analytics/weekly/messages.zh-CN.json'
import { GET as topProducts } from '@/app/api/analytics/top-products/route'
import { GET as trafficSources } from '@/app/api/analytics/traffic-sources/route'
import { GET as weeklySuggestions } from '@/app/api/merchant/analytics/weekly-suggestions/route'
import { sendDueWeeklyReports } from '@/server/weekly-report-send'
import { readWeeklyTodos } from '@/server/weekly-todos'

// 2026-12-21 是周一；工作区默认时区 Asia/Kuala_Lumpur（UTC+8），周报覆盖 12 月 14 日至 20 日
const MONDAY_9 = new Date('2026-12-21T01:00:00Z')
const IN_WEEK = '2026-12-16T10:00:00+08:00'
type Result = Awaited<ReturnType<typeof sendDueWeeklyReports>>
type Member = readonly [name: string, role: string, locale: 'en' | 'zh-CN']

describe('Monday weekly report: each recipient gets only what they may open', () => {
  let tdb: TestDb
  let first: Result
  const tenants: Record<string, string> = {}
  const users: Record<string, string> = {}
  const mails: { to: string[]; subject: string; text: string }[] = []

  const sql = <T>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const worker = () => createEntryDb(tdb.appDriver, 'worker')
  const mailsOf = (slug: string) => mails.filter((m) => m.subject.includes(slug))
  const mailTo = (slug: string, name: string) => {
    const found = mailsOf(slug).filter((m) => m.to[0] === `${name}@example.test`)
    expect(found, `${name} in ${slug}`).toHaveLength(1)
    return found[0]?.text ?? ''
  }
  const as = (slug: string, name: string) => {
    env.session = { tenantId: String(tenants[slug]), userId: String(users[name]) }
    return env.session
  }
  const workspace = async (slug: string, members: readonly Member[]) => {
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    tenants[slug] = String(t?.id)
    for (const [name, role, locale] of members) {
      if (!users[name]) {
        const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name, preferred_locale) VALUES ($1, $1, $2) RETURNING id', [
          `${name}@example.test`,
          locale,
        ])
        users[name] = String(u?.id)
      }
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenants[slug], users[name], role])
      if (role !== 'OWNER') await sql('INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by) VALUES ($1, $2, $2)', [tenants[slug], users[name]])
    }
  }
  const inquiry = (slug: string, assignee: string | null, repliedAfterHours: number | null, extra: { status?: string; test?: boolean } = {}) =>
    sql(
      `INSERT INTO inquiry (tenant_id, channel, message, buyer_email, assignee_id, status, is_test, received_at, first_replied_at)
       VALUES ($1, 'WEB_FORM', 'Please quote', 'buyer@example.com', $2, $3, $4, $5::timestamptz, $5::timestamptz + make_interval(hours => $6::int))`,
      [tenants[slug], assignee && users[assignee], extra.status ?? 'NEW', extra.test ?? false, IN_WEEK, repliedAfterHours],
    )
  const traffic = async (slug: string, productName: string, productViews: number, socialViews: number) => {
    const [p] = await sql<{ id: string }>("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, $2, 'lamp', 'ACTIVE') RETURNING id", [
      tenants[slug],
      productName,
    ])
    await sql(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, channel, product_id, occurred_at)
       SELECT $1::uuid, 'PRODUCT_VIEW', repeat('a', 64), '/', 'DIRECT', $2::uuid, $3::timestamptz FROM generate_series(1, $4::int)`,
      [tenants[slug], p?.id, IN_WEEK, productViews],
    )
    await sql(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, channel, occurred_at)
       SELECT $1::uuid, 'PAGE_VIEW', repeat('a', 64), '/', 'SOCIAL', $2::timestamptz FROM generate_series(1, $3::int)`,
      [tenants[slug], IN_WEEK, socialViews],
    )
  }

  const enLine = (text: string) => text.split('\n').find((l) => l.startsWith('First response time'))
  /** 英文响应时效行：中位数小时数，以及“已回复 of 总数” */
  const expectResponse = (text: string, hours: number, replied: number, total: number) => {
    expect(enLine(text)).toMatch(new RegExp(`\\b${hours} hours?\\b`))
    expect(enLine(text)).toMatch(new RegExp(`\\b${replied} of ${total}\\b`))
  }
  /** 中文行只核对数字，不限定措辞 */
  const zhNumbers = (text: string) =>
    (
      text
        .split('\n')
        .find((l) => l.startsWith('首次响应'))
        ?.match(/\d+(\.\d+)?/g) ?? []
    )
      .map(Number)
      .sort((a, b) => a - b)
  const slowBasis = (value: number, total: number) => en.suggestions.items.slowReplies.basis.replace('{value}', String(value)).replace('{total}', String(total))

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction((tx) => tx.query("SELECT analytics_event_create_partition('2026-12-01'::date)"))
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))

    // 业务员 two 同时是两个工作区的成员
    await workspace('scoped', [
      ['owner', 'OWNER', 'en'],
      ['admin', 'ADMIN', 'en'],
      ['editor', 'EDITOR', 'en'],
      ['finance', 'FINANCE', 'zh-CN'],
      ['viewer', 'VIEWER', 'en'],
      ['zero', 'SALES', 'en'],
      ['two', 'SALES', 'en'],
      ['four', 'SALES', 'en'],
    ])
    await workspace('control', [
      ['boss', 'OWNER', 'zh-CN'],
      ['two', 'SALES', 'en'],
      ['idle', 'SALES', 'en'],
    ])
    await sql('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [tenants.scoped])

    // scoped 共 10 条：回复用时 2、4、6、30 小时（中位数 5），其余 6 条没回复；超过 24 小时的 7 条
    await inquiry('scoped', 'two', 2)
    await inquiry('scoped', 'two', null)
    await inquiry('scoped', 'four', 4)
    await inquiry('scoped', 'four', 30)
    await inquiry('scoped', 'four', null)
    await inquiry('scoped', 'four', null)
    await inquiry('scoped', null, 6)
    for (let i = 0; i < 3; i += 1) await inquiry('scoped', null, null)
    // 垃圾和测试询盘不算进数量，也不算进样本
    await inquiry('scoped', 'two', 90, { status: 'SPAM' })
    await inquiry('scoped', 'two', 91, { test: true })
    // control 共 5 条：回复用时 7、9 小时（中位数 8），3 条没回复；只有 1 条分给 two
    await inquiry('control', 'two', 7)
    await inquiry('control', null, 9)
    for (let i = 0; i < 3; i += 1) await inquiry('control', null, null)

    await traffic('scoped', '面板灯', 5, 4)
    await traffic('control', '对照灯', 3, 6)

    vi.stubEnv('RESEND_API_KEY', ['fake', 'mail', 'transport'].join('-'))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push(JSON.parse(init.body))
      return { ok: true, json: async () => ({ id: 'fake-message' }) }
    })
    first = await sendDueWeeklyReports(worker(), MONDAY_9)
  }, 180_000)

  afterAll(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('mails every recipient of both workspaces once', () => {
    expect(first).toEqual({ sent: 11, failed: 0, mail: true })
    expect(mailsOf('scoped')).toHaveLength(8)
    expect(mailsOf('control')).toHaveLength(3)
  })

  it('switch on, nothing assigned: counts no inquiry, gives no response time and no "x of y waited" suggestion', () => {
    const text = mailTo('scoped', 'zero')
    expect(text).toMatch(/^New inquiries: 0$/m)
    expect(enLine(text)).toBeUndefined()
    expect(text).not.toContain(en.suggestions.items.slowReplies.advice)
    expect(text).not.toMatch(/\d+ of \d+ waited/)
  })

  it('switch on, 2 of 10 assigned: counts those 2 and not the ones assigned to them in another workspace', () => {
    const text = mailTo('scoped', 'two')
    expect(text).toMatch(/^New inquiries: 2$/m)
    expectResponse(text, 2, 1, 2)
    // 2 条不够给建议的 3 条样本
    expect(text).not.toContain(en.suggestions.items.slowReplies.advice)
  })

  it('switch on, 4 of 10 assigned: count, response time and suggestion all come from those 4', () => {
    const text = mailTo('scoped', 'four')
    expect(text).toMatch(/^New inquiries: 4$/m)
    expectResponse(text, 17, 2, 4)
    expect(text).toContain(slowBasis(3, 4))
  })

  it('switch on: the owner, admin and viewer still get all 10', () => {
    for (const name of ['owner', 'admin', 'viewer']) {
      const text = mailTo('scoped', name)
      expect(text).toMatch(/^New inquiries: 10$/m)
      expectResponse(text, 5, 4, 10)
      expect(text).toContain(slowBasis(7, 10))
    }
  })

  it('switch off: sales members get all inquiries of that workspace, assigned or not', () => {
    for (const name of ['two', 'idle']) {
      const text = mailTo('control', name)
      expect(text).toMatch(/^New inquiries: 5$/m)
      expectResponse(text, 8, 2, 5)
      expect(text).toContain(slowBasis(3, 5))
    }
  })

  it('states the sample of the response time in Chinese mails too', () => {
    const finance = mailTo('scoped', 'finance')
    expect(finance).toMatch(/^新询盘：10$/m)
    expect(zhNumbers(finance)).toEqual([4, 5, 10])
    const boss = mailTo('control', 'boss')
    expect(boss).toMatch(/^新询盘：5$/m)
    expect(zhNumbers(boss)).toEqual([2, 5, 8])
  })

  it('gives an editor, who cannot open inquiries, no response time and no reply suggestion', () => {
    const text = mailTo('scoped', 'editor')
    expect(text).not.toContain('First response time')
    expect(text).not.toContain(en.suggestions.items.slowReplies.advice)
  })

  it('shows top products and social views only to roles the analytics APIs let read them', async () => {
    const request = new Request('https://admin.example.test/api/analytics')
    for (const [slug, name, allowed] of [
      ['scoped', 'owner', true],
      ['scoped', 'admin', false],
      ['scoped', 'editor', false],
      ['scoped', 'finance', false],
      ['scoped', 'viewer', false],
      ['scoped', 'four', false],
      ['control', 'boss', true],
      ['control', 'two', false],
    ] as const) {
      // 接口自己的答复就是规则：接口改了，这里先失败
      as(slug, name)
      const status = allowed ? 200 : 403
      expect([(await topProducts(request)).status, (await trafficSources(request)).status], name).toEqual([status, status])
      const text = mailTo(slug, name)
      const product = slug === 'scoped' ? /面板灯[^\n\d]*5/ : /对照灯[^\n\d]*3/
      const social = slug === 'scoped' ? /^Page views from social media: 4$/m : /^来自社媒的浏览：6$/m
      if (allowed) {
        expect(text).toMatch(product)
        expect(text).toMatch(social)
      } else {
        expect(text, name).not.toMatch(/面板灯|对照灯|Most viewed products|热门产品/)
        expect(text, name).not.toMatch(/social media|社媒/)
      }
    }
    expect(mailTo('scoped', 'owner')).not.toContain('对照灯')
    expect(mailTo('control', 'boss')).not.toContain('面板灯')
  })

  it('counts the same inquiries on the weekly page as in the mail', async () => {
    vi.useFakeTimers({ now: MONDAY_9, toFake: ['Date'] })
    try {
      const page = async (slug: string, name: string) => {
        const session = as(slug, name)
        const res = await weeklySuggestions()
        expect(res.status).toBe(200)
        const { suggestions } = (await res.json()) as { suggestions: { key: string; value: number; total: number }[] }
        const todos = await readWeeklyTodos(session as Parameters<typeof readWeeklyTodos>[0])
        return {
          slow: suggestions.find((s) => s.key === 'slowReplies') ?? null,
          unanswered: todos.find((t) => t.key === 'unanswered')?.count,
        }
      }
      const slow = (value: number, total: number) => ({ key: 'slowReplies', value, total })
      expect(await page('scoped', 'zero')).toEqual({ slow: null, unanswered: 0 })
      expect(await page('scoped', 'two')).toEqual({ slow: null, unanswered: 1 })
      expect(await page('scoped', 'four')).toEqual({ slow: slow(3, 4), unanswered: 2 })
      expect(await page('scoped', 'owner')).toEqual({ slow: slow(7, 10), unanswered: 6 })
      expect(await page('control', 'two')).toEqual({ slow: slow(3, 5), unanswered: 3 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('still mails the others once when one member is suspended between the claim and the read', async () => {
    await workspace('faulty', [
      ['f-owner', 'OWNER', 'en'],
      ['f-sales', 'SALES', 'en'],
      ['f-editor', 'EDITOR', 'en'],
      ['f-viewer', 'VIEWER', 'zh-CN'],
    ])
    await workspace('steady', [['s-owner', 'OWNER', 'en']])
    await inquiry('faulty', null, 3)
    const real = worker()
    let suspended = false
    const asTenant = (async (ctx: Parameters<typeof real.asTenant>[0], fn: Parameters<typeof real.asTenant>[1]) => {
      if (!suspended && ctx.tenantId === tenants.faulty && 'userId' in ctx && ctx.userId === users['f-sales']) {
        suspended = true
        await sql("UPDATE membership SET status = 'SUSPENDED' WHERE tenant_id = $1 AND user_id = $2", [tenants.faulty, users['f-sales']])
      }
      return real.asTenant(ctx, fn)
    }) as typeof real.asTenant
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await sendDueWeeklyReports({ ...real, asTenant }, MONDAY_9)
    log.mockRestore()

    expect(suspended).toBe(true)
    const recipients = () =>
      mailsOf('faulty')
        .map((m) => m.to[0])
        .sort()
    const others = ['f-editor@example.test', 'f-owner@example.test', 'f-viewer@example.test']
    expect(recipients()).toEqual(others)
    expect(mailTo('faulty', 'f-owner')).toMatch(/^New inquiries: 1$/m)
    expect(mailsOf('steady')).toHaveLength(1)
    expect(result.sent).toBe(4)
    const reports = () =>
      sql<{ status: string; sent: boolean }>(
        'SELECT status, sent_at IS NOT NULL AS sent FROM weekly_report WHERE tenant_id = ANY ($1::uuid[]) ORDER BY tenant_id',
        [[tenants.faulty, tenants.steady]],
      )
    const sentTwice = [
      { status: 'SENT', sent: true },
      { status: 'SENT', sent: true },
    ]
    expect(await reports()).toEqual(sentTwice)

    // 同一个周一再跑：一封也不再发，哪怕已经过了一小时的重试间隔
    const before = mails.length
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE weekly_report DISABLE TRIGGER USER')
      await tx.query("UPDATE weekly_report SET updated_at = now() - interval '2 hours'")
      await tx.query('ALTER TABLE weekly_report ENABLE TRIGGER USER')
    })
    expect(await sendDueWeeklyReports(worker(), new Date(MONDAY_9.getTime() + 2 * 3_600_000))).toEqual({ sent: 0, failed: 0, mail: true })
    expect(mails).toHaveLength(before)
    expect(recipients()).toEqual(others)
    expect(await reports()).toEqual(sentTwice)
  })

  it('writes the response time and suggestion in the language of each recipient', () => {
    expect(mailTo('scoped', 'finance')).toContain(zhCN.suggestions.items.slowReplies.advice)
    expect(mailTo('scoped', 'finance')).not.toContain('First response time')
    expect(mailTo('scoped', 'four')).not.toContain('首次响应')
  })
})
