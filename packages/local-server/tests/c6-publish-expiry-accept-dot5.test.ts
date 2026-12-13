// C6-02: recheck candidate facts at publish time. An expired item was never on the live page.
// Exercise the in-process editor RPC, publisher and storefront, not a post-publish rollback helper.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'catalog-c6.sites.neutral-host.test'
const original = 'V1 Luminaire'
const candidate = 'V2 Luminaire'
const expiring = 'FixtureC6-A'
const replacement = 'FixtureC6-B'

function initialHome(): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing home page fixture blocks')
  return {
    root: { props: { title: 'Sample catalogue' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline: original } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'form' } },
    ],
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('keeps the last good release on both buyer routes when a draft certificate expires, then publishes the corrected draft', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('External fetch is not part of this fixture')
  })
  vi.stubGlobal('fetch', network)
  let time = '2027-06-14T23:59:59.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { runtime } = cluster
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const ip = '203.0.113.25'
  const userId = 'synthetic-merchant-c6'
  const tenantName = 'Example Factory'
  const challenge = await runtime.tenancy.requestLoginOtp({ email: 'c6-qa@fixture.test', ip })
  const registration = await runtime.tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly ?? '',
    userId,
    tenantName,
    tenantSlug: 'fixture-publish-c6',
    idempotencyKey: 'fixture-c6',
    ip,
  })
  const tenantId = registration.tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  const pageId = randomUUID()

  function rpc(procedure: string, input: unknown) {
    return cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
  }
  async function edit(command: EditorCommand, draftVersion: number) {
    const response = await rpc('editor.applyCommand', { pageId, viewportMode: 'DESKTOP', command })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, data: { pageId, draftVersion } })
  }
  async function insertCertificate(certNumber: string, validUntilDate: string, draftVersion: number) {
    const { fact } = await runtime.catalogFacts.registerCertificate({
      tenantId,
      actor: { type: 'USER', id: userId },
      certNumber,
      standard: 'Sample',
      issuer: 'Fixture',
      applicableModels: ['A11'],
      holderName: tenantName,
      tenantLegalName: tenantName,
      hasAuthorizationDoc: false,
      validUntilDate,
      evidenceFileId: 'synthetic-' + certNumber,
    })
    expect(fact).toMatchObject({ status: 'CONFIRMED', validUntil: validUntilDate })
    await edit(
      {
        kind: 'INSERT_BLOCK',
        locale: 'en',
        index: 1,
        block: {
          type: 'CertificateWall',
          props: { id: 'cert', _v: 1, title: 'Example certificate', source: { kind: 'selected', certificates: [{ $fact: fact.id }] }, showNumber: true },
        },
      },
      draftVersion,
    )
    return fact.id
  }
  const publish = () => rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
  const pointer = () => runtime.adapters.edgeKv.resolveHost(hostname)
  async function publishSuccessfully() {
    const response = await publish()
    expect(response.status).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: { releaseId: string; storagePrefix: string; domainHostname: string } }
    expect(result).toMatchObject({ ok: true, data: { domainHostname: hostname, releaseId: expect.any(String), storagePrefix: expect.any(String) } })
    const { releaseId, storagePrefix } = result.data
    const expected = { hostname, tenantId, releaseId, storagePrefix }
    expect(await pointer()).toEqual(expected)
    return expected
  }
  async function read(path: string) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    return Buffer.from(await response.arrayBuffer())
  }

  const created = await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData: initialHome() })
  expect(created.status).toBe(200)
  expect(await created.json()).toMatchObject({ ok: true, data: { pageId, draftVersion: 1 } })
  const first = await publishSuccessfully()
  const originals = new Map<string, Buffer>()
  for (const path of ['/', '/en']) {
    const bytes = await read(path)
    expect(bytes.includes(original)).toBe(true)
    expect(bytes.includes(candidate)).toBe(false)
    expect(bytes.includes(expiring)).toBe(false)
    originals.set(path, bytes)
  }

  await edit({ kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'hero', propKey: 'headline', nextValue: candidate }, 2)
  const factId = await insertCertificate(expiring, '2027-06-15', 3)
  // No expiry sweep: the stored status alone still says CONFIRMED at the UTC day boundary.
  time = '2027-06-15T00:00:00.000Z'
  const facts = await runtime.catalogFacts.readerForTenant(tenantId).getMany([factId])
  expect(facts.get(factId)).toMatchObject({ status: 'CONFIRMED', validUntil: '2027-06-15' })
  const blocked = await publish()
  expect(blocked.status).toBe(422)
  expect(await blocked.json()).toMatchObject({ ok: false, error: { code: 'fact_unconfirmed' } })
  expect(await pointer()).toEqual(first)
  for (const [path, before] of originals) expect((await read(path)).equals(before), path).toBe(true)

  await edit({ kind: 'DELETE_BLOCK', locale: 'en', blockId: 'cert' }, 4)
  await insertCertificate(replacement, '2027-07-15', 5)
  const second = await publishSuccessfully()
  expect(second.releaseId).not.toBe(first.releaseId)
  for (const path of originals.keys()) {
    const bytes = await read(path)
    expect(bytes.includes(candidate)).toBe(true)
    expect(bytes.includes(original)).toBe(false)
    expect(bytes.includes(replacement)).toBe(true)
    expect(bytes.includes(expiring)).toBe(false)
  }
  expect(network.mock.calls.length).toBe(0)
})
