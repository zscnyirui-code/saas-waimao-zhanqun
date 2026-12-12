// C3-PUCK-D / C3-11: real admin service, migrated DB, no editor or UI mocks.
// Audit identity matches updateGlobalThemeOverrides in packages/editor-engine/src/engine.ts.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { SiteSettings, ThemeOverrides } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadSiteTheme, saveThemeOverrides } from '../src/server/site-theme.ts'

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})

const action = 'site.theme_overrides_updated'
const custom: ThemeOverrides = { color: { primary: '#31583e' }, font: { heading: 'manrope', body: 'inter' } }

async function fixture(overrides?: ThemeOverrides) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  const session = { tenantId, userId }
  const settings: SiteSettings = {
    schemaVersion: 1,
    theme: { id: 'lighting-studio', ...(overrides ? { overrides } : {}) },
    defaultLocale: 'en',
    locales: ['en'],
    header: { logo: null, nav: [], languageSwitcher: false, inquiryButton: { enabled: true, label: { en: 'Ask' } } },
    footer: {
      columns: [],
      social: [],
      aiNotice: false,
      legal: { privacyPageId: randomUUID(), termsPageId: randomUUID() },
      copyright: { en: 'Test lights' },
    },
    contact: { email: 'lighting@example.test' },
    seo: { titleTemplate: { en: '%s | Studio' }, defaultDescription: { en: 'Lighting' } },
    analytics: {},
  }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Studio','灯具','VN','lighting','1.0')",
      [tenantId, 'theme-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Owner')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    await tx.query(
      "INSERT INTO site(id,tenant_id,default_locale,locales,settings,updated_at) VALUES($1,$2,'en',ARRAY['en'],$3::jsonb,'2025-01-01T00:00:00Z')",
      [siteId, tenantId, JSON.stringify(settings)],
    )
  })
  const read = async () => {
    const result = await loadSiteTheme(t.db, session, siteId)
    if (!result.ok || !result.canEdit) throw new Error('Expected an editable theme')
    return result
  }
  const state = () =>
    t.db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      // xmin distinguishes a real UPDATE from an identical response, even if timestamps coincide.
      const site = (
        await tx.query<{ settings: SiteSettings; xid: string }>('SELECT settings, xmin::text AS xid FROM site WHERE id=$1 AND tenant_id=$2', [siteId, tenantId])
      ).rows[0]
      if (!site) throw new Error('Expected the seeded site')
      const audit = (
        await tx.query('SELECT actor_type,actor_id,action,target_type,target_id,metadata,xmin::text AS xid FROM audit_log WHERE tenant_id=$1 ORDER BY id', [
          tenantId,
        ])
      ).rows
      return { site, audit }
    })
  const save = (baseUpdatedAt: string, value: ThemeOverrides) => saveThemeOverrides(t.db, session, { siteId, baseUpdatedAt, overrides: value })
  return { session, settings, read, state, save }
}

describe('C3-PUCK-D theme persistence and audit', () => {
  it('accepts the same values in another key order without writing, advancing the revision or auditing', async () => {
    const f = await fixture(custom)
    const before = await f.state()
    const { updatedAt } = await f.read()
    expect(await f.save(updatedAt, { font: { body: 'inter', heading: 'manrope' }, color: { primary: '#31583e' } })).toEqual({ ok: true, updatedAt })
    expect(await f.state()).toEqual(before)
    expect((await f.read()).updatedAt).toBe(updatedAt)
  })

  it('clears only the overrides once, then treats another reset and empty groups as already default', async () => {
    const f = await fixture(custom)
    const first = await f.read()
    const reset = await f.save(first.updatedAt, {})
    const { updatedAt, overrides } = await f.read()
    expect(reset).toEqual({ ok: true, updatedAt })
    expect(updatedAt).not.toBe(first.updatedAt)
    expect(overrides).toEqual({})
    const cleared = await f.state()
    expect(cleared.site.settings).toEqual({ ...f.settings, theme: { id: f.settings.theme.id } })
    for (const value of [{}, { color: {}, font: {} }]) {
      expect(await f.save(updatedAt, value)).toEqual({ ok: true, updatedAt })
      expect(await f.state()).toEqual(cleared)
    }
    expect(cleared.audit).toHaveLength(1)
  })

  it('persists a change with one identity-only audit in the same transaction, leaving other settings and tenants alone', async () => {
    const f = await fixture()
    const other = await fixture()
    const untouched = await other.state()
    const first = await f.read()
    const saved = await f.save(first.updatedAt, custom)
    const current = await f.read()
    expect(saved).toEqual({ ok: true, updatedAt: current.updatedAt })
    expect(current.updatedAt).not.toBe(first.updatedAt)
    expect(current.overrides).toEqual(custom)
    const { site, audit } = await f.state()
    expect(site.settings).toEqual({ ...f.settings, theme: { ...f.settings.theme, overrides: custom } })
    expect(audit).toEqual([
      {
        actor_type: 'USER',
        actor_id: f.session.userId,
        action,
        target_type: 'site_settings',
        target_id: f.session.tenantId,
        metadata: null,
        xid: site.xid,
      },
    ])
    expect(await other.state()).toEqual(untouched)
  })

  it('reports a stale revision even when the requested values now match, with no extra write or audit', async () => {
    const f = await fixture()
    const first = await f.read()
    expect((await f.save(first.updatedAt, custom)).ok).toBe(true)
    const current = await f.read()
    expect(current.updatedAt).not.toBe(first.updatedAt)
    const before = await f.state()
    for (const value of [custom, {}]) {
      expect(await f.save(first.updatedAt, value)).toEqual({ ok: false, conflict: true, currentUpdatedAt: current.updatedAt })
      expect(await f.state()).toEqual(before)
    }
  })

  it('rolls back the entire settings change if the audit insert fails', async () => {
    const f = await fixture()
    const first = await f.read()
    const before = await f.state()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_c3_theme_audit CHECK (tenant_id <> '${f.session.tenantId}'::uuid OR action <> '${action}') NOT VALID`,
    )
    try {
      const success = await f.save(first.updatedAt, custom).then(
        (r) => r.ok,
        () => false,
      )
      expect(success).toBe(false)
      expect(await f.read()).toEqual(first)
      expect(await f.state()).toEqual(before)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_c3_theme_audit')
    }
  })
})
