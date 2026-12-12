import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

// 只替换应用原有的会话和连接入口。测试仅建元数据，不创建、上传、打开或解析任何文件。
const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uuid = (kind: number, n: number) => `b100000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = uuid(1, 1)
const editor = uuid(2, 1)
const viewer = uuid(2, 2)
const fileId = (n: number) => uuid(3, n)
const oldJob = (n: number) => uuid(4, n)
const version = 'fixture-pipeline-1'
type Status = 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED'
let t: TestDb

async function retry(jobId: string) {
  const path = '../src/app/api/parse-jobs/[jobId]/retry/route'
  const { POST } = (await import(path)) as {
    POST: (request: Request, ctx: { params: Promise<{ jobId: string }> }) => Promise<Response>
  }
  const origin = 'http://127.0.0.1:3100'
  return POST(new Request(`${origin}/api/parse-jobs/${jobId}/retry`, { method: 'POST', headers: { origin } }), {
    params: Promise.resolve({ jobId }),
  })
}

async function seed(n: number, status: Status, attempt = 1, scan: 'CLEAN' | 'PENDING' | 'REJECTED' = 'CLEAN') {
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const failed = status === 'FAILED' || status === 'PARTIAL'
    const finished = failed || status === 'DONE'
    await tx.query(
      `INSERT INTO source_file (id,tenant_id,kind,file_name,mime_type,size_bytes,sha256,storage_key,scan_status,scan_reason,parse_status,parse_error)
       VALUES ($1,$2,'OTHER','synthetic','application/octet-stream',0,$3,$4,$5,$6,$7,$8)`,
      [fileId(n), tenant, String(n).padStart(64, '0'), `fixture-${n}`, scan, scan === 'REJECTED' ? 'fixture hold' : null, status, failed ? 'old reason' : null],
    )
    await tx.query(
      `INSERT INTO parse_job (id,tenant_id,source_file_id,attempt,status,pipeline_version,pages_total,pages_done,facts_proposed,
          column_mapping,mapping_confirmed_by,mapping_confirmed_at,error_code,error_detail,started_at,finished_at)
       VALUES ($1,$2,$3,$4,$5,$6,5,2,1,'{"name":"label"}',$7,'2026-01-01T00:00:00Z',$8,$9,
          '2026-01-01T00:00:00Z',$10)`,
      [
        oldJob(n),
        tenant,
        fileId(n),
        attempt,
        status,
        version,
        editor,
        failed ? 'FIXTURE_OLD' : null,
        failed ? 'past attempt' : null,
        finished ? '2026-01-01T00:05:00Z' : null,
      ],
    )
  })
}

async function snapshot(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const jobs = await tx.query<{ id: string; status: string; attempt: number }>('SELECT * FROM parse_job WHERE source_file_id=$1 ORDER BY attempt', [
      fileId(n),
    ])
    const source = await tx.query('SELECT * FROM source_file WHERE id=$1', [fileId(n)])
    return { jobs: jobs.rows, source: source.rows[0] }
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ('${tenant}','b1-retry-fixture','Example','示例','VN','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${editor}','b1editor@example.test','Example A'), ('${viewer}','b1viewer@example.test','Example B');
    INSERT INTO membership (tenant_id,user_id,role,status) VALUES
      ('${tenant}','${editor}','EDITOR','ACTIVE'), ('${tenant}','${viewer}','VIEWER','ACTIVE');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset()
  currentSession.mockResolvedValue({ tenantId: tenant, userId: editor })
  getDb.mockResolvedValue(t.db)
})

describe('B1-12 POST /api/parse-jobs/[jobId]/retry', () => {
  it.each([
    { n: 1, status: 'FAILED', attempt: 1 },
    { n: 2, status: 'PARTIAL', attempt: 19 },
  ] as const)('$status 的第 $attempt 次记录保持原样，新尝试从零排队；重复点击指向同一条', async ({ n, status, attempt }) => {
    await seed(n, status, attempt)
    const before = await snapshot(n)
    const response = await retry(oldJob(n))
    expect(response.status).toBe(200)
    const after = await snapshot(n)
    expect(after.jobs).toHaveLength(2)
    expect(after.jobs[0]).toEqual(before.jobs[0])
    const next = after.jobs[1]
    expect(next).toBeDefined()
    expect(next).toMatchObject({
      tenant_id: tenant,
      source_file_id: fileId(n),
      attempt: attempt + 1,
      status: 'PENDING',
      pipeline_version: version,
      pages_total: null,
      pages_done: 0,
      facts_proposed: 0,
      column_mapping: null,
      mapping_confirmed_by: null,
      mapping_confirmed_at: null,
      error_code: null,
      error_detail: null,
      workflow_run_id: null,
      started_at: null,
      finished_at: null,
    })
    expect(after.source).toMatchObject({ parse_status: 'PENDING', parse_error: null, scan_status: 'CLEAN' })
    const expected = { job: { id: next?.id, attempt: attempt + 1, status: 'PENDING' } }
    expect(await response.json()).toEqual(expected)
    const repeat = await retry(oldJob(n))
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual(expected)
    expect(await snapshot(n)).toEqual(after)
  })

  it('即使下一次也已失败，对旧编号再次提交仍返回那条失败记录，不会排第三次队', async () => {
    await seed(3, 'FAILED')
    const nextId = uuid(5, 3)
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO parse_job (id,tenant_id,source_file_id,attempt,status,pipeline_version,error_code,finished_at)
        VALUES ('${nextId}','${tenant}','${fileId(3)}',2,'FAILED','${version}','FIXTURE_SECOND',now());
      RESET ROLE;
    `)
    const before = await snapshot(3)
    const response = await retry(oldJob(3))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ job: { id: nextId, attempt: 2, status: 'FAILED' } })
    expect(await snapshot(3)).toEqual(before)
  })

  it.each([
    { n: 4, status: 'DONE', attempt: 1, scan: 'CLEAN' },
    { n: 5, status: 'PROCESSING', attempt: 1, scan: 'CLEAN' },
    { n: 6, status: 'PENDING', attempt: 1, scan: 'CLEAN' },
    { n: 7, status: 'FAILED', attempt: 20, scan: 'CLEAN' },
    { n: 8, status: 'FAILED', attempt: 1, scan: 'PENDING' },
    { n: 9, status: 'PARTIAL', attempt: 1, scan: 'REJECTED' },
  ] as const)('第 $attempt 次、$status、资料 $scan：不满足重试条件时保持不变', async ({ n, status, attempt, scan }) => {
    await seed(n, status, attempt, scan)
    const before = await snapshot(n)
    expect((await retry(oldJob(n))).status).toBe(409)
    expect(await snapshot(n)).toEqual(before)
  })

  it('只读角色不能排队；同一任务仍保持失败', async () => {
    await seed(10, 'FAILED')
    currentSession.mockResolvedValue({ tenantId: tenant, userId: viewer })
    const before = await snapshot(10)
    expect((await retry(oldJob(10))).status).toBe(403)
    expect(await snapshot(10)).toEqual(before)
  })

  it('无会话不能排队，未找到的任务号使用同一条通用 404', async () => {
    currentSession.mockResolvedValueOnce(null)
    expect((await retry(oldJob(40))).status).toBe(401)
    const a = await retry(oldJob(40))
    const b = await retry(oldJob(41))
    expect(a.status).toBe(404)
    expect(b.status).toBe(404)
    expect(await a.json()).toEqual(await b.json())
  })

  it('同一失败记录的两次并行提交返回相同的新编号，仅有一条待处理任务', async () => {
    await seed(11, 'FAILED')
    const [a, b] = await Promise.all([retry(oldJob(11)), retry(oldJob(11))])
    expect([a.status, b.status]).toEqual([200, 200])
    const after = await snapshot(11)
    expect(after.jobs).toHaveLength(2)
    const expected = { job: { id: after.jobs[1]?.id, attempt: 2, status: 'PENDING' } }
    expect(await a.json()).toEqual(expected)
    expect(await b.json()).toEqual(expected)
  })
})
