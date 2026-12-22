// E1-QUOTE-INCOTERM-PLACE：报价草稿、修订版本快照与中英 HTML/纯文本预览保留贸易术语指定地点（不串单、防 XSS、未填不推断）
import { randomBytes, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { type QuoteLineItem, renderQuoteIncotermPreview } from '../src/index.ts'
import { createPayoutAndQuotesHandlers } from '../src/payout-and-quotes.ts'
import { createTradePaymentsStore } from '../src/store.ts'

const owner: TenantContext = {
  tenantId: randomUUID(),
  userId: 'synthetic-owner',
  membershipId: 'test-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'incoterm-place-req',
  ip: null,
  country: 'US',
}

const baseLine: QuoteLineItem = {
  sku: 'LAMP-DAP-01',
  description: 'Synthetic pendant fixture',
  quantity: 2,
  unitPriceMinor: 12_500,
}

async function createFixture() {
  const audits: AuditEntry[] = []
  const store = createTradePaymentsStore({
    get paymentAdapter(): never {
      throw new Error('Draft-only fixture must not invoke payment adapter')
    },
    now: () => new Date('2031-06-01T10:00:00Z'),
    signingSecret: randomBytes(32).toString('hex'),
    audit: {
      async record(entry) {
        audits.push(entry)
      },
    },
  })
  const service = createPayoutAndQuotesHandlers(store)
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Synthetic Exporter Ltd.',
    maskedAccountDisplay: '****1234',
    ownerConsented: true,
    stepUpVerified: true,
  })
  const draft = (incotermPlace?: string, lines: readonly QuoteLineItem[] = [baseLine], ctx = owner) =>
    service.createQuoteDraft(ctx, {
      inquiryId: 'inq-dap-place',
      currency: 'USD',
      incoterm: 'DAP',
      ...(incotermPlace !== undefined ? { incotermPlace } : {}),
      validUntilIso: '2031-06-15T10:00:00Z',
      payoutAccountId: account.id,
      lines,
    })
  return { draft, revise: service.reviseQuote, approve: service.approveAndSendQuote, quotes: store.quotesById, audits }
}

async function expectErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise
    throw new Error(`Expected AppError(${expectedCode}) but resolved`)
  } catch (err) {
    if (err instanceof AppError) {
      expect(err.code).toBe(expectedCode)
      return
    }
    throw err
  }
}

describe('E1-QUOTE-INCOTERM-PLACE 贸易术语指定地点', () => {
  it('两份同为 DAP 地点不同的草稿与未填对照，修订后各版快照及中英 HTML/纯文本预览不串单且不推断', async () => {
    const { draft, revise, quotes, audits } = await createFixture()

    const qRotterdamV1 = await draft('  Port of Rotterdam, Terminal 3  ')
    const qHamburgV1 = await draft('Hamburg HafenCity Warehouse B')
    const qUnsetV1 = await draft(undefined)

    expect(qRotterdamV1.incoterm).toBe('DAP')
    expect(qRotterdamV1.incotermPlace).toBe('Port of Rotterdam, Terminal 3')
    expect(qHamburgV1.incoterm).toBe('DAP')
    expect(qHamburgV1.incotermPlace).toBe('Hamburg HafenCity Warehouse B')
    expect(qUnsetV1.incoterm).toBe('DAP')
    expect(Object.hasOwn(qUnsetV1, 'incotermPlace')).toBe(false)

    // 修改行项目生成 v2
    const qRotterdamV2 = await revise(owner, qRotterdamV1.id, [{ ...baseLine, quantity: 5 }])
    const qHamburgV2 = await revise(owner, qHamburgV1.id, [{ ...baseLine, quantity: 10 }])
    const qUnsetV2 = await revise(owner, qUnsetV1.id, [{ ...baseLine, quantity: 1 }])

    // 历史快照保留各自地点且状态正确标记 SUPERSEDED
    expect(isDeepStrictEqual(quotes.get(qRotterdamV1.id), { ...qRotterdamV1, status: 'SUPERSEDED' })).toBe(true)
    expect(isDeepStrictEqual(quotes.get(qHamburgV1.id), { ...qHamburgV1, status: 'SUPERSEDED' })).toBe(true)
    expect(isDeepStrictEqual(quotes.get(qUnsetV1.id), { ...qUnsetV1, status: 'SUPERSEDED' })).toBe(true)

    expect(qRotterdamV2.incotermPlace).toBe('Port of Rotterdam, Terminal 3')
    expect(qRotterdamV2.totalAmountMinor).toBe(62_500)
    expect(qHamburgV2.incotermPlace).toBe('Hamburg HafenCity Warehouse B')
    expect(qHamburgV2.totalAmountMinor).toBe(125_000)
    expect(Object.hasOwn(qUnsetV2, 'incotermPlace')).toBe(false)
    expect(qUnsetV2.totalAmountMinor).toBe(12_500)

    // 中英文 HTML 与纯文本预览互不串单
    for (const q of [qRotterdamV1, qRotterdamV2]) {
      const zh = renderQuoteIncotermPreview(q, 'zh-CN')
      const en = renderQuoteIncotermPreview(q, 'en')
      expect(zh.html).toContain('DAP — Port of Rotterdam, Terminal 3')
      expect(zh.plainText).toContain('贸易术语: DAP — Port of Rotterdam, Terminal 3')
      expect(zh.html).not.toContain('Hamburg')
      expect(en.html).toContain('DAP — Port of Rotterdam, Terminal 3')
      expect(en.plainText).toContain('Incoterm: DAP — Port of Rotterdam, Terminal 3')
      expect(en.plainText).not.toContain('Hamburg')
    }

    for (const q of [qHamburgV1, qHamburgV2]) {
      const zh = renderQuoteIncotermPreview(q, 'zh-CN')
      const en = renderQuoteIncotermPreview(q, 'en')
      expect(zh.html).toContain('DAP — Hamburg HafenCity Warehouse B')
      expect(zh.plainText).not.toContain('Rotterdam')
      expect(en.html).toContain('DAP — Hamburg HafenCity Warehouse B')
      expect(en.plainText).not.toContain('Rotterdam')
    }

    for (const q of [qUnsetV1, qUnsetV2]) {
      const zh = renderQuoteIncotermPreview(q, 'zh-CN')
      const en = renderQuoteIncotermPreview(q, 'en')
      expect(zh.incotermDisplay).toBe('DAP')
      expect(en.incotermDisplay).toBe('DAP')
      expect(zh.html).not.toContain('Rotterdam')
      expect(en.plainText).not.toContain('Hamburg')
    }

    const createdAudits = audits.filter((a) => a.action === 'quote.created')
    expect(createdAudits).toHaveLength(3)
    expect(createdAudits[0]?.metadata?.incotermPlace).toBe('Port of Rotterdam, Terminal 3')
    expect(createdAudits[1]?.metadata?.incotermPlace).toBe('Hamburg HafenCity Warehouse B')
    expect(Object.hasOwn(createdAudits[2]?.metadata ?? {}, 'incotermPlace')).toBe(false)
  })

  it('校验长度边界（去两端空格后 1..200 Unicode 码点）、拒绝空串/超长/控制字符/非字符串', async () => {
    const { draft } = await createFixture()

    const max200 = '港'.repeat(199) + '📦'
    const okMax = await draft(`  ${max200}  `)
    expect(okMax.incotermPlace).toBe(max200)

    await expectErrorCode(draft(''), 'validation_failed')
    await expectErrorCode(draft('   \t\u3000  '), 'validation_failed')
    await expectErrorCode(draft('港'.repeat(201)), 'validation_failed')
    await expectErrorCode(draft('Port\nLine2'), 'validation_failed')
    await expectErrorCode(draft('Port\x00Null'), 'validation_failed')
    // @ts-expect-error runtime guard for non-string input
    await expectErrorCode(draft(12345), 'validation_failed')
  })

  it('HTML 预览对指定地点执行严格 HTML 转义以防 XSS', async () => {
    const { draft } = await createFixture()
    const payload = '<script>alert("xss")</script> & Terminal \'B\''
    const quote = await draft(payload)
    expect(quote.incotermPlace).toBe(payload)

    const zh = renderQuoteIncotermPreview(quote, 'zh-CN')
    const en = renderQuoteIncotermPreview(quote, 'en')
    for (const preview of [zh, en]) {
      expect(preview.html).not.toContain('<script>')
      expect(preview.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Terminal &#39;B&#39;')
    }
  })

  it('沿用原有权限规则，不改变审批与金额逻辑', async () => {
    const { draft, approve } = await createFixture()
    const viewer: TenantContext = { ...owner, role: 'VIEWER' }
    await expectErrorCode(draft('Port of Felixstowe', [baseLine], viewer), 'forbidden')

    const created = await draft('Port of Felixstowe')
    expect(created.totalAmountMinor).toBe(25_000)
    expect(created.status).toBe('DRAFT')
    await expectErrorCode(approve(viewer, created.id), 'forbidden')
    const sent = await approve(owner, created.id)
    expect(sent.status).toBe('SENT')
    expect(sent.incotermPlace).toBe('Port of Felixstowe')
  })
})
