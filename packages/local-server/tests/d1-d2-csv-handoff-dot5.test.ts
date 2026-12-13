// D1-06 → D2-07/10. Local JSON storefront and admin RPCs, not a browser form, persistent DB, or a live identity provider.
import { randomUUID } from 'node:crypto'
import { resolveAppProfile } from '@platform/adapters'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const buyer = 'purchasing@sample.example'

async function merchant(cluster: LocalPlatformCluster, slug: string, ip: string) {
  const { tenancy, growthOps } = cluster.runtime
  const host = slug + '.sites.neutral-host.test'
  const challenge = await tenancy.requestLoginOtp({ email: 'owner@' + slug + '.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId: slug + '-owner',
    tenantName: slug,
    tenantSlug: slug,
    idempotencyKey: slug + '-register',
    ip,
  })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId: tenant.id, userId: owner.userId, locale: 'en' })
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

  // Let the local cluster establish its own tenant/host binding.
  const initialData: PageData = {
    root: { props: { title: slug } },
    content: [{ type: 'Hero', props: { id: 'intro', _v: 1, headline: slug + ' workshop lights', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await rpc('site.compileAndPublish', { domainHostname: host, industry: 'lighting' })).toMatchObject({ domainHostname: host })

  async function submit(key: string, message: string, replay = false) {
    const response = await cluster.fetch(
      new Request('https://' + host + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.45', 'cf-ipcountry': 'SE' },
        body: JSON.stringify({
          idempotencyKey: key,
          entryKind: 'CONTACT_FORM',
          buyerName: 'Example Buyer',
          buyerEmail: buyer,
          message,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: replay, status: 'NEW' })
    return receipt.inquiryId
  }

  async function checkInbox(id: string, messages: string[]) {
    const rows = await rpc('inquiries.list')
    expect(rows).toMatchObject([{ id, tenantId: tenant.id, buyerEmail: buyer, mergedSubmissionCount: messages.length, status: 'NEW' }])
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0]?.message !== 'string') throw new Error('Expected one inbox conversation')
    const message: string = rows[0].message
    for (const part of messages) expect(message.split(part)).toHaveLength(2)
  }

  const history = () => growthOps.auditLedger.queryForTenant(tenant.id)
  const exportsForTenant = () => history().filter((row) => row.action === 'inquiry.export_csv')
  async function checkExport(id: string, count: number) {
    expect(exportsForTenant()).toHaveLength(0)
    // The sandbox records a completed local step-up; the admin router still checks its freshness.
    const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenant.id, requestId: randomUUID() })
    await tenancy.recordStepUpAuth(ctx)
    const csv = await rpc('inquiries.exportCsv')
    if (typeof csv !== 'string') throw new Error('Expected an inquiry CSV')
    const [header, row, ...extra] = csv.trimEnd().split(/\r?\n/)
    if (!header || !row) throw new Error('Expected header and a data row')
    expect(extra).toHaveLength(0)
    // These fixture values are comma-free. Check by column name rather than matching a substring of the export.
    const names = header.split(',')
    const cells = row.split(',')
    expect(cells).toHaveLength(names.length)
    expect(cells[names.indexOf('id')]).toBe(id)
    expect(cells[names.indexOf('buyerEmail')]).toBe(buyer)
    expect(cells[names.indexOf('mergedSubmissionCount')]).toBe(String(count))
    expect(exportsForTenant()).toMatchObject([{ tenantId: tenant.id, actorId: owner.userId, targetType: 'inquiry', safeMetadata: { exportedCount: 1 } }])
    expect(
      history()
        .filter((event) => event.action === 'auth.step_up_verified' || event.action === 'inquiry.export_csv')
        .map((event) => event.action),
    ).toStrictEqual(['auth.step_up_verified', 'inquiry.export_csv'])
  }
  return { submit, checkInbox, checkExport, exportsForTenant }
}

it('the storefront replay and the follow-up produce a single audited CSV row for the right merchant', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  expect(resolveAppProfile()).toBe('local')
  let now = Date.parse('2026-12-02T12:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  expect(cluster.runtime.adapters.mail.sandbox).toBe(true)
  const a = await merchant(cluster, 'amber-workshop', '192.0.2.32')
  const b = await merchant(cluster, 'blue-workshop', '192.0.2.33')
  const original = 'Please send a datasheet for the workshop lamps.'
  const additional = 'We also need the mounting dimensions for this model.'
  const peer = 'Please include the installation guide for the floodlight.'
  const key = 'fixture-inquiry-01'
  const next = 'fixture-inquiry-02'
  const id = await a.submit(key, original)
  expect(await a.submit(key, original, true)).toBe(id)
  await a.checkInbox(id, [original])
  const otherId = await b.submit(key, peer)
  expect(otherId).not.toBe(id)
  now += 60_000
  expect(await a.submit(next, additional)).toBe(id)
  expect(await a.submit(next, additional, true)).toBe(id)
  await a.checkInbox(id, [original, additional])
  await b.checkInbox(otherId, [peer])
  await a.checkExport(id, 2)
  expect(b.exportsForTenant()).toHaveLength(0)
  await b.checkExport(otherId, 1)
  expect(a.exportsForTenant()).toHaveLength(1)
  expect(cluster.runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(network).not.toHaveBeenCalled()
})
