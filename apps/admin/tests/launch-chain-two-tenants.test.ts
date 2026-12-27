// LAUNCH-CHAIN-TWO-TENANTS: the launch path of one merchant (A) while a second one (B) sees and changes nothing of it.
// Sign-up, sign-in, onboarding, first publish, buyer inquiry from the published site, quote, payment request and a wallet
// top-up by bank transfer confirmed by platform staff, through the real route handlers, the real storefront server and
// the real database entries on PGlite. Doubles only for outside services: mail (local profile returns the code) and the
// human check (sandbox adapter). All names and bank details are synthetic.
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (ctx.jar.has(name) ? { name, value: ctx.jar.get(name) } : undefined),
    set: (name: string, value: string) => void ctx.jar.set(name, value),
    delete: (name: string) => void ctx.jar.delete(name),
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`redirect:${target}`)
  },
}))

import { requestCode, signOut, verifyCode } from '@/app/login/actions'
import { normalizeTotpEnrollment } from '@/app/settings/two-factor/two-factor-model'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

const API = path.resolve(import.meta.dirname, '../src/app/api')
// other apps are loaded by path: their `@/` aliases are their own, and the admin type check does not cover them
const appFile = (relative: string) => new URL(`../../${relative}`, import.meta.url).pathname
const ORIGIN = 'http://localhost'
const ROOT = 'residential-agent.com'
const COMPANY = 'Ningbo Harbor Lighting Co., Ltd.'
type Shop = { tenantId: string; name: string; email: string; host: string; jar: Map<string, string> }
type Json = Record<string, any>

describe('launch chain for two tenants', () => {
  let t: TestDb
  let storage = ''
  let store: { port: number; close: () => Promise<void> }

  const rows = <T = Json>(sql: string, params: unknown[] = []) =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })

  /** One same-origin browser request of a signed-in merchant. `file` is the route folder, `params` its dynamic parts. */
  async function api(shop: Shop, method: string, file: string, params: Record<string, string> = {}, body?: unknown, extra: Record<string, string> = {}) {
    ctx.jar = shop.jar
    const mod = (await import(/* @vite-ignore */ path.join(API, file, 'route.ts'))) as Record<string, (r: Request, c: unknown) => Promise<Response>>
    const url = `${ORIGIN}/api/${file.replace(/\[(\w+)\]/g, (_, key) => params[key] ?? '')}`
    const res = await mod[method]!(
      new Request(url, {
        method,
        headers: { origin: ORIGIN, host: 'localhost', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve(params) },
    )
    const text = await res.text()
    return { status: res.status, text, json: (text.startsWith('{') ? JSON.parse(text) : null) as Json }
  }
  async function ok(shop: Shop, method: string, file: string, params: Record<string, string> = {}, body?: unknown, extra: Record<string, string> = {}) {
    const res = await api(shop, method, file, params, body, extra)
    expect([200, 201], `${shop.name} ${method} ${file}: ${res.status} ${res.text.slice(0, 300)}`).toContain(res.status)
    return res.json
  }

  /** A buyer's request to the running storefront, by Host header as nginx passes it on. */
  const buyer = (host: string, method: string, target: string, body?: unknown) =>
    new Promise<{ status: number; text: string; json: Json }>((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: store.port,
          method,
          path: target,
          // one connection per request: the server drops an idle one while the test is busy elsewhere
          agent: false,
          headers: {
            host,
            origin: `https://${host}`,
            'user-agent': 'Mozilla/5.0',
            ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
          },
        },
        (res) => {
          let text = ''
          res.on('data', (chunk) => (text += chunk))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text, json: text.startsWith('{') ? JSON.parse(text) : {} }))
        },
      )
      req.on('error', reject)
      req.end(data)
    })

  async function signUp(name: 'a' | 'b', locale: string): Promise<Shop> {
    const shop: Shop = { tenantId: '', name, email: `${name}@launch.test`, host: `launch-${name}.${ROOT}`, jar: new Map() }
    const code = await ok(shop, 'POST', 'signup/email-code', {}, { email: shop.email })
    const done = await ok(
      shop,
      'POST',
      'signup/complete',
      {},
      {
        email: shop.email,
        challengeId: code.challengeId,
        code: code.devCode,
        workspaceName: `Launch ${name}`,
        workspaceSlug: `launch-${name}`,
        locale,
        acceptedLegalVersions: code.legalDocs.map((doc: Json) => ({ kind: doc.kind, version: doc.version })),
      },
    )
    shop.tenantId = done.tenantId
    return shop
  }

  /** Signs the sign-up session out and signs in again with an e-mailed code. */
  async function signInAgain(shop: Shop) {
    ctx.jar = shop.jar
    await expect(signOut()).rejects.toThrow('redirect:/login')
    expect((await api(shop, 'GET', 'merchant/quotes')).status).toBe(401)
    const form = new FormData()
    form.set('email', shop.email)
    const asked = await requestCode({ step: 'email' }, form)
    form.set('code', String((asked as { devCode?: string }).devCode))
    await expect(verifyCode(asked, form)).rejects.toThrow('redirect:/')
    expect((await api(shop, 'GET', 'merchant/quotes')).status).toBe(200)
  }

  /** The wizard's own calls, ending with the first publish. Sign-up pinned the industry, so only the business type is asked. */
  async function onboardAndPublish(shop: Shop, locale: 'en' | 'zh-CN') {
    const { session } = await ok(shop, 'POST', 'onboarding/session')
    await ok(shop, 'POST', 'onboarding/wizard', {}, { businessType: 'oem' })
    await ok(shop, 'POST', 'onboarding/markets', {}, { sessionId: session.id, targetMarkets: ['DE'], siteLocales: [locale], defaultLocale: locale })
    await ok(shop, 'POST', 'onboarding/generate', {}, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale })
    const published = await ok(shop, 'POST', 'releases', {}, { locale })
    expect(published.release.status).toBe('LIVE')
    return String(published.release.id)
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    storage = await mkdtemp(path.join(os.tmpdir(), 'launch-chain-'))
    for (const [key, value] of Object.entries({
      APP_PROFILE: 'local',
      ACCESS_GATE_PASSWORD: '',
      ADMIN_AUTH_BACKEND: 'pg',
      DATABASE_URL: 'postgres://in-process.invalid/launch',
      STOREFRONT_STATIC_ROOT: storage,
      STOREFRONT_PUBLISH_TARGET_DISABLED: '',
      PLATFORM_SITE_ROOT_DOMAIN: ROOT,
      SITE_DOMAIN: ROOT,
      RESEND_API_KEY: '',
      SESSION_SECRET: 'x'.repeat(48),
      OPS_SESSION_SECRET: 'y'.repeat(48),
      FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    }))
      vi.stubEnv(key, value)
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    ctx.getDb.mockImplementation(async () => createEntryDb(t.appDriver, 'admin'))
    ;(globalThis as { __platformOpsDb?: unknown }).__platformOpsDb = Promise.resolve(createEntryDb(t.appDriver, 'ops'))
    // what the platform publishes before the first merchant arrives
    await rows(
      `INSERT INTO legal_document_version (doc_type, version, effective_at)
       SELECT d, 'v2.0', now() - interval '1 day' FROM unnest(ARRAY['TERMS','PRIVACY','AUP','DPA']) d ON CONFLICT DO NOTHING RETURNING 1 AS ok`,
    )
    // no PLATFORM_SITE_ROOT_DOMAIN here: infra/deploy/run-storefront.mjs does not pass it to the storefront
    const { startStorefrontServer } = await import(/* @vite-ignore */ appFile('storefront-worker/src/server-runtime.ts'))
    store = await startStorefrontServer({
      port: 0,
      staticRootDir: storage,
      env: { APP_PROFILE: 'local', NODE_ENV: 'production', STOREFRONT_SERVER_MODE: 'live', STOREFRONT_STATIC_ROOT: storage } as never,
      pgEdge: { edgeDb: createEntryDb(t.appDriver, 'edge') } as never,
    })
  }, 180_000)
  afterAll(async () => {
    await store?.close()
    delete (globalThis as { __platformOpsDb?: unknown }).__platformOpsDb
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await t?.close()
    await rm(storage, { recursive: true, force: true })
  }, 30_000)

  it('runs from sign-up to a credited top-up for A while B sees nothing of it', async () => {
    const a = await signUp('a', 'en')
    const b = await signUp('b', 'zh-CN')
    expect(b.tenantId).not.toBe(a.tenantId)

    /** Everything that identifies A or A's buyer; grows with every step. */
    const secrets = [a.tenantId, a.email, a.host, 'Launch a']
    const bSeesNothing = async (step: string) => {
      for (const list of [
        'merchant/inquiries',
        'merchant/quotes',
        'payment-requests',
        'merchant/payout-accounts',
        'notifications',
        'company/profile',
        'crm/contacts',
        'releases',
        'wallet/summary',
        'wallet/topups',
        'wallet/first-fund',
      ]) {
        const res = await api(b, 'GET', list)
        expect(res.status, `${step}: B GET ${list}: ${res.text.slice(0, 200)}`).toBe(200)
        for (const secret of secrets) expect(res.text, `${step}: B's ${list} shows ${secret}`).not.toContain(secret)
      }
    }
    /** B asks for one of A's objects by its id. */
    const bRefused = async (method: string, file: string, params: Record<string, string>, body?: unknown) => {
      const res = await api(b, method, file, params, body)
      expect([403, 404], `B ${method} ${file}: ${res.status} ${res.text.slice(0, 200)}`).toContain(res.status)
      for (const secret of secrets) expect(res.text).not.toContain(secret)
    }

    await bSeesNothing('sign-up')
    await signInAgain(a)
    await signInAgain(b)
    await bSeesNothing('sign-in')

    // onboarding and first publish
    expect((await buyer(a.host, 'GET', '/')).status).not.toBe(200)
    const releaseId = await onboardAndPublish(a, 'en')
    secrets.push(releaseId)
    const home = await buyer(a.host, 'GET', '/')
    expect(home.status).toBe(200)
    expect(home.text).toContain('/_api/inquiry')
    expect((await buyer(b.host, 'GET', '/')).status, 'B has not published yet').not.toBe(200)
    await bSeesNothing('A published')
    await bRefused('GET', 'releases/[releaseId]/qa-report', { releaseId })
    await onboardAndPublish(b, 'zh-CN')
    const bHome = await buyer(b.host, 'GET', '/')
    expect(bHome.status).toBe(200)
    expect(bHome.text).not.toContain('Launch a')

    // the buyer writes from A's published site
    const inquiry = {
      idempotencyKey: 'launch-inquiry-0000000001',
      buyerName: 'Greta Buyer',
      buyerEmail: 'greta@buyer.test',
      companyName: 'Nordlicht GmbH',
      message: 'Bitte 500 panels.',
      consent: { explicit: true, version: 'v1', text: 'ok', accepted: true },
      turnstileToken: 'sandbox-pass-token',
      landingPath: '/contact',
      requestedQuantity: 500,
    }
    const unchecked = await buyer(a.host, 'POST', '/_api/inquiry', { ...inquiry, turnstileToken: 'fail-bot-token' })
    expect(unchecked.status, 'a failed human check').toBe(403)
    expect(await rows('SELECT 1 FROM inquiry')).toHaveLength(0)
    expect((await buyer(a.host, 'POST', '/_api/inquiry', inquiry)).status).toBe(202)
    expect((await buyer(a.host, 'POST', '/_api/inquiry', inquiry)).status).toBe(202)
    const stored = await rows('SELECT id, tenant_id FROM inquiry')
    expect(stored).toEqual([{ id: expect.any(String), tenant_id: a.tenantId }])
    const inquiryId = String(stored[0]?.id)
    secrets.push(inquiryId, 'Nordlicht', 'greta@buyer.test')
    expect(JSON.stringify(await ok(a, 'GET', 'merchant/inquiries'))).toContain('Nordlicht')
    expect(JSON.stringify(await ok(a, 'GET', 'notifications'))).toContain(inquiryId)
    await bSeesNothing('inquiry')
    await bRefused('GET', 'merchant/inquiries/[inquiryId]', { inquiryId })
    await bRefused('POST', 'merchant/inquiries/[inquiryId]/assign', { inquiryId }, {})
    await bRefused('POST', 'merchant/inquiries/[inquiryId]/quote-drafts', { inquiryId }, { currency: 'EUR', idempotencyKey: 'launch-foreign-0000001' })

    // A's receiving bank account: two-factor, then the cooling period
    const started = await ok(a, 'POST', 'account/2fa/totp/enroll')
    const totpKey = normalizeTotpEnrollment(started)?.manualKey ?? ''
    const nextCode = () => {
      vi.setSystemTime(Date.now() + 31_000)
      return computeMerchantTotpCodeAt(totpKey, Date.now())
    }
    await ok(a, 'POST', 'account/2fa/totp/confirm', {}, { code: nextCode() })
    const account = {
      holderName: COMPANY,
      bankName: 'Example Bank',
      bankCountry: 'de',
      currency: 'EUR',
      accountNumber: 'SYNTH0000778899',
      swiftBic: 'EXAMDEFF',
      bankAddress: '1 Example Road',
    }
    const added = await ok(a, 'POST', 'merchant/payout-accounts', {}, account, { 'x-step-up-code': nextCode() })
    const accountId = String(added.accounts[0].id)
    secrets.push(accountId, 'SYNTH0000778899')
    // 24 hours cannot be waited for and the guard trigger forbids moving them, so only the test switches it off
    await t.admin.execInTransaction(`ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET LOCAL ROLE app_platform;
      UPDATE payout_account SET created_at = created_at - interval '25 hours', cooling_off_until = cooling_off_until - interval '25 hours';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;`)
    await bRefused('POST', 'merchant/payout-accounts/[accountId]', { accountId }, { action: 'cancel' })
    await ok(a, 'POST', 'merchant/payout-accounts/[accountId]', { accountId }, { action: 'activate' })
    await bSeesNothing('bank account')

    // quote
    await ok(a, 'PUT', 'company/profile', {}, { companyName: COMPANY, registeredAddress: '1 Port Road, Ningbo', employeeCount: 20, foundedYear: 2010 })
    secrets.push(COMPANY)
    await ok(a, 'POST', 'merchant/inquiries/[inquiryId]/assign', { inquiryId }, {})
    const draft = await ok(
      a,
      'POST',
      'merchant/inquiries/[inquiryId]/quote-drafts',
      { inquiryId },
      { currency: 'EUR', idempotencyKey: `ui-inq-quote-${inquiryId}` },
    )
    const quoteId = String(draft.id)
    secrets.push(quoteId)
    await ok(
      a,
      'PATCH',
      'merchant/quotes/[quoteId]',
      { quoteId },
      {
        incoterm: 'FOB',
        incotermPlace: 'Shenzhen',
        paymentTerms: '30% deposit, 70% before shipment',
        lines: [{ description: 'LED panel', quantity: '500', unit: 'pcs', unitPriceMinor: '1250' }],
      },
    )
    await bSeesNothing('quote draft')
    await bRefused('POST', 'merchant/quotes/[quoteId]/send', { quoteId }, {})
    const sent = await ok(a, 'POST', 'merchant/quotes/[quoteId]/send', { quoteId }, {})
    const link = new URL(String(sent.buyerViewUrl))
    expect(link.hostname).toBe(a.host)
    const token = String(link.searchParams.get('token'))
    secrets.push(token, sent.quote.number)
    expect((await buyer(a.host, 'GET', `${link.pathname}${link.search}`)).text).toContain('data-quote-accept-form')
    const seen = await buyer(a.host, 'GET', `/_api/quote/${token}`)
    expect(seen.json).toMatchObject({ currency: 'EUR', totalMinor: '625000', sellerLegalName: COMPANY })
    expect((await buyer(b.host, 'GET', `/_api/quote/${token}`)).status).toBe(404)
    expect((await buyer(a.host, 'POST', `/_api/quote/${token}/view`, {})).status).toBe(200)
    const accept = { acceptedByName: 'Greta Buyer', revision: seen.json.revision }
    expect((await buyer(b.host, 'POST', `/_api/quote/${token}/accept`, accept)).status).toBe(404)
    expect((await buyer(a.host, 'POST', `/_api/quote/${token}/accept`, accept)).json).toMatchObject({ status: 'ACCEPTED', alreadyAccepted: false })
    await bSeesNothing('quote accepted')
    await bRefused('GET', 'merchant/quotes/[quoteId]', { quoteId })

    // payment request by bank transfer
    const wanted = {
      quoteId,
      method: 'BANK_TRANSFER',
      planMilestones: [
        { seq: 1, kind: 'DEPOSIT', label: '30% deposit', amountMinor: '187500' },
        { seq: 2, kind: 'BALANCE', label: '70% balance', amountMinor: '437500' },
      ],
      milestoneSeq: 1,
      expiresAt: new Date(Date.now() + 14 * 864e5).toISOString(),
      idempotencyKey: 'launch-payment-0000000001',
    }
    await bRefused('POST', 'payment-requests', {}, { ...wanted, idempotencyKey: 'launch-payment-foreign-1' })
    const requested = await ok(a, 'POST', 'payment-requests', {}, wanted)
    const requestId = String(requested.paymentRequest.id)
    secrets.push(requestId)
    await ok(a, 'POST', 'payment-requests/[requestId]/share', { requestId }, { channel: 'portal' })
    const toPay = (await buyer(a.host, 'GET', `/_api/quote/${token}`)).json.paymentRequests
    expect(toPay).toMatchObject([{ id: requestId, method: 'BANK_TRANSFER', currency: 'EUR', amountMinor: '187500', status: 'PENDING' }])
    expect(JSON.stringify(toPay)).toContain('SYNTH0000778899')
    const paid = { bankReference: 'WIRE-BUYER-1', receivedAmountMinor: '187500', note: 'seen on the statement' }
    await bSeesNothing('payment requested')
    await bRefused('GET', 'payment-requests/[requestId]', { requestId })
    await bRefused('POST', 'payment-requests/[requestId]/mark-offline', { requestId }, paid)
    await ok(a, 'POST', 'payment-requests/[requestId]/mark-offline', { requestId }, paid)
    secrets.push('WIRE-BUYER-1')
    expect((await buyer(a.host, 'GET', `/_api/quote/${token}`)).json.paymentRequests).toMatchObject([{ id: requestId, status: 'SUCCEEDED' }])
    expect(await rows('SELECT tenant_id, status, currency, amount_minor::text FROM payment_request')).toEqual([
      { tenant_id: a.tenantId, status: 'SUCCEEDED', currency: 'EUR', amount_minor: '187500' },
    ])
    await bSeesNothing('payment received')

    // wallet top-up: A reports the transfer, platform staff confirm it against the bank statement
    const slip = { currency: 'USD', amountMinor: '50000', slipReferenceNo: 'WIRE-LAUNCH-1', payerAccountName: 'Launch A Ltd' }
    await ok(a, 'POST', 'wallet/transfer-slips', {}, slip)
    expect((await ok(a, 'POST', 'wallet/transfer-slips', {}, slip)).status).toBe('duplicate')
    const topups = await rows('SELECT id, tenant_id, status, currency, amount_minor::text FROM topup')
    expect(topups).toEqual([{ id: expect.any(String), tenant_id: a.tenantId, status: 'PENDING', currency: 'USD', amount_minor: '50000' }])
    const topupId = String(topups[0]?.id)
    secrets.push(topupId, 'WIRE-LAUNCH-1', 'Launch A Ltd', 'BANK-LAUNCH-1')
    expect((await ok(a, 'GET', 'wallet/summary')).availableMinor).toBe('0')
    await bSeesNothing('top-up reported')
    await bRefused('GET', 'wallet/topups/[topupId]', { topupId })

    const [staff] = await rows(`INSERT INTO user_account (email, display_name) VALUES ('ops@launch.test', 'Ops') RETURNING id`)
    await rows(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN') RETURNING 1 AS ok`, [staff!.id])
    const factor = generateOpsStaffTotpProvisioningBundle('ops@launch.test')
    await enrollOpsStaffTotpFactorInDb(createEntryDb(t.appDriver, 'ops'), { staffId: String(staff!.id), base32Key: factor.base32Key })
    const { signInOpsStaffAction } = await import(/* @vite-ignore */ appFile('ops/src/app/login/actions.ts'))
    const { POST: confirmTopupRoute } = await import(/* @vite-ignore */ appFile('ops/src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route.ts'))
    const staffJar = new Map<string, string>()
    ctx.jar = staffJar
    const login = new FormData()
    login.set('email', 'ops@launch.test')
    login.set('totp', computeOpsStaffTotpCodeAt(factor.base32Key, Date.now()))
    await expect(signInOpsStaffAction({}, login)).rejects.toThrow('redirect:/')

    const confirm = async (jar: Map<string, string>, tenantId: string) => {
      ctx.jar = jar
      const topupRef = topupId.replaceAll('-', '')
      const res = await confirmTopupRoute(
        new Request(`${ORIGIN}/api/ops/wallet-metering/topups/${topupRef}/confirm`, {
          method: 'POST',
          headers: { origin: ORIGIN, host: 'localhost', 'content-type': 'application/json' },
          body: JSON.stringify({ tenantId, bankReference: 'BANK-LAUNCH-1', amountMinor: '50000', reason: 'seen on the statement' }),
        }),
        { params: Promise.resolve({ topupRef }) },
      )
      return { status: res.status, json: (await res.json()) as Json }
    }
    expect((await confirm(b.jar, a.tenantId)).status, 'a merchant session is no staff session').toBe(401)
    expect((await confirm(staffJar, b.tenantId)).status, "A's top-up cannot be credited to B").toBeGreaterThanOrEqual(400)
    expect((await confirm(staffJar, a.tenantId)).json).toMatchObject({ status: 'CREDITED', deduplicated: false })
    expect((await confirm(staffJar, a.tenantId)).json).toMatchObject({ status: 'CREDITED', deduplicated: true })
    expect((await ok(a, 'GET', 'wallet/summary')).availableMinor).toBe('50000')
    expect(await ok(b, 'GET', 'wallet/summary'), 'B has no wallet').toMatchObject({ walletOpened: false })
    await bSeesNothing('top-up credited')
    expect((await buyer(b.host, 'GET', `/_api/quote/${token}`)).status).toBe(404)
  }, 240_000)
})
