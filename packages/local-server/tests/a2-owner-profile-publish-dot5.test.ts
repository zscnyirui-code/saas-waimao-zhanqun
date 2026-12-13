// A2-04/05/09 + B3-01. Public data changes only on explicit republish.
// Company facts are proposed/read via the local ledger. Both owners use real
// in-process RPCs for confirmation, page edits and publication. No outbound traffic.
import { randomUUID } from 'node:crypto'
import type { TenantContext } from '@platform/core'
import type { ComponentData, PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const path = '/about'
const company = { subjectType: 'COMPANY', subjectId: null, attributeKey: 'employee_count' } as const
function team(factId: string): ComponentData {
  const rows = [{ label: 'Employees', value: { $fact: factId } }]
  return { type: 'SpecTable', props: { id: 'team', _v: 1, striped: true, source: { kind: 'rows', rows } } }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('lets the successor publish the inherited headcount correction without touching their original company page', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Use the in-process shop only')
  })
  vi.stubGlobal('fetch', network)
  let time = Date.parse('2026-12-13T08:00:00Z')
  const now = () => new Date(time)
  const cluster = createLocalPlatformCluster({ now })
  const { tenancy, adapters, catalogFacts, growthOps } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const ip = '192.0.2.80'
  const context = (userId: string, targetTenantId: string) => tenancy.switchTenantContext({ userId, targetTenantId, requestId: randomUUID() })

  // Register only the subject returned by an actual local session; no role is supplied.
  async function connect(sessionTokenHash: string, ctx: TenantContext) {
    const subject = await adapters.auth.verifySession(sessionTokenHash)
    if (!subject) throw Error('Local login required')
    expect(subject).toEqual({ tenantId: ctx.tenantId, userId: ctx.userId })
    const key = randomUUID()
    cluster.registerAdminBearerToken(key, { ...subject, locale: 'en' })
    return async (method: string, input: unknown) => {
      const response = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/' + method, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        }),
      )
      const receipt: unknown = await response.json()
      expect(response.status, method).toBe(200)
      expect(receipt).toMatchObject({ ok: true })
      return receipt
    }
  }
  type Rpc = Awaited<ReturnType<typeof connect>>
  async function propose(ctx: TenantContext, employees: number) {
    const fact = await catalogFacts.createCandidateFact({
      ...company,
      tenantId: ctx.tenantId,
      actor: { type: 'USER', id: ctx.userId },
      value: { t: 'number', n: employees },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(fact).toMatchObject({ ...company, status: 'DRAFT', confirmedByUserId: null })
    return fact.id
  }
  async function confirm(rpc: Rpc, ctx: TenantContext, factId: string, employees: number, supersededFactId: string | null) {
    const confirmedAtIso = now().toISOString()
    expect(await rpc('facts.confirm', { factId, confirmedAtIso })).toMatchObject({
      data: {
        supersededFactId,
        confirmed: {
          ...company,
          id: factId,
          status: 'CONFIRMED',
          tenantId: ctx.tenantId,
          value: { t: 'number', n: employees },
          confirmedByUserId: ctx.userId,
          confirmedAtIso,
        },
      },
    })
  }
  async function publish(rpc: Rpc, tenantId: string, hostname: string) {
    const receipt = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await adapters.edgeKv.resolveHost(hostname)
    if (!live) throw Error('Expected a local release')
    expect(live).toMatchObject({ tenantId, hostname, releaseId: expect.any(String), storagePrefix: expect.any(String) })
    expect(receipt).toMatchObject({ data: { domainHostname: hostname, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
    return live
  }
  async function buyer(hostname: string, employees: number) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status).toBe(200)
    const bytes = Buffer.from(await response.arrayBuffer())
    const rows = [...bytes.toString().matchAll(/<th scope="row">Employees<\/th><td>(\d+)<\/td>/g)]
    expect(rows.map((row) => row[1])).toEqual([String(employees)])
    return bytes
  }
  async function initial(slug: string, employees: number) {
    const email = slug + '@example.test'
    const userId = 'owner-' + slug
    const otp = await tenancy.requestLoginOtp({ email, ip })
    if (!otp.codeForLocalDevOnly) throw Error('Expected the local challenge')
    const { tenant, sessionTokenHash } = await tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly,
      userId,
      tenantSlug: slug,
      tenantName: 'Studio ' + slug,
      idempotencyKey: 'register-' + slug,
    })
    const tenantId = tenant.id
    const ctx = context(userId, tenantId)
    const rpc = await connect(sessionTokenHash, ctx)
    const hostname = slug + '.sites.neutral-host.test'
    const pageId = randomUUID()
    const factId = await propose(ctx, employees)
    await confirm(rpc, ctx, factId, employees, null)
    const initialData: PageData = { root: { props: { title: 'Our company' } }, content: [team(factId)] }
    expect(await rpc('editor.createPage', { pageId, pageType: 'ABOUT', route: path, locale: 'en', sourceMode: 'TEMPLATE', initialData })).toMatchObject({
      data: { tenantId, pageId, draftVersion: 1 },
    })
    const live = await publish(rpc, tenantId, hostname)
    const previous = await buyer(hostname, employees)
    const page = cluster.editor.getPage(ctx, pageId)
    expect(page).toMatchObject({ status: 'PUBLISHED', route: path, locales: { en: initialData }, updatedByUserId: userId })
    async function unchanged() {
      expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(live)
      expect((await buyer(hostname, employees)).equals(previous)).toBe(true)
    }
    return { tenantId, userId, email, hostname, pageId, factId, live, page, unchanged }
  }
  const shop = await initial('studio-left', 32)
  const other = await initial('studio-right', 89)
  const original = context(shop.userId, shop.tenantId)
  const invitation = await tenancy.inviteMember(original, { email: other.email, role: 'ADMIN' })
  const member = await tenancy.acceptInvite({ inviteId: invitation.id, email: other.email, userId: other.userId })
  expect(member).toMatchObject({ tenantId: shop.tenantId, role: 'ADMIN', status: 'ACTIVE' })
  const changed = await propose(original, 47)
  const transfer = await tenancy.initiateOwnershipTransfer(original, { toMemberUserId: other.userId })
  const transferId = transfer.id
  const recipient = () => context(other.userId, shop.tenantId)
  const accepted = await tenancy.acceptOwnershipTransfer(recipient(), { transferId })
  expect(accepted).toMatchObject({ status: 'IN_COOLDOWN', cooldownEndsAtIso: '2026-12-14T08:00:00.000Z' })
  time += 24 * 60 * 60 * 1000
  expect(await tenancy.finalizeOwnershipTransfer(recipient(), { transferId })).toMatchObject({ status: 'COMPLETED', id: transferId, tenantId: shop.tenantId })
  expect(context(shop.userId, shop.tenantId).role).toBe('ADMIN')
  const login = await tenancy.requestLoginOtp({ email: other.email, ip })
  if (!login.codeForLocalDevOnly) throw Error('Local successor sign-in required')
  const { context: ctx, sessionTokenHash } = await tenancy.loginWithOtp({
    tenantId: shop.tenantId,
    userId: other.userId,
    ip,
    challengeId: login.challengeId,
    code: login.codeForLocalDevOnly,
  })
  expect(ctx).toMatchObject({ membershipId: member.id, role: 'OWNER', tenantId: shop.tenantId, userId: other.userId })
  const rpc = await connect(sessionTokenHash, ctx)
  const reader = catalogFacts.readerForTenant(ctx.tenantId)
  const candidate = (await reader.getMany([changed])).get(changed)
  expect(candidate).toMatchObject({ ...company, status: 'DRAFT', value: { t: 'number', n: 47 } })
  expect(await reader.confirmedFor('COMPANY', null)).toMatchObject([{ id: shop.factId, value: { t: 'number', n: 32 } }])
  expect(cluster.editor.getPage(ctx, shop.pageId)).toStrictEqual(shop.page)
  await shop.unchanged()

  await confirm(rpc, ctx, changed, 47, shop.factId)
  expect((await reader.getMany([shop.factId])).get(shop.factId)?.status).toBe('SUPERSEDED')
  expect(await reader.confirmedFor('COMPANY', null)).toMatchObject([{ id: changed, value: { t: 'number', n: 47 } }])
  expect(cluster.editor.getPage(ctx, shop.pageId)).toStrictEqual(shop.page)
  await shop.unchanged()
  // Replace the reference on the same page. Never write the literal headcount in the document.
  const edit = (command: unknown) => rpc('editor.applyCommand', { pageId: shop.pageId, viewportMode: 'DESKTOP', command })
  expect(await edit({ kind: 'DELETE_BLOCK', locale: 'en', blockId: 'team' })).toMatchObject({ data: { pageId: shop.pageId, draftVersion: 2 } })
  expect(await edit({ kind: 'INSERT_BLOCK', locale: 'en', index: 0, block: team(changed) })).toMatchObject({
    data: { pageId: shop.pageId, draftVersion: 3, updatedByUserId: ctx.userId },
  })
  expect(cluster.editor.getPage(ctx, shop.pageId).locales.en?.content).toStrictEqual([team(changed)])
  await shop.unchanged()
  await other.unchanged()
  const next = await publish(rpc, shop.tenantId, shop.hostname)
  expect(next.releaseId).not.toBe(shop.live.releaseId)
  expect(next.storagePrefix).not.toBe(shop.live.storagePrefix)
  await buyer(shop.hostname, 47)
  await other.unchanged()
  expect(cluster.editor.getPage(context(other.userId, other.tenantId), other.pageId)).toStrictEqual(other.page)

  const audit = growthOps.auditLedger
  const records = audit.queryForTenant(shop.tenantId)
  expect(records.filter((r) => r.targetId === changed).map((r) => [r.action, r.actorId])).toEqual([
    ['fact.propose', shop.userId],
    ['fact.confirm', other.userId],
  ])
  expect(records.filter((r) => r.action === 'page.command_applied')).toMatchObject([
    { actorId: other.userId, targetId: shop.pageId, safeMetadata: { kind: 'DELETE_BLOCK', version: 2 } },
    { actorId: other.userId, targetId: shop.pageId, safeMetadata: { kind: 'INSERT_BLOCK', version: 3 } },
  ])
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true })
  expect(mail).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
