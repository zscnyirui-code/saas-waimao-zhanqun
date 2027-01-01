// @vitest-environment happy-dom
// A3-11 / A3-02: the task centre at the end of /onboarding leads to the page where each task is done and shows what the
// workspace has really finished, read from the database. Real migrations and `admin` database entry.
import { randomUUID } from 'node:crypto'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { readWizardState } from '@/server/onboarding-wizard'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Member = { tenantId: string; userId: string }
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
const TASKS = ['kyb', 'domain', 'social', 'payment', 'products', 'team'] as const

describe('A3-11 onboarding task centre', () => {
  let tdb: TestDb
  let fresh: Member
  let finished: Member

  // Triggers of the publish, review and connection flows are not under test here, only the state they leave behind.
  const seed = (tables: readonly string[], run: (q: Query) => Promise<void>) =>
    tdb.admin.transaction(async (tx) => {
      for (const table of tables) await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      await run((sql, params = []) => tx.query<Record<string, unknown>>(sql, params))
      await tx.query('RESET ROLE')
      for (const table of tables) await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })

  const addMember = async (q: Query, tenantId: string, role: string) => {
    const userId = randomUUID()
    await q("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'm')", [userId, `${userId}@example.test`])
    await q("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return userId
  }
  const workspace = async (slug: string): Promise<Member> => {
    const tenantId = randomUUID()
    let userId = ''
    await seed([], async (q) => {
      await q(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      userId = await addMember(q, tenantId, 'OWNER')
    })
    return { tenantId, userId }
  }

  const launchScreen = async (who: Member, locale: 'en' | 'zh-CN' = 'en') => {
    const saved = await readWizardState(createEntryDb(tdb.appDriver, 'admin'), who)
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(h(OnboardingWizard, { locale, saved, step: 'launch' }))
    return host
  }
  const task = (screen: HTMLElement, key: string) => {
    const item = screen.querySelector<HTMLElement>(`[data-onboarding-task="${key}"]`)
    if (!item) throw new Error(`task ${key} is not shown`)
    return item
  }
  const statuses = (screen: HTMLElement) => Object.fromEntries(TASKS.map((key) => [key, task(screen, key).getAttribute('data-onboarding-task-status')]))
  const progress = (screen: HTMLElement) => Number(screen.querySelector('[data-onboarding-mobile-progress] progress')?.getAttribute('value'))

  beforeAll(async () => {
    tdb = await createTestDb()
    fresh = await workspace('fresh')
    finished = await workspace('finished')
    const { tenantId, userId } = finished
    const siteId = randomUUID()
    const releaseId = randomUUID()
    const qaId = randomUUID()
    const connectionId = randomUUID()
    await seed(['site', 'site_release', 'qa_report', 'site_domain', 'kyb_case', 'psp_connection', 'social_connection', 'social_account'], async (q) => {
      await q("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [siteId, tenantId])
      await q(
        `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES ($1, $2, $3, '{"schemaVersion":1}', '[]', $4)`,
        [releaseId, tenantId, siteId, userId],
      )
      await q("INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1, $2, $3, 'test')", [qaId, tenantId, releaseId])
      await q(
        `UPDATE site_release SET status = 'LIVE', published_at = now(), qa_report_id = $2, storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1`,
        [releaseId, qaId, `releases/${tenantId}/${releaseId}/`],
      )
      await q('UPDATE site SET current_release_id = $2 WHERE id = $1', [siteId, releaseId])
      await q(
        `INSERT INTO site_domain (tenant_id, site_id, hostname, status, ssl_status, ownership_verified_at, activated_at)
         VALUES ($1, $2, 'www.finished.example', 'ACTIVE', 'ACTIVE', now(), now())`,
        [tenantId, siteId],
      )
      await q(
        `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                               submitted_at, decided_at, approved_at)
         VALUES ($1, 'APPROVED', 'MY', '-', '-', '-', '-', now(), now(), now())`,
        [tenantId],
      )
      await q(
        `INSERT INTO psp_connection (tenant_id, provider, adapter, mode, status, connector_ref, connected_by, live_at)
         VALUES ($1, 'PAYPAL', 'HYPERSWITCH', 'LIVE', 'ACTIVE', 'fixture-connector', $2, now())`,
        [tenantId, userId],
      )
      await q("INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES ($1, $2, 'BUNDLE_SOCIAL', 'fixture-team')", [
        connectionId,
        tenantId,
      ])
      await q(
        `INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id, status, verified_at)
         VALUES ($1, $2, 'BUNDLE_SOCIAL', 'LINKEDIN', 'fixture-account', 'ACTIVE', now())`,
        [tenantId, connectionId],
      )
      await addMember(q, tenantId, 'EDITOR')
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('opens the page where each task is done', async () => {
    const screen = await launchScreen(fresh)
    const target = (key: string) => task(screen, key).querySelector('a')?.getAttribute('href')
    expect({ kyb: target('kyb'), payment: target('payment'), team: target('team') }).toEqual({
      kyb: '/settings/kyb',
      payment: '/settings/payments',
      team: '/settings/members',
    })
  })

  it('marks the tasks this workspace has finished as done, in both languages', async () => {
    const done = { kyb: 'done', domain: 'done', social: 'done', payment: 'done', team: 'done' }
    const en = await launchScreen(finished)
    expect(statuses(en)).toMatchObject(done)
    expect(task(en, 'domain').textContent).toContain('Done')
    expect(task(en, 'domain').textContent).not.toContain('Todo')
    const zh = await launchScreen(finished, 'zh-CN')
    expect(statuses(zh)).toMatchObject(done)
    expect(task(zh, 'domain').textContent).toContain('已完成')
    expect(task(zh, 'domain').textContent).not.toContain('待办')
  })

  it('keeps every task open for a workspace that has done none, whatever another workspace has finished', async () => {
    expect(statuses(await launchScreen(fresh))).toEqual(Object.fromEntries(TASKS.map((key) => [key, 'todo'])))
  })

  it('counts the publish step as done once the site is live, for that workspace only', async () => {
    expect(progress(await launchScreen(fresh))).toBe(0)
    expect(progress(await launchScreen(finished))).toBe(1)
  })
})
