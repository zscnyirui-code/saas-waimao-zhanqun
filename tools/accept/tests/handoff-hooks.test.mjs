import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { childEnv, makeProject, snapshotTree } from '../../eng/tests/helpers.mjs'

const projectRoot = path.resolve(import.meta.dirname, '../../..')
const settings = JSON.parse(fs.readFileSync(path.join(projectRoot, '.claude/settings.json'), 'utf8'))
const autoStart = '<!-- eng:auto:start -->'

function makeHookProject(t) {
  const project = makeProject()
  t.after(project.cleanup)
  fs.cpSync(path.join(projectRoot, 'tools/eng'), project.abs('tools/eng'), {
    recursive: true,
    filter: (file) => path.basename(file) !== 'tests',
  })
  project.commitAll('初始化 Hook 测试仓库')
  return project
}

function projectSnapshot(project) {
  return {
    state: snapshotTree(project.abs('.eng')),
    status: project.git(['status', '--porcelain=v1', '--untracked-files=all']).stdout,
    refs: project.git(['for-each-ref', '--format=%(refname) %(objectname)']).stdout,
    handover: project.exists('HANDOVER.md') ? project.read('HANDOVER.md') : null,
  }
}

function contextFromOutput(stdout, event) {
  const text = stdout.trim()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return text
  }
  assert.notEqual(json?.continue, false, `${event} 不应中断会话`)
  assert.notEqual(json?.decision, 'block', `${event} 不应拦截提示`)
  const output = json?.hookSpecificOutput
  if (output) assert.equal(output.hookEventName, event)
  return output?.additionalContext ?? ''
}

function runEvent(project, event, payload = {}) {
  const hooks = (settings.hooks?.[event] ?? [])
    .filter(({ matcher }) => event !== 'SessionStart' || !matcher || matcher === '*' || new RegExp(matcher).test(payload?.source))
    .flatMap(({ hooks }) => hooks ?? [])
    .filter(({ type }) => type === 'command')
  assert.ok(hooks.length > 0, `.claude/settings.json 缺少可执行的 ${event} Hook`)
  const before = projectSnapshot(project)
  const contexts = hooks.map(({ command }) => {
    assert.ok(command && !command.includes(projectRoot), `${event} Hook 应在临时仓库中运行`)
    const input = payload === null ? '' : JSON.stringify({ session_id: 'handoff-test', cwd: project.root, hook_event_name: event, ...payload })
    const result = spawnSync('sh', ['-c', command], {
      cwd: project.root,
      env: childEnv({ CLAUDE_PROJECT_DIR: project.root, ENG_ROOT: project.root }),
      input,
      encoding: 'utf8',
      timeout: 10_000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, `${event} Hook 必须成功返回\n${result.stdout}\n${result.stderr}`)
    return contextFromOutput(result.stdout, event)
  })
  assert.deepEqual(projectSnapshot(project), before, `${event} Hook 不应改动工作区、Git 引用或工程状态`)
  return contexts.join('\n')
}

function expectSection(context, section, excluded) {
  assert.ok(context.includes(section), `上下文应保留最新交接段的标题和完整正文\n${context}`)
  for (const entry of excluded) assert.ok(!context.includes(entry), `上下文不应包含 ${entry}`)
}

test('SessionStart 加载最新人工交接，保留三级标题并止于下一个二级标题', (t) => {
  const project = makeHookProject(t)
  const section = ['## 本次人工交接', '', '- 继续核对后台桌面稿。', '### 已知约束', '', '先回到已登记的节点。'].join('\n')
  project.write('HANDOVER.md', ['# 交接', '这是页首说明。', '', section, '', '## 较早交接', '这是历史稿。', '', autoStart, '这是自动生成内容。'].join('\n'))

  for (const source of ['startup', 'resume']) {
    const context = runEvent(project, 'SessionStart', { source })
    expectSection(context, section, ['这是页首说明。', '这是历史稿。', '这是自动生成内容。', autoStart])
  }
})

test('UserPromptSubmit 对“继续”和其它提示都重新读取交接，止于工程自动区标记', (t) => {
  const project = makeHookProject(t)
  const firstSection = '## 人工交接第一版\n\n- 核对旧版桌面节点。'
  const nextSection = '## 人工交接第二版\n\n- 刚更新移动端设计。\n- 从已登记的文件继续。'
  const autoSection = `${autoStart}\n自动区正文先于它的标题。\n\n## 自动状态\n自动区后续内容。`
  const excluded = [autoStart, '自动区正文先于它的标题。', '自动区后续内容。']

  project.write('HANDOVER.md', `# 交接\n\n${firstSection}\n\n${autoSection}\n`)
  expectSection(runEvent(project, 'UserPromptSubmit', { prompt: '继续' }), firstSection, excluded)

  project.write('HANDOVER.md', `# 交接\n\n${nextSection}\n\n${autoSection}\n\n${firstSection}\n`)
  expectSection(runEvent(project, 'UserPromptSubmit', { prompt: '请查看商户后台进度。' }), nextSection, [...excluded, '核对旧版桌面节点。'])
})

test('HANDOVER.md 缺失或 Hook 输入为空时正常返回', (t) => {
  const project = makeHookProject(t)
  runEvent(project, 'SessionStart', { source: 'startup' })
  runEvent(project, 'UserPromptSubmit', { prompt: '继续' })

  project.write('HANDOVER.md', '# 交接\n\n## 人工交接\n\n- 等待下一次设计复核。\n')
  runEvent(project, 'UserPromptSubmit', null)
})
