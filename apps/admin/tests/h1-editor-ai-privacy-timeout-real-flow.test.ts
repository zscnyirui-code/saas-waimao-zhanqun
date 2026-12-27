// H1-14 / H1-10 rule 2: personal data reaches the model provider only as placeholders and is restored in the result.
// H1-17: a provider that never answers is given up and the backup model is tried.
// Real server function, routing, migrations and `admin` database entry; only the provider (fetch) is stubbed.
// Every address, name and number below is made up.
import type { PageData } from '@platform/sitespec'
import { coreRegistry } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewAiProposal } from '@/editor/ai-edit'
import { proposeEditorAiEdit } from '@/server/ai-proposer'
import { saveCallableChoice } from '@/server/platform-model-routing'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const BASE = 'https://models.neutral-host.test/v1'
const PRIMARY = 'neutral-main'
const BACKUP = 'neutral-backup'
const env = {
  AI_GATEWAY_API_KEY: 'x'.repeat(8),
  AI_GATEWAY_BASE_URL: BASE,
  AI_GATEWAY_MODEL: `${PRIMARY},${BACKUP}`,
  AI_GATEWAY_DATA_REGION: 'SG',
}

const EMAIL = 'buyer@example.com'
const PHONE = '+1 202-555-0143'
const CN_PHONE = '13800000000'
const WECHAT = 'ann_test_01'
const PERSON = 'Ann Sample'
const PAGE_EMAIL = 'sales@example.org'
const PAGE_PHONE = '+1 202-555-0178'
const SPECS = 'PAR30-12W-3000K, 220-240V, IP65, CRI 90, 50,000 h, HS 9405.42.0000, ISO 9001:2015, VALVE-304'
const PREFIX = 'Change the headline to '
const PLACEHOLDER = /\[\[[^\]]+\]\]/g

const pageWith = (subheadline: string, description = 'Factory direct'): PageData =>
  ({
    root: { props: { title: 'Home', description } },
    content: [{ type: 'Hero', props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'hero-1', subheadline } }],
  }) as unknown as PageData

interface Received {
  model: string
  raw: string
  userInstruction: string
  page: { root: unknown; content: { props: { subheadline: string } }[] }
}
type Provider = (got: Received, signal: AbortSignal | undefined) => Response | Promise<Response>

const reply = (ops: unknown[], summary = 's') =>
  Response.json({ choices: [{ message: { content: JSON.stringify({ ops, summary }) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
/** Behaves like a model that copies the text it was given into the headline and the summary */
const copyInstruction: Provider = (got) => {
  const value = got.userInstruction.slice(PREFIX.length)
  return reply([{ op: 'replace', path: '/content/0/props/headline', value }], `Headline: ${value}`)
}
const headline = (value: string) => ({ ops: [{ op: 'replace', path: '/content/0/props/headline', value }], summary: `Headline: ${value}` })

describe('editor AI: personal data and silent providers', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let received: Received[] = []
  let provider: Provider = copyInstruction

  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const db = () => createEntryDb(tdb.appDriver, 'admin')
  const person = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    return found
  }
  /** 'backed' has a primary and a backup model; 'single' has only the default model */
  const edit = async (who: string, instruction: string, page = pageWith('Plain text')) => {
    const res = await proposeEditorAiEdit({ db: db(), session: person(who), page, instruction, locale: 'en', env })
    if (!res.ok) throw new Error(res.issues.join(';'))
    return res
  }
  const records = async (who: string) =>
    (
      await sql<{ key: string; status: string }>(
        'SELECT e.key, c.status FROM model_call c JOIN model_endpoint e ON e.id = c.endpoint_id WHERE c.tenant_id = $1::uuid ORDER BY c.created_at',
        [person(who).tenantId],
      )
    ).map((r) => `${r.key}:${r.status}`)

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const slug of ['backed', 'single']) {
      const tenantId =
        (
          await sql<{ id: string }>(
            `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
             VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
            [slug],
          )
        )[0]?.id ?? ''
      const userId =
        (await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [`${slug}@x.test`]))[0]?.id ?? ''
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
      people[slug] = { tenantId, userId }
    }
    for (const model of [PRIMARY, BACKUP]) {
      await sql(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
         VALUES ($1, 'neutral', $1, $2, 'VENDOR', 'SG', false, true)`,
        [model, BASE],
      )
    }
    await saveCallableChoice(db(), person('backed'), 'assistant', PRIMARY, BACKUP, env)
  }, 120_000)

  beforeEach(() => {
    received = []
    provider = copyInstruction
    vi.stubGlobal('fetch', async (_url: string, init: { body: string; signal?: AbortSignal }) => {
      const body = JSON.parse(init.body) as { model: string; messages: { role: string; content: string }[] }
      const sent = JSON.parse(body.messages.find((m) => m.role === 'user')?.content ?? '{}') as { userInstruction: string; pageSummary: Received['page'] }
      const got: Received = { model: body.model, raw: init.body, userInstruction: sent.userInstruction, page: sent.pageSummary }
      received.push(got)
      return provider(got, init.signal)
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await tdb?.close()
  })

  describe('H1-14 personal data', () => {
    it.each([
      ['e-mail', `Mail ${EMAIL} today`, [EMAIL]],
      ['international phone', `Call ${PHONE} today`, [PHONE]],
      ['Chinese mobile', `电话 ${CN_PHONE}`, [CN_PHONE]],
      ['WeChat ID', `WeChat: ${WECHAT}`, [WECHAT]],
      ['contact name', `Contact: ${PERSON}`, [PERSON]],
      ['several kinds at once', `Contact: ${PERSON}, ${EMAIL}, ${PHONE}`, [PERSON, EMAIL, PHONE]],
    ])('%s in the instruction is hidden from the provider and restored in the result', async (_kind, text, secrets) => {
      const res = await edit('single', PREFIX + text)
      expect(received).toHaveLength(1)
      for (const secret of secrets) expect(received[0]?.raw).not.toContain(secret)
      expect(res.mode).toBe('gateway')
      expect(res.proposal).toEqual(headline(text))
    })

    it('personal data in the page content is hidden, and restored where the model reuses it', async () => {
      const text = `Write to ${PAGE_EMAIL} or call ${PAGE_PHONE}`
      const page = pageWith(text, `Contact: ${PERSON}`)
      const before = structuredClone(page)
      provider = (got) =>
        reply([{ op: 'replace', path: '/content/0/props/subheadline', value: `${got.page.content[0]?.props.subheadline}. We reply in 24 hours.` }])
      const res = await edit('single', 'Add our reply time below the headline', page)
      for (const secret of [PAGE_EMAIL, PAGE_PHONE, PERSON]) expect(received[0]?.raw).not.toContain(secret)
      expect(res.proposal.ops).toEqual([{ op: 'replace', path: '/content/0/props/subheadline', value: `${text}. We reply in 24 hours.` }])
      expect(page).toEqual(before)
    })

    it('an address in the instruction and another in the page are not mixed up', async () => {
      provider = (got) =>
        reply([
          { op: 'replace', path: '/content/0/props/headline', value: got.page.content[0]?.props.subheadline },
          { op: 'replace', path: '/content/0/props/subheadline', value: got.userInstruction.slice(PREFIX.length) },
        ])
      const res = await edit('single', PREFIX + EMAIL, pageWith(PAGE_EMAIL))
      expect(received[0]?.raw).not.toContain(EMAIL)
      expect(received[0]?.raw).not.toContain(PAGE_EMAIL)
      expect(res.proposal.ops).toEqual([
        { op: 'replace', path: '/content/0/props/headline', value: PAGE_EMAIL },
        { op: 'replace', path: '/content/0/props/subheadline', value: EMAIL },
      ])
    })

    it('the backup model gets placeholders too, and its result is restored', async () => {
      const text = `Mail ${EMAIL} or ${PHONE}`
      provider = (got, signal) => (got.model === PRIMARY ? new Response('down', { status: 503 }) : copyInstruction(got, signal))
      const res = await edit('backed', PREFIX + text, pageWith(`Write to ${PAGE_EMAIL}`))
      expect(received.map((r) => r.model)).toEqual([PRIMARY, BACKUP])
      for (const { raw } of received) for (const secret of [EMAIL, PHONE, PAGE_EMAIL]) expect(raw).not.toContain(secret)
      expect(res).toMatchObject({ mode: 'gateway', usedFallback: true, endpointKey: BACKUP, proposal: headline(text) })
    })

    it('two merchants editing at the same time each get their own data back', async () => {
      let release = () => {}
      const bothArrived = new Promise<void>((resolve) => {
        release = resolve
      })
      provider = async (got, signal) => {
        if (received.length === 2) release()
        await bothArrived
        return copyInstruction(got, signal)
      }
      const [a, b] = await Promise.all([edit('single', `${PREFIX}Mail ${EMAIL}`), edit('backed', `${PREFIX}Mail ${PAGE_EMAIL}`)])
      for (const { raw } of received) for (const secret of [EMAIL, PAGE_EMAIL]) expect(raw).not.toContain(secret)
      expect(a.proposal).toEqual(headline(`Mail ${EMAIL}`))
      expect(b.proposal).toEqual(headline(`Mail ${PAGE_EMAIL}`))
    })

    it('a text without personal data is sent unchanged, specifications included', async () => {
      const page = pageWith(SPECS)
      const res = await edit('single', PREFIX + SPECS, page)
      expect(received[0]?.userInstruction).toBe(PREFIX + SPECS)
      expect(received[0]?.page).toEqual({ root: page.root, content: page.content })
      expect(res.proposal).toEqual(headline(SPECS))
    })

    it('specifications next to personal data, and a part number that looks like a phone number, come back intact', async () => {
      const text = `${SPECS}, part 0755-12345678, mail ${EMAIL}`
      const res = await edit('single', PREFIX + text)
      expect(received[0]?.raw).not.toContain(EMAIL)
      expect(received[0]?.userInstruction).toContain(SPECS)
      expect(res.proposal).toEqual(headline(text))
    })

    it.each([
      ['把联系人：张三改成李四', '改成', '联系人：', '张三', '李四'],
      ['把联系人：张三改为李四', '改为', '联系人：', '张三', '李四'],
      ['Change Contact: Ann Sample to Bob Lee', ' to ', 'Contact: ', 'Ann Sample', 'Bob Lee'],
    ])('"%s": both names are hidden one by one, the instruction stays readable', async (instruction, verb, label, from, to) => {
      const page = pageWith(label + from)
      // Behaves like a model that finds the first name in the page and puts the second one there
      provider = (got) => {
        const [first = '?', second = '?'] = got.userInstruction.match(PLACEHOLDER) ?? []
        return reply([{ op: 'replace', path: '/content/0/props/subheadline', value: got.page.content[0]?.props.subheadline.replace(first, second) }])
      }
      const res = await edit('single', instruction, page)
      const sent = received[0]?.userInstruction ?? ''
      expect(sent.replace(PLACEHOLDER, '<name>')).toBe(instruction.replace(from + verb + to, `<name>${verb}<name>`))
      expect(new Set(sent.match(PLACEHOLDER)).size).toBe(2)
      for (const name of [from, to]) expect(received[0]?.raw).not.toContain(name)
      expect(res.mode).toBe('gateway')
      expect(res.proposal.ops).toEqual([{ op: 'replace', path: '/content/0/props/subheadline', value: label + to }])
    })

    it.each([
      ['wa.me link', 'Message us at https://wa.me/8613800000000', '8613800000000'],
      ['WhatsApp number without a colon', 'WhatsApp 8613800000000', '8613800000000'],
      ['US number with dashes', 'Call 202-555-0143 today', '202-555-0143'],
      ['US number with brackets', 'Call (202) 555-0143 today', '555-0143'],
      ['WeChat ID after 改成', `把微信改成 ${WECHAT}`, WECHAT],
      ['WeChat ID without a colon', `WeChat ID ${WECHAT}`, WECHAT],
    ])('%s is hidden in the instruction and in the page, and restored in both', async (_kind, text, secret) => {
      provider = (got) =>
        reply([
          { op: 'replace', path: '/content/0/props/headline', value: got.userInstruction.slice(PREFIX.length) },
          { op: 'replace', path: '/content/0/props/subheadline', value: `${got.page.content[0]?.props.subheadline} (24 h)` },
        ])
      const res = await edit('single', PREFIX + text, pageWith(text))
      expect(received[0]?.raw).not.toContain(secret)
      expect(res.mode).toBe('gateway')
      expect(res.proposal.ops).toEqual([
        { op: 'replace', path: '/content/0/props/headline', value: text },
        { op: 'replace', path: '/content/0/props/subheadline', value: `${text} (24 h)` },
      ])
    })

    it('a button link to wa.me is hidden from the provider and is a valid link in the reviewed page', async () => {
      const href = 'https://wa.me/8613800000000'
      const page = pageWith('Plain text')
      page.content.push({ type: 'CtaBanner', props: { ...structuredClone(coreRegistry.get('CtaBanner')?.defaults ?? {}), id: 'cta-1' } } as never)
      const ask = 'Set the button link to '
      provider = (got) => reply([{ op: 'replace', path: '/content/1/props/action/link', value: { kind: 'url', href: got.userInstruction.slice(ask.length) } }])
      const res = await edit('single', ask + href, page)
      expect(received[0]?.raw).not.toContain('8613800000000')
      const reviewed = reviewAiProposal(page, res.proposal, coreRegistry, { requiredBlockIds: [], factBindings: [] })
      if (!reviewed.ok) throw new Error(reviewed.issues.join(';'))
      expect(reviewed.preview.content[1]?.props).toMatchObject({ action: { link: { kind: 'url', href } } })
    })

    it.each([
      ['Contact: our sales team today'],
      ['Contact: Silver alloy'],
      ['Cell: 18650-3000'],
      ['LED 5050-2835, SKU AB-2835-5050, part 304-316'],
      ['600x600x10 mm, 1200-1500 lm, 100-277 V'],
      ['USD 1,250.00, $12.50-15.00, MOQ 1000-5000 pcs'],
      ['2026-12-25, 25/12/2026, 2019-2026, since 1998'],
      ['HS 9405.42.0000, HS 940542, EN 60598-1'],
      ['WeChat support and WhatsApp chat available'],
    ])('ordinary copy "%s" stays readable for the provider', async (text) => {
      const res = await edit('single', PREFIX + text, pageWith(text))
      expect(received[0]?.userInstruction).toBe(PREFIX + text)
      expect(received[0]?.page.content[0]?.props.subheadline).toBe(text)
      expect(res.proposal).toEqual(headline(text))
    })
  })

  describe('H1-17 a provider that never answers', () => {
    // The spec names no number. This is only the longest wait per model that a merchant could still call bounded.
    const MAX_WAIT_PER_MODEL_MS = 120_000
    const STEP_MS = 1_000
    let waited = 0

    /** Silent until the caller aborts, as a real fetch would be */
    const neverAnswers = (signal: AbortSignal | undefined) =>
      new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) reject(signal.reason)
        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    /** Sends the headers, then nothing */
    const stallsInBody = (signal: AbortSignal | undefined) =>
      new Response(
        new ReadableStream({
          start: (c) => {
            c.enqueue(new TextEncoder().encode('{"choices":'))
            signal?.addEventListener('abort', () => c.error(signal.reason))
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      )
    const realTick = () => new Promise<void>((resolve) => setImmediate(resolve))
    /** Moves the clock, only after the first provider call started, until `done` or the limit */
    const advance = async (done: () => boolean, limitMs: number) => {
      while (!done() && waited < limitMs) {
        await vi.advanceTimersByTimeAsync(STEP_MS)
        waited += STEP_MS
        for (let i = 0; i < 5; i++) await realTick()
      }
    }
    const start = async (who: string, instruction = `${PREFIX}LED`) => {
      let settled = false
      const result = edit(who, instruction).finally(() => {
        settled = true
      })
      result.catch(() => {})
      while (received.length === 0 && !settled) await realTick()
      return { result, settled: () => settled }
    }

    beforeEach(() => {
      waited = 0
      // setImmediate stays real, so the in-process database keeps working
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      // The built-in runs on a native clock that fake timers do not move
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const controller = new AbortController()
        setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms)
        return controller.signal
      })
    })

    it.each([
      ['no response at all', neverAnswers],
      ['headers, then a body that never ends', stallsInBody],
    ])('%s: the backup model is tried in bounded time and its result is used once', async (_name, silent) => {
      const before = { backed: await records('backed'), single: await records('single') }
      provider = (got, signal) => (got.model === PRIMARY ? silent(signal) : copyInstruction(got, signal))
      const { result } = await start('backed')
      await advance(() => received.length > 1, MAX_WAIT_PER_MODEL_MS)
      expect(
        received.map((r) => r.model),
        `models called after ${waited} ms`,
      ).toEqual([PRIMARY, BACKUP])
      expect(await result).toMatchObject({ mode: 'gateway', usedFallback: true, endpointKey: BACKUP, proposal: headline('LED') })
      expect(await records('backed')).toEqual([...before.backed, `${BACKUP}:FALLBACK_OK`])
      expect(await records('single')).toEqual(before.single)
    })

    it.each([
      ['no backup model', 'single', [PRIMARY]],
      ['a backup model that is silent too', 'backed', [PRIMARY, BACKUP]],
    ])('%s: the merchant gets the same fallback result as when the provider is down', async (_name, who, models) => {
      const instruction = `${PREFIX}Mail ${EMAIL}`
      provider = () => new Response('down', { status: 503 })
      const down = await edit(who, instruction)
      expect(down).toMatchObject({ mode: 'sandbox', fallbackReason: 'gateway_error' })
      const before = await records(who)

      received = []
      provider = (_got, signal) => neverAnswers(signal)
      const { result, settled } = await start(who, instruction)
      await advance(settled, MAX_WAIT_PER_MODEL_MS * models.length)
      expect(settled(), `answered within ${waited} ms`).toBe(true)
      expect(await result).toMatchObject({ mode: 'sandbox', fallbackReason: 'gateway_error', proposal: down.proposal })
      expect([...new Set(received.map((r) => r.model))]).toEqual(models)
      expect(await records(who)).toEqual(before)
    })

    it('primary and backup both silent: the fallback answer comes within 100 seconds in total, before the proxy cuts at 120', async () => {
      const before = await records('backed')
      provider = (_got, signal) => neverAnswers(signal)
      const { result, settled } = await start('backed')
      await advance(settled, 100_000)
      expect(settled(), `answered within ${waited} ms`).toBe(true)
      expect(await result).toMatchObject({ mode: 'sandbox', fallbackReason: 'gateway_error' })
      expect(received.map((r) => r.model)).toEqual([PRIMARY, BACKUP])
      expect(await records('backed')).toEqual(before)
    })

    it('a model that needs five seconds is still used, not replaced by the backup', async () => {
      provider = (got, signal) => new Promise((resolve) => setTimeout(() => resolve(copyInstruction(got, signal)), 5_000))
      const { result, settled } = await start('backed')
      await advance(settled, 10_000)
      expect(await result).toMatchObject({ mode: 'gateway', usedFallback: false, endpointKey: PRIMARY, proposal: headline('LED') })
      expect(received.map((r) => r.model)).toEqual([PRIMARY])
    })
  })
})
