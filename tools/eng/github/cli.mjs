#!/usr/bin/env node
// 多模型协作走 GitHub 原生（ENG-15）：GitHub Actions 里调用的命令行入口。规格 docs/engineering/AGENTS-ON-GITHUB.md。
//
//   node tools/eng/github/cli.mjs sync [--apply]                 就绪任务 → Issue（新建、关闭、改标签）
//   node tools/eng/github/cli.mjs dispatch [--apply]             给没分派的 Issue 贴 lane 标签；Action 工位直接触发 agents-work
//   node tools/eng/github/cli.mjs policy --event <file>          PR 策略检查（pull_request_target，只把 PR 当数据读）
//   node tools/eng/github/cli.mjs pending                        有几个已合并、还没写回的流水线 PR（写回 workflow 的 scan 用）
//   node tools/eng/github/cli.mjs writeback                      把最近合并、还没写回的流水线 PR 写回 .eng（只在 main 上、串行）
//   node tools/eng/github/cli.mjs reviews [--apply]              登记要做的交叉评审（写 .eng，只在写回任务里用）
//   node tools/eng/github/cli.mjs work-prompt --issue N --worker W   给 Action 工位生成任务提示词
//   node tools/eng/github/cli.mjs publish --issue N --worker W --base <提交> [--summary-file f]   Action 工位的结果 → 分支与 PR
//   node tools/eng/github/cli.mjs attest                         写回时核对 verify 作业的 pnpm accept 结果（给 eng test run 用）
//
// 需要的环境：GITHUB_TOKEN、GITHUB_REPOSITORY（Actions 自带）。仓库变量 AGENTS_STOP=1 时，policy 拒绝流水线的 PR，其余命令直接退出。
// 本文件不做任何业务判断：判断全在 plan.mjs 的纯函数里。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../conductor/config.mjs'
import { buildTaskPrompt } from '../conductor/prompt.mjs'
import { implementerOfReview } from '../conductor/routing.mjs'
import { redact, reviewedTaskOf, scrubModelText } from '../conductor/safety.mjs'
import { DIRECTIVE_REL_PATH, evaluatePolicyPriorityGate, isUiOnlyPrChange } from '../lib/directive.mjs'
import { filesStillLocked } from './approved-lock-replacements.mjs'
import {
  DEPLOY_WORKFLOW_FILE,
  evaluateAutomerge,
  evaluateDeployHandoff,
  isAuthenticWorkflowRun,
  isListCandidateForAutomerge,
  isQuickBlockedForAutomerge,
  REQUIRED_CHECK_WORKFLOWS,
  selectCatchupPrNumbersFromGraphql,
} from './automerge.mjs'
import { createPolicyClaimGetter, readGitClaimLeaseFromGit, readGitClaimPolicyWithXr } from './claims-git-v2-policy.mjs'
import {
  effectiveDraftActivityAt,
  extractWorkflowRunPrNumbers,
  planPrHeal,
  STALE_LABEL,
  shouldFetchCommentsForHeal,
  shouldInspectDraftActivity,
} from './healer.mjs'
import { hardenedApplyInboxRollup, hardenedInboxPolicyCheck } from './inbox.mjs'
import { resolvePrMergeDiff } from './merge-diff.mjs'
import {
  changeFindings,
  effectiveStateTasks,
  formatPrMarker,
  hardenedClaimedPrProblems,
  lockedChangeProblems,
  manualLabelers,
  parseIssueMarker,
  parsePrMarker,
  pathProblems,
  pendingReviews,
  planDispatch,
  planSync,
  policyProblems,
  taskIssue,
  titleTaskIds,
  trustProblems,
  wantedFromReady,
  writebackGate,
  writebackSteps,
} from './plan.mjs'
import { applyReconcileManifests, reconcilePolicyProblems } from './reconcile.mjs'

// publish 从基线提交里取出的可信脚本运行，仓库在别处：用 AGENTS_ROOT 指过去
const ROOT = process.env.AGENTS_ROOT ? path.resolve(process.env.AGENTS_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const HISTORY_FILE = path.join(ROOT, '.eng', 'conductor-history.json')
const ROSTER_FILE = path.join(ROOT, '.github', 'agents', 'workers.json')
const LOCKS_DIR = path.join(ROOT, '.eng', 'test-locks')
const API = process.env.GITHUB_API_URL || 'https://api.github.com'
const REPO = process.env.GITHUB_REPOSITORY || ''
const WORK_WORKFLOW = 'agents-work.yml'

class CliError extends Error {}
const argv = process.argv.slice(2)
const cmd = argv[0]
const flag = (name) => argv.includes(name)
const opt = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null
}
const log = (msg) => process.stderr.write(`${msg}\n`)
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const summary = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
}
// 路径与模型文字来自 PR，先去掉控制字符、遮住像密钥的串，再放进日志、摘要与评论
const clean = (s, max = 400) => scrubModelText(String(s ?? ''), { max }).replace(/[\n\t]+/g, ' ')
const ghEscape = (s) => clean(s).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
const codeBlock = (lines) => ['```text', ...lines.map((l) => clean(l).replaceAll('```', "'''")), '```'].join('\n')
const errorLines = (lines) => {
  for (const l of lines) log(`::error::${ghEscape(l)}`)
}

// ---------------------------------------------------------------- GitHub REST
async function gh(method, url, body) {
  const token = process.env.GITHUB_TOKEN
  if (!token) throw new CliError('没有 GITHUB_TOKEN')
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(REPO)) throw new CliError('GITHUB_REPOSITORY 不对')
  const full = url.startsWith('http') ? url : `${API}/repos/${REPO}${url}`
  const r = await fetch(full, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (r.status === 204) return { data: null, next: null }
  const text = await r.text()
  if (!r.ok) throw new CliError(`GitHub ${method} ${url} 失败：${r.status} ${text.slice(0, 300)}`)
  const next = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get('link') ?? '')?.[1] ?? null
  return { data: text ? JSON.parse(text) : null, next }
}
// 要贴的标签不存在时，GitHub 会把整次请求拒掉（422）：贴之前先把缺的标签建出来（GITHUB_TOKEN 有 issues: write 就能建）
const LABEL_COLORS = { agents: '0e8a16', role: 'c5def5', family: 'bfdadc', tier: 'd4c5f9', prio: 'fbca04', lane: '1d76db' }
const knownLabels = new Set()
async function ensureLabels(names) {
  for (const name of new Set(names)) {
    if (knownLabels.has(name)) continue
    try {
      await gh('GET', `/labels/${encodeURIComponent(name)}`)
    } catch (e) {
      if (!/失败：404\b/.test(String(e?.message))) throw e
      const color = LABEL_COLORS[name.split(':')[0]] ?? 'ededed'
      // 并发时别的运行可能刚建好：422 already_exists 当成功
      await gh('POST', '/labels', { name, color }).catch((err) => {
        if (!/失败：422\b/.test(String(err?.message))) throw err
      })
    }
    knownLabels.add(name)
  }
}
async function ghAll(url, max = 2000, { strict = false } = {}) {
  const out = []
  let next = url
  while (next && out.length < max) {
    const r = await gh('GET', next)
    out.push(...(r.data ?? []))
    next = r.next
  }
  // 要靠“最后一条”下结论的（谁最后贴的标签）：没读完就不下结论
  if (strict && next) throw new CliError(`${url.split('?')[0]} 的记录超过 ${max} 条，读不完，按不通过处理`)
  return out
}
const toIssue = (i) => ({
  number: i.number,
  state: i.state,
  title: i.title,
  body: i.body ?? '',
  labels: (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)),
  author: i.user?.login ?? null,
  isPr: Boolean(i.pull_request),
})
async function getIssue(number) {
  try {
    return toIssue((await gh('GET', `/issues/${number}`)).data)
  } catch {
    return null
  }
}
/** 最近一次给 Issue 贴 lane:<worker> 的人（事件按时间正序） */
async function laneActorOf(number, worker) {
  const events = await ghAll(`/issues/${number}/events?per_page=100`, 3000, { strict: true })
  const hits = events.filter((e) => e?.event === 'labeled' && e.label?.name === `lane:${worker}`)
  return hits.at(-1)?.actor?.login ?? null
}
async function lastEditedAt(number) {
  const [owner, name] = REPO.split('/')
  const r = await gh('POST', process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`, {
    query: 'query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){lastEditedAt}}}',
    variables: { o: owner, n: name, p: number },
  })
  if (r.data?.errors?.length) throw new CliError(`读 PR #${number} 的编辑时间失败：${clean(r.data.errors[0]?.message)}`)
  return r.data?.data?.repository?.pullRequest?.lastEditedAt ?? null
}
const POLICY_WORKFLOW = '.github/workflows/agents-policy.yml'
/**
 * 这个提交上的 agents-policy 检查运行。只留真由 main 上的 agents-policy.yml、经 pull_request_target 跑出来的
 * （别的 workflow 里同名的作业也会产生同名检查，不能算）。
 */
async function policyRunsOf(sha, prNumber) {
  const runs = []
  let next = `/commits/${sha}/check-runs?check_name=agents-policy&filter=all&per_page=100`
  for (let page = 0; next && page < 10; page++) {
    const r = await gh('GET', next)
    runs.push(...(r.data?.check_runs ?? []))
    next = r.next
  }
  const suites = new Map()
  const out = []
  for (const c of runs) {
    const suite = c.check_suite?.id
    if (!Number.isInteger(suite)) continue
    if (!suites.has(suite)) suites.set(suite, (await gh('GET', `/actions/runs?check_suite_id=${suite}&per_page=5`)).data?.workflow_runs ?? [])
    const wf = suites.get(suite)
    // 路径只认 main 上那份；运行记录里列了 PR 的，还要是这个 PR、目标是 main（别的分支上放一份同路径的改版不算）
    const fromMain = (w) =>
      (w.path === POLICY_WORKFLOW || w.path === `${POLICY_WORKFLOW}@refs/heads/main`) &&
      w.event === 'pull_request_target' &&
      (!Array.isArray(w.pull_requests) || w.pull_requests.length === 0 || w.pull_requests.some((p) => p?.number === prNumber && p?.base?.ref === 'main'))
    if (!wf.some(fromMain)) continue
    out.push({
      name: c.name,
      headSha: c.head_sha,
      app: c.app?.slug ?? null,
      conclusion: c.conclusion,
      startedAt: c.started_at,
      completedAt: c.completed_at,
    })
  }
  return out
}
// 同步与分派只认流水线自己（Actions 的默认令牌）建的 Issue；成员手建的带标记 Issue 一概不管
const BOT_LOGIN = 'github-actions[bot]'
async function openAgentIssues() {
  const list = await ghAll('/issues?state=open&labels=agents&per_page=100')
  return list.map(toIssue).filter((i) => !i.isPr && i.author === BOT_LOGIN)
}

// ---------------------------------------------------------------- eng
// 跑测试时执行的是合并进来的代码：子进程拿不到任何令牌与密钥
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|_KEY$|^ACTIONS_|^GH_|^GITHUB_TOKEN$/i
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !SECRET_ENV.test(k)))
function eng(actor, args, { untrusted = false } = {}) {
  const r = spawnSync(process.execPath, [ENG_CLI, '--actor', actor, ...args, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // 这里是合并后在 main 上补记账和分派，不是 Agent 开工领取：不碰 eng-claims 分支，也不按已开 PR 过滤（ENG-18，§5.1）
    env: { ...(untrusted ? cleanEnv() : process.env), ENG_CLAIMS: 'off' },
  })
  let j = null
  try {
    j = JSON.parse((r.stdout ?? '').trim().split('\n').filter(Boolean).pop() || 'null')
  } catch {}
  return { ok: r.status === 0 && j?.ok !== false, data: j?.data, error: j?.error?.message ?? (r.stderr ?? '').slice(-600) }
}
function engMust(actor, args, what) {
  const r = eng(actor, args)
  if (!r.ok) throw new CliError(`${what}失败：${r.error}`)
  return r.data
}

function inScope(config, id) {
  const inc = config?.tasks?.include
  const exc = config?.tasks?.exclude ?? ['PKG-']
  const ids = [id, reviewedTaskOf(id)]
  if (Array.isArray(inc) && inc.length && !ids.some((x) => inc.some((p) => x.startsWith(p)))) return false
  return !ids.some((x) => exc.some((p) => x.startsWith(p)))
}
function lockManifests(id) {
  const a = id.toLowerCase()
  const b = a.replaceAll('-', '')
  let names = []
  try {
    names = fs.readdirSync(LOCKS_DIR)
  } catch {}
  return names.filter((n) => n.endsWith('.json') && [a, b].some((k) => n === `locks-${k}-tests.json` || n.startsWith(`locks-${k}-`)))
}
/**
 * 锁定清单：{ manifests: 清单路径, lockedPaths: 清单里的测试路径 }。
 * 给了 rev 就从那个提交读（policy、publish：工作区或 PR 内容不可信，只认基线）。
 */
function lockState(rev = null) {
  const parsed = []
  const names = []
  if (rev) {
    const ls = spawnSync('git', ['ls-tree', '-z', '--name-only', `${rev}:.eng/test-locks`], { cwd: ROOT, encoding: 'utf8' })
    for (const n of (ls.stdout ?? '').split('\0').filter((x) => x.endsWith('.json'))) {
      names.push(n)
      const r = spawnSync('git', ['show', `${rev}:.eng/test-locks/${n}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
      try {
        parsed.push(JSON.parse(r.stdout))
      } catch {}
    }
  } else {
    try {
      names.push(...fs.readdirSync(LOCKS_DIR).filter((n) => n.endsWith('.json')))
    } catch {}
    for (const n of names) parsed.push(readJson(path.join(LOCKS_DIR, n), { files: [] }))
  }
  return {
    manifests: names.map((n) => `.eng/test-locks/${n}`),
    lockedPaths: [...new Set(parsed.flatMap((m) => (Array.isArray(m?.files) ? m.files : []).map((f) => f.path)))],
  }
}
/** 历史记录；没记 testsLocked 但已有锁定清单的任务按已锁定处理（与单机调度器一致） */
function loadHistory(ids = []) {
  const h = readJson(HISTORY_FILE, {})
  const hist = h && typeof h === 'object' && !Array.isArray(h) ? h : {}
  for (const id of ids) if (hist[id]?.testsLocked === undefined && lockManifests(id).length) hist[id] = { ...(hist[id] ?? {}), testsLocked: true }
  return hist
}
function patchHistory(id, patch) {
  const hist = readJson(HISTORY_FILE, {})
  hist[id] = { ...(hist[id] ?? {}), ...patch, updatedAt: new Date().toISOString() }
  fs.writeFileSync(HISTORY_FILE, `${JSON.stringify(hist, null, 2)}\n`)
}
function readyTasks(config) {
  const next = eng('github', ['next', '--limit', '80'])
  if (!next.ok) throw new CliError(`读任务图失败：${next.error}`)
  const seen = new Set()
  return [...(next.data?.ready ?? []), ...(next.data?.resumable ?? [])].filter((t) => !seen.has(t.id) && seen.add(t.id) && inScope(config, t.id))
}
const roster = () => readJson(ROSTER_FILE, { workers: [] })

// ---------------------------------------------------------------- sync
async function sync() {
  const config = loadConfig(ROOT)
  const ready = readyTasks(config)
  const wanted = wantedFromReady({ ready, history: loadHistory(ready.map((t) => t.id)), config, roster: roster() })
  const issues = await openAgentIssues()
  const plan = planSync({ wanted, issues })
  summary(`### 同步\n\n新建 ${plan.create.length}，关闭 ${plan.close.length}，改标签 ${plan.relabel.length}，标记坏的 ${plan.invalid.join('、') || '无'}`)
  if (!flag('--apply')) return plan
  for (const c of plan.close) {
    await gh('POST', `/issues/${c.number}/comments`, {
      body:
        c.reason === 'duplicate'
          ? '同一任务同一角色已有更早的 Issue，关闭这个重复的。'
          : '这个任务现在不在就绪列表里（已完成这一步、被阻塞或改了角色），关闭。',
    })
    await gh('PATCH', `/issues/${c.number}`, { state: 'closed', state_reason: 'not_planned' })
  }
  await ensureLabels([...plan.relabel.flatMap((r) => r.add), ...plan.create.flatMap((c) => c.labels)])
  // 家族与档位以正文标记为准：改标签时把正文一起换成新的
  const wantByKey = new Map(wanted.map((w) => [`${w.task.id}#${w.role}`, w]))
  for (const r of plan.relabel) {
    const m = parseIssueMarker(issues.find((i) => i.number === r.number)?.body)
    const w = m && wantByKey.get(`${m.task}#${m.role}`)
    if (w) await gh('PATCH', `/issues/${r.number}`, { body: taskIssue(w).body })
    for (const l of r.remove) await gh('DELETE', `/issues/${r.number}/labels/${encodeURIComponent(l)}`).catch(() => {})
    if (r.add.length) await gh('POST', `/issues/${r.number}/labels`, { labels: r.add })
  }
  for (const c of plan.create) await gh('POST', '/issues', c)
  return plan
}

// ---------------------------------------------------------------- dispatch
async function dispatch() {
  const r = roster()
  const plan = planDispatch({ issues: await openAgentIssues(), roster: r })
  summary(`### 分派\n\n${plan.assign.map((a) => `#${a.number} → ${a.lane}`).join('、') || '没有要分派的'}`)
  if (!flag('--apply')) return plan
  const kinds = new Map((r.workers ?? []).map((w) => [w.name, w.kind]))
  for (const s of plan.stale) await gh('DELETE', `/issues/${s.number}/labels/${encodeURIComponent(`lane:${s.lane}`)}`).catch(() => {})
  await ensureLabels(plan.assign.map((a) => `lane:${a.lane}`))
  for (const a of plan.assign) {
    await gh('POST', `/issues/${a.number}/labels`, { labels: [`lane:${a.lane}`] })
    // 用 GITHUB_TOKEN 贴的标签不会触发别的 workflow；Action 工位直接用 workflow_dispatch 叫起（GitHub 允许）
    if (kinds.get(a.lane) === 'action')
      await gh('POST', `/actions/workflows/${WORK_WORKFLOW}/dispatches`, { ref: 'main', inputs: { issue: String(a.number), worker: a.lane } })
  }
  return plan
}

// ---------------------------------------------------------------- policy
// 本地 git：只读、不跑钩子与外部差异程序；-z 输出原样返回（不 trim）
function gitRaw(args) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (r.status !== 0 || r.error) throw new CliError(`git ${args[0]} 失败：${clean((r.stderr ?? '') || r.error?.message, 300)}`)
  return r.stdout ?? ''
}
const hasCommit = (sha) => spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: ROOT }).status === 0
const WRITE_PERMISSIONS = ['admin', 'maintain', 'write']
const isPipelineBranch = (ref) => ref.startsWith('claude/') || ref.startsWith('agent/')

function policyReport(list, human = [], note = '') {
  const problems = [...new Set(list)]
  const parts = ['### 策略检查', '']
  if (note) parts.push(note, '')
  parts.push(problems.length ? `不通过：\n\n${codeBlock(problems)}` : '通过')
  if (human.length) parts.push('', `下面这些改动要所有者（CODEOWNERS）批准才能合并：\n\n${codeBlock(human)}`)
  summary(parts.join('\n'))
  if (problems.length) {
    process.exitCode = 1
    errorLines(problems)
  }
}

/**
 * 只认贴在当前 head 上的标签：最近一次贴标签的时间不早于分支最近一次推送（after 等于 head 提交）的时间。
 * 推送时间用 GitHub 服务器记的（activity 接口），提交里的日期可以伪造。读不到一律 null。
 */
async function freshLabelActorOf(number, label, labels, headRef, headSha) {
  if (!labels.includes(label)) return null
  try {
    const events = await ghAll(`/issues/${number}/events?per_page=100`, 3000, { strict: true })
    const last = events.filter((e) => e?.event === 'labeled' && e.label?.name === label).at(-1)
    const actor = last?.actor?.login
    const labeledAt = Date.parse(last?.created_at)
    if (typeof actor !== 'string' || !Number.isFinite(labeledAt)) return null
    const acts = (await gh('GET', `/activity?ref=${encodeURIComponent(`refs/heads/${headRef}`)}&per_page=100`)).data ?? []
    const pushedAt = Date.parse(acts.find((a) => a?.after === headSha)?.timestamp)
    return Number.isFinite(pushedAt) && labeledAt >= pushedAt ? actor : null
  } catch {
    return null
  }
}
/** 基线树里的全部文件路径（大小写冲突检查用） */
const treePaths = (rev) => gitRaw(['ls-tree', '-r', '-z', '--name-only', rev]).split('\0').filter(Boolean)

/** 开 PR 的账号对本仓库的权限（admin、maintain、write、triage、read、none）；读不到为 null */
async function permissionOf(login, cache) {
  if (cache?.has(login)) return cache.get(login)
  try {
    const r = await gh('GET', `/collaborators/${encodeURIComponent(login)}/permission`)
    const perm = typeof r.data?.permission === 'string' ? r.data.permission : null
    cache?.set(login, perm)
    return perm
  } catch (e) {
    if (!/失败：404\b/.test(String(e?.message))) {
      log(`读取协作者权限失败（${clean(login, 80)}）：${clean(e?.message ?? String(e), 200)}`)
    }
    return null
  }
}
/** eng-claims 分支上 claims.json 的 claims 对象（ENG-18）；读不到为 null */
async function remoteClaims() {
  try {
    const r = await gh('GET', '/contents/claims.json?ref=eng-claims')
    const d = JSON.parse(Buffer.from(String(r.data?.content ?? ''), 'base64').toString('utf8'))
    return d && typeof d.claims === 'object' && d.claims !== null && !Array.isArray(d.claims) ? d.claims : null
  } catch {
    return null
  }
}
/** 本仓库全部 PR（含已关闭、已合并）的编号、标题、分支：查交叉评审是不是实现分支自己做的 */
async function allPulls() {
  const list = await ghAll('/pulls?state=all&per_page=100', 5000, { strict: true })
  return list.map((p) => ({ number: p?.number, title: p?.title, headRef: p?.head?.ref }))
}

async function policy() {
  const ev = readJson(opt('--event') ?? process.env.GITHUB_EVENT_PATH, null)
  const evPr = ev?.pull_request
  if (!evPr) throw new CliError('事件里没有 pull_request')
  // 事件里的说明、标签可能是旧的（重跑旧运行时）：一律以 PR 现在的状态为准，提交对不上就等下一次检查
  const pr = (await gh('GET', `/pulls/${evPr.number}`)).data ?? {}
  const body = pr.body ?? ''
  const headRef = String(pr.head?.ref ?? '')
  const headSha = String(pr.head?.sha ?? '')
  const labels = (pr.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name))
  const marker = parsePrMarker(body)
  const looksPipeline = Boolean(marker) || body.includes('agents-pr')
  // 3.16 领取即授权：没有 agents-pr 字样的 PR 全部走这一条（换分支名换不来更松的规则），按 eng-claims 的领取记录放行
  const looksAuto = !looksPipeline
  if (process.env.AGENTS_STOP === '1' && (looksPipeline || isPipelineBranch(headRef))) {
    policyReport(['多模型流水线已急停（AGENTS_STOP=1）：流水线的 PR 先不合并'])
    return { pipeline: true, problems: ['stopped'] }
  }
  // PR 的提交由 workflow 的上一步 fetch 进来，只当数据读；本工作区检出的是基线（main）
  if (headSha !== evPr.head?.sha || !/^[0-9a-f]{40}$/.test(headSha) || !hasCommit(headSha)) {
    const p = ['PR 有新提交，或没取到 PR 的提交：等下一次检查']
    policyReport(p)
    return { pipeline: looksPipeline, problems: p }
  }
  // H1（FIX-ENG-19）：按真实合并树判路径，拒绝多 merge-base（交叉合并）与合并冲突
  const mergeDiff = resolvePrMergeDiff({ cwd: ROOT, baseRef: 'HEAD', headRef: headSha })
  if (!mergeDiff.ok) {
    policyReport(mergeDiff.problems)
    return { pipeline: looksPipeline, problems: mergeDiff.problems }
  }
  const files = mergeDiff.files
  const mergedTree = mergeDiff.mergedTree
  const locks = lockState('HEAD')
  const r = roster()
  // 从基线 HEAD 读取任务台账与权威阻塞分类，供 M2 与分片销项权限核验（绝不采信 PR 合并树里的分类篡改）
  let stateTasks = null
  let stateBlockers = null
  try {
    const rawState = gitRaw(['show', 'HEAD:.eng/state.json'])
    const parsedState = JSON.parse(rawState)
    if (parsedState && typeof parsedState.tasks === 'object' && parsedState.tasks !== null) stateTasks = parsedState.tasks
    if (parsedState && typeof parsedState.blockers === 'object' && parsedState.blockers !== null && !Array.isArray(parsedState.blockers)) {
      stateBlockers = parsedState.blockers
    }
  } catch {}
  // 3.18：本 PR 里 task add 登记的新任务也算（仍要本分支在 eng-claims 上领取），登记和实现可以同一个 PR，不必等所有者
  try {
    const merged = JSON.parse(gitRaw(['show', `${mergedTree}:.eng/state.json`]))
    stateTasks = effectiveStateTasks(stateTasks, merged?.tasks)
  } catch {}
  // ENG-22：分片台账（.eng/inbox/*.json）严格校验（只允许新增合法 JSON）；新登记的任务也合入 stateTasks 供 3.16/3.18 核验
  const inboxCheck = hardenedInboxPolicyCheck({
    files,
    readMergedFile: (p) => {
      try {
        return gitRaw(['show', `${mergedTree}:${p}`])
      } catch {
        return null
      }
    },
    baseTasks: stateTasks,
    baseBlockers: stateBlockers,
  })
  if (Object.keys(inboxCheck.addedTasks).length > 0) {
    stateTasks = effectiveStateTasks(stateTasks, inboxCheck.addedTasks)
  }
  // 所有 PR 都查大小写冲突（所有者的 macOS 不区分大小写）与分片台账格式
  const problems = [...pathProblems({ files, basePaths: treePaths('HEAD') }), ...inboxCheck.problems]
  if (looksAuto) {
    const sameRepo = typeof pr.head?.repo?.full_name === 'string' && pr.head.repo.full_name === pr.base?.repo?.full_name
    // 3.17：owners 与 labelers 贴的 agents:manual 都算数（会话可以自己贴）
    const owners = manualLabelers(r)
    const author = pr.user?.login
    const title = String(pr.title ?? '')
    const permCache = new Map()
    const manualBy = await freshLabelActorOf(pr.number, 'agents:manual', labels, headRef, headSha)
    // 3.19：对本仓库有写权限的账号贴的也算（成员各自的云端会话、连接器工位都能自己贴），不必逐个登记 labelers
    if (typeof manualBy === 'string' && !owners.includes(manualBy) && WRITE_PERMISSIONS.includes(await permissionOf(manualBy, permCache))) owners.push(manualBy)
    // 读不到一律按 null：不放行
    const permission = typeof author === 'string' ? await permissionOf(author, permCache) : null
    const claimGetter = createPolicyClaimGetter({
      restGet: async (endpoint) => (await gh('GET', endpoint)).data,
      gitFallback: (endpoint, ctx) => readGitClaimLeaseFromGit(endpoint, { cwd: ROOT, refByCommit: ctx?.refByCommit }),
      onError: ({ endpoint, stage, error }) => {
        log(`Git-v2 读取异常（${stage} ${clean(endpoint, 120)}）：${clean(error?.message ?? String(error), 200)}`)
      },
    })
    const titleIds = titleTaskIds(title)
    const uiOnlyPr = isUiOnlyPrChange({ files, taskIds: titleIds })
    const claimPolicy = await readGitClaimPolicyWithXr(titleIds, headRef, claimGetter, Date.now(), {
      allowExpiredSameBranch: true,
      allowUnclaimedNonXr: uiOnlyPr,
    })
    const claims = claimPolicy.mode === 'legacy' ? await remoteClaims() : claimPolicy.claims
    problems.push(...claimPolicy.problems)
    const pulls = titleIds.some((id) => id.startsWith('XR-')) ? await allPulls() : []
    problems.push(
      ...hardenedClaimedPrProblems({
        headRef,
        title,
        prNumber: pr.number,
        author,
        sameRepo,
        permission,
        files,
        lockedPaths: locks.lockedPaths,
        lockManifests: locks.manifests,
        claims,
        pulls,
        stateTasks,
        manualBy,
        owners,
      }),
    )
    // 3.17：标签放行也不能改锁定的测试与已有的锁定清单
    const manualAuthorized = typeof manualBy === 'string' && owners.includes(manualBy)
    problems.push(...reconcilePolicyProblems({ files, manualAuthorized }))
    if (manualAuthorized) {
      // Owner exception for PR 2101: exact pinned content only (approved-lock-replacements.mjs)
      const lockFiles = filesStillLocked({
        files,
        prNumber: pr.number,
        sameRepo,
        blobAt: (side, p) => {
          try {
            return gitRaw(['rev-parse', '--verify', '--quiet', `${side === 'base' ? 'HEAD' : mergedTree}:${p}`]).trim()
          } catch {
            return null
          }
        },
      })
      problems.push(...lockedChangeProblems({ files: lockFiles, lockedPaths: locks.lockedPaths, lockManifests: locks.manifests }))
    }
    // ENG-25 档位 A 硬门禁：从基线 HEAD 读取作战令（不采信 PR 分支改动），在 P0 白名单清零前硬拦截 agy1 / swarm 的 P2/P3 PR（纯 UI PR 豁免）
    let directive = null
    try {
      const parsedDirective = JSON.parse(gitRaw(['show', `HEAD:${DIRECTIVE_REL_PATH}`]))
      if (
        parsedDirective &&
        typeof parsedDirective === 'object' &&
        !Array.isArray(parsedDirective) &&
        typeof parsedDirective.version === 'string' &&
        parsedDirective.version.trim() &&
        parsedDirective.roles &&
        typeof parsedDirective.roles === 'object' &&
        !Array.isArray(parsedDirective.roles)
      ) {
        directive = parsedDirective
      }
    } catch {}
    problems.push(
      ...evaluatePolicyPriorityGate({
        directive,
        headRef,
        taskIds: titleIds,
        stateTasks,
        manualBy,
        owners,
        files,
      }),
    )
    policyReport(
      problems,
      [],
      '领取即授权的 PR（3.16，FIX-ENG-19 加固版）：标题里的任务由本分支在 eng-claims 上领取；策略检查与 CI 通过后由开 PR 的会话自己合并。没有任务编号、改了受保护路径或包管理器配置的 PR，由会话自己在当前 head 上贴 agents:manual（3.17）；锁定的测试与锁定清单贴了也不放行。',
    )
    return { pipeline: false, auto: true, problems: [...new Set(problems)] }
  }
  const diff = gitRaw(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '-U0', 'HEAD', mergedTree])
  const issue = marker ? await getIssue(marker.issue) : null
  problems.push(...reconcilePolicyProblems({ files, manualAuthorized: false }))
  problems.push(...policyProblems({ pr: { body, headRef }, issue, files, lockedPaths: locks.lockedPaths }))
  let human = []
  if (marker) {
    const config = loadConfig(ROOT)
    const ready = readyTasks(config)
    const wanted = wantedFromReady({ ready, history: loadHistory(ready.map((t) => t.id)), config, roster: r })
    const laneActor = issue ? await laneActorOf(issue.number, marker.worker) : null
    problems.push(...trustProblems({ marker, issue, roster: r, wanted, laneActor, botLogin: BOT_LOGIN }))
    const found = changeFindings({ role: marker.role, task: marker.task, files, diff, lockedPaths: locks.lockedPaths, lockManifests: locks.manifests })
    problems.push(...found.reject)
    human = found.human
  }
  policyReport(problems, human)
  return { pipeline: true, problems: [...new Set(problems)], human }
}

// ---------------------------------------------------------------- writeback
// 已写回的 PR 编号：GitHub 的 concurrency 只留一个排队的运行，排队中的会被取消，所以每次都扫最近合并的 PR 补齐
const WRITEBACK_FILE = path.join(ROOT, '.eng', 'github-writeback.json')

/** 最近合并、带标记、还没写回的流水线 PR（按合并时间） */
async function pendingPrs(done) {
  const seen = new Set(done.prs ?? [])
  const recent = await ghAll('/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100', 100)
  return recent
    .filter((p) => p.merged_at && !seen.has(p.number) && parsePrMarker(p.body ?? ''))
    .sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at) || a.number - b.number)
}
async function pending() {
  const todo = await pendingPrs(readJson(WRITEBACK_FILE, { prs: [] }))
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `todo=${todo.length}\n`)
  summary(`### 待写回\n\n${todo.map((p) => `#${p.number}`).join('、') || '没有'}`)
  return { todo: todo.map((p) => p.number) }
}

async function writeback() {
  const done = readJson(WRITEBACK_FILE, { prs: [], failed: {} })
  const todo = await pendingPrs(done)
  const results = []
  let failures = 0
  for (const pr of todo) {
    // verify 作业检出之后才合并的 PR：它的代码没被这次验收跑过，留给它自己触发的那一次（不记进已写回）
    const sha = String(pr.merge_commit_sha ?? '')
    if (!/^[0-9a-f]{40}$/.test(sha) || spawnSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: ROOT }).status !== 0) {
      results.push({ pr: pr.number, deferred: true })
      summary(`### 写回 PR #${pr.number}\n\n合并提交不在这次验收的提交里，留给下一次写回`)
      continue
    }
    try {
      results.push({ pr: pr.number, ...(await writebackOne(pr)) })
    } catch (e) {
      failures++
      done.failed = { ...(done.failed ?? {}), [pr.number]: String(e?.message ?? e).slice(0, 500) }
      results.push({ pr: pr.number, error: e?.message ?? String(e) })
      log(`::error::写回 PR #${pr.number} 失败：${String(e?.message ?? e).replace(/[\r\n]/g, ' ')}`)
    }
    done.prs = [...(done.prs ?? []), pr.number].slice(-5000)
    fs.writeFileSync(WRITEBACK_FILE, `${JSON.stringify(done, null, 2)}\n`)
  }
  await registerReviews(true)
  engMust('github', ['render'], '渲染状态视图')
  if (failures) process.exitCode = 1
  return results
}

/** 评审闸门要知道被评任务是谁实现的：历史里没记时，按 XR 任务标题里的“实现 <家族>”补上 */
function reviewHistory(marker) {
  const hist = loadHistory()
  if (marker?.role !== 'review') return hist
  const orig = reviewedTaskOf(marker.task)
  if (hist[orig]?.implementer) return hist
  const xr = eng('github', ['task', 'show', marker.task])
  const impl = xr.ok ? implementerOfReview(xr.data?.task) : null
  // 不知道是谁实现的，就没法确认“评审不是同一家族”：不写回，要人看
  if (!impl) throw new CliError(`不知道 ${orig} 是哪个家族实现的，无法确认交叉评审不是同一家族`)
  return { ...hist, [orig]: { ...(hist[orig] ?? {}), implementer: impl } }
}

async function writebackOne(pr) {
  const marker = parsePrMarker(pr.body ?? '')
  // 先确认这个 PR 合并前过了策略检查、合并后说明没被改过（规格 3.12）
  const headSha = String(pr.head?.sha ?? '')
  const gate = writebackGate({
    pr: { number: pr.number, baseRef: pr.base?.ref ?? '', headRef: pr.head?.ref ?? '', headSha, mergedAt: pr.merged_at },
    marker,
    issue: marker ? await getIssue(marker.issue) : null,
    policyRuns: /^[0-9a-f]{40}$/.test(headSha) ? await policyRunsOf(headSha, pr.number) : [],
    lastEditedAt: await lastEditedAt(pr.number),
    history: reviewHistory(marker),
  })
  if (gate.length) throw new CliError(`没过写回闸门，不写回，需人工看：${gate.map((g) => clean(g, 200)).join('；')}`)
  const t = eng('github', ['task', 'show', marker.task])
  if (!t.ok) throw new CliError(`eng 里没有任务 ${marker.task}`)
  const mergedSha = pr.merge_commit_sha
  let review = null
  if (marker.role === 'review') {
    const file = `docs/engineering/reviews/${reviewedTaskOf(marker.task)}-cross-review.md`
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'eng', 'collab.mjs'), 'verify-review', file, '--json'], { cwd: ROOT, encoding: 'utf8' })
    try {
      const j = JSON.parse((r.stdout ?? '').trim())
      review = j?.data ?? j
    } catch {
      review = { ok: false, problems: [`verify-review 输出读不出来：${(r.stderr ?? '').slice(-300)}`] }
    }
  }
  const steps = writebackSteps({ marker, task: t.data?.task, history: loadHistory([marker.task])[marker.task], mergedSha, review })
  const agentId = `${marker.worker}.${marker.family}`
  let evidence = null
  for (const s of steps) {
    if (s.kind === 'error') throw new CliError(s.message)
    if (s.kind === 'eng')
      engMust(
        agentId,
        s.args.map((a) => (a === '$EVIDENCE' ? evidence : a)),
        `eng ${s.args.slice(0, 3).join(' ')} `,
      )
    else if (s.kind === 'history') patchHistory(s.task, s.patch)
    else if (s.kind === 'checkpoint') engMust('github', ['checkpoint', 'save', '--note', s.note], '保存检查点')
    else if (s.kind === 'test-run') {
      // 在 Actions 里，pnpm accept 已在另一台机器（verify 作业）上跑过；这里不装依赖、不跑业务代码，证据是对那次结果的核对
      const command = s.command === 'pnpm accept' && process.env.AGENTS_VERIFY_RESULT ? ATTEST_COMMAND : s.command
      const r = eng(agentId, ['test', 'run', '--task', s.task, '--suite', s.suite, '--timeout', '3600', '--', 'sh', '-c', command], { untrusted: true })
      const run = r.data?.run
      if (run?.result !== 'pass') {
        eng(agentId, ['task', 'release', s.task, '--agent', agentId, '--to', 'ready', '--reason', `合并后门禁没过（${run?.id ?? '没有记录'}），需人工看`])
        throw new CliError(`合并后 ${s.suite} 没过：${run?.id ?? r.error}`)
      }
      evidence = run.id
    }
  }
  summary(`### 写回 PR #${pr.number}\n\n${marker.task}（${marker.role}，${agentId}）已写回 .eng${evidence ? `，门禁记录 ${evidence}` : ''}`)
  return { task: marker.task, role: marker.role, evidence }
}

// ---------------------------------------------------------------- attest（verify 作业的结果）
const ATTEST_COMMAND = 'node tools/eng/github/cli.mjs attest'
function attest() {
  const result = process.env.AGENTS_VERIFY_RESULT ?? ''
  const sha = process.env.AGENTS_VERIFY_SHA ?? ''
  const url = process.env.AGENTS_VERIFY_URL ?? ''
  const head = gitRaw(['rev-parse', 'HEAD']).trim()
  const ok = result === 'success' && /^[0-9a-f]{40}$/.test(sha) && sha === head
  process.stdout.write(
    `pnpm accept 在另一台机器上跑（GitHub Actions 运行 ${clean(url, 200)} 的 verify 作业），提交 ${clean(sha, 60)}，结果 ${clean(result, 30) || '没有'}；` +
      `本机提交 ${head}。${ok ? '核对通过。' : '核对不通过：结果不是 success，或提交对不上。'}\n`,
  )
  if (!ok) process.exitCode = 1
  return { result, sha, head, ok }
}

// ---------------------------------------------------------------- publish（Action 工位的结果 → PR，不跑模型）
// 在一台新机器上、从基线提交的全新检出里执行：模型改过的文件树只当数据拷进来，这里不执行仓库里的任何脚本。
// 关掉 LFS 过滤器（runner 的系统配置里有），拷进来的 .gitattributes 也就叫不起任何外部程序
const NO_FILTERS = ['-c', 'filter.lfs.process=', '-c', 'filter.lfs.clean=cat', '-c', 'filter.lfs.smudge=cat', '-c', 'filter.lfs.required=false']
const git = (args) => gitRaw([...NO_FILTERS, ...args]).trim()
const ROLE_ZH = { test: '验收测试', review: '交叉评审', implement: '实现' }
const SCAN_MAX = 2 * 1024 * 1024

/** 改动的文本文件里有没有像密钥的串（safety.mjs 的 redact 能遮住东西就算有）；只返回路径，不回显内容 */
function secretHits(files, note) {
  const hits = []
  for (const f of files) {
    if (f.status === 'removed') continue
    const r = spawnSync('git', ['cat-file', 'blob', `:${f.path}`], { cwd: ROOT, maxBuffer: SCAN_MAX + 1024 })
    if (r.status !== 0 || !r.stdout || r.stdout.length > SCAN_MAX || r.stdout.includes(0)) continue
    const text = r.stdout.toString('utf8')
    if (redact(text) !== text) hits.push(f.path)
  }
  if (note && redact(note) !== note) hits.push('（模型的说明）')
  return hits
}

async function refuse(number, worker, problems) {
  await gh('POST', `/issues/${number}/comments`, { body: `${worker} 的结果没通过预检，没有开 PR：\n\n${codeBlock(problems)}` })
  throw new CliError(`预检没过：${problems.map((p) => clean(p, 200)).join('；')}`)
}

async function publish() {
  const number = Number(opt('--issue'))
  const worker = opt('--worker')
  const base = opt('--base')
  if (!Number.isInteger(number) || number <= 0 || !worker || !/^[0-9a-f]{40}$/.test(base ?? ''))
    throw new CliError('用法：publish --issue N --worker W --base <提交>')
  const issue = toIssue((await gh('GET', `/issues/${number}`)).data)
  const m = parseIssueMarker(issue.body)
  if (!m) throw new CliError(`Issue #${number} 没有合法的 agents-task 标记`)
  git(['add', '-A', '--', '.'])
  const files = parseRawDiff(gitRaw([...NO_FILTERS, 'diff', '--cached', '--raw', '-z', '-M', base]))
  if (!files) throw new CliError('读不出改动列表')
  const diff = gitRaw([...NO_FILTERS, 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '-U0', base])
  const rawNote = String(fs.existsSync(opt('--summary-file') ?? '') ? fs.readFileSync(opt('--summary-file'), 'utf8') : '')
  const branch = `agent/${m.family}/${m.task}-${number}-${process.env.GITHUB_RUN_ID ?? Date.now()}`
  const marker = formatPrMarker({ task: m.task, role: m.role, family: m.family, tier: m.tier, worker, issue: number })
  // 锁定清单与锁定测试只认基线提交（工作区已被模型的文件覆盖）
  const locks = lockState(base)
  const found = changeFindings({ role: m.role, task: m.task, files, diff, lockedPaths: locks.lockedPaths, lockManifests: locks.manifests })
  const problems = [
    ...pathProblems({ files, basePaths: treePaths(base) }),
    ...policyProblems({ pr: { body: marker, headRef: branch }, issue, files, lockedPaths: locks.lockedPaths }),
    ...found.reject,
  ]
  const hits = secretHits(files, rawNote)
  if (hits.length) problems.push(...hits.map((p) => `像密钥的内容：${p}`))
  if (problems.length) return refuse(number, worker, [...new Set(problems)])
  const note = scrubModelText(rawNote, { max: 4000 }).replaceAll('<!--', '‹!--').replaceAll('```', "'''")
  const body = [
    marker,
    '',
    `Refs #${number}`,
    '',
    `由 Action 工位 ${worker}（${m.family}:${m.tier}）完成 ${m.task} 的${ROLE_ZH[m.role]}。`,
    ...(found.human.length ? ['', '下面这些改动要所有者（CODEOWNERS）批准才能合并：', '', codeBlock(found.human)] : []),
    '',
    '以下是模型自己的说明，未经核实：',
    '',
    '```text',
    note || '（没有说明）',
    '```',
  ].join('\n')
  git([
    '-c',
    `user.name=agents-${worker}`,
    '-c',
    'user.email=agents@users.noreply.github.com',
    'commit',
    '--quiet',
    '--no-verify',
    '-m',
    `${m.task}：${worker} 的结果（Issue #${number}）`,
  ])
  git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`])
  const pr = (await gh('POST', '/pulls', { title: `[${m.task}] ${ROLE_ZH[m.role]}（${worker}）`, head: branch, base: 'main', body })).data
  summary(`### 开 PR\n\n#${pr.number}（${branch}）`)
  return { pr: pr.number, branch, files: files.length }
}

async function registerReviews(apply = flag('--apply')) {
  const list = eng('github', ['task', 'list'])
  if (!list.ok) throw new CliError(`读任务列表失败：${list.error}`)
  const tasks = list.data?.tasks ?? []
  const pending = pendingReviews({ tasks, history: loadHistory() })
  if (!apply) return pending
  const byId = new Map(tasks.map((t) => [t.id, t]))
  for (const p of pending) {
    const h = loadHistory()[p.task] ?? {}
    if (!p.existing) {
      const task = byId.get(p.task)
      const reviewers = ['codex', 'gemini', 'claude'].filter((f) => f !== p.implementer)
      engMust(
        'github',
        [
          'task',
          'add',
          '--id',
          p.xr,
          '--kind',
          'review',
          '--priority',
          task?.priority ?? 'P1',
          '--deps',
          p.task,
          '--title',
          `交叉评审 ${p.task}（实现 ${p.implementer ?? '未知'} → 评审须为 ${reviewers.join(' 或 ')}）：${String(task?.title ?? '').slice(0, 60)}`,
          '--accept',
          `按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/${p.task}-cross-review.md，覆盖 J2-04 六维；collab.mjs verify-review 通过；高、中级发现重开 ${p.task}`,
        ],
        `登记 ${p.xr}`,
      )
    }
    patchHistory(p.task, { xr: p.xr, xrFor: h.mergedSha })
  }
  return pending
}

// ---------------------------------------------------------------- work-prompt（Action 工位）
async function workPrompt() {
  const number = Number(opt('--issue'))
  const worker = opt('--worker')
  if (!Number.isInteger(number) || number <= 0 || !worker) throw new CliError('用法：work-prompt --issue N --worker W')
  const issue = toIssue((await gh('GET', `/issues/${number}`)).data)
  const m = parseIssueMarker(issue.body)
  const w = (roster().workers ?? []).find((x) => x.name === worker)
  if (!m) throw new CliError(`Issue #${number} 没有合法的 agents-task 标记`)
  if (issue.state !== 'open' || !issue.labels.includes(`lane:${worker}`)) throw new CliError(`Issue #${number} 不是开着的或没有分派给 ${worker}`)
  if (w?.kind !== 'action' || !Array.isArray(w.families) || !w.families.includes(m.family))
    throw new CliError(`工位 ${worker} 不在名单里、不是 Action 工位，或不做 ${m.family}`)
  const t = eng('github', ['task', 'show', m.task])
  if (!t.ok) throw new CliError(`eng 里没有任务 ${m.task}`)
  const task = t.data.task
  const lockedTests = lockManifests(m.role === 'review' ? reviewedTaskOf(m.task) : m.task).flatMap((n) =>
    (readJson(path.join(LOCKS_DIR, n), { files: [] }).files ?? []).map((f) => f.path),
  )
  const prompt = buildTaskPrompt({
    task,
    role: m.role,
    worktree: ROOT,
    lockedTests,
    family: m.family,
    implementer: m.role === 'review' ? (loadHistory()[reviewedTaskOf(m.task)]?.implementer ?? null) : null,
  })
  const out = {
    ...m,
    worker,
    issue: number,
    branch: `agent/${m.family}/${m.task}-${number}`,
    prompt: `${prompt}\n\n## 在 GitHub Actions 里运行时\n- 可以在本地提交，但不要推送、不要开 PR；推分支、开 PR、写 .eng 由后面不跑模型的步骤做。\n- 不要改 .eng/（写测试时新增 .eng/test-locks/ 下的锁定清单除外）、.github/、CLAUDE.md、AGENTS.md 与锁定的测试。`,
  }
  return out
}

// ---------------------------------------------------------------- inbox-rollup & automerge（ENG-22）

async function inboxRollup() {
  const res = hardenedApplyInboxRollup({
    root: ROOT,
    runEng: (actor, args) => eng(actor, args, { untrusted: true }),
  })
  const recRes = applyReconcileManifests({ root: ROOT })
  const lines = [
    '### 分片台账归并（.eng/inbox/）',
    '',
    `已处理：${res.processed.length ? res.processed.join('、') : '无'}`,
    `已隔离：${res.rejected.length ? res.rejected.map((r) => `${r.file}（${clean(r.reason, 120)}）`).join('；') : '无'}`,
  ]
  if (recRes.processed.length > 0) {
    lines.push(`已执行总控核销清单：${recRes.processed.join('、')}（核销任务 ${recRes.reconciledTasksCount} 项，audit 异常=${recRes.auditProblemsAfter}）`)
  }
  summary(lines.join('\n'))
  return { ...res, reconciled: recRes.processed, reconciledTasksCount: recRes.reconciledTasksCount }
}

async function rawCheckRunsForCommit(sha, filter = 'all', cache) {
  const key = `${sha}:${filter}`
  if (cache?.has(key)) return cache.get(key)
  const runs = []
  let next = `/commits/${sha}/check-runs?filter=${encodeURIComponent(filter)}&per_page=100`
  for (let page = 0; next && page < 10; page++) {
    const r = await gh('GET', next)
    runs.push(...(r.data?.check_runs ?? []))
    next = r.next
  }
  cache?.set(key, runs)
  return runs
}

async function authenticRunsForSpec(rawRuns, prNumber, spec, suitesCache, { matchAnyJobName = false } = {}) {
  const matching = matchAnyJobName ? rawRuns.filter((c) => Boolean(c)) : rawRuns.filter((c) => c?.name === spec.name)
  if (matching.length === 0) return []
  const out = []
  for (const c of matching) {
    const suite = c.check_suite?.id
    if (!Number.isInteger(suite)) continue
    if (!suitesCache.has(suite)) {
      suitesCache.set(suite, (await gh('GET', `/actions/runs?check_suite_id=${suite}&per_page=5`)).data?.workflow_runs ?? [])
    }
    const wf = suitesCache.get(suite)
    if (!wf.some((w) => isAuthenticWorkflowRun({ run: w, expectedPath: spec.path, expectedEvent: spec.event, prNumber, baseRef: 'main' }))) {
      continue
    }
    out.push({
      name: c.name,
      headSha: c.head_sha,
      status: c.status,
      conclusion: c.conclusion,
      startedAt: c.started_at,
      completedAt: c.completed_at,
    })
  }
  return out
}

const isHealFailureStatus = (c, headSha) =>
  c?.head_sha === headSha && c?.status === 'completed' && (c?.conclusion === 'failure' || c?.conclusion === 'timed_out')

function readWorkflowRunContext() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? ''
  const ev = process.env.GITHUB_EVENT_PATH ? readJson(process.env.GITHUB_EVENT_PATH, null) : null
  const isWorkflowRun = eventName ? eventName === 'workflow_run' : Boolean(ev?.workflow_run)
  return { isWorkflowRun, ev }
}

async function resolveScopedPullItems({ isWorkflowRun, ev, listFilter, maxCount }) {
  if (isWorkflowRun) {
    const scopedNumbers = extractWorkflowRunPrNumbers(ev, 'main')
    if (scopedNumbers.length > 0) {
      return scopedNumbers.map((number) => ({ number }))
    }
    const headBranch = ev?.workflow_run?.head_branch
    if (typeof headBranch === 'string' && headBranch && headBranch !== 'main' && REPO.includes('/')) {
      const owner = REPO.split('/')[0]
      const list = await ghAll(`/pulls?state=open&base=main&head=${encodeURIComponent(`${owner}:${headBranch}`)}&per_page=20`, 20)
      return list.filter(listFilter).slice(0, maxCount)
    }
  }
  const pulls = await ghAll('/pulls?state=open&base=main&sort=updated&direction=asc&per_page=100', 100)
  return pulls.filter(listFilter).slice(0, maxCount)
}

async function openStopIssuesCount() {
  const list = await ghAll('/issues?state=open&labels=agents%3Astop&per_page=100', 100)
  return list.filter((i) => !i.pull_request).length
}

function appendAutomergeHandoff(filePath, records) {
  if (!filePath || !Array.isArray(records) || records.length === 0) return
  const existing = readJson(filePath, null)
  const mergedPrs = Array.isArray(existing?.mergedPrs) ? [...existing.mergedPrs] : []
  const seen = new Set(mergedPrs.map((m) => `${m?.number}:${m?.headSha}`))
  for (const r of records) {
    const key = `${r.number}:${r.headSha}`
    if (!seen.has(key)) {
      mergedPrs.push(r)
      seen.add(key)
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify({ schema: 1, mergedPrs }, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, filePath)
}

async function tryAutomergeCandidates(candidates, { stopVar, stopIssuesCount }) {
  const merged = []
  const handoffProofs = []
  const skipped = []
  const permCache = new Map()
  const suitesCache = new Map()
  const checkRunsCache = new Map()
  for (const item of candidates) {
    const pr = (await gh('GET', `/pulls/${item.number}`)).data
    const headSha = String(pr?.head?.sha ?? '')
    const cheapBlock = !isListCandidateForAutomerge(pr, 'main') || pr?.mergeable === false || pr?.mergeable_state === 'dirty' || !/^[0-9a-f]{40}$/.test(headSha)
    const authorPermission = !cheapBlock && typeof pr?.user?.login === 'string' ? await permissionOf(pr.user.login, permCache) : null
    if (isQuickBlockedForAutomerge(pr, authorPermission, 'main')) {
      const quickVerdict = evaluateAutomerge({ pr, authorPermission, policyRuns: [], ciRuns: [], stopVar, stopIssuesCount })
      skipped.push({ number: pr.number, problems: quickVerdict.problems })
      continue
    }
    const rawRuns = await rawCheckRunsForCommit(headSha, 'all', checkRunsCache)
    const policyRuns = await authenticRunsForSpec(rawRuns, pr.number, REQUIRED_CHECK_WORKFLOWS.policy, suitesCache)
    const ciRuns = await authenticRunsForSpec(rawRuns, pr.number, REQUIRED_CHECK_WORKFLOWS.ci, suitesCache)
    const verdict = evaluateAutomerge({ pr, authorPermission, policyRuns, ciRuns, stopVar, stopIssuesCount })
    if (!verdict.eligible) {
      skipped.push({ number: pr.number, problems: verdict.problems })
      continue
    }
    try {
      const m = await gh('PUT', `/pulls/${pr.number}/merge`, { sha: verdict.sha, merge_method: 'merge' })
      const mergeSha = m.data?.sha ?? null
      merged.push({ number: pr.number, sha: verdict.sha, mergeSha })
      handoffProofs.push({
        number: pr.number,
        baseRef: 'main',
        headSha: verdict.sha,
        mergeSha,
        policy: { headSha: verdict.sha, status: 'completed', conclusion: 'success' },
        ci: { headSha: verdict.sha, status: 'completed', conclusion: 'success' },
      })
    } catch (e) {
      const msg = clean(e?.message ?? String(e), 200)
      skipped.push({ number: pr.number, problems: [`合并请求未完成：${msg}`] })
      log(`自动合并 PR #${pr.number} 跳过：${msg}`)
    }
  }
  appendAutomergeHandoff(process.env.AUTOMERGE_HANDOFF_FILE || '', handoffProofs)
  return { merged, skipped }
}

async function automerge() {
  const stopVar = process.env.AGENTS_STOP ?? ''
  const stopIssuesCount = await openStopIssuesCount()
  if (stopVar === '1' || stopIssuesCount !== 0) {
    summary(`### 自动合并\n\n已停止：AGENTS_STOP=${stopVar || '0'}，开放急停 Issue 数=${String(stopIssuesCount)}`)
    return { merged: [], skipped: [], stopped: true }
  }
  const { isWorkflowRun, ev } = readWorkflowRunContext()
  if (isWorkflowRun && ev?.workflow_run?.conclusion && ev.workflow_run.conclusion !== 'success') {
    summary(`### 自动合并\n\n已跳过：workflow_run 结论为 ${clean(ev.workflow_run.conclusion, 40)}`)
    return { merged: [], skipped: [], stopped: false }
  }
  const candidates = await resolveScopedPullItems({
    isWorkflowRun,
    ev,
    listFilter: (p) => isListCandidateForAutomerge(p, 'main'),
    maxCount: 20,
  })
  const { merged, skipped } = await tryAutomergeCandidates(candidates, { stopVar, stopIssuesCount })
  const lines = [
    '### 事件驱动自动合并（ENG-22）',
    '',
    `本次合并：${merged.length ? merged.map((m) => `#${m.number}`).join('、') : '无'}`,
    `本次跳过：${skipped.length}`,
  ]
  summary(lines.join('\n'))
  return { merged, skipped, stopped: false }
}

const CATCHUP_GRAPHQL_QUERY = `
query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,baseRefName:"main",first:100,orderBy:{field:UPDATED_AT,direction:DESC}){
      nodes{
        number
        isDraft
        mergeable
        baseRefName
        headRefOid
        updatedAt
        baseRepository{nameWithOwner}
        headRepository{nameWithOwner}
        labels(first:15){nodes{name}}
        commits(last:1){
          nodes{
            commit{
              oid
              statusCheckRollup{
                contexts(last:50){
                  nodes{
                    __typename
                    ... on CheckRun { name status conclusion startedAt completedAt }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`

async function automergeCatchup() {
  const stopVar = process.env.AGENTS_STOP ?? ''
  const stopIssuesCount = await openStopIssuesCount()
  if (stopVar === '1' || stopIssuesCount !== 0) {
    summary(`### 自动合并补合\n\n已停止：AGENTS_STOP=${stopVar || '0'}，开放急停 Issue 数=${String(stopIssuesCount)}`)
    return { merged: [], skipped: [], stopped: true }
  }
  if (!REPO.includes('/')) throw new CliError('GITHUB_REPOSITORY 不对')
  const [owner, name] = REPO.split('/')
  const gql = await gh('POST', process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`, {
    query: CATCHUP_GRAPHQL_QUERY,
    variables: { owner, name },
  })
  if (gql.data?.errors?.length) {
    throw new CliError(`GraphQL 扫描滞留 PR 失败：${clean(gql.data.errors[0]?.message)}`)
  }
  const prNumbers = selectCatchupPrNumbersFromGraphql(gql.data, { baseRef: 'main', maxCount: 8 })
  if (prNumbers.length === 0) {
    summary('### 自动合并补合\n\n无滞留双绿 PR。')
    return { merged: [], skipped: [], stopped: false }
  }
  const { merged, skipped } = await tryAutomergeCandidates(
    prNumbers.map((number) => ({ number })),
    { stopVar, stopIssuesCount },
  )
  const lines = [
    '### 自动合并补合（并发取消/重跑兜底）',
    '',
    `本次补合：${merged.length ? merged.map((m) => `#${m.number}`).join('、') : '无'}`,
    `本次跳过：${skipped.length}`,
  ]
  summary(lines.join('\n'))
  return { merged, skipped, stopped: false }
}

async function healHeadCommitDate(headSha, cache) {
  if (!/^[0-9a-f]{40}$/.test(headSha)) return null
  if (cache?.has(headSha)) return cache.get(headSha)
  try {
    const data = (await gh('GET', `/commits/${headSha}`)).data
    const c1 = data?.commit?.committer?.date
    const c2 = data?.commit?.author?.date
    const t1 = typeof c1 === 'string' ? Date.parse(c1) : NaN
    const t2 = typeof c2 === 'string' ? Date.parse(c2) : NaN
    const best = Number.isFinite(t1) && (!Number.isFinite(t2) || t1 >= t2) ? c1 : Number.isFinite(t2) ? c2 : null
    cache?.set(headSha, best)
    return best
  } catch {
    return null
  }
}

async function heal() {
  const stopVar = process.env.AGENTS_STOP ?? ''
  const stopIssuesCount = await openStopIssuesCount()
  if (stopVar === '1' || stopIssuesCount !== 0) {
    summary(`### PR 自愈\n\n已停止：AGENTS_STOP=${stopVar || '0'}，开放急停 Issue 数=${String(stopIssuesCount)}`)
    return { executed: [], stopped: true }
  }
  const { isWorkflowRun, ev } = readWorkflowRunContext()
  const pulls = await resolveScopedPullItems({
    isWorkflowRun,
    ev,
    listFilter: (p) => typeof p?.base?.repo?.full_name === 'string' && p.base.repo.full_name === p?.head?.repo?.full_name,
    maxCount: 100,
  })
  const executed = []
  const nowMs = Date.now()
  const suitesCache = new Map()
  const checkRunsCache = new Map()
  const commitsCache = new Map()
  for (const item of pulls) {
    const pr = (await gh('GET', `/pulls/${item.number}`)).data
    if (pr?.state !== 'open' || pr.base?.ref !== 'main') continue
    if (typeof pr.base?.repo?.full_name !== 'string' || pr.base.repo.full_name !== pr.head?.repo?.full_name) continue
    const headSha = String(pr?.head?.sha ?? '')
    let policyRuns = []
    let ciRuns = []
    if (/^[0-9a-f]{40}$/.test(headSha)) {
      const rawRuns = await rawCheckRunsForCommit(headSha, 'latest', checkRunsCache)
      const failedAny = rawRuns.filter((c) => isHealFailureStatus(c, headSha))
      const failedPolicyRaw = failedAny.filter((c) => c?.name === REQUIRED_CHECK_WORKFLOWS.policy.name)
      const failedOtherRaw = failedAny.filter((c) => c?.name !== REQUIRED_CHECK_WORKFLOWS.policy.name)
      if (failedPolicyRaw.length > 0) {
        const policyCandidates = rawRuns.filter((c) => c?.head_sha === headSha && c?.status === 'completed' && c?.name === REQUIRED_CHECK_WORKFLOWS.policy.name)
        policyRuns = await authenticRunsForSpec(policyCandidates, pr.number, REQUIRED_CHECK_WORKFLOWS.policy, suitesCache)
      }
      if (failedOtherRaw.length > 0) {
        const ciNames = new Set([REQUIRED_CHECK_WORKFLOWS.ci.name, ...failedOtherRaw.map((c) => c?.name).filter(Boolean)])
        const ciCandidates = rawRuns.filter(
          (c) => c?.head_sha === headSha && c?.status === 'completed' && (c?.name ? ciNames.has(c.name) : isHealFailureStatus(c, headSha)),
        )
        ciRuns = await authenticRunsForSpec(ciCandidates, pr.number, REQUIRED_CHECK_WORKFLOWS.ci, suitesCache, {
          matchAnyJobName: true,
        })
      }
    }
    let rawComments = null
    if (shouldFetchCommentsForHeal({ pr, policyRuns, ciRuns })) {
      rawComments = await ghAll(`/issues/${pr.number}/comments?per_page=100`, 200)
    }
    const existingComments = Array.isArray(rawComments) ? rawComments.map((c) => ({ author: c?.user?.login ?? null, body: c?.body ?? '' })) : []
    let lastActivityAt = null
    if (shouldInspectDraftActivity({ pr, nowMs })) {
      if (!Array.isArray(rawComments)) {
        try {
          rawComments = await ghAll(`/issues/${pr.number}/comments?per_page=100`, 200)
        } catch {
          rawComments = null
        }
      }
      let draftEvents = null
      try {
        draftEvents = await ghAll(`/issues/${pr.number}/events?per_page=100`, 1000, { strict: true })
      } catch {
        draftEvents = null
      }
      const headCommitDate = await healHeadCommitDate(headSha, commitsCache)
      lastActivityAt = effectiveDraftActivityAt({ pr, headCommitDate, comments: rawComments, events: draftEvents })
    }
    const plan = planPrHeal({ pr, nowMs, policyRuns, ciRuns, existingComments, lastActivityAt })
    for (const act of plan.actions) {
      try {
        if (act.type === 'update_branch') {
          await gh('PUT', `/pulls/${pr.number}/update-branch`, { expected_head_sha: act.sha })
        } else if (act.type === 'diagnose_comment') {
          await gh('POST', `/issues/${pr.number}/comments`, { body: act.body })
        } else if (act.type === 'mark_stale_draft') {
          await ensureLabels([STALE_LABEL])
          await gh('POST', `/issues/${pr.number}/labels`, { labels: [STALE_LABEL] })
          const lastRaw = Array.isArray(rawComments) ? rawComments.at(-1) : null
          const alreadySameTail = (lastRaw?.user?.login ?? null) === BOT_LOGIN && lastRaw?.body === act.body
          if (!alreadySameTail) {
            await gh('POST', `/issues/${pr.number}/comments`, { body: act.body })
          }
        } else if (act.type === 'unmark_stale_draft') {
          await gh('DELETE', `/issues/${pr.number}/labels/${encodeURIComponent(STALE_LABEL)}`).catch(() => {})
        }
        executed.push({ pr: pr.number, type: act.type })
      } catch (e) {
        log(`PR #${pr.number} 自愈动作 ${act.type} 跳过：${clean(e?.message ?? String(e), 200)}`)
      }
    }
  }
  summary(
    `### PR 自愈巡检（ENG-23）\n\n扫描 ${pulls.length} 个 PR，执行 ${executed.length} 个动作：${executed.map((e) => `#${e.pr}:${e.type}`).join('、') || '无'}`,
  )
  return { scanned: pulls.length, executed, stopped: false }
}

async function deployHandoff() {
  const stopVar = process.env.AGENTS_STOP ?? ''
  if (stopVar === '1') {
    summary('### 自动合并后测试服部署移交\n\n已停止：AGENTS_STOP=1，不下发部署触发。')
    return { dispatched: false, stopped: true, reason: 'stopped', problems: ['仓库变量 AGENTS_STOP=1，已急停'], sha: null }
  }
  const stopIssuesCount = await openStopIssuesCount()
  if (stopIssuesCount !== 0) {
    summary(`### 自动合并后测试服部署移交\n\n已停止：开放急停 Issue 数=${String(stopIssuesCount)}，不下发部署触发。`)
    return {
      dispatched: false,
      stopped: true,
      reason: 'stopped',
      problems: [`存在开放的 agents:stop 急停 Issue（count=${String(stopIssuesCount)}）`],
      sha: null,
    }
  }

  const ref = opt('--ref') ?? process.env.GITHUB_REF ?? ''
  const beforeSha = opt('--before-sha') ?? process.env.BEFORE_SHA ?? ''
  const requestedTargetSha = opt('--target-sha') ?? process.env.TARGET_SHA ?? ''
  const handoffFile = opt('--handoff-file') ?? process.env.AUTOMERGE_HANDOFF_FILE ?? ''
  const { isWorkflowRun, ev } = readWorkflowRunContext()
  const eventName = process.env.GITHUB_EVENT_NAME || (isWorkflowRun ? 'workflow_run' : '')
  const workflowRun = ev?.workflow_run ?? null

  const handoffData = handoffFile ? readJson(handoffFile, null) : null
  const mergedPrs = Array.isArray(handoffData?.mergedPrs) ? handoffData.mergedPrs : []
  if (mergedPrs.length === 0) {
    summary('### 自动合并后测试服部署移交\n\n本轮未自动合并新 PR，跳过部署触发。')
    return { dispatched: false, stopped: false, reason: 'no_verified_automerge', problems: ['本轮无自动合并记录'], sha: null }
  }

  const precheck = evaluateDeployHandoff({
    ref,
    targetSha: requestedTargetSha || '0'.repeat(40),
    beforeSha,
    eventName,
    workflowRun,
    mergedPrs,
    existingDeployRuns: [],
    stopVar,
    stopIssuesCount,
  })
  if (!precheck.shouldDispatch) {
    summary(`### 自动合并后测试服部署移交\n\n未下发：${precheck.problems.map((p) => clean(p, 200)).join('；')}`)
    return {
      dispatched: false,
      stopped: false,
      reason: precheck.reason,
      problems: precheck.problems,
      sha: precheck.sha,
    }
  }

  const liveMain = (await gh('GET', '/git/ref/heads/main')).data
  const remoteMainSha = String(liveMain?.object?.sha ?? '')
  if (!/^[0-9a-f]{40}$/.test(remoteMainSha)) {
    throw new CliError('无法获取远端 main 最新提交 SHA')
  }
  if (requestedTargetSha && remoteMainSha !== requestedTargetSha) {
    const msg = `远端 main 已推进至 ${remoteMainSha.slice(0, 8)}，与本轮目标 ${requestedTargetSha.slice(0, 8)} 不一致，放弃下发`
    summary(`### 自动合并后测试服部署移交\n\n未下发：${msg}`)
    return {
      dispatched: false,
      stopped: false,
      reason: 'main_sha_mismatch',
      problems: [msg],
      sha: requestedTargetSha,
    }
  }

  const targetSha = requestedTargetSha || remoteMainSha
  const runsResp = await gh(
    'GET',
    `/actions/workflows/${encodeURIComponent(DEPLOY_WORKFLOW_FILE)}/runs?branch=main&head_sha=${encodeURIComponent(targetSha)}&per_page=10`,
  )
  const existingDeployRuns = Array.isArray(runsResp.data?.workflow_runs) ? runsResp.data.workflow_runs : null
  const verdict = evaluateDeployHandoff({
    ref,
    targetSha,
    beforeSha,
    eventName,
    workflowRun,
    mergedPrs,
    existingDeployRuns,
    stopVar,
    stopIssuesCount,
  })
  if (!verdict.shouldDispatch) {
    summary(`### 自动合并后测试服部署移交\n\n未下发：${verdict.problems.map((p) => clean(p, 200)).join('；')}`)
    return {
      dispatched: false,
      stopped: false,
      reason: verdict.reason,
      problems: verdict.problems,
      sha: verdict.sha,
    }
  }

  await gh('POST', `/actions/workflows/${encodeURIComponent(verdict.workflow)}/dispatches`, { ref: verdict.ref })
  summary(
    `### 自动合并后测试服部署移交\n\n已受控移交 \`${verdict.workflow}\`（\`ref=${verdict.ref}\`，\`sha=${verdict.sha}\`，本轮合入 PR：${mergedPrs.map((m) => `#${m.number}`).join('、')}）。`,
  )
  return {
    dispatched: true,
    stopped: false,
    reason: 'dispatched',
    sha: verdict.sha,
    ref: verdict.ref,
    workflow: verdict.workflow,
    mergedPrs: mergedPrs.map((m) => m.number),
  }
}

// ---------------------------------------------------------------- 入口
const COMMANDS = {
  sync,
  dispatch,
  policy,
  pending,
  writeback,
  reviews: () => registerReviews(),
  'work-prompt': workPrompt,
  publish,
  attest,
  'inbox-rollup': inboxRollup,
  automerge,
  'automerge-catchup': automergeCatchup,
  'deploy-handoff': deployHandoff,
  heal,
}
// 急停时 policy 照样跑（它负责拒绝流水线的 PR），deploy-handoff 自行返回结构化急停结果，attest 一律不通过，其余直接退出
if (process.env.AGENTS_STOP === '1' && cmd !== 'policy' && cmd !== 'deploy-handoff') {
  log('AGENTS_STOP=1：多模型流水线已停，什么都不做')
  if (cmd === 'attest') process.exitCode = 1
} else if (!COMMANDS[cmd]) {
  log(
    '用法：node tools/eng/github/cli.mjs <sync|dispatch|policy|pending|writeback|reviews|work-prompt|publish|attest|inbox-rollup|automerge|automerge-catchup|deploy-handoff|heal> [--apply] [--event 文件]',
  )
  process.exitCode = 2
} else {
  try {
    const out = await COMMANDS[cmd]()
    process.stdout.write(`${JSON.stringify({ ok: true, data: out ?? null })}\n`)
  } catch (e) {
    log(e instanceof CliError ? `错误：${e.message}` : (e?.stack ?? String(e)))
    process.stdout.write(`${JSON.stringify({ ok: false, error: { message: e?.message ?? String(e) } })}\n`)
    process.exitCode = 1
  }
}
