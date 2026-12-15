// B3-05: an editor prepares a font-only request, then the owner corrects stored colors.
// Sequential handoff on the same row, not an automatic logo palette, resolved theme or published page.
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories/extended-sql-repos'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/company/brand/color-contrast/route'
import { PUT } from '../src/app/api/company/brand/fonts/route'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { requireSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, { value: string }>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => jar.get(name) }) }))

const origin = 'https://merchant.example.test'
const initial = { heading: 'system', body: 'inter' }
const chosen = { heading: 'noto-serif', body: 'source-sans' }
const white = '#FFFFFF',
  black = '#000000'
const original = { text: white, background: white, textMuted: black, onPrimary: white, primary: white }
const corrected = {
  text: black,
  background: white,
  surface: '#FFFF00',
  textMuted: '#555555',
  onPrimary: white,
  primary: '#0000FF',
  onAccent: black,
  accent: '#00FF00',
}
const pairs = ['text/background', 'text/surface', 'textMuted/background', 'textMuted/surface', 'onPrimary/primary', 'onAccent/accent']
const report = (values: (number | null)[]) => ({
  required: 4.5,
  pairs: values.map((ratio, i) => ({ pair: pairs[i], ratio, status: ratio === null ? 'unavailable' : ratio < 4.5 ? 'fail' : 'pass' })),
})

it('店主校正配色后，编辑仍能按先前字体基线保存；重试不覆盖新颜色，不重复写审计', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const sessions: string[] = []
  async function login(role: string) {
    const email = role.toLowerCase() + '-palette@example.test'
    const challenge = await startEmailLogin(email)
    const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
    if (!signed) throw new Error('Missing local fixture session')
    sessions.push(signed.token)
    const use = () => jar.set(SESSION_COOKIE, { value: signed.token })
    use()
    return { role, email, use, session: await requireSession() }
  }
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    const owner = await login('OWNER'),
      editor = await login('EDITOR'),
      viewer = await login('VIEWER')
    const { tenantId } = owner.session
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'palette-handoff','Fixture','示例','VN','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      for (const { session, role, email } of [owner, editor, viewer]) {
        expect(session.tenantId).toBe(tenantId)
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [session.userId, email, role])
        await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, session.userId, role])
      }
    })
    const repo = createExtendedPgRepositories(db)
    // This repository replaces the whole token document. Both owner writes explicitly keep the same fonts.
    const save = (color: typeof original) =>
      repo.upsertBrandInDb({ ...owner.session, logoAssetId: null, tone: 'TECHNICAL', designTokens: { color, font: initial } })
    const inspect = async () => {
      viewer.use()
      const response = await GET(new Request(origin + '/api/company/brand/color-contrast'))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      return response.json()
    }
    const snapshot = () =>
      db.asTenant({ ...owner.session, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const brand = await tx.query('SELECT design_tokens, xmin::text AS version FROM brand WHERE tenant_id=$1', [tenantId])
        const audit = await tx.query("SELECT id,actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='brand.fonts.set'", [tenantId])
        return { brand: brand.rows, audit: audit.rows }
      })
    await save(original)
    expect(await inspect()).toStrictEqual(report([1, null, 21, null, 1, null]))
    // No font GET exists: capture the editor's two saved keys in a read-only member transaction.
    const expectedFonts = await db.asTenant({ ...editor.session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query("SELECT design_tokens->'font' AS font FROM brand WHERE tenant_id=$1", [tenantId])
      return rows[0]?.font
    })
    expect(expectedFonts).toStrictEqual(initial)
    const body = JSON.stringify({ expectedFonts, fonts: chosen })
    const submit = async () => {
      editor.use()
      const response = await PUT(
        new Request(origin + '/api/company/brand/fonts', { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body }),
      )
      expect(response.status).toBe(200)
      return response.json()
    }

    await save(corrected)
    // Fixed contrast baselines for the synthetic foreground/background pairs, truncated to two decimals.
    const reviewed = report([21, 19.55, 7.45, 6.94, 8.59, 15.3])
    expect(await inspect()).toStrictEqual(reviewed)
    const before = await snapshot()
    expect(before.audit).toEqual([])
    expect(before.brand).toMatchObject([{ design_tokens: { color: corrected, font: initial } }])
    expect(await submit()).toStrictEqual({ changed: true, fonts: chosen })
    expect(await inspect()).toStrictEqual(reviewed)
    const written = await snapshot()
    expect(written.brand).toHaveLength(1)
    expect(written.brand[0]?.design_tokens).toStrictEqual({ color: corrected, font: chosen })
    expect(written.audit).toMatchObject([{ actor_id: editor.session.userId, metadata: { field: 'font' } }])
    expect(await submit()).toStrictEqual({ changed: false, fonts: chosen })
    expect(await inspect()).toStrictEqual(reviewed)
    expect(await snapshot()).toStrictEqual(written)
  } finally {
    await Promise.all(sessions.map((token) => endSession(token)))
    jar.clear()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120000)
