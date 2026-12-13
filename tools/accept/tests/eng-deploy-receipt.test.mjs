// ENG-DEPLOY-RECEIPT / dot1 S2：依分工第 2 节、XR-FIX-ENG-16 R4 及原有 401 验收。
// 实跑命令行与临时项目里的原脚本；不接入 GitHub、SSH、真实服务或凭据。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const root = resolve(import.meta.dirname, '../../..')
const sha = 'a1b2c3d4'.repeat(5)
const previous = 'a1b2c3d4' + 'f'.repeat(32)
const repo = 'sample-org/demo'
const sync = '同步代码到服务器'
const deploy = '装依赖、迁移数据库、构建、重启、健康检查'
const migration = '1011_b3_story_revision.sql'
const receipt = [
  '迁移就绪：本次应用 1 个迁移，最新 ' + migration,
  '后台健康状态码：200',
  '后台健康：{"ok":true,"db":"ok"}',
  '经 nginx 访问（不带密码应为 401）：401',
  '已部署提交：' + sha,
].join('\n')

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = (name) => join(dir, name)
  function write(name, data, mode = 0o600) {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), data, { mode })
  }
  const stub = (name, body) => write('bin/' + name, '#!/bin/sh\nset -eu\n' + body + '\n', 0o700)
  for (const name of ['gh', 'curl', 'ssh', 'rsync', 'sudo', 'pnpm']) stub(name, 'exit 98')
  symlinkSync(process.execPath, path('bin/node'))
  const env = { HOME: dir, TMPDIR: dir, PATH: path('bin') + ':/usr/bin:/bin', LANG: 'C.UTF-8' }
  function run(command, args, vars = {}) {
    const r = spawnSync(command, args, { cwd: dir, env: { ...env, ...vars }, encoding: 'utf8', timeout: 20_000 })
    assert.ifError(r.error)
    assert.equal(r.signal, null)
    return { code: r.status, text: r.stdout + r.stderr }
  }
  return { write, stub, path, run }
}

// 仅接受工作流范围的自动查询，不提供“全仓最近若干次运行”的兜底。
function check(t, { run = {}, job = {}, log = receipt, extraJob = false, automatic = false, pending = false, target = sha, apiError = false } = {}) {
  const box = sandbox(t)
  const record = {
    id: 701,
    run_attempt: 1,
    head_branch: 'main',
    head_sha: sha,
    event: 'push',
    name: 'deploy',
    path: '.github/workflows/deploy.yml',
    repository: { full_name: repo },
    created_at: '2026-12-12T12:00:00Z',
    status: 'completed',
    conclusion: 'success',
    ...run,
  }
  const steps = ['准备 SSH（核对服务器指纹）', sync, deploy, '清理密钥'].map((name, i) => ({ name, number: i + 1, status: 'completed', conclusion: 'success' }))
  const subject = {
    id: 801,
    name: 'deploy',
    workflow_name: 'deploy',
    head_branch: 'main',
    run_id: 701,
    head_sha: sha,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    steps,
    ...job,
  }
  const jobs = [subject]
  if (extraJob) jobs.push({ ...subject, id: 802, name: 'lint' })
  const runs = [record]
  if (pending) runs.unshift({ ...record, id: 702, created_at: '2026-12-12T13:00:00Z', status: 'in_progress', conclusion: null })
  box.write('query', '')
  box.write('index', JSON.stringify({ total_count: runs.length, workflow_runs: runs }))
  for (const entry of runs) box.write('run-' + entry.id, JSON.stringify(entry))
  box.write('jobs', JSON.stringify({ total_count: jobs.length, jobs }))
  box.write('logs-801', ['PRIVATE_FIXTURE_NOISE', ...log.split('\n')].map((line) => '2026-12-12T12:01:02.0000000Z ' + line).join('\r\n') + '\r\n')
  box.write('logs-802', receipt + '\n')
  box.stub(
    'gh',
    `
    [ "$1" = api ] || exit 91
    if [ "$SIMULATE_ERROR" = yes ]; then echo PRIVATE_FIXTURE_NOISE >&2; exit 92; fi
    case "$2" in
      */actions/workflows/deploy.yml/runs\\?*)
        echo "$2" > "$HOME/query"; cat "$HOME/index" ;;
      */actions/runs/701) cat "$HOME/run-701" ;;
      */actions/runs/702) cat "$HOME/run-702" ;;
      */actions/runs/701/jobs*|*/actions/runs/701/attempts/1/jobs*) cat "$HOME/jobs" ;;
      */actions/jobs/801/logs) cat "$HOME/logs-801" ;;
      */actions/jobs/802/logs) cat "$HOME/logs-802" ;;
      *) exit 93 ;;
    esac`,
  )
  const args = [join(root, 'infra/deploy/check-deploy-run.mjs'), '--repo', repo, '--sha', target]
  if (!automatic) args.push('--run', '701')
  const result = box.run(process.execPath, args, { SIMULATE_ERROR: apiError ? 'yes' : 'no' })
  assert.doesNotMatch(result.text, /PRIVATE_FIXTURE_NOISE/)
  if (automatic) {
    const request = readFileSync(box.path('query'), 'utf8').trim()
    assert.ok(request.includes('repos/' + repo + '/actions/workflows/deploy.yml/runs?'), '必须按指定仓库的 deploy.yml 定位运行')
    const params = new URLSearchParams(request.split('?')[1])
    assert.equal(params.get('branch'), 'main')
    assert.equal(params.get('head_sha'), sha)
  }
  return result
}

test('指定 run 核验完整 SHA，输出可读的迁移与健康结果', (t) => {
  const result = check(t)
  assert.equal(result.code, 0, result.text)
  for (const field of [sha, migration, '200']) assert.ok(result.text.includes(field), result.text)
})

test('按工作流、main、SHA 自动定位；手动部署且没有新迁移也能验收', (t) => {
  const result = check(t, { automatic: true, run: { event: 'workflow_dispatch' }, log: receipt.replace('本次应用 1 个迁移', '没有待应用的迁移') })
  assert.equal(result.code, 0, result.text)
})

test('同 SHA 新一轮还在跑，不拿较早的成功顶替', (t) => {
  assert.notEqual(check(t, { automatic: true, pending: true }).code, 0)
})

for (const [reason, change] of [
  ['另一个工作流', { run: { path: '.github/workflows/deploy-init.yml' } }],
  ['非 main 分支', { run: { head_branch: 'preview' } }],
  ['PR 事件', { run: { event: 'pull_request' } }],
  ['指定 SHA 与 run 不同，即便前八位相同', { target: previous }],
  ['截短 SHA', { target: sha.slice(0, 8) }],
  ['运行失败', { run: { conclusion: 'failure' } }],
  ['其他 attempt 的 job', { job: { run_attempt: 2 } }],
  ['其他 SHA 的 job', { job: { head_sha: previous } }],
  ['job 未成功', { job: { conclusion: 'failure' } }],
  ['没有同步和部署步骤', { job: { steps: [] } }],
  ['其他 job 提供了缺少的健康结果', { log: receipt.replace('后台健康：{"ok":true,"db":"ok"}', ''), extraJob: true }],
  ['迁移无版本', { log: receipt.replace(migration, '（无）') }],
  ['HTTP 状态缺失', { log: receipt.replace('后台健康状态码：200', '') }],
  ['503 不能靠健康 JSON 放行', { log: receipt.replace('状态码：200', '状态码：503') }],
  ['连库异常', { log: receipt.replace('"db":"ok"', '"db":"failed"') }],
  ['健康值非布尔 true', { log: receipt.replace('true', '"true"') }],
  ['无关请求返回 401', { log: receipt.replace('经 nginx 访问（不带密码应为 401）：401', 'curl: (22) returned error: 401') }],
  ['服务器提交不匹配', { log: receipt.replace(sha, previous) }],
  ['回执出现第二个互相矛盾的提交', { log: receipt + '\n已部署提交：' + previous }],
  ['API 失败，不能原样泄漏内部诊断', { apiError: true }],
]) {
  test('显式 --run 仍然拒绝：' + reason, (t) => assert.notEqual(check(t, change).code, 0))
}

for (const skipped of [sync, deploy]) {
  test('工作流绿但实际跳过：' + skipped, (t) => {
    const steps = [sync, deploy].map((name, i) => ({ name, number: i + 1, status: 'completed', conclusion: name === skipped ? 'skipped' : 'success' }))
    assert.notEqual(check(t, { job: { steps } }).code, 0)
  })
}

test('deploy 的 SSH 未就绪路径明确以未部署失败，清理仍执行，rsync 保留上次标记', () => {
  const yaml = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8').replace(/^\s*#.*/gm, '')
  const steps = yaml.split(/^ {6}- /m)
  const guard = steps.find((step) => /steps\.ssh\.outputs\.ready\s*!=\s*'true'/.test(step))
  assert.match(guard ?? '', /未部署/)
  assert.match(guard, /exit\s+1\b/)
  assert.ok(steps.some((step) => step.includes('always()') && step.includes('deploy_key')))
  const copy = steps.find((step) => step.includes('rsync'))
  assert.match(copy ?? '', /--exclude[= ]['"]?\/?\.deployed-commit\b/)
  assert.doesNotMatch(copy, />[^\n]*\.deployed-commit/)
  assert.ok(steps.some((step) => step.includes('deploy.sh') && /GITHUB_SHA|github\.sha/.test(step)))
})

// 用两个硬链接观察旧标记：成功也不能就地截断，且代理探测仍须看见旧版本。
function simulate(t, scenario, candidate = sha) {
  const box = sandbox(t)
  const marker = box.path('.deployed-commit')
  box.write('pnpm-workspace.yaml', 'packages: []\n')
  box.write('package.json', JSON.stringify({ packageManager: 'pnpm@11.21.0' }))
  box.write('tools/dev/setup.sh', 'exit 0\n')
  box.write('.tools/pg/bin/postgres', '#!/bin/sh\nexit 98\n', 0o700)
  box.write('.deployed-commit', previous + '\n')
  linkSync(marker, box.path('before'))
  mkdirSync(box.path('infra/deploy'), { recursive: true })
  copyFileSync(join(root, 'infra/deploy/deploy.sh'), box.path('infra/deploy/deploy.sh'))
  box.stub('id', 'echo 1000')
  box.stub('sudo', 'exit 0')
  box.stub('sleep', 'exit 0')
  box.stub('pnpm', 'if [ "$1" = -v ]; then echo 11.21.0; elif [ "$SCENARIO" = build ]; then exit 9; fi')
  box.stub(
    'curl',
    `
    if [ "$(cat .deployed-commit)" != "$PREVIOUS" ]; then touch premature; fi
    out=/dev/stdout; fmt=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -o|--output) shift; out="$1";;
        -w|--write-out) shift; fmt="$1";;
        http://*) url="$1";;
      esac
      shift
    done
    case "$url" in
      http://127.0.0.1:4000/health)
        status=200
        if [ "$SCENARIO" = migration ]; then echo '{"services":[{"name":"migrate","status":"failed"}]}' > "$out"
        else echo '{"services":[{"name":"postgres","status":"running"},{"name":"migrate","status":"done","detail":"本次应用 1 个迁移，最新 1011_b3_story_revision.sql"}]}' > "$out"; fi ;;
      http://127.0.0.1:3100/api/health)
        status=200; if [ "$SCENARIO" = unavailable ]; then status=503; fi
        if [ "$SCENARIO" = db ]; then echo '{"ok":true,"db":"failed"}' > "$out"
        else echo '{"ok":true,"db":"ok"}' > "$out"; fi ;;
      http://127.0.0.1/)
        status=401; if [ "$SCENARIO" = proxy ]; then status=200; fi ;;
      *) exit 95 ;;
    esac
    printf '%b' "$fmt" | sed "s/%{http_code}/$status/g"`,
  )
  const result = box.run('bash', ['infra/deploy/deploy.sh', candidate], { SCENARIO: scenario, PREVIOUS: previous })
  assert.equal(readFileSync(box.path('before'), 'utf8'), previous + '\n')
  assert.throws(() => readFileSync(box.path('premature')), { code: 'ENOENT' })
  return { ...result, marker: readFileSync(marker, 'utf8').trimEnd() }
}

test('部署成功后原子换标记，实际脚本的回执可以直接供核验命令使用', (t) => {
  const result = simulate(t, 'ok')
  assert.equal(result.code, 0, result.text)
  assert.equal(result.marker, sha)
  const checked = check(t, { log: result.text })
  assert.equal(checked.code, 0, checked.text)
})

for (const reason of ['build', 'migration', 'unavailable', 'db', 'proxy', 'short-sha', 'broken-sha']) {
  test('部署失败不得发布候选标记或打印已部署：' + reason, (t) => {
    const candidate = reason === 'short-sha' ? sha.slice(0, 7) : reason === 'broken-sha' ? sha.slice(0, 9) + ' ' + sha.slice(9) : sha
    const result = simulate(t, reason, candidate)
    assert.notEqual(result.code, 0)
    assert.equal(result.marker, previous)
    assert.doesNotMatch(result.text, /已部署提交：/)
  })
}
