// E1-11: duties and import taxes are never calculated, but the document must say who bears them under its trade term.
// Real PDF route, migrations and `admin` database entry; only the session is controlled.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as pdfRoute } from '@/app/api/merchant/quotes/[quoteId]/pdf/route'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'

const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const owner = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const outsider = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }

describe('duty responsibility on the quote PDF', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  const download = (id: string, kind = 'quote') =>
    pdfRoute(new Request(`https://admin.neutral-host.test/api/merchant/quotes/${id}/pdf?kind=${kind}&download=1`), {
      params: Promise.resolve({ quoteId: id }),
    })
  /** Text in reading order: Latin runs are literal strings, CJK runs are UTF-16BE hex; one BT…ET block is one line */
  async function pdfText(id: string, kind?: string): Promise<string> {
    const res = await download(id, kind)
    expect(res.status).toBe(200)
    const raw = Buffer.from(await res.arrayBuffer()).toString('latin1')
    return [...raw.matchAll(/BT (.*?) ET$/gm)]
      .map(([, block = '']) =>
        [...block.matchAll(/\(((?:\\.|[^\\)])*)\) Tj|<([0-9A-F]+)> Tj/g)]
          .map(([, latin, hex]) =>
            hex ? (hex.match(/.{4}/g) ?? []).map((u) => String.fromCharCode(Number.parseInt(u, 16))).join('') : (latin ?? '').replace(/\\(.)/g, '$1'),
          )
          .join(''),
      )
      .join('\n')
  }
  const draft = async (incoterm: 'EXW' | 'FCA' | 'FOB' | 'CIF' | 'DAP' | 'DDP' | null, locale = 'en') =>
    (
      await createMerchantQuoteDraft(db, owner, {
        currency: 'USD',
        locale,
        incoterm,
        lines: [{ description: 'Brass valve', quantity: '500', unitPriceMinor: '420' }],
      })
    ).id
  /** Who the document names as bearing import duties: the party nearest to "import duties" in that sentence */
  const dutyBearer = (text: string): string => {
    const sentence =
      text
        .replace(/^Seller: .*$/m, '')
        .replace(/\s+/g, ' ')
        .split(/(?<=\.) /)
        .find((s) => /import dut/i.test(s) && !/not calculate/i.test(s)) ?? ''
    const [before = '', after = ''] = sentence.split(/import dut/i)
    return (before.match(/\b(buyer|seller)\b/gi)?.at(-1) ?? after.match(/\b(buyer|seller)\b/i)?.[0] ?? 'nobody').toLowerCase()
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    ctx.session = owner
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','quote-a','Acme Lighting','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','quote-b','Other Co','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${owner.userId}','owner@a.example.test','o'), ('${outsider.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantA}','${owner.userId}','OWNER'), ('${tenantB}','${outsider.userId}','OWNER');`)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it.each(['EXW', 'FCA', 'FOB', 'CIF', 'DAP'] as const)('%s: the buyer bears import duties', async (term) => {
    expect(dutyBearer(await pdfText(await draft(term)))).toBe('buyer')
  })

  it('DDP: the seller bears import duties', async () => {
    expect(dutyBearer(await pdfText(await draft('DDP')))).toBe('seller')
  })

  it('the proforma invoice carries the same line and the total is unchanged', async () => {
    const text = await pdfText(await draft('FOB'), 'pi')
    expect(dutyBearer(text)).toBe('buyer')
    expect(text).toContain('Total: USD 2,100.00')
  })

  it('a Chinese document says it in Chinese', async () => {
    const fob = (await pdfText(await draft('FOB', 'zh-CN'))).replace(/\s+/g, '')
    expect(fob).toMatch(/(买方|买家)[^。]*进口关税/)
    const ddp = (await pdfText(await draft('DDP', 'zh-CN'))).replace(/\s+/g, '')
    expect(ddp).toMatch(/(卖方|卖家)[^。]*进口关税/)
    expect(ddp).not.toMatch(/买方|买家/)
  })

  it('says nothing about duties when no trade term is set', async () => {
    expect(await pdfText(await draft(null))).not.toMatch(/dut(y|ies)/i)
  })

  it('another workspace cannot read the document', async () => {
    const id = await draft('FOB')
    ctx.session = outsider
    expect((await download(id)).status).toBe(404)
    ctx.session = owner
  })
})
