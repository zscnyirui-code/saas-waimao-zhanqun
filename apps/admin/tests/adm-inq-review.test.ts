// ADM-INQ 预审修复的变异测试（规格 docs/engineering/adm-inq-spec.md 第 C 节；A 节 1、7）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据用库所有者连接切到 app_platform；被测函数只拿 t.db。
//
// 假设：
// - VIEWER 在权限矩阵里带 redact_contact（规格 A 节“只读隐藏联系方式”）。
// - 每条用例用独立租户和带随机后缀的邮箱、姓名，互不干扰。
// - csvCell 已从 src/server/inquiries.ts 导出；另用 exportInquiriesCsv 端到端断言一次分号转义与公式注入。

import { randomBytes, randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { csvCell, exportInquiriesCsv, listInquiries } from '../src/server/inquiries.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Session = { tenantId: string; userId: string }

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Org {
  tenantId: string
  owner: Session
}

async function seedOrg(): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `inqr-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
  })
  return { tenantId, owner: { tenantId, userId: ownerId } }
}

async function addMember(org: Org, role: 'VIEWER' | 'SALES' | 'ADMIN'): Promise<Session> {
  const userId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tag}@example.com`, `成员-${tag}`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [org.tenantId, userId, role])
  })
  return { tenantId: org.tenantId, userId }
}

async function seedInquiry(org: Org, o: { name: string; company: string; email: string; subject: string; phone?: string }): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country, language, subject, message, status, received_at)
       VALUES ($1, $2, 'WEB_FORM', $3, $4, $5, $6, 'US', 'en', $7, 'Please quote 1000 pcs.', 'NEW', now() - interval '10 minutes')`,
      [id, org.tenantId, o.name, o.email, o.phone ?? '+84 912 345 678', o.company, o.subject],
    ),
  )
  return id
}

// ---------------------------------------------------------------- C1 隐藏联系方式的角色不能按邮箱搜

describe('C1 redact_contact 角色的 q 不匹配邮箱', () => {
  async function setup() {
    const org = await seedOrg()
    const viewer = await addMember(org, 'VIEWER')
    const tag = randomBytes(4).toString('hex')
    const local = `zq${tag}secret`
    const domain = `hidden${tag}.example`
    const email = `${local}@${domain}`
    const name = `Alice${tag} Buyer`
    const company = `Corp${tag} Ltd`
    const subject = `Topic${tag} lamps`
    const id = await seedInquiry(org, { name, company, email, subject })
    return { org, viewer, tag, local, domain, email, name, company, subject, id }
  }

  it('VIEWER 用完整邮箱、邮箱片段、域名、@域名 搜索都得 0 条，且不泄露 total', async () => {
    const s = await setup()
    for (const q of [s.email, s.local, `${s.tag}secret`, s.domain, `@${s.domain}`, `${s.local}@`]) {
      const r = await listInquiries(t.db, s.viewer, { q })
      expect(r.total, `q=${q}`).toBe(0)
      expect(r.items, `q=${q}`).toEqual([])
    }
  })

  it('VIEWER 的邮箱搜索大小写变体也得 0 条', async () => {
    const s = await setup()
    const r = await listInquiries(t.db, s.viewer, { q: s.email.toUpperCase() })
    expect(r.total).toBe(0)
  })

  it('同样的 q 对 OWNER 能搜到这条询盘（证明不是数据问题）', async () => {
    const s = await setup()
    for (const q of [s.email, s.local, s.domain, `@${s.domain}`]) {
      const r = await listInquiries(t.db, s.org.owner, { q })
      expect(r.total, `q=${q}`).toBe(1)
      expect(r.items.map((i) => i.id)).toEqual([s.id])
      expect(r.items[0]?.buyerEmail).toBe(s.email)
    }
  })

  it('不隐藏联系方式的 SALES、ADMIN 也能按邮箱搜到', async () => {
    const s = await setup()
    for (const role of ['SALES', 'ADMIN'] as const) {
      const m = await addMember(s.org, role)
      const r = await listInquiries(t.db, m, { q: s.domain })
      expect(r.total, role).toBe(1)
    }
  })

  it('VIEWER 按买家姓名、公司、标题仍能搜到，且联系方式被隐藏', async () => {
    const s = await setup()
    for (const q of [s.name, `Alice${s.tag}`, s.company, s.subject, `Topic${s.tag}`]) {
      const r = await listInquiries(t.db, s.viewer, { q })
      expect(r.total, `q=${q}`).toBe(1)
      expect(r.items.map((i) => i.id)).toEqual([s.id])
      expect(r.items[0]?.buyerEmail).toBeNull()
      expect(r.items[0]?.buyerPhone).toBeNull()
    }
  })

  it('邮箱片段恰好也出现在姓名里时，VIEWER 靠姓名命中（只排除邮箱列，不是整体禁用 q）', async () => {
    const org = await seedOrg()
    const viewer = await addMember(org, 'VIEWER')
    const tag = randomBytes(4).toString('hex')
    const id = await seedInquiry(org, { name: `Bob mk${tag}`, company: 'X Ltd', email: `mk${tag}@mail.example`, subject: 'hello' })
    const r = await listInquiries(t.db, viewer, { q: `mk${tag}` })
    expect(r.items.map((i) => i.id)).toEqual([id])
  })

  it('跨租户：B 的 VIEWER、OWNER 用 A 询盘的姓名或邮箱搜都得 0 条', async () => {
    const s = await setup()
    const b = await seedOrg()
    const bViewer = await addMember(b, 'VIEWER')
    for (const sess of [bViewer, b.owner]) {
      for (const q of [s.name, s.email, s.domain]) {
        const r = await listInquiries(t.db, sess, { q })
        expect(r.total, `q=${q}`).toBe(0)
      }
    }
  })
})

// ---------------------------------------------------------------- CSV 单元格

describe('csvCell：RFC 4180 转义（含分号）与公式注入防护', () => {
  it('普通值原样输出', () => {
    expect(csvCell('hello')).toBe('hello')
    expect(csvCell('John Buyer')).toBe('John Buyer')
    expect(csvCell(42)).toBe('42')
  })

  it('null / undefined 输出空串', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
  })

  it('含分号加双引号（预审 P1）', () => {
    expect(csvCell('a;b')).toBe('"a;b"')
    expect(csvCell('led;solar')).toBe('"led;solar"')
  })

  it('含逗号加双引号', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
  })

  it('含双引号：加双引号并把引号翻倍', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('"')).toBe('""""')
  })

  it('含换行（\\n、\\r\\n、中间的 \\r）加双引号', () => {
    expect(csvCell('a\nb')).toBe('"a\nb"')
    expect(csvCell('a\r\nb')).toBe('"a\r\nb"')
    expect(csvCell('a\rb')).toBe('"a\rb"')
  })

  it('以 = + - @ 开头的值前加单引号', () => {
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('+84 912')).toBe("'+84 912")
    expect(csvCell('-2')).toBe("'-2")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
  })

  it('以制表符、回车开头的值前加单引号（回车开头还要加双引号）', () => {
    expect(csvCell('\tx')).toBe("'\tx")
    expect(csvCell('\rx')).toBe('"\'\rx"')
  })

  it('公式注入与转义叠加：先加单引号，再整体加双引号并翻倍引号', () => {
    expect(csvCell('=HYPERLINK("http://e.example","x")')).toBe('"\'=HYPERLINK(""http://e.example"",""x"")"')
    expect(csvCell('=1;=2')).toBe('"\'=1;=2"')
    expect(csvCell('@a,b')).toBe('"\'@a,b"')
  })

  it('分号后面藏公式的值整体加引号，不让分号地区的 Excel 切出以 = 开头的新单元格', () => {
    const out = csvCell('ok;=cmd|calc')
    expect(out).toBe('"ok;=cmd|calc"')
  })

  it('不在开头的 = + - @ 不加单引号', () => {
    expect(csvCell('a=b')).toBe('a=b')
    expect(csvCell('x-y@z')).toBe('x-y@z')
  })

  it('Date 输出 ISO 8601', () => {
    const d = new Date('2026-12-03T01:02:03.000Z')
    expect(csvCell(d)).toBe('2026-12-03T01:02:03.000Z')
  })
})

describe('exportInquiriesCsv 端到端：分号与公式注入', () => {
  it('标题含分号、姓名以 = 开头、电话以 + 开头时按规则转义', async () => {
    const org = await seedOrg()
    const tag = randomBytes(4).toString('hex')
    await seedInquiry(org, {
      name: `=cmd${tag}`,
      company: 'A, B "C"',
      email: `e${tag}@x.example`,
      subject: `lamps;=evil${tag}`,
      phone: '+84 111',
    })
    const { csv, rows } = await exportInquiriesCsv(t.db, org.owner, {}, { reverified: true })
    expect(rows).toBe(1)
    expect(csv).toContain(`'=cmd${tag}`)
    expect(csv).not.toMatch(new RegExp(`(^|[,;\\n])=cmd${tag}`))
    expect(csv).toContain(`"lamps;=evil${tag}"`)
    expect(csv).toContain('"A, B ""C"""')
    expect(csv).toContain("'+84 111")
  })
})
