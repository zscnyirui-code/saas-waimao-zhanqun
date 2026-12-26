// G4-01 / G4-03 / G4-05：周一发出的周报邮件要带建议（与后台页面同一套规则、文字和依据）、首次响应时间、热门产品和社媒访问。
// 建议按收件人自己的权限给，按发送时刻往前算；数据不够就不写；别的工作区的数字不会混进来；重跑不会再发。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/app/analytics/weekly/messages.en.json'
import zhCN from '@/app/analytics/weekly/messages.zh-CN.json'
import { sendDueWeeklyReports } from '@/server/weekly-report-send'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

// 2026-12-21 是周一；工作区用默认时区 Asia/Kuala_Lumpur（UTC+8），周报覆盖 12 月 14 日至 20 日
const MONDAY_9 = new Date('2026-12-21T01:00:00Z')
type Key = keyof typeof en.suggestions.items
const line = (copy: typeof en | typeof zhCN, key: Key, value: number, total: number) => ({
  advice: copy.suggestions.items[key].advice,
  basis: copy.suggestions.items[key].basis.replace('{value}', String(value)).replace('{total}', String(total)),
})

describe('Monday weekly report mail content', () => {
  let tdb: TestDb
  const tenants: Record<string, string> = {}
  const mails: { to: string[]; subject: string; text: string }[] = []
  let first: Awaited<ReturnType<typeof sendDueWeeklyReports>>

  const sql = <T>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const run = () => sendDueWeeklyReports(createEntryDb(tdb.appDriver, 'worker'), MONDAY_9)
  const mailTo = (email: string) => {
    const found = mails.filter((m) => m.to[0] === email)
    expect(found).toHaveLength(1)
    return found[0]?.text ?? ''
  }
  const inquiry = (slug: string, receivedAt: string, repliedAfterHours: number | null, extra: { status?: string; test?: boolean } = {}) =>
    sql(
      `INSERT INTO inquiry (tenant_id, channel, message, buyer_email, status, is_test, received_at, first_replied_at)
       VALUES ($1, 'WEB_FORM', 'Please quote', 'buyer@example.com', $2, $3, $4::timestamptz, $4::timestamptz + make_interval(hours => $5::int))`,
      [tenants[slug], extra.status ?? 'NEW', extra.test ?? false, receivedAt, repliedAfterHours],
    )
  const product = async (slug: string, name: string, key: string) =>
    String(
      (
        await sql<{ id: string }>("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [
          tenants[slug],
          name,
          key,
        ])
      )[0]?.id,
    )
  const views = (slug: string, type: 'PAGE_VIEW' | 'PRODUCT_VIEW', count: number, at: string, channel: string, productId: string | null = null) =>
    sql(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, channel, product_id, occurred_at)
       SELECT $1::uuid, $2, repeat('a', 64), '/', $3, $4::uuid, $5::timestamptz FROM generate_series(1, $6::int)`,
      [tenants[slug], type, channel, productId, at, count],
    )

  beforeAll(async () => {
    tdb = await createTestDb()
    // 固定日期所在月份的事件分区，日后重跑也在
    await tdb.admin.transaction((tx) => tx.query("SELECT analytics_event_create_partition('2026-12-01'::date)"))
    for (const [slug, members] of Object.entries({
      acme: { OWNER: 'en', FINANCE: 'zh-CN', EDITOR: 'en' },
      sparse: { OWNER: 'en' },
      content: { OWNER: 'en', SALES: 'zh-CN' },
      other: { OWNER: 'en' },
    })) {
      const [t] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      tenants[slug] = String(t?.id)
      for (const [role, locale] of Object.entries(members)) {
        const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name, preferred_locale) VALUES ($1, $1, $2) RETURNING id', [
          `${role.toLowerCase()}@${slug}.test`,
          locale,
        ])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenants[slug], u?.id, role])
        if (role !== 'OWNER') await sql('INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by) VALUES ($1, $2, $2)', [tenants[slug], u?.id])
      }
    }

    // acme：发送时已满 24 小时的询盘 3 条，2 条没回复；周日晚那条未满 24 小时，不算。2 个在架产品没有图也没有价。
    await inquiry('acme', '2026-12-15T10:00:00+08:00', null)
    await inquiry('acme', '2026-12-16T10:00:00+08:00', null)
    await inquiry('acme', '2026-12-17T10:00:00+08:00', 1)
    await inquiry('acme', '2026-12-20T20:00:00+08:00', null)
    await product('acme', '甲灯', 'lamp-a')
    await product('acme', '乙灯', 'lamp-b')
    // sparse：只有一条没回复的询盘，不够判断
    await inquiry('sparse', '2026-12-15T10:00:00+08:00', null)

    // content：当周回复用时 1、3、10 小时，中位数 3；垃圾、测试和上一周的都不算
    for (const hours of [1, 3, 10]) await inquiry('content', '2026-12-16T10:00:00+08:00', hours)
    await inquiry('content', '2026-12-16T10:00:00+08:00', 90, { status: 'SPAM' })
    await inquiry('content', '2026-12-16T10:00:00+08:00', 91, { test: true })
    await inquiry('content', '2026-12-10T10:00:00+08:00', 80)
    await inquiry('content', '2026-12-10T10:00:00+08:00', 81)
    const panel = await product('content', '面板灯', 'panel')
    const strip = await product('content', '灯带', 'strip')
    const old = await product('content', '旧款灯', 'old')
    await views('content', 'PRODUCT_VIEW', 2, '2026-12-16T10:00:00+08:00', 'DIRECT', strip)
    await views('content', 'PRODUCT_VIEW', 5, '2026-12-16T10:00:00+08:00', 'DIRECT', panel)
    await views('content', 'PRODUCT_VIEW', 9, '2026-12-10T10:00:00+08:00', 'DIRECT', old)
    await views('content', 'PAGE_VIEW', 4, '2026-12-16T10:00:00+08:00', 'SOCIAL')
    await views('content', 'PAGE_VIEW', 3, '2026-12-16T10:00:00+08:00', 'DIRECT')
    await views('content', 'PAGE_VIEW', 6, '2026-12-10T10:00:00+08:00', 'SOCIAL')
    // other：别的工作区的产品浏览
    await views('other', 'PRODUCT_VIEW', 50, '2026-12-16T10:00:00+08:00', 'DIRECT', await product('other', '别家灯', 'theirs'))

    vi.stubEnv('RESEND_API_KEY', ['fake', 'mail', 'transport'].join('-'))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push(JSON.parse(init.body))
      return { ok: true, json: async () => ({ id: 'fake-message' }) }
    })
    first = await run()
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it("puts the page's suggestions, with the numbers behind them, in the owner's mail", () => {
    expect(first).toEqual({ sent: 7, failed: 0, mail: true })
    const text = mailTo('owner@acme.test')
    expect(text).toContain('New inquiries: 4')
    for (const s of [line(en, 'slowReplies', 2, 3), line(en, 'productsNoImage', 2, 2), line(en, 'productsNoPrice', 2, 2)]) {
      expect(text).toContain(s.advice)
      expect(text).toContain(s.basis)
    }
  })

  it('gives each recipient only suggestions from areas they can open, in their own language', () => {
    // 财务能看询盘，不能看产品
    const finance = mailTo('finance@acme.test')
    const slow = line(zhCN, 'slowReplies', 2, 3)
    expect(finance).toContain(slow.advice)
    expect(finance).toContain(slow.basis)
    for (const copy of [en, zhCN]) expect(finance).not.toContain(copy.suggestions.items.productsNoImage.advice)
    expect(finance).not.toContain(en.suggestions.items.slowReplies.advice)
    // 编辑能看产品，不能看询盘
    const editor = mailTo('editor@acme.test')
    expect(editor).toContain(line(en, 'productsNoImage', 2, 2).basis)
    for (const copy of [en, zhCN]) expect(editor).not.toContain(copy.suggestions.items.slowReplies.advice)
  })

  it('makes up no suggestion for a workspace with too few records and leaks none from another one', () => {
    const text = mailTo('owner@sparse.test')
    expect(text).toContain('New inquiries: 1')
    for (const item of Object.values(en.suggestions.items)) expect(text).not.toContain(item.advice)
  })

  it("reports the week's median first response time without spam, tests or earlier weeks", () => {
    expect(mailTo('owner@content.test')).toMatch(/^First response time[^\n]*\b3(\.0)? hours?\b/m)
    expect(mailTo('sales@content.test')).toMatch(/^首次响应[^\n]*\b3(\.0)? ?小时/m)
    // 没有产生过回复的一周不写这一行
    expect(mailTo('owner@sparse.test')).not.toContain('First response time')
  })

  it("lists the week's most viewed products of this workspace, most viewed first", () => {
    const text = mailTo('owner@content.test')
    expect(text).toContain('Most viewed products')
    expect(text).toMatch(/面板灯[^\n\d]*5[\s\S]*灯带[^\n\d]*2/)
    expect(text).not.toContain('旧款灯')
    expect(text).not.toContain('别家灯')
    // 热门产品接口只放行所有者
    expect(mailTo('sales@content.test')).not.toMatch(/热门产品|面板灯|灯带/)
    expect(mailTo('owner@other.test')).toMatch(/别家灯[^\n\d]*50/)
    expect(mailTo('owner@sparse.test')).not.toContain('Most viewed products')
  })

  it("reports the week's page views that came from social media", () => {
    expect(mailTo('owner@content.test')).toMatch(/^Page views from social media: 4$/m)
    // 流量来源接口只放行所有者；中文写法由 g4-monday-mail-recipient-scope-real-flow.test.ts 核对
    expect(mailTo('sales@content.test')).not.toContain('社媒')
    expect(mailTo('owner@sparse.test')).not.toContain('social media')
  })

  it('sends nothing again when the job runs again the same Monday', async () => {
    const before = mails.length
    expect(before).toBe(7)
    expect(await run()).toEqual({ sent: 0, failed: 0, mail: true })
    expect(mails).toHaveLength(before)
  })

  it('still loads under plain node, the way the server timer runs it', () => {
    const file = pathToFileURL(path.resolve(__dirname, '../src/server/weekly-report-send.ts')).href
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(file)})`], { encoding: 'utf8' })
    expect(res.stderr).not.toContain('ERR_')
    expect(res.status).toBe(0)
  })
})
