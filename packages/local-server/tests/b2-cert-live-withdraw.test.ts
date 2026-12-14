// Independent B2-CERT-LIVE-WITHDRAW acceptance test (B2-10).
// Verifies publishing two certificates with usage tracking, automatic withdrawal and republish on expiry day
// reflected in bilingual buyer pages while preserving valid certificates and unrelated copy, and idempotent re-runs.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'b2-cert-withdraw-fixture.sites.neutral-host.test'
const wallTitles = { en: 'Quality Certifications', 'zh-CN': '质量认证证书' } as const
const unrelatedCopy = 'Precision CNC Aluminum Housings — OEM and ODM'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('B2-10：两证发布并登记引用追踪，到期当天巡检自动撤下过期证书并重发至双语买家页，保留有效证与无关内容且复跑不重复', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Unexpected outbound fetch during B2-CERT-LIVE-WITHDRAW test')
  })
  vi.stubGlobal('fetch', outbound)

  let currentNow = new Date('2027-02-10T10:00:00.000Z')
  const cluster = createLocalPlatformCluster({ now: () => currentNow })
  const { adapters, tenancy, catalogFacts } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)

  const ip = '192.0.2.88'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@cert-withdraw.example', ip })
  const tenantName = 'CertWithdraw Precision Ltd'
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'b2-cert-withdraw-owner',
    tenantName,
    tenantSlug: 'b2-cert-withdraw',
    idempotencyKey: 'b2-cert-withdraw-reg',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
  cluster.trackTenantForScheduler(tenantId)

  const registerCert = async (certNumber: string, validUntilDate: string) => {
    const { certificate, fact } = await catalogFacts.registerCertificate({
      tenantId,
      actor: { type: 'USER', id: userId },
      certNumber,
      standard: 'ISO-FIXTURE',
      issuer: 'Synthetic Testing Bureau',
      applicableModels: ['HX-200'],
      holderName: tenantName,
      tenantLegalName: tenantName,
      hasAuthorizationDoc: false,
      validUntilDate,
      evidenceFileId: `evidence-${certNumber}`,
    })
    expect(certificate.status).toBe('ACTIVE')
    expect(fact.status).toBe('CONFIRMED')
    return { certNumber, factId: fact.id }
  }

  const expiringCert = await registerCert('CERT-EXPIRE-20270301', '2027-03-01')
  const validCert = await registerCert('CERT-VALID-20281231', '2028-12-31')

  const rpc = async (procedure: string, body: unknown) => {
    const response = await cluster.fetch(
      new Request(`https://admin.platform.local/api/rpc/${procedure}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    const result = await response.json()
    expect(response.status, procedure).toBe(200)
    expect(result, procedure).toMatchObject({ ok: true })
    return result
  }

  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing core blocks')
  const pageId = randomUUID()
  const initialData: PageData = {
    root: { props: { title: tenantName } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero-main', headline: unrelatedCopy } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'inquiry-main' } },
    ],
  }
  await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData })

  const edit = (command: EditorCommand) => rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
  const wallSource = { kind: 'selected', certificates: [{ $fact: expiringCert.factId }, { $fact: validCert.factId }] }
  await edit({
    kind: 'INSERT_BLOCK',
    locale: 'en',
    index: 1,
    block: { type: 'CertificateWall', props: { id: 'cert-wall', _v: 1, title: wallTitles.en, source: wallSource, showNumber: true } },
  })
  await edit({
    kind: 'UPDATE_TEXT_FIELD',
    locale: 'zh-CN',
    blockId: 'cert-wall',
    propKey: 'title',
    nextValue: wallTitles['zh-CN'],
  })

  await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
  const initialPointer = await adapters.edgeKv.resolveHost(hostname)
  expect(initialPointer).toBeTruthy()
  const initialReleaseId = initialPointer?.releaseId

  const fetchBilingualPages = async () => {
    const enRes = await cluster.fetch(new Request(`https://${hostname}/`))
    const zhRes = await cluster.fetch(new Request(`https://${hostname}/zh-CN`))
    expect(enRes.status).toBe(200)
    expect(zhRes.status).toBe(200)
    return { enHtml: await enRes.text(), zhHtml: await zhRes.text() }
  }

  // Before expiry: both certificates and unrelated copy appear on both English and Chinese buyer pages.
  const before = await fetchBilingualPages()
  for (const html of [before.enHtml, before.zhHtml]) {
    expect(html).toContain(expiringCert.certNumber)
    expect(html).toContain(validCert.certNumber)
    expect(html).toContain(unrelatedCopy)
  }
  expect(before.enHtml).toContain(wallTitles.en)
  expect(before.zhHtml).toContain(wallTitles['zh-CN'])

  // Advance clock to expiry day (2027-03-01) and execute CERT_EXPIRY_SWEEP.
  currentNow = new Date('2027-03-01T00:05:00.000Z')
  const firstSweep = await cluster.scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'b2-sweep-1' })
  expect(firstSweep).toMatchObject({
    status: 'SUCCEEDED',
    summary: {
      expiredFactCount: 1,
      affectedPageCount: 1,
      republishedTenantCount: 1,
    },
  })

  const afterPointer = await adapters.edgeKv.resolveHost(hostname)
  expect(afterPointer?.releaseId).toBeTruthy()
  expect(afterPointer?.releaseId).not.toBe(initialReleaseId)

  // Both bilingual buyer pages now exclude the expired certificate while retaining the valid certificate and unrelated copy.
  const after = await fetchBilingualPages()
  for (const html of [after.enHtml, after.zhHtml]) {
    expect(html).not.toContain(expiringCert.certNumber)
    expect(html).toContain(validCert.certNumber)
    expect(html).toContain(unrelatedCopy)
  }
  expect(after.enHtml).toContain(wallTitles.en)
  expect(after.zhHtml).toContain(wallTitles['zh-CN'])

  // Verify fact ledger status: expired cert is EXPIRED, valid cert stays CONFIRMED.
  const facts = await catalogFacts.readerForTenant(tenantId).getMany([expiringCert.factId, validCert.factId])
  expect(facts.get(expiringCert.factId)?.status).toBe('EXPIRED')
  expect(facts.get(validCert.factId)?.status).toBe('CONFIRMED')

  // Re-running the sweep on the same day is strictly idempotent: no duplicate expiry or republish.
  currentNow = new Date('2027-03-01T06:00:00.000Z')
  const secondSweep = await cluster.scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'b2-sweep-2' })
  expect(secondSweep).toMatchObject({
    status: 'SUCCEEDED',
    summary: {
      expiredFactCount: 0,
      affectedPageCount: 0,
      republishedTenantCount: 0,
    },
  })
  const repeatPointer = await adapters.edgeKv.resolveHost(hostname)
  expect(repeatPointer?.releaseId).toBe(afterPointer?.releaseId)
  expect(outbound).not.toHaveBeenCalled()
})
