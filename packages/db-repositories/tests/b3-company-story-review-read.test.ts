import { createTestDb, type TestDb } from '@platform/db/testing'
import { getMerchantCompanyStory } from '@platform/db-repositories/company-story'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const draftTenant = 'b3070000-0000-4000-8000-000000000001'
const confirmedTenant = 'b3070000-0000-4000-8000-000000000002'
const emptyProfileTenant = 'b3070000-0000-4000-8000-000000000003'
const noProfileTenant = 'b3070000-0000-4000-8000-000000000004'
const unknownTenant = 'b3070000-0000-4000-8000-000000000005'
const viewer = 'b3070000-0000-4000-8000-000000000011'
const editor = 'b3070000-0000-4000-8000-000000000012'
const sales = 'b3070000-0000-4000-8000-000000000013'
const suspended = 'b3070000-0000-4000-8000-000000000014'
const confirmer = 'b3070000-0000-4000-8000-000000000015'
const existingDraft = { en: 'A workshop opened in 2021.\nIts name is North.', 'zh-CN': '北部车间于 2021 年启用。' }
const confirmedStory = { en: 'The other workshop opened in 2019.' }

describe('B3-07 · 读取已保存公司故事及确认状态', () => {
  let t: TestDb

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations() })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${draftTenant}', 'story-read-draft', 'Draft Co', '甲', 'VN', 'lighting', '1.0'),
        ('${confirmedTenant}', 'story-read-confirmed', 'Confirmed Co', '乙', 'VN', 'lighting', '1.0'),
        ('${emptyProfileTenant}', 'story-read-empty', 'Empty Co', '丙', 'VN', 'lighting', '1.0'),
        ('${noProfileTenant}', 'story-read-none', 'None Co', '丁', 'VN', 'lighting', '1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${viewer}', 'story-viewer@example.test', 'Viewer'),
        ('${editor}', 'story-editor@example.test', 'Editor'),
        ('${sales}', 'story-sales@example.test', 'Sales'),
        ('${suspended}', 'story-suspended@example.test', 'Former editor'),
        ('${confirmer}', 'story-confirmer@example.test', 'Confirmer');
      INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
        ('${draftTenant}', '${viewer}', 'VIEWER', 'ACTIVE', NULL),
        ('${draftTenant}', '${editor}', 'EDITOR', 'ACTIVE', NULL),
        ('${draftTenant}', '${sales}', 'SALES', 'ACTIVE', NULL),
        ('${draftTenant}', '${suspended}', 'EDITOR', 'SUSPENDED', now()),
        ('${confirmedTenant}', '${viewer}', 'VIEWER', 'ACTIVE', NULL),
        ('${confirmedTenant}', '${confirmer}', 'OWNER', 'ACTIVE', NULL),
        ('${emptyProfileTenant}', '${viewer}', 'VIEWER', 'ACTIVE', NULL),
        ('${noProfileTenant}', '${viewer}', 'VIEWER', 'ACTIVE', NULL);
      INSERT INTO company_profile (tenant_id, story, story_confirmed_at, story_confirmed_by, intro_zh, contacts) VALUES
        ('${draftTenant}', $draft$${JSON.stringify(existingDraft)}$draft$, NULL, NULL, 'Not part of the story',
          '{"email":{"value":"private-contact@example.test","public":false}}'),
        ('${confirmedTenant}', $confirmed$${JSON.stringify(confirmedStory)}$confirmed$, '2026-06-02T07:30:25+08:00',
          '${confirmer}', NULL, '{}'),
        ('${emptyProfileTenant}', '{}', NULL, NULL, 'An intro without a saved story', '{}');
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await t?.close()
  })

  it('让本租户具备读取权限的成员原样读取已保存草稿，仅返回故事与确认时间', async () => {
    const input = { tenantId: draftTenant, userId: viewer }
    const observed = vi.fn()
    const db: typeof t.db = {
      ...t.db,
      asTenant(ctx, callback) {
        observed(ctx, callback)
        return t.db.asTenant(ctx, callback)
      },
    }
    expect(await getMerchantCompanyStory(db, input)).toEqual({ story: existingDraft, confirmedAtIso: null })
    expect(observed).toHaveBeenCalledTimes(1)
    expect(observed).toHaveBeenCalledWith({ ...input, actor: 'MEMBER', readOnly: true }, expect.any(Function))
    expect(await getMerchantCompanyStory(t.db, { ...input, userId: editor })).toEqual({ story: existingDraft, confirmedAtIso: null })
  })

  it('同一账号切换租户后只读另一份故事、给出 UTC 时间且不披露确认人', async () => {
    expect(await getMerchantCompanyStory(t.db, { tenantId: confirmedTenant, userId: viewer })).toEqual({
      story: confirmedStory,
      confirmedAtIso: '2026-06-01T23:30:25.000Z',
    })
    expect(await getMerchantCompanyStory(t.db, { tenantId: draftTenant, userId: viewer })).toEqual({
      story: existingDraft,
      confirmedAtIso: null,
    })
  })

  it.each([emptyProfileTenant, noProfileTenant])('无故事返回 null，不新建档案：%s', async (tenantId) => {
    const member = { tenantId, userId: viewer }
    const exists = () => t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) => tx.query('SELECT tenant_id FROM company_profile'))
    const before = await exists()
    expect(await getMerchantCompanyStory(t.db, member)).toBeNull()
    expect((await exists()).rows).toEqual(before.rows)
  })

  it.each([
    ['在册但不可读的商户角色', draftTenant, sales],
    ['已停用成员', draftTenant, suspended],
    ['只属于另一租户的成员', draftTenant, confirmer],
    ['未知租户', unknownTenant, viewer],
  ])('拒绝读取：%s', async (_, tenantId, userId) => {
    await expect(getMerchantCompanyStory(t.db, { tenantId, userId })).rejects.toMatchObject({ code: 'forbidden' })
  })
})
