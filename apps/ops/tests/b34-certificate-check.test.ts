// B2-05, B2-09, batch 34: confirm a certificate with its file and details, a staff member checks it, the next publish shows
// it in every site language. Unchecked, refused and expired ones appear nowhere. Real migrations and routes, both apps.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as openFile } from '../src/app/api/ops/certificate-checks/[ref]/file/route'
import { POST as decide, GET as queue } from '../src/app/api/ops/certificate-checks/route'

const state = vi.hoisted(() => ({ cookie: undefined as string | undefined, session: null as unknown, db: null as unknown }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && state.cookie ? { name, value: state.cookie } : undefined) }),
}))
// the sandbox has no scanner: files would stay "not virus-scanned"
vi.mock('../../../packages/adapters/src/clamav-scan.ts', () => ({ scanForViruses: async () => ({ status: 'clean' }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('../../admin/src/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))
vi.mock('../../admin/src/server/db', () => ({ getDb: async () => state.db }))

// Admin modules are loaded at run time: a static import would make the ops type check compile admin's '@/...' paths
type Handler = (request: Request, context?: unknown) => Promise<Response>
const admin = async <T>(file: string) => (await import(/* @vite-ignore */ fileURLToPath(new URL(`../../admin/src/${file}`, import.meta.url)))) as T
const { POST: addFact } = await admin<{ POST: Handler }>('app/api/merchant/facts/route.ts')
const { POST: confirmFact } = await admin<{ POST: Handler }>('app/api/merchant/facts/[factId]/confirm/route.ts')
const { POST: saveCertificate } = await admin<{ POST: Handler }>('app/api/merchant/facts/[factId]/certificate/route.ts')
const { POST: upload } = await admin<{ POST: Handler }>('app/api/onboarding/sources/route.ts')
const { listFactCertificates } = await admin<{ listFactCertificates: (db: unknown, who: unknown) => Promise<Listed[]> }>('server/fact-certificates.ts')
const { generateOnboardingDraft } = await admin<{ generateOnboardingDraft: (...args: unknown[]) => Promise<unknown> }>('server/onboarding-generate.ts')
const { loadHomeDraft, saveDraft } = await admin<{
  loadHomeDraft: (...args: unknown[]) => Promise<Draft>
  saveDraft: (...args: unknown[]) => Promise<{ ok: boolean }>
}>('server/pages.ts')
const { runPublishRelease } = await admin<{ runPublishRelease: (...args: unknown[]) => Promise<unknown> }>('server/editor-publish.ts')

const { loadUsableFacts, uncheckedCertifications } = await admin<{
  loadUsableFacts: (tx: unknown, tenantId: string, ids: string[] | null) => Promise<{ id: string }[]>
  uncheckedCertifications: (tx: unknown, tenantId: string) => Promise<{ id: string; name: string }[]>
}>('server/marketing-evidence.ts')
const { findReplyProblems } = await admin<{ findReplyProblems: (tx: unknown, tenantId: string, text: string) => Promise<{ claims: string[] }> }>(
  'server/public-claim-scan.ts',
)
const { POST: createProduct } = await admin<{ POST: Handler }>('app/api/merchant/products/route.ts')
const { PATCH: patchProduct } = await admin<{ PATCH: Handler }>('app/api/merchant/products/[productId]/basic/route.ts')

type Listed = { factId: string; record: null | { state: string; reason: string | null; number: string } }
type Draft = { status: string; page: unknown; siteId: string; pageId: string; draftVersion: number }
type Item = { ref: string; version: string; number: string; holderName: string; letterName: string | null }
type Shop = { tenantId: string; userId: string; role: string; email: string; slug: string }

const uid = (n: number) => `0f5d3400-0000-4000-8000-${String(n).padStart(12, '0')}`
const OPS = uid(1)
const SUPPORT = uid(2)
const shopA: Shop = { tenantId: uid(10), userId: uid(11), role: 'owner', email: 'a@shop.test', slug: 'cert-a' }
const shopB: Shop = { tenantId: uid(20), userId: uid(21), role: 'owner', email: 'b@shop.test', slug: 'cert-b' }
const shopD: Shop = { tenantId: uid(40), userId: uid(41), role: 'owner', email: 'd@shop.test', slug: 'cert-d' }
const shopC: Shop = { tenantId: uid(30), userId: uid(31), role: 'owner', email: 'c@shop.test', slug: 'cert-c' }
const VIEWER = { ...shopA, userId: uid(12), role: 'viewer', email: 'v@shop.test' }
const ORIGIN = 'http://ops.test'
const LOCALES = ['en', 'zh-CN', 'zh-TW']

let tdb: TestDb
let adminDb: ReturnType<typeof createEntryDb>
let root = ''
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

const sql = <T>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
const post = (body: unknown) =>
  new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const staffCookie = async (staffId: string, role: 'OPERATIONS' | 'SUPPORT') => {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  const staff: OpsStaffSession = { staffId, email: `${role.toLowerCase()}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }
  state.cookie = await signOpsSession(staff, secret)
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

async function evidenceFile(shop: Shop, text: string): Promise<{ id: string; bytes: Buffer }> {
  state.session = shop
  const bytes = Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`)
  const res = await upload(
    post({ kind: 'file', fileName: `${text}.pdf`, fileSizeBytes: bytes.length, mimeType: 'application/pdf', contentBase64: bytes.toString('base64') }),
  )
  const body = (await res.json()) as { source?: { id: string } }
  if (!body.source) throw new Error(`upload failed: ${JSON.stringify(body)}`)
  const rows = await sql<{ id: string }>('SELECT source_file_id AS id FROM import_source WHERE id = $1', [body.source.id])
  return { id: rows[0]?.id ?? body.source.id, bytes }
}

async function fact(shop: Shop, attributeKey: string, text: string, productId?: string): Promise<string> {
  state.session = shop
  const res = await addFact(
    post({ subjectType: productId ? 'PRODUCT' : 'COMPANY', subjectId: productId ?? null, attributeKey, value: { t: 'text', text }, validUntil: null }),
  )
  const body = (await res.json()) as { fact?: { id: string } }
  if (!body.fact) throw new Error(`fact not added: ${JSON.stringify(body)}`)
  return body.fact.id
}

const context = (factId: string) => ({ params: Promise.resolve({ factId }) })
const confirm = async (shop: Shop, factId: string, body: unknown) => {
  state.session = shop
  return confirmFact(post(body), context(factId))
}
const record = async (who: Shop, factId: string, body: unknown) => {
  state.session = who
  return saveCertificate(post(body), context(factId))
}
const stateOf = async (shop: Shop, factId: string) => (await listFactCertificates(adminDb, shop)).find((c) => c.factId === factId)?.record ?? null

const waiting = async () => ((await (await queue()).json()) as { items: Item[] }).items
const decideOn = async (item: Item, decision: string, reason = '') => (await decide(post({ ref: item.ref, version: item.version, decision, reason }))).status
const itemFor = async (number: string) => {
  const item = (await waiting()).find((i) => i.number === number)
  if (!item) throw new Error(`not in the queue: ${number}`)
  return item
}

/** Publishes the site as the editor does and returns every public file. */
async function publish(shop: Shop): Promise<Map<string, string>> {
  state.session = shop
  const draft = await loadHomeDraft(adminDb, shop, 'en')
  if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
  const files = new Map<string, string>()
  const storefrontTarget = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [file, value] of Object.entries(input.files)) files.set(file, String(value.content))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  }
  const result = await runPublishRelease(draft.page, 'en', {
    target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    storefrontTarget,
  })
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, status: 'LIVE' })
  return files
}
const everything = (files: Map<string, string>) => [...files.values()].join('\n')
const certificatesPage = (files: Map<string, string>, locale: string) =>
  files.get(locale === 'en' ? 'factory/index.html' : `${locale}/factory/index.html`) ?? ''

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'b34-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('ADMIN_SESSION_SECRET', 'batch-34-certificate-secret-0123456789')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  adminDb = createEntryDb(tdb.appDriver, 'admin')
  state.db = adminDb
  for (const [user, email] of [
    [OPS, 'operations@staff.test'],
    [SUPPORT, 'support@staff.test'],
    [shopA.userId, shopA.email],
    [shopB.userId, shopB.email],
    [shopC.userId, shopC.email],
    [shopD.userId, shopD.email],
    [VIEWER.userId, VIEWER.email],
  ])
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, email])
  await sql("INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'SUPPORT')", [OPS, SUPPORT])
  for (const shop of [shopA, shopB, shopC, shopD]) {
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, shop.slug],
    )
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  }
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [shopA.tenantId, VIEWER.userId])
  for (const shop of [shopA, shopB, shopC, shopD]) {
    await generateOnboardingDraft(adminDb, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    await sql("UPDATE site SET locales = $2::text[], settings = jsonb_set(settings, '{locales}', to_jsonb($2::text[])) WHERE tenant_id = $1", [
      shop.tenantId,
      LOCALES,
    ])
  }
}, 180_000)
afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

describe('a certificate from the merchant to the public page', () => {
  it('shows it only while a staff member has checked what is recorded and it has not expired', async () => {
    const file = await evidenceFile(shopA, 'ce-report')
    const factId = await fact(shopA, 'cert_ce', 'CLAIM-7Q')
    const details = {
      number: 'CE-2026-001',
      standard: 'EN 60598-1',
      issuer: 'DEKRA',
      holderName: 'Partner Factory Co',
      holderIsSelf: false,
      models: ['HB-1'],
      validUntil: day(200),
    }
    const confirmed = await confirm(shopA, factId, { evidence: { sourceFileId: file.id, reference: details.number }, certificate: details })
    expect(confirmed.status, await confirmed.clone().text()).toBe(200)
    expect(await stateOf(shopA, factId)).toMatchObject({ state: 'waiting', number: details.number })

    // unchecked: neither on the certificates page nor anywhere else on the site
    let site = everything(await publish(shopA))
    expect(site).not.toContain('CE-2026-001')
    expect(site).not.toContain('CLAIM-7Q')

    // other people cannot write it, and no merchant role can write the check
    expect((await record(VIEWER, factId, { certificate: details })).status).toBe(403)
    expect((await record(shopB, factId, { certificate: details })).status).toBe(404)
    await expect(
      adminDb.asTenant({ tenantId: shopA.tenantId, userId: shopA.userId, actor: 'MEMBER' }, (tx) =>
        tx.query("UPDATE fact_evidence SET check_status = 'PASSED', checked_at = now(), check_result = '{}'"),
      ),
    ).rejects.toThrow(/permission denied/)
    await staffCookie(SUPPORT, 'SUPPORT')
    expect((await queue()).status).toBe(403)

    await staffCookie(OPS, 'OPERATIONS')
    const item = await itemFor(details.number)
    expect(item).toMatchObject({ holderName: 'Partner Factory Co', letterName: null })
    const opened = await openFile(new Request(`${ORIGIN}/x?which=certificate`), { params: Promise.resolve({ ref: item.ref }) })
    expect(opened.status).toBe(200)
    expect(Buffer.from(await opened.arrayBuffer()).toString()).toBe(file.bytes.toString())
    // the same audited route shows it in the browser; a download stays a download
    expect(opened.headers.get('content-disposition')).toMatch(/^attachment/)
    const shown = await openFile(new Request(`${ORIGIN}/x?which=certificate&view=1`), { params: Promise.resolve({ ref: item.ref }) })
    expect([shown.headers.get('content-type'), shown.headers.get('content-disposition')]).toEqual(['application/pdf', 'inline; filename="certificate.pdf"'])
    // not on a PDF: Chrome does not open one in a sandboxed document
    expect(shown.headers.get('content-security-policy')).toBeNull()
    expect(await decideOn(item, 'REFUSE')).toBe(400)
    expect(await decideOn(item, 'REFUSE', 'The number on the file is different')).toBe(200)
    expect(await stateOf(shopA, factId)).toMatchObject({ state: 'refused', reason: 'The number on the file is different' })
    site = everything(await publish(shopA))
    expect(site).not.toContain('CE-2026-001')
    expect(site).not.toContain('CLAIM-7Q')

    // corrected: back to waiting, and the old view of it can no longer be decided
    const corrected = { ...details, number: 'CE-2026-002' }
    expect((await record(shopA, factId, { certificate: corrected })).status).toBe(200)
    expect(await stateOf(shopA, factId)).toMatchObject({ state: 'waiting', number: 'CE-2026-002' })
    expect(await decideOn(item, 'PASS')).toBe(409)
    expect(await decideOn(await itemFor('CE-2026-002'), 'PASS')).toBe(200)
    expect(
      await decideOn(
        { ...item, version: (await sql<{ v: string }>(`SELECT to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS v FROM certificate`))[0]?.v ?? '' },
        'REFUSE',
        'too late now',
      ),
    ).toBe(409)
    expect(await stateOf(shopA, factId)).toMatchObject({ state: 'checked' })

    const published = await publish(shopA)
    const wording = { en: 'Manufactured by certified partner', 'zh-CN': '由持证工厂生产', 'zh-TW': '由持證工廠生產' }
    for (const locale of LOCALES) {
      const page = certificatesPage(published, locale)
      expect(page, locale).toContain('CE-2026-002')
      expect(page, locale).toContain(wording[locale as keyof typeof wording])
      expect(page, locale).toContain('Partner Factory Co')
    }
    expect(everything(await publish(shopB))).not.toContain('CE-2026-002')

    const audit = await sql<{ action: string; actor_type: string }>(
      "SELECT action, actor_type FROM audit_log WHERE action LIKE 'certificate.%' AND tenant_id = $1 ORDER BY created_at",
      [shopA.tenantId],
    )
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['certificate.record', 'certificate.file.open', 'certificate.check']))
    expect(audit.filter((a) => a.action === 'certificate.check')).toHaveLength(2)

    // changed after the check: waiting again, gone at the next publish
    expect((await record(shopA, factId, { certificate: { ...corrected, holderIsSelf: true } })).status).toBe(200)
    expect(await stateOf(shopA, factId)).toMatchObject({ state: 'waiting' })
    site = everything(await publish(shopA))
    expect(site).not.toContain('CE-2026-002')
    expect(site).not.toContain('CLAIM-7Q')

    // checked but expired: absent
    expect((await record(shopA, factId, { certificate: { ...corrected, validUntil: day(-1) } })).status).toBe(200)
    expect(await decideOn(await itemFor('CE-2026-002'), 'PASS'), 'an ended certificate cannot be passed').toBe(412)
    expect(await stateOf(shopA, factId)).toMatchObject({ state: 'expired' })
    site = everything(await publish(shopA))
    expect(site).not.toContain('CE-2026-002')
    expect(site).not.toContain('CLAIM-7Q')
  }, 180_000)

  it('lets a fact confirmed earlier with only a file get its details, with the authorization letter for another holder', async () => {
    const file = await evidenceFile(shopB, 'iso-certificate')
    const factId = await fact(shopB, 'cert_iso_9001', 'ISO-CLAIM-3Z')
    expect((await confirm(shopB, factId, { evidence: { sourceFileId: file.id, reference: 'ISO-55' } })).status).toBe(200)
    expect(await stateOf(shopB, factId)).toBeNull()
    expect(everything(await publish(shopB))).not.toContain('ISO-CLAIM-3Z')

    const letter = await evidenceFile(shopB, 'authorization-letter')
    const details = { number: 'ISO-55', holderName: 'Holder Group', holderIsSelf: false, authorizationFileId: letter.id }
    expect((await record(shopB, factId, { certificate: details })).status).toBe(200)
    await staffCookie(OPS, 'OPERATIONS')
    const item = await itemFor('ISO-55')
    expect(item.letterName).toBe('authorization-letter.pdf')
    expect(await decideOn(item, 'PASS')).toBe(200)
    const page = certificatesPage(await publish(shopB), 'en')
    expect(page).toContain('ISO 9001')
    expect(page).toContain('Holder: Holder Group')
    expect(page).not.toContain('Manufactured by certified partner')

    // deleting the checked record by SQL leaves no passed check behind
    await adminDb.asTenant({ tenantId: shopB.tenantId, userId: shopB.userId, actor: 'MEMBER' }, (tx) => tx.query('DELETE FROM certificate'))
    expect(await sql("SELECT 1 FROM fact_evidence WHERE tenant_id = $1 AND check_status <> 'PENDING'", [shopB.tenantId])).toHaveLength(0)
    expect(everything(await publish(shopB))).not.toContain('ISO-CLAIM-3Z')
  }, 180_000)

  it('keeps an unchecked product certification out of the product page', async () => {
    state.session = shopA
    const created = await createProduct(post({ nameZh: 'High bay', slug: 'high-bay', modelNo: 'HB-9' }))
    const { product } = (await created.json()) as { product: { id: string } }
    for (const [key, value] of [
      ['wattage', 'SPEC-150W'],
      ['cert_rohs', 'ROHS-CLAIM-9K'],
    ]) {
      const id = await fact(shopA, key as string, value as string, product.id)
      const body = key === 'cert_rohs' ? { evidence: { sourceFileId: (await evidenceFile(shopA, 'rohs')).id, reference: 'ROHS-0001' } } : {}
      const confirmed = await confirm(shopA, id, body)
      expect(confirmed.status, await confirmed.clone().text()).toBe(200)
    }
    const activated = await patchProduct(post({ status: 'ACTIVE' }), { params: Promise.resolve({ productId: product.id }) })
    expect(activated.status, await activated.clone().text()).toBe(200)

    const published = await publish(shopA)
    const page = published.get('products/high-bay/index.html') ?? ''
    expect(page).toContain('SPEC-150W')
    expect(everything(published)).not.toContain('ROHS-CLAIM-9K')
    expect(everything(published)).not.toContain('ROHS-0001')
  }, 180_000)

  it('lists checked records in the editor certificate block and drops every other citation of an unchecked claim', async () => {
    const confirmed = async (key: string, value: string, number: string) => {
      const file = await evidenceFile(shopC, `file-${number}`)
      const id = await fact(shopC, key, value)
      const details = { number, holderName: 'Own Works', holderIsSelf: true, validUntil: day(90) }
      expect((await confirm(shopC, id, { evidence: { sourceFileId: file.id, reference: number }, certificate: details })).status).toBe(200)
      return id
    }
    const checked = await confirmed('cert_ce', 'VAL-CHECKED', 'WALL-CE-1')
    const unchecked = await confirmed('cert_ul', 'VAL-UNCHECKED', 'WALL-UL-2')
    const refused = await confirmed('cert_rohs', 'VAL-REFUSED', 'WALL-RH-3')
    await staffCookie(OPS, 'OPERATIONS')
    expect(await decideOn(await itemFor('WALL-CE-1'), 'PASS')).toBe(200)
    expect(await decideOn(await itemFor('WALL-RH-3'), 'REFUSE', 'Wrong document attached')).toBe(200)

    state.session = shopC
    const draft = await loadHomeDraft(adminDb, shopC, 'en')
    const page = draft.page as { content: unknown[] }
    const block = (type: string, id: string, props: object) => ({ type, props: { id, _v: 1, ...props } })
    const says = (id: string, lead: string) => ({ type: 'p', children: [{ text: lead }, { $fact: id }] })
    const answer = (id: string) => ({ blocks: [says(id, 'Answer ')] })
    const added = [
      block('CertificateWall', 'wall-all', { title: 'Every certificate', source: { kind: 'all' }, showNumber: true }),
      block('CertificateWall', 'wall-picked', {
        title: 'Picked certificates',
        source: { kind: 'selected', certificates: [{ $fact: checked }, { $fact: unchecked }, { $fact: refused }] },
        showNumber: false,
      }),
      block('CertificateWall', 'wall-empty', { title: 'EMPTY-WALL', source: { kind: 'selected', certificates: [{ $fact: refused }] }, showNumber: false }),
      block('RichText', 'text-mixed', {
        width: 'normal',
        content: { blocks: [says(unchecked, 'DROPPED-PARAGRAPH '), { type: 'p', children: [{ text: 'KEPT-PARAGRAPH' }] }] },
      }),
      block('RichText', 'text-only', { width: 'normal', content: { blocks: [says(refused, 'DROPPED-TOO ')] } }),
      block('Faq', 'faq', {
        title: 'Questions',
        items: [
          { question: 'DROPPED-QUESTION', answer: answer(unchecked) },
          { question: 'KEPT-QUESTION', answer: { blocks: [{ type: 'p', children: [{ text: 'Yes' }] }] } },
        ],
      }),
      block('FeatureStrip', 'strip', {
        items: [
          { icon: 'award', title: 'DROPPED-FEATURE', text: { $fact: refused } },
          { icon: 'box', title: 'KEPT-FEATURE-A' },
          { icon: 'box', title: 'KEPT-FEATURE-B' },
        ],
      }),
    ]
    const saved = await saveDraft(adminDb, shopC, {
      pageId: draft.pageId,
      locale: 'en',
      baseVersion: draft.draftVersion,
      data: { ...page, content: [...page.content, ...added] },
      requiredBlockIds: [],
    })
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true })

    const published = await publish(shopC)
    const home = published.get('index.html') ?? ''
    const wall = (title: string) => home.slice(home.indexOf(title), home.indexOf('</ul>', home.indexOf(title)))
    expect(wall('Every certificate')).toContain('CE · WALL-CE-1')
    expect(wall('Picked certificates')).toMatch(/<li( data-cert="[^"]*")?>CE<\/li>/)
    for (const kept of ['KEPT-PARAGRAPH', 'KEPT-QUESTION', 'KEPT-FEATURE-A']) expect(home).toContain(kept)
    const site = everything(published)
    for (const gone of ['VAL-UNCHECKED', 'VAL-REFUSED', 'WALL-UL-2', 'WALL-RH-3', unchecked, refused, 'EMPTY-WALL', 'DROPPED-']) {
      expect(site).not.toContain(gone)
    }
  }, 180_000)

  it('shows staff what a pass lets the site say, never overwrites a shared record, and survives a corrected date', async () => {
    const own = (number: string) => ({ number, holderName: 'Own Works', holderIsSelf: true, validUntil: day(400) })
    const confirmWith = async (key: string, value: string, details: object, number: string) => {
      const file = await evidenceFile(shopD, `file-${value}`)
      const id = await fact(shopD, key, value)
      const res = await confirm(shopD, id, { evidence: { sourceFileId: file.id, reference: number }, certificate: details })
      return { id, res }
    }
    const first = await confirmWith('cert_ce', 'FIRST-VAL', own('SHARED-1'), 'SHARED-1')
    expect(first.res.status).toBe(200)
    await staffCookie(OPS, 'OPERATIONS')

    // the queue names every linked fact, and linking another one makes the seen version stale
    const seen = await itemFor('SHARED-1')
    expect(seen).toMatchObject({ facts: [{ name: 'CE', value: 'FIRST-VAL', product: null }] })
    const second = await confirmWith('ce_certificate', 'SECOND-VAL', own('SHARED-1'), 'SHARED-1')
    expect(second.res.status, await second.res.clone().text()).toBe(200)
    expect(await decideOn(seen, 'PASS')).toBe(409)
    expect((await itemFor('SHARED-1')) as unknown).toMatchObject({ facts: [{ value: 'FIRST-VAL' }, { value: 'SECOND-VAL' }] })
    expect(await decideOn(await itemFor('SHARED-1'), 'PASS')).toBe(200)

    // the same number with other details is refused, and the checked record stays
    const other = await confirmWith('x_ce', 'THIRD-VAL', { ...own('SHARED-1'), holderName: 'Somebody Else' }, 'SHARED-1')
    expect(other.res.status).toBe(409)
    expect(await other.res.json()).toMatchObject({ reason: 'number_in_use' })
    expect(await stateOf(shopD, first.id)).toMatchObject({ state: 'checked' })

    // another workspace cannot take the check back
    const recordId = (await sql<{ id: string }>("SELECT id FROM certificate WHERE tenant_id = $1 AND cert_number = 'SHARED-1'", [shopD.tenantId]))[0]?.id
    await adminDb.asTenant({ tenantId: shopA.tenantId, userId: shopA.userId, actor: 'MEMBER' }, (tx) =>
      tx.query('SELECT b2_withdraw_certificate_check($1::uuid)', [recordId]),
    )
    expect(await stateOf(shopD, first.id)).toMatchObject({ state: 'checked' })

    // a mistyped earlier date is corrected: the fact was never cut short by the unchecked change
    expect((await record(shopD, first.id, { certificate: { ...own('SHARED-1'), validUntil: day(2) } })).status).toBe(200)
    expect((await record(shopD, first.id, { certificate: own('SHARED-1') })).status).toBe(200)
    expect(await sql('SELECT valid_until FROM fact WHERE id = $1', [first.id])).toEqual([{ valid_until: null }])
    expect(await decideOn(await itemFor('SHARED-1'), 'PASS')).toBe(200)
    expect(certificatesPage(await publish(shopD), 'en')).toContain(day(400))

    // two names of the merchant's own with one number are two records
    const mine = await confirmWith('x_cert_alpha', 'ALPHA-VAL', own('SAME-NO'), 'SAME-NO')
    const theirs = await confirmWith('x_cert_beta', 'BETA-VAL', { ...own('SAME-NO'), holderName: 'Beta Works' }, 'SAME-NO')
    expect([mine.res.status, theirs.res.status]).toEqual([200, 200])

    // a candidate whose value changes after a check is waiting again
    const file = await evidenceFile(shopD, 'draft-file')
    const draftId = await fact(shopD, 'cert_fcc', 'DRAFT-VAL')
    expect((await record(shopD, draftId, { certificate: own('DRAFT-1'), sourceFileId: file.id })).status).toBe(200)
    expect(await decideOn(await itemFor('DRAFT-1'), 'PASS')).toBe(200)
    await adminDb.asTenant({ tenantId: shopD.tenantId, userId: shopD.userId, actor: 'MEMBER' }, (tx) =>
      tx.query(`UPDATE fact SET value = '{"t":"text","text":"CHANGED"}'::jsonb WHERE id = $1`, [draftId]),
    )
    expect(await sql("SELECT 1 FROM fact_evidence WHERE fact_id = $1 AND check_status = 'PASSED'", [draftId])).toHaveLength(0)

    // no PUBLIC grant on the reset functions
    const open = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_proc p, aclexplode(p.proacl) a
        WHERE p.proname IN ('b2_certificate_recheck', 'b2_fact_recheck') AND a.grantee = 0`,
    )
    expect(open[0]?.n).toBe(0)
  }, 180_000)

  it('keeps a record whose authorization letter was not scanned from being passed', async () => {
    const file = await evidenceFile(shopD, 'letter-case')
    const letter = await evidenceFile(shopD, 'letter-unscanned')
    const factId = await fact(shopD, 'cert_etl', 'ETL-VAL')
    const details = { number: 'LET-1', holderName: 'Holder Group', holderIsSelf: false, authorizationFileId: letter.id }
    expect((await confirm(shopD, factId, { evidence: { sourceFileId: file.id, reference: 'LET-1' }, certificate: details })).status).toBe(200)
    await sql("UPDATE source_file SET scan_status = 'PENDING' WHERE id = $1", [letter.id])
    await staffCookie(OPS, 'OPERATIONS')
    const item = await itemFor('LET-1')
    expect(item).toMatchObject({ letterScanned: false })
    expect(await decideOn(item, 'PASS')).toBe(412)
    expect(await decideOn(item, 'REFUSE', 'The letter cannot be opened')).toBe(200)
  }, 180_000)

  it('lets no article or automatic reply claim a certification before it is checked', async () => {
    const file = await evidenceFile(shopD, 'ul-file')
    const factId = await fact(shopD, 'cert_ul', 'yes')
    const number = 'ART-UL-1'
    const details = { number, holderName: 'Own Works', holderIsSelf: true }
    expect((await confirm(shopD, factId, { evidence: { sourceFileId: file.id, reference: number }, certificate: details })).status).toBe(200)
    const read = async () =>
      adminDb.asTenant({ tenantId: shopD.tenantId, userId: shopD.userId, actor: 'MEMBER' }, async (tx) => ({
        citable: (await loadUsableFacts(tx, shopD.tenantId, [factId])).length,
        unchecked: (await uncheckedCertifications(tx, shopD.tenantId)).filter((c) => c.id === factId).map((c) => c.name),
        reply: (await findReplyProblems(tx, shopD.tenantId, 'Our products are UL certified.')).claims.length,
      }))
    const before = await read()
    expect(before).toMatchObject({ citable: 0, unchecked: ['UL'] })
    expect(before.reply).toBeGreaterThan(0)
    await staffCookie(OPS, 'OPERATIONS')
    expect(await decideOn(await itemFor(number), 'PASS')).toBe(200)
    expect(await read()).toMatchObject({ citable: 1, unchecked: [] })
  }, 180_000)

  it('tells the owner and those who manage facts when a certificate is refused and when it is checked', async () => {
    const file = await evidenceFile(shopD, 'notice-file')
    const factId = await fact(shopD, 'cert_fcc', 'yes')
    const details = { number: 'NOTE-1', holderName: 'Own Works', holderIsSelf: true }
    expect((await confirm(shopD, factId, { evidence: { sourceFileId: file.id, reference: 'NOTE-1' }, certificate: details })).status).toBe(200)
    await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ed@shop.test', 'ed') ON CONFLICT DO NOTHING", [uid(43)])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'EDITOR', 'ACTIVE')", [shopD.tenantId, uid(43)])
    await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'vw@shop.test', 'vw') ON CONFLICT DO NOTHING", [uid(44)])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [shopD.tenantId, uid(44)])
    const notices = () =>
      sql<{ user_id: string; payload: { kind: string; name: string; result: string; reason: string | null } }>(
        `SELECT user_id::text AS user_id, payload FROM notification WHERE tenant_id = $1 AND payload->>'kind' = 'certificate_check'
            AND payload->>'name' = 'FCC NOTE-1' ORDER BY created_at, user_id`,
        [shopD.tenantId],
      )
    await staffCookie(OPS, 'OPERATIONS')
    // the words the public page would use, not just the fields
    expect((await itemFor('NOTE-1')) as unknown).toMatchObject({
      publicWording: { en: 'FCC · NOTE-1 · Holder: Own Works', 'zh-CN': 'FCC · NOTE-1 · 持证人: Own Works' },
    })
    const partner = await fact(shopD, 'cert_rcm', 'yes')
    const theirs = { number: 'PART-1', holderName: 'Partner Works', holderIsSelf: false }
    expect((await confirm(shopD, partner, { evidence: { sourceFileId: file.id, reference: 'PART-1' }, certificate: theirs })).status).toBe(200)
    expect(((await itemFor('PART-1')) as unknown as { publicWording: { en: string } }).publicWording.en).toBe(
      'RCM · PART-1 · Manufactured by certified partner (Partner Works)',
    )
    expect(await decideOn(await itemFor('NOTE-1'), 'REFUSE', 'The number is not on the report')).toBe(200)
    const refused = await notices()
    expect(refused.map((n) => n.user_id)).toEqual([shopD.userId, uid(43)])
    expect(refused[0]?.payload).toMatchObject({ result: 'FAILED', reason: 'The number is not on the report' })
    const mail = await sql(
      `SELECT 1 FROM notification_delivery d JOIN notification n ON n.id = d.notification_id
        WHERE n.tenant_id = $1 AND n.payload->>'name' = 'FCC NOTE-1' AND d.channel = 'EMAIL'`,
      [shopD.tenantId],
    )
    expect(mail).toHaveLength(2)

    // corrected and passed: told again
    expect((await record(shopD, factId, { certificate: { ...details, issuer: 'TUV' } })).status).toBe(200)
    await staffCookie(OPS, 'OPERATIONS')
    expect(await decideOn(await itemFor('NOTE-1'), 'PASS')).toBe(200)
    expect((await notices()).filter((n) => n.payload.result === 'PASSED')).toHaveLength(2)
  }, 180_000)
})
