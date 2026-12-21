// FIX-ENG-DEPLOY-RECEIPT：闭合 XR-ENG-DEPLOY-RECEIPT 的 M1 与 L1..L3
// 核验目标提交迁移集合绑定（旧版本、同号异名、超界计数拒绝）、两层健康 JSON 严格普通对象判据、
// 重启后瞬时 503 轮询恢复与持续 503 失败关闭、旧 4000/health 快照去重及首行 UTF-8 BOM 剥离。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { isValidAdminHealthJson, parseReceipt, readExpectedMigrationsFromDir, verifyServerReceipt } from '../../../infra/deploy/check-deploy-run.mjs'

const root = resolve(import.meta.dirname, '../../..')
const sha = 'a1b2c3d4'.repeat(5)

function makeReceipt({ detail = '没有待应用的迁移，最新 0003_gamma.sql', status = '200', health = '{"ok":true,"db":"ok"}', nginx = '401', commit = sha } = {}) {
  return [
    `迁移就绪：${detail}`,
    `后台健康状态码：${status}`,
    `后台健康：${health}`,
    `经 nginx 访问（不带密码应为 401）：${nginx}`,
    `已部署提交：${commit}`,
  ].join('\n')
}

test('M1(a)：readExpectedMigrationsFromDir 提取真实仓库 packages/db/migrations 最大迁移文件名与总文件数', () => {
  const realExpected = readExpectedMigrationsFromDir(join(root, 'packages/db/migrations'))
  assert.ok(realExpected.count >= 86)
  assert.match(realExpected.latest, /^\d{4}_[a-z0-9_]+\.sql$/)
  assert.equal(realExpected.files[realExpected.files.length - 1], realExpected.latest)
})

test('M1(b)：readExpectedMigrationsFromDir 拒绝空目录、非法文件名与同 4 位编号异名冲突', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'fix-mig-dir-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const emptyDir = join(base, 'empty')
  mkdirSync(emptyDir)
  assert.throws(() => readExpectedMigrationsFromDir(emptyDir), /迁移目录为空/)

  const badNameDir = join(base, 'bad-name')
  mkdirSync(badNameDir)
  writeFileSync(join(badNameDir, '101_bad.sql'), 'SELECT 1;\n')
  assert.throws(() => readExpectedMigrationsFromDir(badNameDir), /命名不合法/)

  const dupPrefixDir = join(base, 'dup-prefix')
  mkdirSync(dupPrefixDir)
  writeFileSync(join(dupPrefixDir, '0002_alpha.sql'), 'SELECT 1;\n')
  writeFileSync(join(dupPrefixDir, '0002_beta.sql'), 'SELECT 1;\n')
  assert.throws(() => readExpectedMigrationsFromDir(dupPrefixDir), /重复编号迁移/)
})

test('M1(c)：verifyServerReceipt 与 parseReceipt 绑定目标迁移集合：拒绝旧版本、同号异名与超界应用计数', () => {
  const expected = { count: 3, latest: '0003_gamma.sql' }
  const okZero = makeReceipt({ detail: '没有待应用的迁移，最新 0003_gamma.sql' })
  const okThree = makeReceipt({ detail: '本次应用 3 个迁移，最新 0003_gamma.sql' })
  assert.equal(verifyServerReceipt(okZero, sha, expected), okZero)
  assert.equal(verifyServerReceipt(okThree, sha, expected), okThree)

  const older = makeReceipt({ detail: '没有待应用的迁移，最新 0002_beta.sql' })
  assert.throws(() => verifyServerReceipt(older, sha, expected), /迁移最新版本不符/)

  const sameNumDiffName = makeReceipt({ detail: '本次应用 1 个迁移，最新 0003_tampered.sql' })
  assert.throws(() => verifyServerReceipt(sameNumDiffName, sha, expected), /迁移最新版本不符/)

  const overCount = makeReceipt({ detail: '本次应用 4 个迁移，最新 0003_gamma.sql' })
  assert.throws(() => verifyServerReceipt(overCount, sha, expected), /迁移应用计数超界/)
  assert.throws(() => parseReceipt(overCount.split('\n'), sha, expected), /迁移应用计数超界/)
})

test('M1(d)：deploy.yml 部署步骤在存在 packages/db/migrations 时强制将真实迁移集合传入回执校验', (t) => {
  const raw = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8')
  const deployStep = raw.split(/^ {6}- /m).find((b) => b.startsWith('name: 装依赖、迁移数据库、构建、重启、健康检查\n'))
  assert.ok(deployStep, '未找到 deploy.yml 核心部署步骤')
  const script = deployStep
    .split(/^ {8}run: \|\s*$/m)[1]
    .split('\n')
    .flatMap((line) => (line.startsWith('          ') ? [line.slice(10)] : []))
    .join('\n')

  const dir = mkdtempSync(join(tmpdir(), 'fix-wf-mig-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(join(root, 'infra/deploy'), join(dir, 'infra/deploy'), { recursive: true })
  mkdirSync(join(dir, 'packages/db/migrations'), { recursive: true })
  writeFileSync(join(dir, 'packages/db/migrations/0001_init.sql'), 'SELECT 1;\n')
  writeFileSync(join(dir, 'packages/db/migrations/0002_target.sql'), 'SELECT 1;\n')
  const summary = join(dir, 'summary')
  writeFileSync(summary, '')
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const name of ['cat', 'tee']) symlinkSync(`/usr/bin/${name}`, join(bin, name))
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nprintf "%s\\n" "$BODY"\nexit 0\n', { mode: 0o700 })

  const runWf = (body) =>
    spawnSync('/bin/bash', ['-e', '-c', script], {
      cwd: dir,
      env: { HOME: dir, PATH: bin, GITHUB_SHA: sha, GITHUB_STEP_SUMMARY: summary, BODY: body },
      encoding: 'utf8',
      timeout: 15_000,
    })

  const staleRes = runWf(makeReceipt({ detail: '没有待应用的迁移，最新 0001_init.sql' }))
  assert.notEqual(staleRes.status, 0)

  const overRes = runWf(makeReceipt({ detail: '本次应用 3 个迁移，最新 0002_target.sql' }))
  assert.notEqual(overRes.status, 0)

  const okRes = runWf(makeReceipt({ detail: '本次应用 2 个迁移，最新 0002_target.sql' }))
  assert.equal(okRes.status, 0, okRes.stderr)
})

test('L1：isValidAdminHealthJson 与 parseReceipt/verifyServerReceipt 统一严格普通对象判据', () => {
  assert.equal(isValidAdminHealthJson('{"ok":true,"db":"ok"}'), true)
  for (const invalid of [
    '',
    'null',
    'true',
    '[]',
    '[{"ok":true,"db":"ok"}]',
    '{"ok":"true","db":"ok"}',
    '{"ok":1,"db":"ok"}',
    '{"ok":true,"db":"failed"}',
    '{bad json',
  ]) {
    assert.equal(isValidAdminHealthJson(invalid), false, `应拒绝非法健康 JSON：${invalid}`)
    const badLines = makeReceipt({ health: invalid }).split('\n')
    assert.throws(() => parseReceipt(badLines, sha))
  }
  assert.throws(() => verifyServerReceipt(makeReceipt({ health: '{"ok":true,"db":"ok","extra":1}' }), sha))
})

test('L2 + M1(e)：deploy.sh 容忍重启窗口瞬时 503 并跳过旧 4000/health 快照，持续 503 或错误迁移集合严格失败关闭', (t) => {
  function runDeploySim({ migFiles = ['0001_a.sql', '0002_b.sql'], preStack, postStack, healthCodes = ['503', '503', '200'] }) {
    const dir = mkdtempSync(join(tmpdir(), 'fix-deploy-sh-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const write = (rel, data, mode = 0o600) => {
      const p = join(dir, rel)
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, data, { mode })
    }
    write('pnpm-workspace.yaml', 'packages: []\n')
    write('package.json', JSON.stringify({ packageManager: 'pnpm@11.21.0' }))
    write('tools/dev/setup.sh', 'exit 0\n')
    write('.tools/pg/bin/postgres', '#!/bin/sh\nexit 0\n', 0o700)
    write('.deployed-commit', `${'f'.repeat(40)}\n`)
    for (const mf of migFiles) write(`packages/db/migrations/${mf}`, 'SELECT 1;\n')
    mkdirSync(join(dir, 'infra/deploy'), { recursive: true })
    copyFileSync(join(root, 'infra/deploy/deploy.sh'), join(dir, 'infra/deploy/deploy.sh'))

    mkdirSync(join(dir, 'bin'), { recursive: true })
    symlinkSync(process.execPath, join(dir, 'bin/node'))
    const stub = (name, body) => write(`bin/${name}`, `#!/bin/sh\nset -eu\n${body}\n`, 0o700)
    stub('id', 'echo 1000')
    stub('sudo', 'touch "$HOME/restarted"; exit 0')
    stub('sleep', 'exit 0')
    stub('pnpm', 'if [ "$1" = -v ]; then echo 11.21.0; fi')
    write('health-seq', `${healthCodes.join('\n')}\n`)
    write('pre-stack.json', preStack)
    write('post-stack.json', postStack)
    stub(
      'curl',
      `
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
          count_file="$HOME/stack-calls"
          n=0; [ -f "$count_file" ] && n="$(cat "$count_file")"
          n=$((n + 1)); echo "$n" > "$count_file"
          if [ "$n" -le 2 ]; then cat "$HOME/pre-stack.json" > "$out"
          else cat "$HOME/post-stack.json" > "$out"; fi
          status=200 ;;
        http://127.0.0.1:3100/api/health)
          hcount="$HOME/health-calls"
          hn=0; [ -f "$hcount" ] && hn="$(cat "$hcount")"
          hn=$((hn + 1)); echo "$hn" > "$hcount"
          status="$(sed -n "\${hn}p" "$HOME/health-seq")"
          [ -n "$status" ] || status="$(tail -n 1 "$HOME/health-seq")"
          if [ "$status" = "200" ]; then echo '{"ok":true,"db":"ok"}' > "$out"
          else echo '{"ok":false,"db":"starting"}' > "$out"; fi ;;
        http://127.0.0.1/)
          status=401 ;;
        *) exit 95 ;;
      esac
      printf '%b' "$fmt" | sed "s/%{http_code}/$status/g"
      `,
    )
    return spawnSync('bash', ['infra/deploy/deploy.sh', sha], {
      cwd: dir,
      env: { HOME: dir, TMPDIR: dir, PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, CHECK_MULTI_APP: '0', LANG: 'C.UTF-8' },
      encoding: 'utf8',
      timeout: 20_000,
    })
  }

  const staleOldSnap = JSON.stringify({
    services: [
      { name: 'postgres', status: 'running' },
      { name: 'migrate', status: 'done', detail: '没有待应用的迁移，最新 0001_a.sql' },
    ],
  })
  const freshSnap = JSON.stringify({
    services: [
      { name: 'postgres', status: 'running' },
      { name: 'migrate', status: 'done', detail: '本次应用 1 个迁移，最新 0002_b.sql' },
    ],
  })

  const recovered = runDeploySim({ preStack: staleOldSnap, postStack: freshSnap, healthCodes: ['503', '503', '200'] })
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.match(recovered.stdout, /最新 0002_b\.sql/)

  const persistent503 = runDeploySim({ preStack: staleOldSnap, postStack: freshSnap, healthCodes: ['503'] })
  assert.notEqual(persistent503.status, 0)
  assert.doesNotMatch(persistent503.stdout, /已部署提交：/)

  const wrongMig = runDeploySim({ preStack: '', postStack: staleOldSnap, healthCodes: ['200'] })
  assert.notEqual(wrongMig.status, 0)

  const overCountSnap = JSON.stringify({
    services: [
      { name: 'postgres', status: 'running' },
      { name: 'migrate', status: 'done', detail: '本次应用 5 个迁移，最新 0002_b.sql' },
    ],
  })
  const overMig = runDeploySim({ preStack: '', postStack: overCountSnap, healthCodes: ['200'] })
  assert.notEqual(overMig.status, 0)
})

test('L3 + CLI --migrations-dir：verifyServerReceipt 与 check-deploy-run.mjs 正确剥离首行 UTF-8 BOM 并按目录核对迁移', (t) => {
  const expected = { count: 2, latest: '0002_target.sql' }
  const clean = makeReceipt({ detail: '本次应用 2 个迁移，最新 0002_target.sql' })
  assert.equal(verifyServerReceipt(`\uFEFF${clean}\n`, sha, expected), clean)

  const dir = mkdtempSync(join(tmpdir(), 'fix-cli-bom-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'migs'), { recursive: true })
  writeFileSync(join(dir, 'migs/0001_init.sql'), 'SELECT 1;\n')
  writeFileSync(join(dir, 'migs/0002_target.sql'), 'SELECT 1;\n')
  mkdirSync(join(dir, 'bin'), { recursive: true })

  const runJson = {
    id: 901,
    run_attempt: 1,
    head_branch: 'main',
    head_sha: sha,
    event: 'push',
    name: 'deploy',
    path: '.github/workflows/deploy.yml',
    repository: { full_name: 'sample-org/demo' },
    status: 'completed',
    conclusion: 'success',
  }
  const steps = ['准备 SSH（核对服务器指纹）', '同步代码到服务器', '装依赖、迁移数据库、构建、重启、健康检查'].map((name, i) => ({
    name,
    number: i + 1,
    status: 'completed',
    conclusion: 'success',
  }))
  const jobsJson = {
    total_count: 1,
    jobs: [
      {
        id: 902,
        name: 'deploy',
        workflow_name: 'deploy',
        head_branch: 'main',
        run_id: 901,
        head_sha: sha,
        run_attempt: 1,
        status: 'completed',
        conclusion: 'success',
        steps,
      },
    ],
  }
  writeFileSync(join(dir, 'run.json'), JSON.stringify(runJson))
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobsJson))
  const bomLog = `\uFEFF${clean
    .split('\n')
    .map((line) => `2026-12-21T12:00:00.0000000Z ${line}`)
    .join('\r\n')}\r\n`
  writeFileSync(join(dir, 'logs.txt'), bomLog)
  writeFileSync(
    join(dir, 'bin/gh'),
    `#!/bin/sh
set -eu
case "$2" in
  */runs/901) cat "${join(dir, 'run.json')}" ;;
  */runs/901/attempts/1/jobs*) cat "${join(dir, 'jobs.json')}" ;;
  */jobs/902/logs) cat "${join(dir, 'logs.txt')}" ;;
  *) exit 93 ;;
esac
`,
    { mode: 0o700 },
  )

  const okCli = spawnSync(
    process.execPath,
    [join(root, 'infra/deploy/check-deploy-run.mjs'), '--repo', 'sample-org/demo', '--sha', sha, '--run', '901', '--migrations-dir', join(dir, 'migs')],
    { cwd: dir, env: { HOME: dir, PATH: `${join(dir, 'bin')}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(okCli.status, 0, okCli.stderr)
  assert.match(okCli.stdout, /0002_target\.sql/)

  writeFileSync(join(dir, 'migs/0003_newer.sql'), 'SELECT 1;\n')
  const staleCli = spawnSync(
    process.execPath,
    [join(root, 'infra/deploy/check-deploy-run.mjs'), '--repo', 'sample-org/demo', '--sha', sha, '--run', '901', '--migrations-dir', join(dir, 'migs')],
    { cwd: dir, env: { HOME: dir, PATH: `${join(dir, 'bin')}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 15_000 },
  )
  assert.notEqual(staleCli.status, 0)
  assert.match(staleCli.stderr, /迁移最新版本不符/)
})
