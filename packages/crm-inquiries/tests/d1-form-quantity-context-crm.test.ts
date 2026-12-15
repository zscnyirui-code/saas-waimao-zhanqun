// D1-01/06/10/12 & D2-02/07/08 (D1-FORM-QUANTITY-CONTEXT-CRM):
// 单独保留未选品 CONTACT_FORM 的显式有效采购数量与表单来源；同键重放不重复；
// 新键补充不串值、不追挂后选商品；未填不猜，不推断单位/价格/报价；不改默认收集、原文、单品 requestedQuantity 与权限。
// 仅内存合成夹具，无外发。
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type TenantContext } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type InquirySubmissionInput } from '../src/index.ts'

const TENANT_ID = 'tenant-form-qty-crm'
const OTHER_TENANT_ID = 'tenant-other-crm'

function memberCtx(role: TenantContext['role'], userId = `user-${role.toLowerCase()}`, tenantId = TENANT_ID): TenantContext {
  return {
    tenantId,
    userId,
    membershipId: `mem-${userId}`,
    role,
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${userId}`,
    ip: null,
    country: 'DE',
  }
}

function createFixture(initialIso = '2026-12-15T09:00:00.000Z') {
  let nowMs = Date.parse(initialIso)
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.sandbox).toBe(true)
  const sendMailSpy = vi.spyOn(mail, 'sendMail').mockResolvedValue({
    sandbox: true,
    messageId: 'sandbox-msg',
    deduplicated: false,
  })
  const auditEntries: unknown[] = []
  const audit = {
    record: vi.fn(async (entry: unknown) => {
      auditEntries.push(entry)
    }),
  }
  const walletForTenant = () => ({
    available: async () => ({ availableMicros: 0, currency: 'USD' as const }),
    hold: async (): Promise<never> => {
      throw new Error('Unexpected wallet hold')
    },
    charge: async (): Promise<never> => {
      throw new Error('Unexpected wallet charge')
    },
    release: async (): Promise<never> => {
      throw new Error('Unexpected wallet release')
    },
    settle: async (): Promise<never> => {
      throw new Error('Unexpected wallet settle')
    },
  })
  const factsForTenant = () => ({
    getMany: async () => new Map(),
    confirmedFor: async () => [],
  })

  const crm = createCrmInquiriesService({
    mail,
    audit,
    walletForTenant,
    factsForTenant,
    now: () => new Date(nowMs),
  })

  const hub = createNotificationsAndCrmProHub({
    crm,
    mail,
    audit,
    walletForTenant,
    factsForTenant,
    now: () => new Date(nowMs),
    channelSender: async (): Promise<never> => {
      throw new Error('Unexpected outbound channel call')
    },
    outboundWebhookSender: async (): Promise<never> => {
      throw new Error('Unexpected outbound webhook call')
    },
    resolveWebhookHostIps: async (): Promise<never> => {
      throw new Error('Unexpected DNS resolution')
    },
  })

  return {
    crm,
    hub,
    sendMailSpy,
    auditEntries,
    nowIso: () => new Date(nowMs).toISOString(),
    advanceMs: (deltaMs: number) => {
      nowMs += deltaMs
    },
  }
}

function contactSubmission(overrides: Partial<InquirySubmissionInput> & Pick<InquirySubmissionInput, 'idempotencyKey' | 'buyerEmail'>): InquirySubmissionInput {
  return {
    tenantId: TENANT_ID,
    entryKind: 'CONTACT_FORM',
    buyerName: 'Buyer Contact',
    message: 'Hello, we are planning a lighting renovation project.',
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.61',
    resolvedCountryCode: 'DE',
    ...overrides,
  }
}

describe('D1-FORM-QUANTITY-CONTEXT-CRM 未选品 CONTACT_FORM 采购数量上下文独立保留', () => {
  it('为未选品且明填有效正数的 CONTACT_FORM 按对应提交保留数值与表单来源，不设单品 requestedQuantity、不改原文、不推断单位或价格，同键重放不重复', async () => {
    const fx = createFixture()
    const owner = memberCtx('OWNER')

    const t1 = fx.nowIso()
    const subA = contactSubmission({
      idempotencyKey: 'cf-alpha-1',
      buyerName: 'Alice Meyer',
      buyerEmail: 'alice@nord-project.example.test',
      message: 'We need outdoor floodlights for our logistics yard.',
      requestedQuantity: 350,
    })
    const firstA = await fx.crm.submitInquiry(subA)

    fx.advanceMs(30_000)
    const t2 = fx.nowIso()
    const subB = contactSubmission({
      idempotencyKey: 'cf-beta-1',
      buyerName: 'Bob Rossi',
      buyerEmail: 'bob@sud-atelier.example.test',
      message: 'Custom linear profile inquiry for showroom ceiling.',
      requestedQuantity: 12.5,
    })
    const firstB = await fx.crm.submitInquiry(subB)

    expect(firstA.deduplicated).toBe(false)
    expect(firstB.deduplicated).toBe(false)
    expect(firstA.inquiry.id).not.toBe(firstB.inquiry.id)

    // 同键重放（携带篡改数量、空数量或伪造商品）不重复记录、不覆盖原值
    fx.advanceMs(45_000)
    const replayA = await fx.crm.submitInquiry({
      ...subA,
      requestedQuantity: 999,
      productIds: ['TAMPER-SKU'],
    })
    const replayB = await fx.crm.submitInquiry({
      ...subB,
      requestedQuantity: undefined,
    })
    expect(replayA.deduplicated).toBe(true)
    expect(replayB.deduplicated).toBe(true)
    expect(fx.sendMailSpy).toHaveBeenCalledTimes(2)

    const inbox = fx.crm.listMerchantInquiries(owner)
    expect(inbox).toHaveLength(2)

    for (const [orig, replay, expectedQty, expectedIso, expectedMsg, expectedEmail] of [
      [firstA.inquiry, replayA.inquiry, 350, t1, subA.message, subA.buyerEmail],
      [firstB.inquiry, replayB.inquiry, 12.5, t2, subB.message, subB.buyerEmail],
    ] as const) {
      const inboxRow = inbox.find((r) => r.id === orig.id)
      if (!inboxRow) throw new Error(`Missing inquiry ${orig.id} in merchant inbox`)
      for (const row of [orig, replay, inboxRow]) {
        expect(row.buyerEmail).toBe(expectedEmail)
        expect(row.message).toBe(expectedMsg)
        expect(row.productIds).toEqual([])
        expect(row).not.toHaveProperty('requestedQuantity')
        expect(row.intentReasons).toContain('specific_quantity')
        expect(row.formQuantityContexts).toEqual([
          {
            submissionOrder: 1,
            entryKind: 'CONTACT_FORM',
            quantity: expectedQty,
            submittedAtIso: expectedIso,
          },
        ])
        // 严禁推断单位、币种、单价或报价字段
        const ctxKeys = Object.keys(row.formQuantityContexts?.[0] ?? {}).sort()
        expect(ctxKeys).toEqual(['entryKind', 'quantity', 'submissionOrder', 'submittedAtIso'])
      }
    }
  })

  it('短时窗口新键补充不串值、不追挂后选商品；窗口外新询盘互不串单', async () => {
    const fx = createFixture('2026-12-15T10:00:00.000Z')
    const owner = memberCtx('OWNER')
    const buyerEmail = 'procurement@harbor-build.example.test'

    // 第 1 笔：未选品 CONTACT_FORM 明填数量 350
    const t1 = fx.nowIso()
    const s1 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-1',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        message: 'Phase 1 warehouse lighting retrofit.',
        requestedQuantity: 350,
      }),
    )

    // 第 2 笔（+1 分钟，新键）：未选品 CONTACT_FORM 未填数量（即使正文出现数字也不猜）
    fx.advanceMs(60_000)
    const s2 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-2',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        message: 'Target completion before 2027 Q2 across 4 buildings.',
        requestedQuantity: undefined,
      }),
    )
    expect(s2.inquiry.id).toBe(s1.inquiry.id)

    // 第 3 笔（+1 分钟，新键）：未选品 CONTACT_FORM 明填另一数量 120（按提交序号 3 独立保留，不覆盖 350 也不相加）
    fx.advanceMs(60_000)
    const t3 = fx.nowIso()
    const s3 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-3',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        message: 'Phase 2 exterior perimeter poles.',
        requestedQuantity: 120,
      }),
    )
    expect(s3.inquiry.id).toBe(s1.inquiry.id)

    // 第 4 笔（+1 分钟，新键）：买家补选具体商品 SKU-HIGHBAY-1，未填单品数量 -> 绝不能把前序 350/120 追挂到 requestedQuantity
    fx.advanceMs(60_000)
    const s4 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-4',
        entryKind: 'PRODUCT_BUTTON',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        productIds: ['SKU-HIGHBAY-1'],
        requestedQuantity: undefined,
        message: 'Please send IES files for SKU-HIGHBAY-1.',
      }),
    )
    expect(s4.inquiry.id).toBe(s1.inquiry.id)
    expect(s4.inquiry.productIds).toEqual(['SKU-HIGHBAY-1'])
    expect(s4.inquiry).not.toHaveProperty('requestedQuantity')
    expect(s4.inquiry.formQuantityContexts).toEqual([
      { submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: 350, submittedAtIso: t1 },
      { submissionOrder: 3, entryKind: 'CONTACT_FORM', quantity: 120, submittedAtIso: t3 },
    ])

    // 第 5 笔（+1 分钟，新键）：买家针对同款单品 QUOTE_FORM 明填单品数量 48 -> 单品 requestedQuantity=48，未选品表单上下文保持原样不串值
    fx.advanceMs(60_000)
    const s5 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-5',
        entryKind: 'QUOTE_FORM',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        productIds: ['SKU-HIGHBAY-1'],
        requestedQuantity: 48,
        message: 'Please quote 48 units of SKU-HIGHBAY-1.',
      }),
    )
    expect(s5.inquiry.id).toBe(s1.inquiry.id)
    expect(s5.inquiry.requestedQuantity).toBe(48)
    expect(s5.inquiry.formQuantityContexts).toEqual([
      { submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: 350, submittedAtIso: t1 },
      { submissionOrder: 3, entryKind: 'CONTACT_FORM', quantity: 120, submittedAtIso: t3 },
    ])

    // 同键重放第 1 笔与第 3 笔均不产生重复项
    const replay1 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-1',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        message: 'Phase 1 warehouse lighting retrofit.',
        requestedQuantity: 350,
      }),
    )
    const replay3 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'merge-seq-3',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        message: 'Phase 2 exterior perimeter poles.',
        requestedQuantity: 120,
      }),
    )
    expect(replay1.deduplicated).toBe(true)
    expect(replay3.deduplicated).toBe(true)

    // 超过 10 分钟合并窗口后的新询盘（未填数量）绝不继承前序会话的 formQuantityContexts
    fx.advanceMs(15 * 60_000)
    const nextThread = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'next-window-1',
        buyerEmail,
        sourceIpForRateLimit: '192.0.2.71',
        message: 'Separate catalog request next afternoon.',
      }),
    )
    expect(nextThread.inquiry.id).not.toBe(s1.inquiry.id)
    expect(nextThread.inquiry).not.toHaveProperty('formQuantityContexts')
    expect(nextThread.inquiry).not.toHaveProperty('requestedQuantity')

    // 另一会话：首笔未填数量，第 2 笔补填未选品 CONTACT_FORM 数量 95 -> submissionOrder 为 2 而非 1
    const secondBuyer = 'second-buyer@harbor-build.example.test'
    const b1 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'second-buyer-1',
        buyerEmail: secondBuyer,
        sourceIpForRateLimit: '192.0.2.72',
        message: 'Initial general question without quantity.',
      }),
    )
    expect(b1.inquiry).not.toHaveProperty('formQuantityContexts')
    fx.advanceMs(30_000)
    const tb2 = fx.nowIso()
    const b2 = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'second-buyer-2',
        buyerEmail: secondBuyer,
        sourceIpForRateLimit: '192.0.2.72',
        message: 'Follow-up contact form with target volume.',
        requestedQuantity: 95,
      }),
    )
    expect(b2.inquiry.id).toBe(b1.inquiry.id)
    expect(b2.inquiry.formQuantityContexts).toEqual([{ submissionOrder: 2, entryKind: 'CONTACT_FORM', quantity: 95, submittedAtIso: tb2 }])

    const rows = fx.crm.listMerchantInquiries(owner)
    expect(rows).toHaveLength(3)
    expect(rows.find((r) => r.id === s1.inquiry.id)?.formQuantityContexts).toEqual([
      { submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: 350, submittedAtIso: t1 },
      { submissionOrder: 3, entryKind: 'CONTACT_FORM', quantity: 120, submittedAtIso: t3 },
    ])
    expect(rows.find((r) => r.id === nextThread.inquiry.id)).not.toHaveProperty('formQuantityContexts')
    expect(rows.find((r) => r.id === b1.inquiry.id)?.formQuantityContexts).toEqual([
      { submissionOrder: 2, entryKind: 'CONTACT_FORM', quantity: 95, submittedAtIso: tb2 },
    ])
  })

  it('未填不从正文猜测，非正数/非有限数忽略，已选品或非 CONTACT_FORM 入口不写入 formQuantityContexts，且不改摘要/草稿报价/角色权限', async () => {
    const fx = createFixture('2026-12-15T12:00:00.000Z')
    const owner = memberCtx('OWNER')
    const viewer = memberCtx('VIEWER')
    const salesA = memberCtx('SALES', 'sales-a')
    const salesB = memberCtx('SALES', 'sales-b')
    const editor = memberCtx('EDITOR')
    const otherTenantOwner = memberCtx('OWNER', 'other-owner', OTHER_TENANT_ID)

    fx.crm.setAssignmentPolicy(TENANT_ID, {
      mode: 'ROUND_ROBIN',
      salesMemberIds: ['sales-a'],
    })

    // 1) 默认最少收集（仅姓名、邮箱、正文）：正文含 500 pcs、2026、USD 18，未传 requestedQuantity -> 不猜
    const unfilled = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'unfilled-msg-numbers',
        buyerEmail: 'minimal@buyer.example.test',
        sourceIpForRateLimit: '192.0.2.81',
        message: 'Could you share 2026 catalog for 500 pcs around USD 18?',
      }),
    )
    expect(unfilled.inquiry.quarantinedAsSpam).toBe(false)
    expect(unfilled.inquiry).not.toHaveProperty('formQuantityContexts')
    expect(unfilled.inquiry).not.toHaveProperty('requestedQuantity')
    expect(unfilled.inquiry.intentReasons).not.toContain('specific_quantity')

    // 2) 非正数与非有限数一律不记入
    for (const [idx, badQty] of [0, -20, Number.NaN, Number.POSITIVE_INFINITY].entries()) {
      const bad = await fx.crm.submitInquiry(
        contactSubmission({
          idempotencyKey: `bad-qty-${idx}`,
          buyerEmail: `bad-${idx}@buyer.example.test`,
          sourceIpForRateLimit: '192.0.2.82',
          requestedQuantity: badQty,
        }),
      )
      expect(bad.inquiry.quarantinedAsSpam).toBe(false)
      expect(bad.inquiry).not.toHaveProperty('formQuantityContexts')
      expect(bad.inquiry).not.toHaveProperty('requestedQuantity')
      expect(bad.inquiry.intentReasons).not.toContain('specific_quantity')
    }

    // 3) 已选单品（即便是 CONTACT_FORM 或 QUOTE_FORM）走单品 requestedQuantity，不写未选品 formQuantityContexts
    const singleProduct = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'single-sku-contact',
        buyerEmail: 'sku@buyer.example.test',
        sourceIpForRateLimit: '192.0.2.83',
        productIds: ['DESK-LAMP-01'],
        requestedQuantity: 64,
      }),
    )
    expect(singleProduct.inquiry.quarantinedAsSpam).toBe(false)
    expect(singleProduct.inquiry.requestedQuantity).toBe(64)
    expect(singleProduct.inquiry).not.toHaveProperty('formQuantityContexts')

    // 4) 未选品但非 CONTACT_FORM 入口（AI_CHAT_HANDOFF / QUOTE_FORM / STICKY_BAR）不写 CONTACT_FORM 数量上下文
    for (const entryKind of ['QUOTE_FORM', 'AI_CHAT_HANDOFF', 'STICKY_BAR'] as const) {
      const nonContact = await fx.crm.submitInquiry(
        contactSubmission({
          idempotencyKey: `non-cf-${entryKind}`,
          entryKind,
          buyerEmail: `${entryKind.toLowerCase()}@buyer.example.test`,
          sourceIpForRateLimit: '192.0.2.84',
          requestedQuantity: 70,
        }),
      )
      expect(nonContact.inquiry.quarantinedAsSpam).toBe(false)
      expect(nonContact.inquiry).not.toHaveProperty('formQuantityContexts')
      expect(nonContact.inquiry).not.toHaveProperty('requestedQuantity')
    }

    // 5) 垃圾隔离与平台合成探针不产出正常联系表单数量上下文
    const spamInq = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'spam-cf-qty',
        buyerEmail: 'bot@buyer.example.test',
        sourceIpForRateLimit: '192.0.2.85',
        turnstileVerified: false,
        requestedQuantity: 400,
      }),
    )
    expect(spamInq.inquiry.quarantinedAsSpam).toBe(true)
    expect(spamInq.inquiry).not.toHaveProperty('formQuantityContexts')

    const probeInq = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'probe-cf-qty',
        buyerEmail: 'probe@buyer.example.test',
        sourceIpForRateLimit: '192.0.2.85',
        syntheticProbe: true,
        requestedQuantity: 400,
      }),
    )
    expect(probeInq.inquiry).not.toHaveProperty('formQuantityContexts')

    // 6) 正常未选品 CONTACT_FORM 明填 260：核验摘要不捏造单位、草稿不捏造价格/交期、既有角色权限与跨租户隔离保持不变
    const validIso = fx.nowIso()
    const valid = await fx.crm.submitInquiry(
      contactSubmission({
        idempotencyKey: 'valid-cf-260',
        buyerName: 'Clara Fischer',
        buyerEmail: 'clara@fischer-bau.example.test',
        buyerPhone: '+491701112233',
        companyName: 'Fischer Bau GmbH',
        sourceIpForRateLimit: '192.0.2.86',
        message: 'Please share general brochure for our upcoming terminal project.',
        requestedQuantity: 260,
      }),
    )
    expect(valid.inquiry.quarantinedAsSpam).toBe(false)
    expect(valid.inquiry.formQuantityContexts).toEqual([{ submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: 260, submittedAtIso: validIso }])

    const summary = fx.hub.summarizeAndDetectInquiryLanguage(salesA, valid.inquiry.id)
    expect(summary.mentionedQuantities).toEqual([])

    const draft = await fx.crm.draftFactBoundReply(salesA, {
      inquiryId: valid.inquiry.id,
      referencedFactIds: [],
      templateBody: 'Our unit price is USD 20 and lead time is 15 days.',
    })
    expect(draft.draftText).toContain('Our unit price is [PRICE] and lead time is [LEAD_TIME].')
    expect(draft.draftText).not.toContain('260')

    // OWNER 可读回完整联系信息与表单数量上下文
    const ownerRow = fx.crm.listMerchantInquiries(owner).find((r) => r.id === valid.inquiry.id)
    expect(ownerRow?.companyName).toBe('Fischer Bau GmbH')
    expect(ownerRow?.formQuantityContexts).toEqual([{ submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: 260, submittedAtIso: validIso }])

    // VIEWER 脱敏联系方式与公司名，但可读回非 PII 的表单数量上下文
    const viewerRow = fx.crm.listMerchantInquiries(viewer).find((r) => r.id === valid.inquiry.id)
    expect(viewerRow).toBeDefined()
    expect(viewerRow?.buyerEmail).toBe('***@***.***')
    expect(viewerRow?.buyerPhone).toBe('***-****-****')
    expect(viewerRow).not.toHaveProperty('companyName')
    expect(viewerRow?.formQuantityContexts).toEqual([{ submissionOrder: 1, entryKind: 'CONTACT_FORM', quantity: 260, submittedAtIso: validIso }])

    // SALES 开启 salesOwnOnly 时仅分配本人可见
    expect(fx.crm.listMerchantInquiries(salesA, { salesOwnOnly: true }).some((r) => r.id === valid.inquiry.id)).toBe(true)
    expect(fx.crm.listMerchantInquiries(salesB, { salesOwnOnly: true })).toEqual([])

    // EDITOR 无 inquiry.view 权限，跨租户隔离为空
    expect(() => fx.crm.listMerchantInquiries(editor)).toThrowError(AppError)
    expect(fx.crm.listMerchantInquiries(otherTenantOwner)).toEqual([])
  })
})
