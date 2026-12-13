// A5-08/14: a never-funded merchant keeps receiving inquiries across a manual update.
// The audit records a free channel choice, not delivery. Suppress even the local buyer receipts.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps both original buyer messages visible across two zero-balance releases without calling a model or taking payment', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only in-process requests are expected')
  })
  vi.stubGlobal('fetch', network)
  let now = Date.parse('2026-12-13T10:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const { adapters, growthOps, modelGateway, tenancy, wallet } = cluster.runtime
  const { mail, payment } = adapters
  expect(adapters.profile).toBe('local')
  expect(mail.sandbox && payment.sandbox).toBe(true)
  const models = vi.spyOn(modelGateway, 'invoke')
  const checkout = vi.spyOn(payment, 'createHostedCheckout')
  const topup = vi.spyOn(wallet, 'topup')
  const ip = '192.0.2.76'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@unfunded.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'unfunded-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-unfunded',
    idempotencyKey: 'register-unfunded',
    ip,
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId: owner.userId, tenantId, locale: 'en' })
  const domainHostname = tenant.slug + '.sites.neutral-host.test'
  const home = 'https://' + domainHostname + '/'
  const receipts = vi.spyOn(mail, 'sendMail')
  const history = () => growthOps.auditLedger.queryForTenant(tenantId)

  async function rpc(name: string, body: unknown = {}) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, name).toBe(200)
    const envelope = (await response.json()) as { ok: boolean; data: unknown }
    expect(envelope.ok, name).toBe(true)
    return envelope.data
  }

  async function checkFree() {
    expect(await rpc('wallet.getSnapshot')).toMatchObject({
      exists: false,
      currency: null,
      totalBalanceMicros: 0,
      activeHoldMicros: 0,
      availableMicros: 0,
      nonRefundablePromoMicros: 0,
    })
    expect(wallet.listEntries(tenantId)).toStrictEqual([])
    expect(mail.listInboxForTenant(tenantId)).toStrictEqual([])
    expect(history().filter((e) => e.action === 'model.gateway_invoked')).toEqual([])
    for (const external of [models, checkout, topup, network]) expect(external).not.toHaveBeenCalled()
  }

  async function view(headline: string) {
    const response = await cluster.fetch(new Request(home))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<h1>' + headline + '</h1>')
    expect(html).toMatch(/<meta name="robots" content="noindex\b/)
    const actions = [...html.matchAll(/<form\b[^>]*\baction="([^"]+)"/g)].map((m) => m[1])
    expect(actions).toContain('/_api/inquiry')
    return html
  }

  async function publish(headline: string) {
    const release = await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })
    const live = await adapters.edgeKv.resolveHost(domainHostname)
    expect(live).toMatchObject({ tenantId, releaseId: expect.any(String) })
    expect(release).toMatchObject({ domainHostname, releaseId: live?.releaseId })
    const html = await view(headline)
    await checkFree()
    return { id: live?.releaseId, html }
  }

  async function inquire(buyerEmail: string, message: string) {
    await mail.addSuppression(tenantId, buyerEmail)
    const response = await cluster.fetch(
      new Request(new URL('/_api/inquiry', home), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.16', 'cf-ipcountry': 'DE' },
        body: JSON.stringify({
          idempotencyKey: randomUUID(),
          entryKind: 'CONTACT_FORM',
          buyerName: 'Example Buyer',
          buyerEmail,
          message,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(response.status).toBe(201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: false, status: 'NEW' })
    const id = receipt.inquiryId
    expect(history().filter((e) => e.targetId === id && e.action === 'inquiry.submitted')).toMatchObject([
      {
        tenantId,
        actorKind: 'BUYER',
        targetType: 'inquiry',
        safeMetadata: { notificationChannel: 'EMAIL_FREE', syntheticProbe: false, status: 'NEW' },
      },
    ])
    await checkFree()
    return { id, buyerEmail, message, tenantId, status: 'NEW', mergedSubmissionCount: 1, createdAtIso: new Date(now).toISOString() }
  }

  await checkFree()
  expect(await rpc('inquiries.list')).toEqual([])
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Expected the standard inquiry form')
  const original = 'Workshop lighting'
  const updated = 'Outdoor lighting'
  const pageId = randomUUID()
  const initialData: PageData = {
    root: { props: { title: 'Lighting catalogue' } },
    content: [
      { type: 'Hero', props: { id: 'hero', _v: 1, headline: original, media: { kind: 'none' }, align: 'start' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'inquiry' } },
    ],
  }
  await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', locale: 'en', sourceMode: 'TEMPLATE', initialData })
  const first = await publish(original)
  const a = await inquire('procurement@factory.example', 'Können Sie für die Werkstatt 48 Leuchten liefern?')
  const before = await rpc('inquiries.list')
  expect(before).toMatchObject([a])

  now += 60_000
  const command: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'hero', propKey: 'headline', nextValue: updated }
  expect(await rpc('editor.applyCommand', { pageId, command })).toMatchObject({ pageId, draftVersion: 2 })
  expect(await view(original)).toBe(first.html)
  await checkFree()
  const second = await publish(updated)
  expect(second.id).not.toBe(first.id)
  expect(await rpc('inquiries.list')).toStrictEqual(before)

  now += 60_000
  const b = await inquire('purchases@outdoor.example', 'Do the outdoor fixtures include mounting brackets?')
  expect(b.id).not.toBe(a.id)
  const inbox = await rpc('inquiries.list')
  expect(inbox).toHaveLength(2)
  for (const row of [a, b]) expect(inbox).toContainEqual(expect.objectContaining(row))
  expect(history().filter((e) => e.action === 'inquiry.submitted')).toHaveLength(2)
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(receipts.mock.calls.map(([request]) => request.to)).toEqual([a.buyerEmail, b.buyerEmail])
  expect(receipts.mock.settledResults).toMatchObject([a, b].map(() => ({ type: 'rejected', value: { code: 'gate_blocked' } })))
  await checkFree()
})
