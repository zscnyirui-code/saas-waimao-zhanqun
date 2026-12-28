// The unsubscribe page speaks the language of the mail it was in, else the browser's. Only the database is stubbed.
import { describe, expect, it, vi } from 'vitest'

const { added } = vi.hoisted(() => ({ added: { value: true } }))
vi.mock('@/server/db', () => ({
  getDb: async () => ({
    asAuth: async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn({ query: async () => ({ rows: [{ newly_suppressed: added.value }] }) }),
  }),
}))

import { GET } from '@/app/api/public/unsubscribe/[token]/route'
import { dispatchOutreachBatchViaResend, signOutreachUnsubscribeToken } from '@/server/d6-f7-operations-pg'

const claims = { tenantId: 'a1000000-3838-4000-8000-000000000001', sequenceId: null, email: 'buyer@example.test' }
const open = async (token: string, accept?: string) => {
  const res = await GET(new Request('https://x.test/u', accept ? { headers: { 'accept-language': accept } } : {}), {
    params: Promise.resolve({ token }),
  })
  return { status: res.status, html: await res.text() }
}

/** the link a mail with this text carries */
async function linkIn(draftText: string) {
  let text = ''
  await dispatchOutreachBatchViaResend({
    sequenceId: 'a1000000-3838-4000-8000-000000000002',
    sequenceName: 'S',
    tenantId: claims.tenantId,
    tenantLegalName: 'Acme',
    tenantAddressOrCountry: '12 Harbour Road, Penang 10200',
    draftText,
    recipients: [{ email: claims.email, country: 'DE', hasOptIn: true }],
    effectiveDailyCap: 1,
    publicOrigin: 'https://admin.neutral-host.test',
    env: { ...process.env, RESEND_API_KEY: 'x'.repeat(12) },
    fetchImpl: (async (_url: string, init: RequestInit) => {
      text = (JSON.parse(String(init.body)) as { text: string }).text
      return new Response('{}')
    }) as never,
  } as never)
  return decodeURIComponent(/\/api\/public\/unsubscribe\/(\S+)/.exec(text)?.[1] ?? '')
}

describe('the unsubscribe page', () => {
  it.each([
    ['de', 'Guten Tag, wir haben ein neues Angebot für Sie und die Preise.', 'Sie wurden abgemeldet'],
    ['zh-CN', '您好，这是我们的最新产品目录。', '您已退订'],
    ['en', 'Hello, we would like to show you our new products for your shop.', 'You have been unsubscribed'],
  ])('is in the language of the mail (%s), whatever the browser says', async (lang, draft, heading) => {
    const { html } = await open(await linkIn(draft), 'fr-FR,fr;q=0.9')
    expect(html).toContain(`<html lang="${lang}"`)
    expect(html).toContain(heading)
  })

  it.each([
    ['es', 'es-MX,es;q=0.9,en;q=0.5', 'Se ha dado de baja'],
    ['fr', 'ko;q=1, fr;q=0.8', 'Vous êtes désabonné'],
    ['pt', 'pt-BR', 'A sua subscrição foi cancelada'],
    ['ru', 'ru', 'Вы отписаны'],
    ['ja', 'ja-JP', '配信を停止しました'],
    ['ar', 'ar-EG', 'تم إلغاء اشتراكك'],
    ['zh-TW', 'zh-HK', '您已取消訂閱'],
    ['en', 'ko-KR', 'You have been unsubscribed'],
  ])('falls back to the browser (%s)', async (lang, accept, heading) => {
    const { html } = await open(signOutreachUnsubscribeToken(claims), accept)
    expect(html).toContain(`<html lang="${lang}"${lang === 'ar' ? ' dir="rtl"' : ''}>`)
    expect(html).toContain(heading)
  })

  it('says so when the address was off the list already', async () => {
    added.value = false
    const { status, html } = await open(signOutreachUnsubscribeToken(claims), 'de')
    added.value = true
    expect(status).toBe(200)
    expect(html).toContain('Sie sind bereits abgemeldet')
  })

  it('tells an unknown link nothing, in the browser’s language', async () => {
    const forged = `${signOutreachUnsubscribeToken({ ...claims, language: 'ja' } as never).slice(0, -4)}AAAA`
    const german = await open(forged, 'de')
    expect(german.status).toBe(400)
    expect(german.html).toContain('Ungültiger oder abgelaufener Abmeldelink')
    expect(german.html).not.toContain(claims.email)
    // the language a broken link claims is not believed, and it answers like any other
    expect(german).toEqual(await open('u1.nothing.at-all', 'de'))
    expect((await open('u1.nothing.at-all')).html).toContain('Invalid or expired unsubscribe link')
  })
})
