// B4-03, B2-01/03, C1-03: explicit SKU → confirmed VARIANT fact → buyer option.
// This checks the delivered radio groups and defaults, not a browser click or inquiry submission.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'fixture-lamp-skus.sites.neutral-host.test'

function home(): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Expected the standard inquiry form')
  return {
    root: { props: { title: 'Fixture lighting' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline: 'Workshop lighting', media: { kind: 'none' }, align: 'start' } },
      { type: 'InquiryForm', props: { id: 'contact', ...structuredClone(form.defaults) } },
    ],
  }
}

function inspectGroups(html: string, reordered: boolean) {
  const fields = [...html.matchAll(/<fieldset\b[^>]*>([\s\S]*?)<\/fieldset>/g)].map((match) => match[1] ?? '').filter((field) => field.includes('type="radio"'))
  expect(fields).toHaveLength(2)
  const names = new Set<string>()
  const groups = fields.map((group) => {
    const legend = group.match(/<legend>([^<]+)<\/legend>/)?.[1]
    const choices = [...group.matchAll(/<label\b[^>]*>\s*<input\b([^>]*)>\s*<span>([^<]+)<\/span>\s*<\/label>/g)]
    expect(choices, legend).toHaveLength(2)
    const groupNames = new Set<string>()
    const options = choices.map(([, attrs = '', label]) => {
      expect(attrs).toContain('type="radio"')
      const name = attrs.match(/\bname="([^"]+)"/)?.[1]
      if (!name) throw new Error('Radio group missing its name')
      groupNames.add(name)
      names.add(name)
      const sku = attrs.match(/\bvalue="([^"]+)"/)?.[1]
      return [sku, label, /\schecked\b/.test(attrs)]
    })
    expect(groupNames.size, legend).toBe(1)
    return { legend, options }
  })
  expect(names.size).toBe(2)
  expect(groups).toEqual([
    {
      legend: 'Panel power',
      options: reordered
        ? [
            ['PN-WIDE', '42 W', true],
            ['PN-SLIM', '28 W', false],
          ]
        : [
            ['PN-SLIM', '28 W', true],
            ['PN-WIDE', '42 W', false],
          ],
    },
    {
      legend: 'Desk power',
      options: [
        ['DS-MINI', '8 W', true],
        ['DS-PLUS', '14 W', false],
      ],
    },
  ])
  return fields[1]
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('买家页同屏两款灯各自默认首个功率选项，面板灯排序变更仅在重新发布后切换且不影响台灯', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected network call in local SKU fixture')
  })
  vi.stubGlobal('fetch', network)
  let time = '2026-12-13T11:00:00.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, catalogFacts: catalog, adapters } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.71'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'merchant@sku-lighting.example' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-lamp-skus',
    idempotencyKey: 'register-lamp-skus',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  async function rpc(proc: string, input: unknown) {
    const res = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + proc, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await res.json()
    expect(res.status, proc).toBe(200)
    expect(result, proc).toMatchObject({ ok: true })
    return result
  }
  await rpc('onboarding.startOrResume', { industryCode: 'lighting' })
  await rpc('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  const base = { tenantId, categoryCode: 'commercial_lighting' }
  const variant = (sku: string, n: number) => ({ sku, attributes: { wattage: { t: 'number' as const, n, unit: 'W' } } })
  const panel = catalog.upsertProduct({ ...base, modelCode: 'Panel', variants: [variant('PN-SLIM', 28), variant('PN-WIDE', 42)] })
  const desk = catalog.upsertProduct({ ...base, modelCode: 'Desk', variants: [variant('DS-MINI', 8), variant('DS-PLUS', 14)] })
  const reader = catalog.readerForTenant(tenantId)
  // This local PIM returns SKU keys rather than separate variant IDs.
  for (const { sku, attributes } of [...desk.variants, ...panel.variants]) {
    const value = attributes.wattage
    if (!value) throw new Error('Missing variant wattage')
    const subject = { subjectType: 'VARIANT' as const, subjectId: sku, attributeKey: 'wattage' }
    const draft = await catalog.createCandidateFact({ tenantId, ...subject, value, actor: { type: 'USER', id: owner.userId }, sourceKind: 'MERCHANT_INPUT' })
    expect(await reader.confirmedFor('VARIANT', sku)).toEqual([])
    const receipt = await rpc('facts.confirm', { factId: draft.id, confirmedAtIso: time })
    expect(receipt).toMatchObject({
      data: { confirmed: { ...subject, id: draft.id, value, confirmedByUserId: owner.userId, status: 'CONFIRMED' }, supersededFactId: null },
    })
  }

  const pageId = randomUUID()
  await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', locale: 'en', sourceMode: 'TEMPLATE', initialData: home() })
  const edit = (command: EditorCommand) => rpc('editor.applyCommand', { pageId, command, viewportMode: 'DESKTOP' })
  async function insert(item: typeof panel, index: number) {
    const options = []
    for (const { sku, attributes } of item.variants) {
      const facts = await reader.confirmedFor('VARIANT', sku)
      expect(facts).toMatchObject([{ attributeKey: 'wattage', subjectId: sku, value: attributes.wattage }])
      const fact = facts[0]
      if (!fact) throw new Error('Expected one confirmed fact for ' + sku)
      options.push({ code: sku, skuRef: sku, label: { $fact: fact.id } })
    }
    await edit({
      kind: 'INSERT_BLOCK',
      locale: 'en',
      index,
      block: {
        type: 'VariantSelector',
        props: {
          id: item.modelCode.toLowerCase(),
          _v: 1,
          attributeLabel: item.modelCode + ' power',
          options,
          showInquiryAction: false,
        },
      },
    })
  }
  await insert(panel, 1)
  await insert(desk, 2)
  const pointer = () => adapters.edgeKv.resolveHost(hostname)
  async function publish() {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await pointer()
    if (!live) throw new Error('Missing routed site')
    expect(live).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    expect(result).toMatchObject({ data: { releaseId: live.releaseId, storagePrefix: live.storagePrefix, domainHostname: hostname } })
    return live
  }
  async function buyer(reordered: boolean) {
    const pages = []
    for (const path of ['/', '/en']) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('text/html')
      const html = await response.text()
      const deskField = inspectGroups(html, reordered)
      pages.push({ path, html, deskField })
    }
    return pages
  }
  const first = await publish()
  const original = await buyer(false)
  time = '2026-12-13T11:01:00.000Z'
  const changed = catalog.upsertProduct({ ...base, productId: panel.id, modelCode: panel.modelCode, variants: [...panel.variants].reverse() })
  expect(changed.id).toBe(panel.id)
  expect(changed.variants.map((v) => v.sku)).toEqual(['PN-WIDE', 'PN-SLIM'])
  expect(await pointer()).toEqual(first)
  expect(await buyer(false)).toEqual(original)
  await edit({ kind: 'DELETE_BLOCK', locale: 'en', blockId: 'panel' })
  await insert(changed, 1)
  expect(await pointer()).toEqual(first)
  expect(await buyer(false)).toEqual(original)
  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  const updated = await buyer(true)
  expect(updated.map((page) => page.deskField)).toEqual(original.map((page) => page.deskField))
  expect(network).not.toHaveBeenCalled()
})
