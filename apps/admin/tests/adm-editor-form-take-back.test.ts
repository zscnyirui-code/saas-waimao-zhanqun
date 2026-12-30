// An owner may take back an inquiry form they added; the page never loses its last one. The real save on a real database.
import { randomBytes, randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertRequiredBlocksKept, irreplaceableIds, requiredBlockIdsOf } from '../src/editor/puck-data.ts'
import { createHomeDraft, loadHomeDraft, saveDraft } from '../src/server/pages.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Tenant {
  tenantId: string
  userId: string
  secondUserId: string
  session: { tenantId: string; userId: string }
  secondSession: { tenantId: string; userId: string }
  siteId: string
}

async function seedTenant(locales: string[] = ['en', 'zh-CN']): Promise<Tenant> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const secondUserId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Locale Co', '多语测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3l-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '同事')`, [secondUserId, `editor-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'EDITOR')`, [tenantId, secondUserId])
    await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, $3, $4::text[])`, [siteId, tenantId, locales[0] ?? 'en', locales])
  })
  return {
    tenantId,
    userId,
    secondUserId,
    session: { tenantId, userId },
    secondSession: { tenantId, userId: secondUserId },
    siteId,
  }
}

const block = (type: string, id: string, extra: object = {}) => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as object), ...extra, id },
})
const page = (...content: unknown[]) => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData
const form = (id: string, extra: object = {}) => block('InquiryForm', id, extra)
const bar = (id: string) => block('InquiryBar', id)
const inside = (id: string, extra: object, ...children: unknown[]) => block('Section', id, { ...extra, children })
const kept = (before: PageData, after: PageData) => {
  try {
    assertRequiredBlocksKept(before, after, requiredBlockIdsOf(before))
    return true
  } catch {
    return false
  }
}

describe('saving', () => {
  it('stores the page after an added form is taken back, and refuses it without the last form', async () => {
    const shop = await seedTenant()
    const { pageId } = await createHomeDraft(t.db, shop.session, shop.siteId, 'en', page(form('own')))
    const store = async (baseVersion: number, data: PageData) => {
      const now = await loadHomeDraft(t.db, shop.session, 'en')
      if (now.status !== 'ok' || !now.page) throw new Error('no page')
      return saveDraft(t.db, shop.session, { pageId, locale: 'en', baseVersion, data, requiredBlockIds: requiredBlockIdsOf(now.page) })
    }
    expect(await store(1, page(form('own'), form('added')))).toEqual({ ok: true, draftVersion: 2 })
    expect(await store(2, page(form('own')))).toEqual({ ok: true, draftVersion: 3 })
    expect(await store(3, page(form('own'), bar('strip')))).toEqual({ ok: true, draftVersion: 4 })
    expect(await store(4, page(form('own')))).toEqual({ ok: true, draftVersion: 5 })
    expect(await store(5, page())).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.stringContaining('own')]) })
    expect(await store(5, page(form('new')))).toMatchObject({ ok: false })
  })
})

describe('what a page keeps', () => {
  const two = page(form('a'), form('b'))

  it('either of two forms may go or be hidden, never both', () => {
    expect(kept(two, page(form('a')))).toBe(true)
    expect(kept(two, page(form('b')))).toBe(true)
    expect(kept(two, page(form('a'), form('b', { hidden: true })))).toBe(true)
    expect(kept(two, page())).toBe(false)
    expect(kept(two, page(form('a', { hidden: true }), form('b', { hidden: true })))).toBe(false)
    expect(kept(two, page(form('a', { hidden: true })))).toBe(false)
  })

  it('a form that is not seen everywhere, or is new, stands in for none', () => {
    expect(kept(two, page(inside('box', { hidden: true }, form('b'))))).toBe(false)
    expect(kept(two, page(form('b', { _devices: { phone: { hide: true } } })))).toBe(false)
    expect(kept(two, page(form('c')))).toBe(false)
  })

  it('a strip may go while a form stays, a form may not go for a strip', () => {
    const both = page(form('a'), bar('strip'))
    expect(kept(both, page(form('a')))).toBe(true)
    expect(kept(both, page(bar('strip')))).toBe(false)
  })

  it('a form never turns into another kind of section', () => {
    expect(kept(two, page(form('a'), block('Spacer', 'b')))).toBe(false)
  })

  it('locks only what nothing stands in for', () => {
    const ids = (data: PageData) => irreplaceableIds(data, requiredBlockIdsOf(data))
    expect(ids(page(form('a')))).toEqual(['a'])
    expect(ids(two)).toEqual([])
    expect(ids(page(form('a'), inside('box', { hidden: true }, form('b'))))).toEqual(['a'])
    expect(ids(page(form('a'), bar('strip')))).toEqual(['a'])
  })
})
