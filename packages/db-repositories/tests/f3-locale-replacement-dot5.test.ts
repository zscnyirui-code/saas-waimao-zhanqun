// F3-10/15 × B2-11: member SQL plus explicit fact recording. The historical
// gate results are fixtures, not evaluations, scheduling, or real platform calls.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

it('双语周预告：编辑替换中文稿，旧稿保留复核与来源，新稿重新待审，英文稿不变', async () => {
  const fixture = await createTestDb({ engine: 'bridge', files: loadMigrations(undefined, { range: null }), cache: false })
  try {
    const { appDriver, breakConnections } = fixture
    if (!breakConnections) throw new Error('Expected local PGlite bridge')
    const tenantId = randomUUID(),
      owner = randomUUID(),
      editor = randomUUID()
    const connection = randomUUID(),
      account = randomUUID(),
      plan = randomUUID()
    const member = { tenantId, userId: editor, actor: 'MEMBER' } as const
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
 INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
 VALUES ('${tenantId}','lamp-plan','Fixture Lighting','灯具示例','MY','lighting','1.0','ACTIVE');
 INSERT INTO user_account(id,email,display_name) VALUES ('${owner}','owner@lamp.example.test','Owner'),('${editor}','editor@lamp.example.test','Editor');
 INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${owner}','OWNER'), ('${tenantId}','${editor}','EDITOR');
 INSERT INTO social_connection(id,tenant_id,provider) VALUES ('${connection}','${tenantId}','DIRECT');
 INSERT INTO social_account(id,tenant_id,connection_id,provider,platform,external_account_id)
 VALUES ('${account}','${tenantId}','${connection}','DIRECT','FACEBOOK','fixture-lighting');
 INSERT INTO content_plan(id,tenant_id,week_start) VALUES ('${plan}','${tenantId}','2030-01-07');`)
    const admin = createEntryDb(appDriver, 'admin')
    const repo = createPgDatabaseRepositories(admin)
    const reader = repo.factReaderForTenant(tenantId, editor)
    const usage = repo.factUsageRecorderForTenant(tenantId, editor)
    async function confirm(attributeKey: string, n: number) {
      const draft = await repo.createDraftFactInDb({
        tenantId,
        userId: owner,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey,
        origin: 'OWNER_INPUT',
        value: { t: 'number', n },
      })
      return repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: owner }, factId: draft.id })
    }
    async function current(key: string) {
      const found = (await reader.confirmedFor('COMPANY', null)).filter((f) => f.attributeKey === key)
      expect(found).toHaveLength(1)
      const fact = found[0]
      if (fact?.value.t !== 'number') throw new Error('Expected confirmed company number')
      return { factId: fact.id, n: fact.value.n }
    }
    const year = await confirm('founded_year', 1995)
    const staff = await confirm('employees', 120)
    const founded = await current('founded_year')
    const previous = await current('employees')
    const en = randomUUID(),
      zh = randomUUID()
    async function record(id: string, factId: string) {
      await usage.replaceUsages({ type: 'SOCIAL_POST', id }, [{ factId, pointer: '/caption' }])
    }
    // Seed two distinct weekly slots. Approval evidence belongs to the original
    // post and its content revision, not to the slot or language.
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
 INSERT INTO social_post(id,tenant_id,content_plan_id,social_account_id,platform,media_type,language,publish_at,confirmation_required) VALUES
 ('${en}','${tenantId}','${plan}','${account}','FACEBOOK','TEXT_ONLY','en','2030-01-07T10:00:00Z',true),
 ('${zh}','${tenantId}','${plan}','${account}','FACEBOOK','TEXT_ONLY','zh-CN','2030-01-08T10:00:00Z',true);
 UPDATE social_post SET status='GENERATED',generation_model='fixture',prompt_version='social.caption@1',
 caption=CASE language WHEN 'en' THEN 'Making lamps since ${founded.n}.' ELSE '灯具团队共${previous.n}人。' END WHERE content_plan_id='${plan}';
 INSERT INTO gate_result(tenant_id,post_id,post_revision,run_id,gate,passed,rule_version)
 SELECT p.tenant_id,p.id,p.content_revision,CASE WHEN p.id='${en}' THEN '${randomUUID()}'::uuid ELSE '${randomUUID()}'::uuid END,g,true,'fixture@1'
 FROM social_post p CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) g
 WHERE p.content_plan_id='${plan}';
 UPDATE social_post SET status='GATE_PASSED' WHERE content_plan_id='${plan}';`)
    await record(en, founded.factId)
    await record(zh, previous.factId)
    async function read(db: Db) {
      return db.asTenant(
        member,
        async (tx) =>
          (
            await tx.query<{ id: string; receipts: string[]; publish_at: unknown }>(
              `SELECT p.id, p.language,p.caption,p.status,p.replaces_post_id,p.cancel_reason,p.cancelled_by,p.cancelled_at IS NOT NULL AS cancelled,
 p.content_revision,p.prompt_version,p.confirmation_required,p.confirmed_at,p.published_at,p.publish_at,p.social_account_id,
 f.id AS source,f.status AS source_state,f.supersedes_id,u.json_pointer,
 f_post_gates_passed(p.tenant_id,p.id,p.content_revision) AS reviewed,
 ARRAY(SELECT g.id::text FROM gate_result g WHERE g.post_id=p.id AND g.post_revision=p.content_revision ORDER BY g.id) AS receipts,
 (SELECT count(*)::int FROM post_attempt a WHERE a.post_id=p.id) AS attempts
 FROM social_post p LEFT JOIN fact_usage u ON u.social_post_id=p.id AND u.tenant_id=p.tenant_id
 LEFT JOIN fact f ON f.id=u.fact_id AND f.tenant_id=p.tenant_id WHERE p.content_plan_id=$1 ORDER BY p.id`,
              [plan],
            )
          ).rows,
      )
    }
    const initial = await read(admin)
    expect(initial).toHaveLength(2)
    const old = initial.find((row) => row.id === zh)
    const kept = initial.find((row) => row.id === en)
    expect(kept).toMatchObject({
      language: 'en',
      caption: 'Making lamps since 1995.',
      source: year.confirmed.id,
      status: 'GATE_PASSED',
      reviewed: true,
      attempts: 0,
    })
    expect(old).toMatchObject({
      language: 'zh-CN',
      caption: '灯具团队共120人。',
      source: staff.confirmed.id,
      status: 'GATE_PASSED',
      reviewed: true,
      attempts: 0,
    })
    expect(old?.receipts).toHaveLength(7)
    expect(kept?.receipts).toHaveLength(7)
    const updated = await confirm('employees', 180)
    expect(updated.supersededFactId).toBe(staff.confirmed.id)
    const next = await current('employees')
    const replacement = randomUUID()
    async function replace(interrupted: boolean) {
      await admin.asTenant(member, async (tx) => {
        const cancelled = await tx.query(
          `UPDATE social_post SET status='CANCELLED',cancel_reason='REPLACED' WHERE id=$1 AND status='GATE_PASSED' RETURNING id`,
          [zh],
        )
        expect(cancelled.rows).toHaveLength(1)
        await tx.query(
          `INSERT INTO social_post(id,tenant_id,content_plan_id,social_account_id,platform,media_type,language,publish_at,confirmation_required,replaces_post_id,caption)
 SELECT $1,tenant_id,content_plan_id,social_account_id,platform,media_type,language,publish_at,confirmation_required,id,$2 FROM social_post WHERE id=$3`,
          [replacement, `灯具团队现有${next.n}人。`, zh],
        )
        if (interrupted) throw new Error('local edit interrupted')
      })
    }
    const beforeEdit = await read(admin)
    await expect(replace(true)).rejects.toThrow('local edit interrupted')
    expect(await read(admin)).toEqual(beforeEdit)
    await replace(false)
    // Recording references is a separate caller action, not part of the SQL transaction.
    await record(replacement, next.factId)
    await breakConnections()
    const reopened = await read(createEntryDb(appDriver, 'admin'))
    expect(reopened).toHaveLength(3)
    expect(reopened.find((row) => row.id === en)).toEqual(kept)
    expect(reopened.find((row) => row.id === zh)).toEqual({
      ...old,
      status: 'CANCELLED',
      cancel_reason: 'REPLACED',
      cancelled_by: editor,
      cancelled: true,
      source_state: 'SUPERSEDED',
    })
    expect(reopened.find((row) => row.id === replacement)).toMatchObject({
      language: 'zh-CN',
      caption: '灯具团队现有180人。',
      status: 'PLANNED',
      content_revision: 1,
      replaces_post_id: zh,
      source: updated.confirmed.id,
      source_state: 'CONFIRMED',
      supersedes_id: staff.confirmed.id,
      json_pointer: '/caption',
      reviewed: false,
      receipts: [],
      confirmation_required: true,
      cancelled: false,
      confirmed_at: null,
      prompt_version: null,
      published_at: null,
      publish_at: old?.publish_at,
      social_account_id: account,
      attempts: 0,
    })
  } finally {
    await fixture.close()
  }
}, 150_000)
