// Batch 40: A1-11 — a sign-in from a browser this account has never used records one security notice, which the
// hourly job mails. Decided from the session and sign-in records that already exist. Real migrations, real sign-in.

import { computeMerchantTotpCodeAt, confirmMerchantTotpFactorInDb, enrollMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { getBuiltinHelpGuides } from '../src/app/help/help-changelog-support-model'
import { completeAdminSecondFactor, completeEmailLogin, configureAdminAuthBackend, startEmailLogin } from '../src/server/auth'
import { MINUTE_EVENTS, sendDueNotificationMails } from '../src/server/notification-sweep.ts'

const chrome = (v: number) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1'

describe('batch 40 new device notice', () => {
  let tdb: TestDb
  const sent: { to: unknown; subject: string; text: string }[] = []
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const one = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
  const notices = () => sql<{ tenant_id: string }>("SELECT tenant_id::text FROM notification WHERE payload ->> 'kind' = 'new_device'")
  // a test key for the authenticator seed, nothing real
  const env = { FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }
  const signIn = async (userAgent: string, email = 'two@x.test') => {
    const challenge = await startEmailLogin(email)
    return completeEmailLogin(challenge.challengeId, challenge.devCode ?? '', { userAgent })
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    const user = await one("INSERT INTO user_account (email, display_name) VALUES ('two@x.test', 'two')", [])
    for (const slug of ['first-co', 'second-co']) {
      const tenant = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'm', 'm', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenant, user])
    }
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    configureAdminAuthBackend({ db: createEntryDb(tdb.appDriver, 'admin'), env })
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('says nothing for the first sign-in or the same browser after an update', async () => {
    expect(await signIn(chrome(140))).toBeTruthy()
    expect(await signIn(chrome(141))).toBeTruthy()
    expect(await notices()).toEqual([])
  })

  it('records one notice for a new device, not one per workspace, and none the next time', async () => {
    expect(await signIn(PHONE)).toBeTruthy()
    expect(await signIn(PHONE)).toBeTruthy()
    expect(await notices()).toHaveLength(1)
  })

  // the job that runs every minute, with the person in quiet hours all day and on the daily digest
  const minuteJob = async () => {
    sent.length = 0
    await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'), MINUTE_EVENTS)
    return sent
  }
  const preference = (email: string, channels: string) =>
    sql(
      `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, quiet_start_minute, quiet_end_minute)
       SELECT m.tenant_id, m.user_id, '*', $2::text[], true, 0, 1439 FROM membership m JOIN user_account u ON u.id = m.user_id
        WHERE u.email = $1
       ON CONFLICT (tenant_id, user_id, event_type) DO UPDATE SET channels = EXCLUDED.channels`,
      [email, channels],
    )

  it('mails it from the minute job at once, past quiet hours and the digest', async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', 'https://admin.neutral-host.test')
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `m-${Math.random()}` })
    })
    await preference('two@x.test', '{EMAIL}')
    const mails = await minuteJob()
    expect(mails).toHaveLength(1)
    expect(mails[0]?.subject).toMatch(/^(安全提醒|Security notice)：?:? ?.*(新设备|new device)/)
    expect(mails[0]?.text).toContain('https://admin.neutral-host.test/settings/devices')
    expect(await minuteJob()).toHaveLength(0)
  })

  it.each(['totp', 'recovery_code'] as const)('tells a new device only once the second step passed (%s)', async (mode) => {
    const email = `${mode.replace('_', '-')}@x.test`
    const user = await one("INSERT INTO user_account (email, display_name) VALUES ($1, 'm')", [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) SELECT id, $1::uuid, 'ADMIN', 'ACTIVE' FROM tenant WHERE slug = 'first-co'", [user])
    await signIn(chrome(140), email)
    const db = createEntryDb(tdb.appDriver, 'admin')
    const enrolled = await enrollMerchantTotpFactorInDb(db, { userId: user, accountEmail: email, env })
    const at = Date.now() - 60_000
    const { recoveryCodesPlainOnce } = await confirmMerchantTotpFactorInDb(db, {
      userId: user,
      code: computeMerchantTotpCodeAt(enrolled.base32Key, at),
      timestampMs: at,
      env,
    })
    const count = async () => (await sql("SELECT 1 FROM notification WHERE user_id = $1::uuid AND payload ->> 'kind' = 'new_device'", [user])).length
    const pending = await signIn(PHONE, email)
    expect(pending?.requiresMfa).toBe(true)
    expect(await count()).toBe(0)
    const code = mode === 'totp' ? computeMerchantTotpCodeAt(enrolled.base32Key, Date.now()) : (recoveryCodesPlainOnce[0] ?? '')
    expect((await completeAdminSecondFactor({ token: pending?.token ?? '', mode, code })).ok).toBe(true)
    expect(await count()).toBe(1)
  })

  it('leaves the person who switched e-mail off without a mail', async () => {
    await minuteJob()
    await preference('two@x.test', '{}')
    await signIn('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36')
    expect(await notices().then((rows) => rows.length)).toBeGreaterThan(1)
    expect(await minuteJob()).toHaveLength(0)
  })

  it('mails it although the new session switched the mail off before the job ran', async () => {
    await preference('two@x.test', '{EMAIL}')
    await signIn('Mozilla/5.0 (iPad; CPU OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/604.1')
    await preference('two@x.test', '{}')
    expect(await minuteJob()).toHaveLength(1)
    expect(await minuteJob()).toHaveLength(0)
  })

  it('counts a sign-in that names no browser as a new device', async () => {
    const before = (await notices()).length
    await signIn('')
    expect(await notices()).toHaveLength(before + 1)
    await signIn(' ')
    expect(await notices()).toHaveLength(before + 1)
  })

  it('still signs in when the notice cannot be written', async () => {
    await tdb.admin.query('REVOKE INSERT ON notification FROM app_user')
    try {
      expect(await signIn('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBeTruthy()
    } finally {
      await tdb.admin.query('GRANT INSERT ON notification TO app_user')
    }
  })

  it('the domain help article only promises a certificate when the service is connected', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const off = getBuiltinHelpGuides(locale, 'task:bind_domain')[0]?.bodyMd ?? ''
      const on = getBuiltinHelpGuides(locale, 'task:bind_domain', true)[0]?.bodyMd ?? ''
      expect(off).toMatch(locale === 'en' ? /no HTTPS certificate can be issued/ : /暂时无法签发/)
      expect(off).not.toMatch(/自动签发|issued automatically|provisioned automatically/)
      expect(on).toMatch(locale === 'en' ? /issued automatically/ : /自动签发/)
    }
  })
})
