import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { effectiveDraftActivityAt, planPrHeal, shouldInspectDraftActivity, STALE_DRAFT_HOURS, STALE_LABEL } from '../github/healer.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const GH_CLI_PATH = path.join(REPO_ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-healer-stale-0001'
const NOW_MS = Date.parse('2026-12-13T17:00:00Z')
const SHA_OLD = 'a'.repeat(40)
const SHA_NEW = 'b'.repeat(40)

function makePr(overrides = {}) {
  return {
    number: 188,
    state: 'open',
    draft: true,
    mergeable: true,
    mergeable_state: 'clean',
    created_at: '2026-12-10T12:30:00Z',
    updated_at: '2026-12-13T16:45:00Z',
    base: { ref: 'main', repo: { full_name: 'owner/repo' } },
    head: { ref: 'agent/dot3-demo', sha: SHA_OLD, repo: { full_name: 'owner/repo' } },
    labels: [],
    user: { login: 'yaoyi73' },
    ...overrides,
  }
}

async function startMockGitHub(handler) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    let rawBody = ''
    for await (const chunk of req) rawBody += chunk
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const entry = {
      method: req.method,
      path: parsedUrl.pathname,
      search: parsedUrl.search,
      fullPath: `${parsedUrl.pathname}${parsedUrl.search}`,
      body: rawBody ? JSON.parse(rawBody) : null,
    }
    requests.push(entry)
    const out = await handler(entry, requests)
    const status = out?.status ?? 200
    const payload = out?.body ?? {}
    const headers = { 'content-type': 'application/json', ...(out?.headers ?? {}) }
    res.writeHead(status, headers)
    res.end(status === 204 ? '' : JSON.stringify(payload))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    apiUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function runHealCli({ apiUrl }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GH_CLI_PATH, 'heal'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GITHUB_TOKEN: TEST_TOKEN_PLACEHOLDER,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_API_URL: apiUrl,
        AGENTS_ROOT: REPO_ROOT,
        AGENTS_STOP: '',
        GITHUB_EVENT_NAME: '',
        GITHUB_EVENT_PATH: '',
        GITHUB_STEP_SUMMARY: '',
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (c) => {
      stdout += c
    })
    child.stderr.on('data', (c) => {
      stderr += c
    })
    child.on('error', reject)
    child.on('close', (status) => {
      let json = null
      try {
        const lines = stdout.trim().split('\n').filter(Boolean)
        if (lines.length > 0) json = JSON.parse(lines.at(-1))
      } catch {}
      resolve({ status, stdout, stderr, json })
    })
  })
}

test('shouldInspectDraftActivity: 仅对可能受机器人操作掩盖的同仓草稿触发，不增加非草稿或新草稿请求', () => {
  // 非草稿不查
  assert.equal(shouldInspectDraftActivity({ pr: makePr({ draft: false, labels: [{ name: STALE_LABEL }] }), nowMs: NOW_MS }), false)
  // fork 不查
  assert.equal(
    shouldInspectDraftActivity({
      pr: makePr({ head: { ref: 'x', sha: SHA_OLD, repo: { full_name: 'other/repo' } } }),
      nowMs: NOW_MS,
    }),
    false,
  )
  // hold 不查
  assert.equal(shouldInspectDraftActivity({ pr: makePr({ labels: [{ name: 'agents:hold' }] }), nowMs: NOW_MS }), false)
  // 新草稿（created_at < 24h 且未贴 stale）不查
  assert.equal(shouldInspectDraftActivity({ pr: makePr({ created_at: '2026-12-13T10:00:00Z' }), nowMs: NOW_MS }), false)
  // updated_at 已经 >= 24h 的陈旧草稿无需额外检查
  assert.equal(shouldInspectDraftActivity({ pr: makePr({ updated_at: '2026-12-12T10:00:00Z' }), nowMs: NOW_MS }), false)
  // 已贴 stale 且 updated_at < 24h：必须检查以防秒摘除
  assert.equal(shouldInspectDraftActivity({ pr: makePr({ labels: [{ name: STALE_LABEL }] }), nowMs: NOW_MS }), true)
  // 创建 >= 24h 但 updated_at < 24h：必须检查是否仅被机器人评论/摘标刷新
  assert.equal(shouldInspectDraftActivity({ pr: makePr({ labels: [] }), nowMs: NOW_MS }), true)
})

test('effectiveDraftActivityAt: 排除 github-actions[bot] 评论与事件；缺失数据时失败关闭回退 updated_at', () => {
  const pr = makePr({
    created_at: '2026-12-10T12:30:00Z',
    updated_at: '2026-12-13T16:45:00Z',
  })

  // 缺失任一来源时回退 pr.updated_at（避免 API 失败误标停滞）
  assert.equal(effectiveDraftActivityAt({ pr, headCommitDate: null, comments: [], events: [] }), pr.updated_at)
  assert.equal(effectiveDraftActivityAt({ pr, headCommitDate: '2026-12-12T15:13:00Z', comments: null, events: [] }), pr.updated_at)
  assert.equal(effectiveDraftActivityAt({ pr, headCommitDate: '2026-12-12T15:13:00Z', comments: [], events: null }), pr.updated_at)

  // 只有机器人评论和机器人贴/摘标签事件：忽略之，保留真实提交时间
  const botOnly = effectiveDraftActivityAt({
    pr,
    headCommitDate: '2026-12-12T15:13:32Z',
    comments: [{ author: 'github-actions[bot]', created_at: '2026-12-13T16:07:48Z', updated_at: '2026-12-13T16:07:48Z' }],
    events: [
      { actor: { login: 'github-actions[bot]' }, event: 'labeled', created_at: '2026-12-13T16:07:48Z' },
      { actor: { login: 'github-actions[bot]' }, event: 'unlabeled', created_at: '2026-12-13T16:23:52Z' },
    ],
  })
  assert.equal(Date.parse(botOnly), Date.parse('2026-12-12T15:13:32Z'))

  // 非机器人评论（人类/工位）有效推进活动时间
  const humanComment = effectiveDraftActivityAt({
    pr,
    headCommitDate: '2026-12-10T16:53:12Z',
    comments: [
      { user: { login: 'zscnyirui-code' }, created_at: '2026-12-13T03:10:25Z' },
      { user: { login: 'github-actions[bot]' }, created_at: '2026-12-13T16:07:48Z' },
    ],
    events: [],
  })
  assert.equal(Date.parse(humanComment), Date.parse('2026-12-13T03:10:25Z'))

  // 非机器人事件（例如人工操作标签/转草稿）有效推进活动时间
  const humanEvent = effectiveDraftActivityAt({
    pr,
    headCommitDate: '2026-12-10T16:53:12Z',
    comments: [],
    events: [{ actor: { login: 'yaoyi73' }, event: 'convert_to_draft', created_at: '2026-12-13T14:00:00Z' }],
  })
  assert.equal(Date.parse(humanEvent), Date.parse('2026-12-13T14:00:00Z'))
})

test('planPrHeal: 支持 lastActivityAt，防止停滞草稿自刷 updated_at 秒摘除，并在真实恢复后摘除', () => {
  // 1) 已贴 stale 且 updated_at 刚被机器人刷成 15 分钟前，但真实活动在 25.8 小时前 -> 不得摘除，也不重复贴
  const keepStale = planPrHeal({
    pr: makePr({ draft: true, updated_at: '2026-12-13T16:45:00Z', labels: [{ name: STALE_LABEL }] }),
    nowMs: NOW_MS,
    lastActivityAt: '2026-12-12T15:13:32Z',
  })
  assert.deepEqual(keepStale.actions, [])

  // 2) 未贴 stale 且 updated_at 被机器人诊断评论刷成 14 小时前，但真实活动在 75 小时前 -> 必须贴 agents:stale-takeover
  const markStale = planPrHeal({
    pr: makePr({ draft: true, updated_at: '2026-12-13T02:08:33Z', labels: [] }),
    nowMs: NOW_MS,
    lastActivityAt: '2026-12-10T13:44:02Z',
  })
  assert.ok(markStale.actions.some((a) => a.type === 'mark_stale_draft' && a.label === STALE_LABEL))

  // 3) 草稿收到新提交或人工评论（lastActivityAt < 24h）-> 摘除 agents:stale-takeover
  const activeAgain = planPrHeal({
    pr: makePr({ draft: true, updated_at: '2026-12-13T16:50:00Z', labels: [{ name: STALE_LABEL }] }),
    nowMs: NOW_MS,
    lastActivityAt: '2026-12-13T16:50:00Z',
  })
  assert.ok(activeAgain.actions.some((a) => a.type === 'unmark_stale_draft' && a.label === STALE_LABEL))

  // 4) 转正式 PR 后即使 lastActivityAt 仍很旧 -> 立即摘除 agents:stale-takeover
  const readyPr = planPrHeal({
    pr: makePr({ draft: false, labels: [{ name: STALE_LABEL }] }),
    nowMs: NOW_MS,
    lastActivityAt: '2026-12-10T13:44:02Z',
  })
  assert.ok(readyPr.actions.some((a) => a.type === 'unmark_stale_draft' && a.label === STALE_LABEL))
})

test('cli.mjs heal: 端到端验证不秒摘 stale、补标被 bot 评论掩盖的旧草稿、且突破 30 PR 截断', async () => {
  const staleMsg = `本草稿 PR 已超过 ${STALE_DRAFT_HOURS} 小时无更新，已自动标记 \`${STALE_LABEL}\`，可由对应工作线或总控接管收尾。`
  const nowIso = new Date().toISOString()
  const recentIso = new Date(Date.now() - 15 * 60 * 1000).toISOString()
  const oldCommitIso = new Date(Date.now() - 40 * 3600 * 1000).toISOString()
  const freshCommitIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString()

  const prMap = new Map()
  // #188: 已贴 stale，updated_at 15 分钟前（仅机器人操作），真实提交 40h 前 -> 必须保住 stale，不得摘除
  prMap.set(
    188,
    makePr({
      number: 188,
      created_at: oldCommitIso,
      updated_at: recentIso,
      labels: [{ name: STALE_LABEL }],
      head: { ref: 'codex/f2', sha: SHA_OLD, repo: { full_name: 'owner/repo' } },
    }),
  )
  // #276: 之前被机器人误摘标且末尾已有同一条 staleMsg（updated_at 15 分钟前），真实提交 40h 前 -> 必须补回 stale 标签但不重复发同一评论
  prMap.set(
    276,
    makePr({
      number: 276,
      created_at: oldCommitIso,
      updated_at: recentIso,
      labels: [],
      head: { ref: 'agent/g1', sha: SHA_OLD, repo: { full_name: 'owner/repo' } },
    }),
  )
  // #212: 未贴 stale，updated_at 15 分钟前（机器人诊断评论刷新），真实提交 40h 前 -> 必须贴上 stale 且发提醒评论
  prMap.set(
    212,
    makePr({
      number: 212,
      created_at: oldCommitIso,
      updated_at: recentIso,
      labels: [],
      head: { ref: 'codex/c5', sha: SHA_OLD, repo: { full_name: 'owner/repo' } },
    }),
  )
  // #175: 已贴 stale，人类评论 2h 前 -> 必须摘除 stale
  prMap.set(
    175,
    makePr({
      number: 175,
      created_at: oldCommitIso,
      updated_at: freshCommitIso,
      labels: [{ name: STALE_LABEL }],
      head: { ref: 'dot/a6', sha: SHA_OLD, repo: { full_name: 'owner/repo' } },
    }),
  )
  // 补齐 32 个最近刚创建的新草稿（总数 > 30），把第 37 个非草稿 behind PR #900 放在末尾
  for (let i = 1; i <= 32; i++) {
    const n = 500 + i
    prMap.set(
      n,
      makePr({
        number: n,
        created_at: recentIso,
        updated_at: recentIso,
        labels: [],
        head: { ref: `agent/dot2-new-${i}`, sha: SHA_NEW, repo: { full_name: 'owner/repo' } },
      }),
    )
  }
  prMap.set(
    900,
    makePr({
      number: 900,
      draft: false,
      mergeable: true,
      mergeable_state: 'behind',
      created_at: recentIso,
      updated_at: nowIso,
      labels: [],
      head: { ref: 'agent/dot3-behind', sha: SHA_NEW, repo: { full_name: 'owner/repo' } },
    }),
  )

  const listAll = [...prMap.values()]
  const labeledPrs = []
  const unlabeledPrs = []
  const updatedBranches = []
  const postedComments = []

  const srv = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [] }
    if (req.path === '/repos/owner/repo/pulls' && req.method === 'GET') return { body: listAll }
    const prMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)$/.exec(req.path)
    if (prMatch && req.method === 'GET') return { body: prMap.get(Number(prMatch[1])) }
    const crMatch = /^\/repos\/owner\/repo\/commits\/([0-9a-f]{40})\/check-runs$/.exec(req.path)
    if (crMatch) {
      return {
        body: {
          check_runs: [
            {
              name: 'agents-policy',
              head_sha: crMatch[1],
              status: 'completed',
              conclusion: 'success',
              started_at: recentIso,
              completed_at: recentIso,
              check_suite: { id: 1 },
            },
          ],
        },
      }
    }
    const commitMatch = /^\/repos\/owner\/repo\/commits\/([0-9a-f]{40})$/.exec(req.path)
    if (commitMatch) {
      const date = commitMatch[1] === SHA_OLD ? oldCommitIso : freshCommitIso
      return { body: { sha: commitMatch[1], commit: { author: { date }, committer: { date } } } }
    }
    const cmMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/comments$/.exec(req.path)
    if (cmMatch && req.method === 'GET') {
      const num = Number(cmMatch[1])
      if (num === 188 || num === 276) return { body: [{ user: { login: 'github-actions[bot]' }, body: staleMsg, created_at: recentIso }] }
      if (num === 212) return { body: [{ user: { login: 'github-actions[bot]' }, body: 'diag', created_at: recentIso }] }
      if (num === 175) return { body: [{ user: { login: 'zscnyirui-code' }, body: 'resuming', created_at: freshCommitIso }] }
      return { body: [] }
    }
    if (cmMatch && req.method === 'POST') {
      postedComments.push({ pr: Number(cmMatch[1]), body: req.body?.body })
      return { status: 201, body: { id: 1 } }
    }
    const evMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/events$/.exec(req.path)
    if (evMatch) {
      const num = Number(evMatch[1])
      if (num === 188 || num === 276) {
        return {
          body: [
            { actor: { login: 'github-actions[bot]' }, event: 'labeled', label: { name: STALE_LABEL }, created_at: recentIso },
            { actor: { login: 'github-actions[bot]' }, event: 'unlabeled', label: { name: STALE_LABEL }, created_at: recentIso },
          ],
        }
      }
      return { body: [] }
    }
    if (req.path.startsWith('/repos/owner/repo/labels/') && req.method === 'GET') return { body: { name: STALE_LABEL } }
    const lbMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/labels$/.exec(req.path)
    if (lbMatch && req.method === 'POST') {
      labeledPrs.push(Number(lbMatch[1]))
      return { body: [{ name: STALE_LABEL }] }
    }
    const unlbMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/labels\/.+/.exec(req.path)
    if (unlbMatch && req.method === 'DELETE') {
      unlabeledPrs.push(Number(unlbMatch[1]))
      return { status: 204, body: {} }
    }
    const ubMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)\/update-branch$/.exec(req.path)
    if (ubMatch && req.method === 'PUT') {
      updatedBranches.push(Number(ubMatch[1]))
      return { body: { message: 'Updating' } }
    }
    throw new Error(`unexpected route ${req.method} ${req.fullPath}`)
  })

  try {
    const res = await runHealCli({ apiUrl: srv.apiUrl })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.json?.ok, true)
    assert.equal(res.json?.data?.scanned, 37, '必须扫完超过 30 个的全部开放 PR')
    assert.deepEqual(
      labeledPrs.sort((a, b) => a - b),
      [212, 276],
    )
    assert.deepEqual(unlabeledPrs, [175])
    assert.deepEqual(updatedBranches, [900])
    assert.equal(postedComments.filter((c) => c.pr === 188).length, 0)
    assert.equal(postedComments.filter((c) => c.pr === 276).length, 0)
    assert.equal(postedComments.filter((c) => c.pr === 212).length, 1)
    // 新草稿 PR (#501..#532) 与非草稿 PR (#900) 零额外 /commits、/comments、/events 请求
    const commentOrEventGets = srv.requests.filter(
      (r) => r.method === 'GET' && (r.path.endsWith('/comments') || r.path.endsWith('/events')) && !/\/issues\/(188|212|276|175)\//.test(r.path),
    )
    assert.deepEqual(commentOrEventGets, [])
  } finally {
    await srv.close()
  }
})
