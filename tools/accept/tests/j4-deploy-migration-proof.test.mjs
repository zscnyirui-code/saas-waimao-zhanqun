// J4-DEPLOY-MIGRATION-PROOF / dot1 S2. 只对账合成 Git 对象、#342 五行回执与 #343 清单。
// 没有真实库、主机或密钥；材料相符不证明来源、时点和实际部署。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const cli = resolve(import.meta.dirname, '../deploy-migration-proof.mjs')
const repo = 'zscnyirui-code/saas-waimao-zhanqun'
const origin = 'https://github.com/' + repo + '.git'
const prefix = 'packages/db/migrations/'
const first = '0001_init.sql'
const last = '1011_story_revision.sql'
const files = { [first]: 'SELECT 1;\r\n', '0990_clock.sql': 'SELECT 2;\n', [last]: "SELECT '故事';\n" }
const sha256 = (sql) => createHash('sha256').update(sql).digest('hex')
const ok = { status: 'completed', conclusion: 'success' }
const steps = ['准备 SSH（核对服务器指纹）', '同步代码到服务器', '装依赖、迁移数据库、构建、重启、健康检查']
const hidden = 'PRIVATE_PROOF_FIXTURE'

function fixture(t, target = files) {
  const dir = mkdtempSync(join(tmpdir(), 'migration-proof-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = (p) => join(dir, p)
  const bin = path('bin')
  mkdirSync(bin)
  const env = { HOME: dir, PATH: bin + ':' + process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LANG: 'C.UTF-8' }
  for (const name of ['gh', 'ssh', 'curl', 'psql', 'rsync', 'git-remote-https']) {
    writeFileSync(join(bin, name), '#!/bin/sh\n: > "$HOME/external-called"\nexit 96\n', { mode: 0o700 })
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
  git('init', '-q', '--initial-branch=main', '--object-format=sha1')
  git('remote', 'add', 'origin', origin)
  const commit = () => {
    git('add', '--', 'packages')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  mkdirSync(path(prefix), { recursive: true })
  writeFileSync(path(prefix + 'README.md'), hidden)
  const history = []
  for (const [name, sql] of Object.entries(target)) {
    if (sql === null) symlinkSync(first, path(prefix + name))
    else writeFileSync(path(prefix + name), sql)
    history.push({ name, sha256: sha256(sql ?? target[first]) })
  }
  const sha = commit()
  const run = {
    ...ok,
    id: 4401,
    run_attempt: 2,
    head_sha: sha,
    head_branch: 'main',
    event: 'push',
    name: 'deploy',
    path: '.github/workflows/deploy.yml',
    repository: { full_name: repo },
  }
  const job = {
    ...ok,
    id: 5502,
    run_id: run.id,
    run_attempt: run.run_attempt,
    head_sha: sha,
    head_branch: 'main',
    name: 'deploy',
    workflow_name: run.name,
    steps: steps.map((name, i) => ({ ...ok, name, number: i + 1 })),
  }
  const jobs = { total_count: 1, jobs: [job] }
  const receipt = {
    run_id: run.id,
    run_attempt: run.run_attempt,
    job_id: job.id,
    text:
      [
        '迁移就绪：本次应用 1 个迁移，最新 ' + last,
        '后台健康状态码：200',
        '后台健康：{"ok":true,"db":"ok"}',
        '经 nginx 访问（不带密码应为 401）：401',
        '已部署提交：' + sha,
      ].join('\n') + '\n',
  }
  const evidence = { schema: 1, run, jobs, receipt }
  function invoke({ targetSha = sha, rawEvidence = JSON.stringify(evidence), rawHistory = JSON.stringify(history), extra = [], link = '' } = {}) {
    writeFileSync(path('run.json'), rawEvidence)
    writeFileSync(path('history.json'), rawHistory)
    if (link) symlinkSync(link, path('alias.json'))
    const args = [
      cli,
      '--sha',
      targetSha,
      '--evidence',
      link === 'run.json' ? 'alias.json' : 'run.json',
      '--history',
      link === 'history.json' ? 'alias.json' : 'history.json',
      ...extra,
    ]
    const r = spawnSync(process.execPath, args, { cwd: dir, env, timeout: 10_000, encoding: 'utf8' })
    assert.ifError(r.error)
    assert.equal(r.signal, null)
    assert.equal(existsSync(path('external-called')), false, '离线核对不访问外部服务')
    assert.equal(readFileSync(path('run.json')).equals(Buffer.from(rawEvidence)), true)
    assert.equal(readFileSync(path('history.json')).equals(Buffer.from(rawHistory)), true)
    assert.equal((r.stdout + r.stderr).includes(dir), false)
    assert.equal((r.stdout + r.stderr).includes(hidden), false)
    const report = JSON.parse(r.stdout)
    assert.equal(typeof report.ok, 'boolean')
    return { code: r.status, report }
  }
  return { sha, path, git, commit, history, run, job, jobs, receipt, evidence, invoke }
}

function accept(f) {
  const { code, report } = f.invoke()
  assert.equal(code, 0)
  assert.deepEqual(report, { ok: true, sha: f.sha, count: 3, latest: last, runId: 4401, runAttempt: 2, jobId: 5502 })
}

function reject(f, opts) {
  const { code, report } = f.invoke(opts)
  assert.ok(code === 1 || code === 2)
  assert.equal(report.ok, false)
}

test('实际 CLI：全量匹配，短编号空洞合法，原始字节摘要保留 CRLF', (t) => accept(fixture(t)))
test('手动运行、无待应用、清单无序、非部署作业不混入', (t) => {
  const f = fixture(t)
  f.run.event = 'workflow_dispatch'
  f.receipt.text = f.receipt.text.replace('本次应用 1 个迁移', '没有待应用的迁移').replaceAll('\n', '\r\n')
  f.history.reverse()
  f.jobs.jobs.unshift({ ...f.job, id: 5503, name: 'reject-non-main', conclusion: 'skipped' })
  f.jobs.total_count++
  accept(f)
})
test('精确目标对象：不读取当前 HEAD、暂存区、工作树、未跟踪文件或 replace 替换', (t) => {
  const f = fixture(t)
  writeFileSync(f.path(prefix + first), 'SELECT 99;\n')
  const newer = f.commit()
  f.git('replace', f.sha, newer)
  writeFileSync(f.path(prefix + '1999_local.sql'), hidden)
  accept(f)
  assert.equal(f.git('rev-parse', 'HEAD'), newer)
  assert.equal(readFileSync(f.path(prefix + first), 'utf8'), 'SELECT 99;\n')
})
test('目标换 SHA 且末项未变：前序 SQL 不同仍拒绝', (t) => {
  const f = fixture(t)
  writeFileSync(f.path(prefix + first), 'SELECT 55;\n')
  const other = f.commit()
  f.run.head_sha = f.job.head_sha = other
  f.receipt.text = f.receipt.text.replace(f.sha, other)
  reject(f, { targetSha: other })
})

const invalid = [
  ['清单空', (f) => f.history.splice(0)],
  ['末项尚未应用', (f) => f.history.pop()],
  ['只有中间一项缺失', (f) => f.history.splice(1, 1)],
  ['额外未知项', (f) => f.history.push({ ...f.history[0], name: '0002_extra.sql' })],
  ['同名重复项', (f) => f.history.push(f.history[1])],
  [
    '早期同名摘要改变',
    (f) => {
      f.history[0].sha256 = sha256('SELECT 1;\n')
    },
  ],
  [
    '同摘要但旧名称已改',
    (f) => {
      f.history[0].name = '0001_renamed.sql'
    },
  ],
  [
    '清单含多余字段',
    (f) => {
      f.history[0].info = hidden
    },
  ],
  [
    '回执旧版',
    (f) => {
      f.receipt.text = f.receipt.text.replace(last, first)
    },
  ],
  [
    '回执同编号而异名',
    (f) => {
      f.receipt.text = f.receipt.text.replace(last, '1011_other.sql')
    },
  ],
  [
    '回执称应用数超过整个迁移目录',
    (f) => {
      f.receipt.text = f.receipt.text.replace('应用 1 ', '应用 4 ')
    },
  ],
  [
    '回执非目标提交',
    (f) => {
      f.receipt.text = f.receipt.text.replace(f.sha, 'a'.repeat(40))
    },
  ],
  [
    '回执夹带无关输出',
    (f) => {
      f.receipt.text = hidden + '\n' + f.receipt.text
    },
  ],
  [
    '回执截断',
    (f) => {
      f.receipt.text = f.receipt.text.split('\n').slice(0, 4).join('\n')
    },
  ],
  [
    '健康结果重复矛盾键',
    (f) => {
      f.receipt.text = f.receipt.text.replace('"ok":true', '"ok":false,"ok":true')
    },
  ],
  [
    '数据库非 ok',
    (f) => {
      f.receipt.text = f.receipt.text.replace('"db":"ok"', '"db":"down"')
    },
  ],
  [
    '匿名访问不合规',
    (f) => {
      f.receipt.text = f.receipt.text.replace('：401', '：200')
    },
  ],
  [
    '缺少回执',
    (f) => {
      delete f.evidence.receipt
    },
  ],
  [
    '非本仓',
    (f) => {
      f.run.repository.full_name = 'other/repo'
    },
  ],
  [
    '非同仓检出',
    (f) => {
      f.git('remote', 'set-url', 'origin', 'https://github.com/other/repo.git')
    },
  ],
  [
    '非部署工作流',
    (f) => {
      f.run.path = '.github/workflows/agents-ci.yml'
    },
  ],
  [
    '非主线',
    (f) => {
      f.run.head_branch = 'feature'
    },
  ],
  [
    '非预期触发',
    (f) => {
      f.run.event = 'pull_request'
    },
  ],
  [
    '运行失败',
    (f) => {
      f.run.conclusion = 'failure'
    },
  ],
  [
    '运行 SHA 错误',
    (f) => {
      f.run.head_sha = 'f'.repeat(40)
    },
  ],
  [
    '回执混用其他运行',
    (f) => {
      f.receipt.run_id++
    },
  ],
  [
    '回执混用其他尝试',
    (f) => {
      f.receipt.run_attempt--
    },
  ],
  [
    '回执混用其他作业',
    (f) => {
      f.receipt.job_id++
    },
  ],
  [
    '作业混用其他运行',
    (f) => {
      f.job.run_id++
    },
  ],
  [
    '作业混用其他尝试',
    (f) => {
      f.job.run_attempt--
    },
  ],
  [
    '作业还在执行',
    (f) => {
      f.job.status = 'in_progress'
    },
  ],
  [
    '作业清单不完整',
    (f) => {
      f.jobs.total_count++
    },
  ],
  [
    '多个部署作业',
    (f) => {
      f.jobs.jobs.push({ ...f.job, id: 5504 })
      f.jobs.total_count++
    },
  ],
  ['缺少同步步骤', (f) => f.job.steps.splice(1, 1)],
  ['必要步骤重复', (f) => f.job.steps.push(f.job.steps[2])],
  [
    '同步跳过',
    (f) => {
      f.job.steps[1].conclusion = 'skipped'
    },
  ],
  [
    '业务步骤失败',
    (f) => {
      f.job.steps[2].conclusion = 'failure'
    },
  ],
]
for (const [name, mutate] of invalid)
  test('拒绝：' + name, (t) => {
    const f = fixture(t)
    mutate(f)
    reject(f)
  })

for (const [name, opts] of [
  ['短 SHA', (f) => ({ targetSha: f.sha.slice(0, 8) })],
  ['可变 ref', () => ({ targetSha: 'HEAD' })],
  ['无对应提交', () => ({ targetSha: 'b'.repeat(40) })],
  ['重复参数', (f) => ({ extra: ['--sha', f.sha] })],
  ['指定其他迁移目录', () => ({ extra: ['--migrations', '.'] })],
  ['清单符号链接', () => ({ link: 'history.json' })],
  ['回执符号链接', () => ({ link: 'run.json' })],
  ['清单超过 8 MiB', (f) => ({ rawHistory: ' '.repeat(8 * 1024 * 1024) + JSON.stringify(f.history) })],
  ['证据超过 8 MiB', (f) => ({ rawEvidence: ' '.repeat(8 * 1024 * 1024) + JSON.stringify(f.evidence) })],
  ['清单同值重复键', (f) => ({ rawHistory: JSON.stringify(f.history).replace('"name":', '"name":"0001_init.sql","name":') })],
  ['回执重复键', (f) => ({ rawEvidence: JSON.stringify(f.evidence).replace('"job_id":', '"job_id":1,"job_id":') })],
  [
    '证据不是有效 UTF-8',
    (f) => ({ rawEvidence: Buffer.concat([Buffer.from('{"note":"'), Buffer.from([0xff]), Buffer.from('",' + JSON.stringify(f.evidence).slice(1))]) }),
  ],
])
  test('输入拒绝：' + name, (t) => {
    const f = fixture(t)
    reject(f, opts(f))
  })

for (const [name, change] of [
  ['空目标', {}],
  ['同编号不同名', { ...files, '0001_also.sql': 'SELECT 88;' }],
  ['不合规文件名', { ...files, 'bad.sql': 'SELECT 77;' }],
  ['SQL 为符号链接', { ...files, '0002_link.sql': null }],
])
  test('提交树拒绝：' + name, (t) => reject(fixture(t, change)))
