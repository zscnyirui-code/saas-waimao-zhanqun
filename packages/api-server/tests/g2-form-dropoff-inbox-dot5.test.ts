// G2-05 / G4-03: two inbox conversations can represent more than two accepted forms.
// Compare the high-dropoff warning with the lower bar for evidence-based weekly advice.
import { randomUUID } from 'node:crypto'
import type { InquiryRecord } from '@platform/crm-inquiries'
import { createGrowthCalendarAndAnalyticsPro, createMediaStudioAndOpsPanoramaSuite } from '@platform/growth-ops'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

const dayIso = '2026-12-13'
const now = () => new Date(dayIso + 'T08:30:00.000Z')
async function merchant() {
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, adapters } = runtime
  if (adapters.profile !== 'local' || !adapters.mail.sandbox || !adapters.payment.sandbox || !adapters.social.sandbox) throw new Error('Local fixture required')
  const ip = '192.0.2.28'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@studio.example' })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected local registration')
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    userId: randomUUID(),
    tenantName: 'Studio Lamps',
    tenantSlug: 'studio-lamps',
    idempotencyKey: randomUUID(),
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { userId, tenantId, locale: 'en' } : null) })
  async function rpc<T>(name: string, input: unknown = {}) {
    const response = await server.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const body = (await response.json()) as { ok: boolean; data: T }
    if (response.status !== 200 || !body.ok) throw new Error(name + ': ' + JSON.stringify(body))
    return body.data
  }
  const inbox = () => rpc<InquiryRecord[]>('inquiries.list', { includeSpam: false })
  const address = (buyer: string) => buyer.toLowerCase() + '@fixtures.example'
  for (const buyer of ['Anna', 'Ben']) await adapters.mail.addSuppression(tenantId, address(buyer))
  const submit = (buyer: string, idempotencyKey: string, message: string) =>
    runtime.crmInquiries.submitInquiry({
      tenantId,
      idempotencyKey,
      message,
      entryKind: 'CONTACT_FORM',
      buyerName: buyer,
      buyerEmail: address(buyer),
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '192.0.2.45',
      resolvedCountryCode: 'DE',
    })
  return { runtime, tenantId, inbox, submit }
}

// Snapshot input is explicit. There is no browser counter or background synchronizer.
// Only this fixture's accepted CONTACT_FORM submissions appear in the fresh inbox.
function diagnose(tenantId: string, rows: InquiryRecord[]) {
  const analytics = createGrowthCalendarAndAnalyticsPro({ now })
  const suite = createMediaStudioAndOpsPanoramaSuite()
  analytics.recordFunnelStep(tenantId, 'INQUIRY_FORM_START', 5)
  for (const row of rows) analytics.recordFunnelStep(tenantId, 'INQUIRY_SUBMITTED', row.mergedSubmissionCount)
  const { countsByStep } = analytics.getSevenStepFunnelReport(tenantId, dayIso)
  const formStarts = countsByStep.INQUIRY_FORM_START
  const formSubmits = countsByStep.INQUIRY_SUBMITTED
  const findings = suite.diagnoseFunnelDropoff({ pageBounceRatesBps: {}, formStarts, formSubmits })
  function formAdvice(locale: 'en' | 'zh-CN') {
    const { recommendations } = analytics.generateActionableWeeklyReport({ dayIso, tenantId, locale })
    return recommendations.filter((row) => row.code === 'OPTIMIZE_INQUIRY_FORM_FRICTION')
  }
  return { formStarts, formSubmits, findings, zh: formAdvice('zh-CN'), en: formAdvice('en') }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('clears the 60% form-dropoff alert on a merged follow-up, not on a duplicate delivery', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Local inbox only')
  })
  vi.stubGlobal('fetch', outbound)
  const { runtime, tenantId, inbox, submit } = await merchant()
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model expected'))
  const initial = () => submit('Anna', 'station-lamp', 'Please quote your desk lamps in white for our office.')
  const extra = () => submit('Anna', 'desk-bracket', 'Can the order include a mounting clamp for each desk?')
  const a = await initial()
  const b = await submit('Ben', 'reading-lamp', 'Can you include warm white reading lamps in your catalogue?')
  expect([a.deduplicated, b.deduplicated]).toEqual([false, false])
  expect(a.inquiry.id).not.toBe(b.inquiry.id)

  async function check(total: 2 | 3, completion: 40 | 60) {
    const rows = await inbox()
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.id === a.inquiry.id)).toMatchObject({ tenantId, status: 'NEW', mergedSubmissionCount: total - 1 })
    expect(rows.find((row) => row.id === b.inquiry.id)).toMatchObject({ tenantId, status: 'NEW', mergedSubmissionCount: 1 })
    const result = diagnose(tenantId, rows)
    expect(result).toMatchObject({ formStarts: 5, formSubmits: total })
    expect(result.zh).toMatchObject([
      { dataEvidence: `表单开启 5 次，提交询盘 ${total} 次（转化率 ${completion}%）`, actionText: expect.stringContaining('精简询盘表单非必填字段') },
    ])
    expect(result.en).toMatchObject([
      {
        dataEvidence: `Inquiry form started 5 times with ${total} submissions (${completion}% completion)`,
        actionText: expect.stringContaining('optional inquiry form fields'),
      },
    ])
    return result
  }
  const threshold = await check(2, 40)
  expect(threshold.findings).toMatchObject([
    { kind: 'FORM_ABANDONMENT_SPIKE', target: 'INQUIRY_FORM', suggestionZh: expect.stringMatching(/60\.0%.*开启 5 次仅提交 2 次.*精简非必填字段/) },
  ])
  expect(await initial()).toMatchObject({ deduplicated: true, inquiry: { id: a.inquiry.id } })
  expect(await check(2, 40)).toEqual(threshold)
  expect(await extra()).toMatchObject({ deduplicated: false, inquiry: { id: a.inquiry.id, mergedSubmissionCount: 2 } })
  const improved = await check(3, 60)
  expect(improved.findings).toEqual([])
  expect(await extra()).toMatchObject({ deduplicated: true, inquiry: { id: a.inquiry.id } })
  expect(await check(3, 60)).toEqual(improved)
  expect(runtime.adapters.mail.listInboxForTenant(tenantId)).toEqual([])
  expect(model).not.toHaveBeenCalled()
  expect(outbound).not.toHaveBeenCalled()
})
