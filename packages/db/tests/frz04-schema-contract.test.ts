// FRZ-04 验收：数据模型契约。期望值只取自规格，不取自实现：
//   方案 V4.4 §6（每张表都已建或有记录在案的处理）；
//   docs/engineering/FRZ04-AUDIT-AND-DECISIONS.md 2.1（0950/0960 的前置列与唯一约束）；
//   .eng/runtime/review/frz04-rulings-draft.md 各条「### R-0xx」与第四节整合清单（统稿新增的表、R-053 外键删除动作、0007 判定函数）。
// 单段模式（PLATFORM_DB_ONLY_RANGE）下只跑“0007 判定函数兼容单段”的一条，其余要全部迁移。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ACTOR_TYPES, DATA_LEVELS } from '../../core/src/index.ts'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

let t: TestDb
const q = <R>(sql: string, params: unknown[] = []) => t.admin.query<R>(sql, params).then((r) => r.rows)

beforeAll(async () => {
  t = await createTestDb()
})
afterAll(async () => {
  await t.close()
})

class Rollback extends Error {}
/** 在一个最后一定回滚的事务里做事（库所有者身份；要切角色就 SET LOCAL ROLE） */
async function rolledBack<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
  let out: T | undefined
  try {
    await t.admin.transaction(async (tx) => {
      out = await fn(tx)
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  return out as T
}
let sp = 0
/** 断言这条语句以给定的 SQLSTATE 之一失败；用保存点包住，失败后事务照常可用 */
async function expectRejected(tx: Queryable, sql: string, params: unknown[], codes: readonly string[], label: string): Promise<void> {
  const name = `sp_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  let code: string | undefined
  let message = ''
  try {
    await tx.query(sql, params)
  } catch (e) {
    code = (e as { code?: string }).code
    message = (e as Error).message
  }
  await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
  expect(code, `${label}：应当被拒绝（期望 SQLSTATE ${codes.join(' 或 ')}）${message ? `，实际报错：${message}` : '，实际执行成功'}`).toBeDefined()
  expect(codes, `${label}：SQLSTATE ${code}（${message}）`).toContain(code)
}

/** 某张表上有没有恰好覆盖这组列的唯一约束或唯一索引（不分列的先后；部分索引、表达式索引不算，外键用不了它们） */
async function hasUniqueOn(table: string, cols: readonly string[]): Promise<boolean> {
  const rows = await q<{ cols: string[] }>(
    `SELECT ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) k JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k ORDER BY 1) AS cols
       FROM pg_index i
      WHERE i.indrelid = to_regclass($1) AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL`,
    [table],
  )
  const want = [...cols].sort().join(',')
  return rows.some((r) => [...r.cols].sort().join(',') === want)
}

interface Col {
  data_type: string
  is_nullable: 'YES' | 'NO'
  column_default: string | null
}
async function column(table: string, name: string): Promise<Col | undefined> {
  const rows = await q<Col>(
    `SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, name],
  )
  return rows[0]
}

/** 单列上的枚举 CHECK 取值（IN (…) 或 = ANY (ARRAY[…]) 写法） */
async function enumValues(table: string, col: string): Promise<string[]> {
  const rows = await q<{ def: string }>(
    `SELECT pg_get_constraintdef(con.oid) AS def FROM pg_constraint con
       JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
      WHERE con.conrelid = to_regclass($1) AND con.contype = 'c' AND cardinality(con.conkey) = 1 AND a.attname = $2`,
    [table, col],
  )
  const out = new Set<string>()
  for (const r of rows) {
    if (!/=\s*ANY\s*\(\s*ARRAY\[|\bIN\s*\(/i.test(r.def)) continue
    for (const m of r.def.matchAll(/'([^']+)'/g)) if (m[1]) out.add(m[1])
  }
  return [...out].sort()
}

interface Reg {
  table_name: string
  kind: string
  module: string
  append_only: boolean
  public_read: boolean
  note: string | null
}
const registry = async (): Promise<Map<string, Reg>> =>
  new Map((await q<Reg>('SELECT table_name, kind, module, append_only, public_read, note FROM table_registry')).map((r) => [r.table_name, r]))
const tableComment = async (table: string): Promise<string> =>
  (await q<{ c: string | null }>(`SELECT obj_description(to_regclass($1), 'pg_class') AS c`, [table]))[0]?.c ?? ''

// ---------------------------------------------------------------- 方案 §6

/** 方案 §6 表里“新增”“修改”“保留”三类点名的表（“保留”一行只列了点名的几张） */
const SECTION6_TABLES = [
  // 修改
  'model_endpoint',
  'model_call',
  'model_policy',
  'tenant',
  'site',
  'page',
  'page_version',
  'site_release',
  'asset',
  'wallet',
  'topup',
  'source_file',
  // 新增
  'onboarding_session',
  'provider_policy',
  'tenant_ai_eligibility',
  'session',
  'auth_factor',
  'invite_code',
  'login_event',
  'support_access_grant',
  'kyb_case',
  'kyb_document',
  'beneficial_owner',
  'sanction_screening',
  'wallet_ledger',
  'credit_grant',
  'price_list',
  'price_item',
  'usage_charge',
  'hold',
  'budget',
  'invoice_ref',
  'fx_rate',
  'refund_request',
  'billing_customer_map',
  'balance_gate',
  'usage_event_outbox',
  'oss_component',
  'ext_tenant_map',
  'provision_run',
  'gateway_key',
  'channel_account',
  'model_choice',
  'cn_processing_consent',
  'import_source',
  'import_job',
  'conversation',
  'message',
  'payment_link',
  'video_job',
  'notification_pref',
  'push_subscription',
  'notification_delivery',
  'industry_pack',
  'pack_version',
  'attribute_def',
  'cert_matrix',
  'claim_rule',
  'certificate',
  'fact_evidence',
  'product_variant',
  'product_copy',
  'price_tier',
  'theme',
  'component_registry',
  'edit_lock',
  'ai_edit_request',
  'redirect',
  'qa_report',
  'qa_finding',
  'domain_check',
  'inquiry_item',
  'inquiry_attachment',
  'reply_draft',
  'outbound_message',
  'suppression_list',
  'contact',
  'company',
  'deal',
  'task',
  'activity',
  'quote',
  'quote_line',
  'quote_version',
  'order_lite',
  'terms_template',
  'psp_connection',
  'psp_capability',
  'payout_account',
  'payment_plan',
  'payment_request',
  'payment_event',
  'bank_transfer_claim',
  'ledger_entry',
  'refund',
  'dispute',
  'social_connection',
  'social_account',
  'autopilot_grant',
  'content_plan',
  'social_post',
  'gate_result',
  'post_attempt',
  'media_template',
  'render_job',
  'analytics_event',
  'analytics_daily',
  'cost_daily',
  'prompt_version',
  'eval_case',
  'eval_run',
  'platform_knowledge',
  'assistant_thread',
  'assistant_message',
  'ticket',
  'ticket_message',
  'feedback',
  'abuse_report',
  'ops_queue_item',
  'staff_action',
  'feature_flag',
  // 保留
  'fact',
  'fact_usage',
  'product',
  'inquiry',
  'workflow_run',
  'workflow_step',
  'approval_request',
  'audit_log',
] as const
/** §6“废弃”“降级”的表：本轮不删，在登记簿或表注释里写明（DATABASE.md §4 末段） */
const SECTION6_DEPRECATED = ['onboarding_project', 'checklist_item', 'time_entry', 'subscription', 'site_spec_version'] as const

describe.skipIf(!FULL)('方案 §6 列出的每张表都已建或有记录在案的处理', () => {
  it('“新增”“修改”“保留”点名的表全部存在并已登记', async () => {
    const reg = await registry()
    const missing = SECTION6_TABLES.filter((name) => !reg.has(name))
    expect(missing, '方案 §6 点名、但库里没有登记的表').toEqual([])
    const notExisting: string[] = []
    for (const name of SECTION6_TABLES) {
      const r = await q<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${name}`])
      if (!r[0]?.ok) notExisting.push(name)
    }
    expect(notExisting, '登记了但表不存在').toEqual([])
  })

  it('“废弃”的表（onboarding_project、checklist_item、time_entry、subscription、site_spec_version）保留不删，登记簿或表注释写明“废弃”', async () => {
    const reg = await registry()
    for (const name of SECTION6_DEPRECATED) {
      expect(reg.has(name), `${name} 应保留在登记簿里`).toBe(true)
      const text = `${reg.get(name)?.note ?? ''} ${await tableComment(name)}`
      expect(text, `${name} 的登记或注释没写明废弃`).toMatch(/废弃/)
    }
  })

  it('“降级”的 mail_dns_setup 保留，登记簿或注释写明降级', async () => {
    const reg = await registry()
    expect(reg.has('mail_dns_setup')).toBe(true)
    expect(`${reg.get('mail_dns_setup')?.note ?? ''} ${await tableComment('mail_dns_setup')}`).toMatch(/降级/)
  })

  it('R-108：site.status 废弃不删，列注释写明，站点状态以 tenant.site_status 为准', async () => {
    expect(await column('site', 'status'), 'site.status 本轮不删').toBeDefined()
    const c = await q<{ c: string | null }>(
      `SELECT col_description('site'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'site'::regclass AND attname = 'status')) AS c`,
    )
    expect(c[0]?.c ?? '', 'site.status 的列注释').toMatch(/废弃/)
    expect(await column('tenant', 'site_status')).toBeDefined()
  })

  it('§6“修改”：model_call、model_policy 的数据级别含 RESTRICTED，取值与 DATA_LEVELS 一致', async () => {
    for (const table of ['model_call', 'model_policy']) {
      expect(await enumValues(table, 'data_level'), `${table}.data_level`).toEqual([...DATA_LEVELS].sort())
    }
  })

  it('§6“修改”：model_endpoint 有限制类别字段，且没有“供应商不得为 Anthropic、OpenAI”的约束', async () => {
    expect(await column('model_endpoint', 'restriction_class')).toBeDefined()
    const defs = await q<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'model_endpoint'::regclass AND contype = 'c'`,
    )
    expect(defs.filter((d) => /anthropic|openai/i.test(d.def)).map((d) => d.def)).toEqual([])
  })

  it('§6“修改”：tenant 加了信任等级、站点状态、所选行业包及版本、五项免费资源上限', async () => {
    for (const c of [
      'trust_level',
      'site_status',
      'industry_pack',
      'industry_pack_version',
      'free_limit_sites',
      'free_limit_custom_domains',
      'free_limit_storage_bytes',
      'free_limit_members',
      'free_limit_monthly_pageviews',
    ]) {
      expect(await column('tenant', c), `tenant.${c}`).toBeDefined()
    }
  })

  it('§6“修改”：site_release 有质检报告编号、发布人与变更摘要；asset 来源含授权图库、有权利确认字段；topup 记入账方式与入账人', async () => {
    for (const c of ['qa_report_id', 'published_by', 'change_summary']) expect(await column('site_release', c), `site_release.${c}`).toBeDefined()
    expect(await enumValues('asset', 'origin'), 'asset.origin').toContain('LICENSED_STOCK')
    for (const c of ['rights_confirmed_by', 'rights_confirmed_at']) expect(await column('asset', c), `asset.${c}`).toBeDefined()
    for (const c of ['method', 'bank_reference', 'credited_by']) expect(await column('topup', c), `topup.${c}`).toBeDefined()
  })
})

// ---------------------------------------------------------------- 统稿新增的表

describe.skipIf(!FULL)('统稿新增的表已建、已登记，归属与权限按裁定', () => {
  const want: readonly { table: string; kind: 'TENANT' | 'PLATFORM'; modules: readonly string[]; ruling: string }[] = [
    { table: 'legal_document_version', kind: 'PLATFORM', modules: ['A1', 'I5'], ruling: 'R-066' },
    { table: 'billing_control', kind: 'PLATFORM', modules: ['A5'], ruling: 'R-075' },
    { table: 'product_setting', kind: 'TENANT', modules: ['B4'], ruling: 'R-095' },
    { table: 'fact_derivation_source', kind: 'TENANT', modules: ['B2'], ruling: 'R-098' },
    { table: 'payment_limit', kind: 'TENANT', modules: ['E3'], ruling: 'R-126' },
    { table: 'quote_comment', kind: 'TENANT', modules: ['E1'], ruling: 'R-128' },
    { table: 'music_track', kind: 'PLATFORM', modules: ['F4'], ruling: 'R-138' },
    { table: 'restricted_destination', kind: 'PLATFORM', modules: ['I2'], ruling: 'R-140' },
    { table: 'platform_site', kind: 'PLATFORM', modules: ['I7'], ruling: 'R-141' },
  ]
  for (const w of want) {
    it(`${w.ruling}：${w.table} 登记为 ${w.kind}（${w.modules.join(' 或 ')}）`, async () => {
      const r = (await registry()).get(w.table)
      expect(r, `${w.table} 没有登记`).toBeDefined()
      expect(r?.kind).toBe(w.kind)
      expect(w.modules).toContain(r?.module)
    })
  }

  it('R-128：quote_comment 是买家端可写的租户表（public_read），买家只能按列插入 tenant_id、quote_id、body，不能改、不能删', async () => {
    expect((await registry()).get('quote_comment')?.public_read).toBe(true)
    const tablePrivs = await q<{ p: string }>(
      `SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'quote_comment' AND grantee = 'app_public'`,
    )
    expect(
      tablePrivs.map((r) => r.p).filter((p) => p !== 'SELECT'),
      'app_public 不应有整表的写权限',
    ).toEqual([])
    const insertCols = await q<{ c: string }>(
      `SELECT column_name AS c FROM information_schema.column_privileges WHERE table_schema = 'public' AND table_name = 'quote_comment' AND grantee = 'app_public' AND privilege_type = 'INSERT' ORDER BY 1`,
    )
    expect(insertCols.map((r) => r.c)).toEqual(['body', 'quote_id', 'tenant_id'])
    const upd = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.column_privileges WHERE table_schema = 'public' AND table_name = 'quote_comment' AND grantee = 'app_public' AND privilege_type IN ('UPDATE')`,
    )
    expect(upd[0]?.n).toBe(0)
    expect(await q('SELECT 1 FROM quote_comment LIMIT 0')).toEqual([])
  })

  it('R-128：quote 去掉 buyer_comment、buyer_commented_at 两列（留言改存 quote_comment）', async () => {
    expect(await column('quote', 'buyer_comment')).toBeUndefined()
    expect(await column('quote', 'buyer_commented_at')).toBeUndefined()
  })

  it('R-126：payment_limit 每租户一行、平台写商户只读，basis 取 NEW_MERCHANT / HISTORY / STAFF_OVERRIDE，额度用美元最小单位整数', async () => {
    expect(await hasUniqueOn('payment_limit', ['tenant_id']), 'payment_limit 每租户一行').toBe(true)
    expect(await enumValues('payment_limit', 'basis')).toEqual(['HISTORY', 'NEW_MERCHANT', 'STAFF_OVERRIDE'])
    for (const c of ['single_max_usd_minor', 'daily_max_usd_minor']) expect((await column('payment_limit', c))?.data_type, c).toBe('bigint')
    for (const c of ['staff_action_id', 'collection_paused_at', 'pause_reason']) expect(await column('payment_limit', c), c).toBeDefined()
    const privs = await q<{ p: string }>(
      `SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'payment_limit' AND grantee = 'app_user'`,
    )
    expect(privs.map((r) => r.p).sort(), 'app_user 对 payment_limit 只读').toEqual(['SELECT'])
  })

  it('R-095：product_setting 每租户一行，price_display 只有 AUTO / INQUIRY，默认 AUTO', async () => {
    expect(await hasUniqueOn('product_setting', ['tenant_id'])).toBe(true)
    expect(await enumValues('product_setting', 'price_display')).toEqual(['AUTO', 'INQUIRY'])
    expect((await column('product_setting', 'price_display'))?.column_default ?? '').toMatch(/'AUTO'/)
  })

  it('R-098：fact_derivation_source 主键 (fact_id, source_fact_id)、不许自引用；fact_id 随事实级联删除，source_fact_id 限制删除', async () => {
    const pk = await q<{ cols: string[] }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY 1) AS cols
         FROM pg_constraint con WHERE con.conrelid = 'fact_derivation_source'::regclass AND con.contype = 'p'`,
    )
    expect(pk[0]?.cols).toEqual(['fact_id', 'source_fact_id'])
    const checks = await q<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'fact_derivation_source'::regclass AND contype = 'c'`,
    )
    expect(
      checks.some((c) => /fact_id\s*<>\s*source_fact_id|source_fact_id\s*<>\s*fact_id/.test(c.def)),
      '缺少 CHECK (fact_id <> source_fact_id)',
    ).toBe(true)
    const fks = await q<{ cols: string[]; del: string }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY 1) AS cols,
              con.confdeltype::text AS del
         FROM pg_constraint con WHERE con.conrelid = 'fact_derivation_source'::regclass AND con.contype = 'f' AND con.confrelid = 'fact'::regclass`,
    )
    const byCol = (c: string) => fks.find((f) => f.cols.includes(c) && !f.cols.includes(c === 'fact_id' ? 'source_fact_id' : 'fact_id'))
    expect(byCol('fact_id')?.del, 'fact_id → fact 应 ON DELETE CASCADE').toBe('c')
    expect(['a', 'r'], 'source_fact_id → fact 应限制删除（NO ACTION）').toContain(byCol('source_fact_id')?.del)
  })

  it('R-138：render_job 用 music_track_id 外键取代自由文本 music_track_ref', async () => {
    expect(await column('render_job', 'music_track_ref')).toBeUndefined()
    expect(await column('render_job', 'music_track_id')).toBeDefined()
    const fk = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'render_job'::regclass AND contype = 'f' AND confrelid = to_regclass('music_track')`,
    )
    expect(fk[0]?.n).toBe(1)
  })

  it('R-066：legal_acceptance 的 (doc_type, doc_version) 外键指向 legal_document_version，doc_type 增 SOCIAL_AUTOMATION、PAYMENT_TERMS', async () => {
    const fk = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'legal_acceptance'::regclass AND contype = 'f' AND confrelid = to_regclass('legal_document_version')`,
    )
    expect(fk[0]?.n).toBe(1)
    const types = await enumValues('legal_acceptance', 'doc_type')
    for (const v of ['SOCIAL_AUTOMATION', 'PAYMENT_TERMS', 'AUP']) expect(types, `legal_acceptance.doc_type 缺 ${v}`).toContain(v)
  })

  it('R-134：post_attempt.delivery 只有 PUBLISH / DRAFT_INBOX', async () => {
    expect(await enumValues('post_attempt', 'delivery')).toEqual(['DRAFT_INBOX', 'PUBLISH'])
  })
})

// ---------------------------------------------------------------- FRZ04-AUDIT 2.1：前置列与唯一约束

describe.skipIf(!FULL)('2.1 前置列与唯一约束（0950 跨域外键、0960 的前提）', () => {
  it('0100 / R-035：staff_account.is_system 是非空布尔，默认 false', async () => {
    const c = await column('staff_account', 'is_system')
    expect(c?.data_type).toBe('boolean')
    expect(c?.is_nullable).toBe('NO')
    expect(c?.column_default ?? '').toMatch(/false/)
  })

  it('0100 / R-053：tenant.closed_at、tenant.purged_at 是可空的 timestamptz', async () => {
    for (const name of ['closed_at', 'purged_at']) {
      const c = await column('tenant', name)
      expect(c?.data_type, `tenant.${name}`).toBe('timestamp with time zone')
      expect(c?.is_nullable, `tenant.${name}`).toBe('YES')
    }
  })

  it('0100 / R-059：tenant.time_zone 是文本，所有者、管理员可改（商户角色有这一列的 UPDATE 权限）', async () => {
    expect((await column('tenant', 'time_zone'))?.data_type).toBe('text')
    const r = await q<{ ok: boolean }>(`SELECT has_column_privilege('app_user', 'tenant', 'time_zone', 'UPDATE') AS ok`)
    expect(r[0]?.ok).toBe(true)
  })

  it('0100 / R-094：行业包两列可空、成对出现；ONBOARDING 以外的租户必须选了行业包', async () => {
    expect((await column('tenant', 'industry_pack'))?.is_nullable).toBe('YES')
    expect((await column('tenant', 'industry_pack_version'))?.is_nullable).toBe('YES')
    await rolledBack(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ('f0400000-0000-4000-8000-000000000001', 'frz04-onb-a', 'Onb A', '未选行业', 'VN')`,
      )
      await expectRejected(
        tx,
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack) VALUES ('frz04-onb-b', 'Onb B', '只有包没有版本', 'VN', 'lighting')`,
        [],
        ['23514'],
        '只有行业包、没有版本',
      )
      await expectRejected(
        tx,
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack_version) VALUES ('frz04-onb-c', 'Onb C', '只有版本没有包', 'VN', '1.0')`,
        [],
        ['23514'],
        '只有版本、没有行业包',
      )
      await expectRejected(
        tx,
        `UPDATE tenant SET status = 'ACTIVE' WHERE id = 'f0400000-0000-4000-8000-000000000001'`,
        [],
        ['23514'],
        '没选行业包就转为 ACTIVE',
      )
    })
  })

  it('0100 / R-061：一租户一站，free_limit_sites 不能大于 1', async () => {
    await rolledBack(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ('f0400000-0000-4000-8000-000000000002', 'frz04-sites', 'Sites', '站点上限', 'MY', 'lighting', '1.0')`,
      )
      await tx.query(`UPDATE tenant SET free_limit_sites = 1 WHERE id = 'f0400000-0000-4000-8000-000000000002'`)
      await expectRejected(
        tx,
        `UPDATE tenant SET free_limit_sites = 2 WHERE id = 'f0400000-0000-4000-8000-000000000002'`,
        [],
        ['23514'],
        'free_limit_sites = 2',
      )
    })
  })

  it('0146 / R-051：channel_account.channel 增加 WEB_FORM，并有 UNIQUE (tenant_id, id, channel) 供会话三列外键', async () => {
    expect(await enumValues('channel_account', 'channel')).toContain('WEB_FORM')
    expect(await hasUniqueOn('channel_account', ['tenant_id', 'id', 'channel'])).toBe(true)
    const fk = await q<{ cols: string[] }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY 1) AS cols
         FROM pg_constraint con WHERE con.conrelid = 'conversation'::regclass AND con.contype = 'f' AND con.confrelid = 'channel_account'::regclass`,
    )
    expect(
      fk.map((f) => f.cols.join(',')),
      'conversation → channel_account 应是三列外键',
    ).toContain('channel,channel_account_id,tenant_id')
  })

  it('0310 / R-094：pack_version.pack_code 非空，UNIQUE (pack_code, version)；industry_pack UNIQUE (id, code)；(pack_id, pack_code) → industry_pack (id, code)', async () => {
    expect((await column('pack_version', 'pack_code'))?.is_nullable).toBe('NO')
    expect(await hasUniqueOn('pack_version', ['pack_code', 'version'])).toBe(true)
    expect(await hasUniqueOn('industry_pack', ['id', 'code'])).toBe(true)
    const fk = await q<{ cols: string[] }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY 1) AS cols
         FROM pg_constraint con WHERE con.conrelid = 'pack_version'::regclass AND con.contype = 'f' AND con.confrelid = 'industry_pack'::regclass`,
    )
    expect(fk.map((f) => f.cols.join(','))).toContain('pack_code,pack_id')
  })

  it('0310 / R-094 第 5 款：测试公共夹具装好 lighting、small_appliance、appliance、machinery、furniture 的 PUBLISHED 1.0', async () => {
    const rows = await rolledBack(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ code: string }>(
          `SELECT p.code FROM industry_pack p JOIN pack_version v ON v.pack_id = p.id WHERE v.version = '1.0' AND v.status = 'PUBLISHED' ORDER BY 1`,
        )
      ).rows
    })
    const codes = rows.map((r) => r.code)
    for (const c of ['appliance', 'furniture', 'lighting', 'machinery', 'small_appliance']) expect(codes, `夹具缺 ${c} 1.0`).toContain(c)
  })

  it('0950 / R-094：tenant 与 onboarding_session 的 (industry_pack, industry_pack_version) 外键指向 pack_version (pack_code, version)', async () => {
    for (const table of ['tenant', 'onboarding_session']) {
      const fk = await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f' AND confrelid = 'pack_version'::regclass`,
        [table],
      )
      expect(fk[0]?.n, `${table} → pack_version`).toBe(1)
    }
  })

  it('0320 / R-131：asset 有 UNIQUE (tenant_id, id, sha256)', async () => {
    expect(await hasUniqueOn('asset', ['tenant_id', 'id', 'sha256'])).toBe(true)
  })

  it('0330 / R-131：price_tier 有 UNIQUE (tenant_id, product_id, id)（审计时已具备，回归守住）', async () => {
    expect(await hasUniqueOn('price_tier', ['tenant_id', 'product_id', 'id'])).toBe(true)
  })

  it('0610 / R-123：quote 有 UNIQUE (tenant_id, id, payout_account_id)，payment_request 三列外键指向它', async () => {
    expect(await hasUniqueOn('quote', ['tenant_id', 'id', 'payout_account_id'])).toBe(true)
    const fk = await q<{ cols: string[] }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY 1) AS cols
         FROM pg_constraint con WHERE con.conrelid = 'payment_request'::regclass AND con.contype = 'f' AND con.confrelid = 'quote'::regclass`,
    )
    expect(fk.map((f) => f.cols.join(','))).toContain('payout_account_id,quote_id,tenant_id')
  })
})

// ---------------------------------------------------------------- R-053：只增不改表与合规凭证表对 tenant 限制删除

describe.skipIf(!FULL)('R-053：财务、审计与合规凭证不随租户级联删除', () => {
  it('breach_notification、data_subject_request、official_request、abuse_report 指向 tenant 的外键改为限制删除', async () => {
    const rows = await q<{ t: string; del: string }>(
      `SELECT cf.relname::text AS t, con.confdeltype::text AS del FROM pg_constraint con JOIN pg_class cf ON cf.oid = con.conrelid
        WHERE con.contype = 'f' AND con.confrelid = 'tenant'::regclass
          AND cf.relname IN ('breach_notification', 'data_subject_request', 'official_request', 'abuse_report')`,
    )
    for (const name of ['breach_notification', 'data_subject_request', 'official_request', 'abuse_report']) {
      const mine = rows.filter((r) => r.t === name)
      expect(mine.length, `${name} 应有指向 tenant 的外键`).toBeGreaterThan(0)
      for (const r of mine) expect(['a', 'r'], `${name} → tenant 的删除动作是 ${r.del}（c=级联，n=置空）`).toContain(r.del)
    }
  })

  it('登记为只增不改的表，指向 tenant 的外键一律不级联、不置空（DATABASE.md §3 第 9 条）', async () => {
    const rows = await q<{ t: string; del: string }>(
      `SELECT cf.relname::text AS t, con.confdeltype::text AS del FROM pg_constraint con JOIN pg_class cf ON cf.oid = con.conrelid
         JOIN table_registry r ON r.table_name = cf.relname
        WHERE con.contype = 'f' AND con.confrelid = 'tenant'::regclass AND r.append_only AND NOT cf.relispartition`,
    )
    expect(rows.filter((r) => !['a', 'r'].includes(r.del)).map((r) => `${r.t}（${r.del}）`)).toEqual([])
  })
})

// ---------------------------------------------------------------- 0007 的判定函数（R-035、R-059、R-062、R-082）

const TA = 'f0400000-1000-4000-8000-0000000000a1'
const TB = 'f0400000-1000-4000-8000-0000000000b2'

describe.skipIf(!FULL)('0007 判定函数在完整库上的行为', () => {
  it('R-059：app_utc_date(ts) 按 UTC 切日', async () => {
    const r = await q<{ a: string; b: string }>(
      `SELECT app_utc_date(timestamptz '2026-11-28 23:30:00-08:00')::text AS a, app_utc_date(timestamptz '2026-11-29 06:59:00+07:00')::text AS b`,
    )
    expect(r[0]).toEqual({ a: '2026-11-29', b: '2026-11-28' })
  })

  it('R-059：app_tenant_today(tenant) 取租户时区的今天，与 UTC 日期无关', async () => {
    const r = await rolledBack(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
           ($1, 'frz04-tz-a', 'TZ A', '时区甲', 'VN', 'lighting', '1.0'), ($2, 'frz04-tz-b', 'TZ B', '时区乙', 'US', 'lighting', '1.0')`,
        [TA, TB],
      )
      await tx.query(`UPDATE tenant SET time_zone = 'Asia/Ho_Chi_Minh' WHERE id = $1`, [TA])
      await tx.query(`UPDATE tenant SET time_zone = 'Pacific/Honolulu' WHERE id = $1`, [TB])
      return (
        await tx.query<{ ok_a: boolean; ok_b: boolean }>(
          `SELECT app_tenant_today($1::uuid) = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS ok_a,
                  app_tenant_today($2::uuid) = (now() AT TIME ZONE 'Pacific/Honolulu')::date AS ok_b`,
          [TA, TB],
        )
      ).rows[0]
    })
    expect(r).toEqual({ ok_a: true, ok_b: true })
  })

  it('R-062：app_trust_at_least(tenant, level) 按等级高低判断；不认识的等级、看不到的租户一律为假', async () => {
    const r = await rolledBack(async (tx) => {
      // 升级到 T1 的正常路径要先过企业验证（0130 的触发器）；这里只测判定函数本身，造数时临时关掉租户表上的用户触发器
      await tx.query('ALTER TABLE tenant DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
           ($1, 'frz04-trust-a', 'Trust A', '信任甲', 'MY', 'lighting', '1.0'), ($2, 'frz04-trust-b', 'Trust B', '信任乙', 'MY', 'lighting', '1.0')`,
        [TA, TB],
      )
      await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1`, [TB])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE tenant ENABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      const plat = (
        await tx.query<Record<string, boolean>>(
          `SELECT app_trust_at_least($1, 'T0') AS a0, app_trust_at_least($1, 'T1') AS a1, app_trust_at_least($1, 'T2') AS a2,
                  app_trust_at_least($2, 'T0') AS b0, app_trust_at_least($2, 'T1') AS b1, app_trust_at_least($2, 'T2') AS b2,
                  app_trust_at_least($2, 'T9') AS b9, app_trust_at_least($2, 't1') AS lower1,
                  coalesce(app_trust_at_least('f0400000-1000-4000-8000-00000000dead', 'T0'), false) AS ghost`,
          [TA, TB],
        )
      ).rows[0]
      // 商户角色只看得见自己租户：看不到的租户按不满足处理（失败即关闭）
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true)`, [TA])
      const asA = (
        await tx.query<{ own: boolean; other: boolean }>(`SELECT app_trust_at_least($1, 'T0') AS own, coalesce(app_trust_at_least($2, 'T1'), false) AS other`, [
          TA,
          TB,
        ])
      ).rows[0]
      return { plat, asA }
    })
    expect(r.plat).toEqual({ a0: true, a1: false, a2: false, b0: true, b1: true, b2: false, b9: false, lower1: false, ghost: false })
    expect(r.asA).toEqual({ own: true, other: false })
  })

  it('R-035：app_initiator() 读 app.initiator，没设为空；app_is_program_session() 只认 app_user、无用户、SYSTEM 或 BUYER', async () => {
    const r = await rolledBack(async (tx) => {
      const ask = async (role: string, user: string, initiator: string) => {
        await tx.query(`SET LOCAL ROLE ${role}`)
        await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', $3, true)`, [
          TA,
          user,
          initiator,
        ])
        const row = (await tx.query<{ i: string | null; p: boolean }>('SELECT app_initiator() AS i, app_is_program_session() AS p')).rows[0]
        await tx.query('RESET ROLE')
        return row
      }
      return {
        buyer: await ask('app_user', '', 'BUYER'),
        system: await ask('app_user', '', 'SYSTEM'),
        systemWithUser: await ask('app_user', 'f0400000-1111-4000-8000-000000000001', 'SYSTEM'),
        member: await ask('app_user', '', 'MEMBER'),
        unset: await ask('app_user', '', ''),
        bogus: await ask('app_user', '', 'ROOT'),
        platform: await ask('app_platform', '', 'SYSTEM'),
      }
    })
    expect(r.buyer).toEqual({ i: 'BUYER', p: true })
    expect(r.system).toEqual({ i: 'SYSTEM', p: true })
    expect(r.systemWithUser?.p, '设了用户的会话不是程序会话').toBe(false)
    expect(r.member).toEqual({ i: 'MEMBER', p: false })
    expect(r.unset).toEqual({ i: null, p: false })
    expect(r.bogus?.p, '不认识的发起者不算程序').toBe(false)
    expect(r.platform?.p, 'app_platform 不是租户内程序会话').toBe(false)
  })

  it('R-082：app_task_key_ok() 镜像任务键正则 ^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$', async () => {
    const samples: [string, boolean][] = [
      ['site.patch', true],
      ['inquiry.reply_draft', true],
      ['social.post.caption_v2', true],
      ['site', false],
      ['Site.patch', false],
      ['site.', false],
      ['.patch', false],
      ['site..patch', false],
      ['9site.patch', false],
      ['site.9patch', false],
      ['site-patch.x', false],
      ['', false],
    ]
    for (const [key, ok] of samples) {
      const r = await q<{ ok: boolean | null }>('SELECT app_task_key_ok($1) AS ok', [key])
      expect(r[0]?.ok ?? false, JSON.stringify(key)).toBe(ok)
    }
  })

  it('R-038：app_member_can 有 (tenant uuid, perm text) 的两参写法；0960 之后不再靠 to_regclass / to_jsonb 兼容单段', async () => {
    const sigs = await q<{ args: string; src: string }>(
      `SELECT pg_get_function_identity_arguments(p.oid) AS args, p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN ('app_member_can', 'app_member_role')`,
    )
    const can = await q<{ ok: boolean }>(`SELECT to_regprocedure('app_member_can(uuid, text)') IS NOT NULL OR EXISTS (
        SELECT 1 FROM pg_proc p WHERE p.proname = 'app_member_can' AND p.pronargs - p.pronargdefaults = 2
          AND p.proargtypes[0] = 'uuid'::regtype AND p.proargtypes[1] = 'text'::regtype) AS ok`)
    expect(can[0]?.ok, 'app_member_can(tenant, perm) 两参调用').toBe(true)
    expect(sigs.length).toBeGreaterThan(0)
    for (const s of sigs) expect(s.src, `app_member_* (${s.args}) 在完整库上应直接引用 membership 与 role_grant`).not.toMatch(/to_regclass|to_jsonb/)
  })
})

describe('0007 判定函数兼容单段测试（tenant 可能还没有 trust_level 列）', () => {
  it('app_trust_at_least 在任何迁移组合下调用都不报错；看不到的租户、不认识的等级为假', async () => {
    const r = await rolledBack(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ ghost: boolean | null; bad: boolean | null }>(
          `SELECT app_trust_at_least('f0400000-1000-4000-8000-00000000dead', 'T1') AS ghost, app_trust_at_least('f0400000-1000-4000-8000-00000000dead', 'T9') AS bad`,
        )
      ).rows[0]
    })
    expect(r?.ghost ?? false).toBe(false)
    expect(r?.bad ?? false).toBe(false)
  })

  it('actor_type 列的 CHECK 与 ACTOR_TYPES 一致（audit_log、event_outbox、inquiry_event、activity）；message.sender_type ⊂ ACTOR_TYPES', async () => {
    if (!FULL) return
    for (const table of ['audit_log', 'event_outbox', 'inquiry_event', 'activity']) {
      expect(await enumValues(table, 'actor_type'), `${table}.actor_type`).toEqual([...ACTOR_TYPES].sort())
    }
    const sender = await enumValues('message', 'sender_type')
    expect(sender.length).toBeGreaterThan(0)
    expect(sender.filter((s) => !(ACTOR_TYPES as readonly string[]).includes(s))).toEqual([])
  })
})
