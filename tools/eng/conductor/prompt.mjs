// 任务提示（规格第 7 节）：派给工位的完整指令；工位只拿到这一份，不依赖任何聊天记录。

export function buildTaskPrompt({ task, role, worktree, lockedTests = [], handoff, family, implementer } = {}) {
  const id = String(task?.id ?? '')
  const lines = [
    `你是本项目多 AI 调度器派出的工位，负责任务 ${id}（角色：${role}）。全程用简体中文。`,
    '',
    `任务编号：${id}`,
    `任务标题：${task?.title ?? ''}`,
    `验收条件：${task?.accept ?? ''}`,
    `工作区：${worktree}`,
    '',
    '## 通用约束',
    `- 只在工作区 ${worktree} 内改文件；先读 CLAUDE.md（或 AGENTS.md）与相关模块规格。`,
    '- 小步推进，每完成一小步就用 git commit 提交到当前分支；不要推送（不运行 git push）。',
    '- 不要运行 node tools/eng/cli.mjs 的写命令（认领、改状态、记证据由调度器统一做）。',
    '- 结束前写 .conductor/result.json，字段：status（done、blocked、quota 之一）、summary、tests: { passed, failed }、files、questions。',
    '- 碰到额度上限或限流：立即停下，把 status 写成 quota，不要换账号、不要反复重试。',
    '',
  ]
  if (role === 'test') {
    lines.push(
      '## 本次角色：写验收测试',
      '- 只写验收测试，不写实现；依据模块规格与 docs/spec/rulings.md。',
      `- 写完用 node tools/eng/collab.mjs lock-tests <测试文件...> --out .eng/test-locks/locks-${id.toLowerCase()}-tests.json 锁定。`,
      '',
    )
  } else if (role === 'implement') {
    lines.push('## 本次角色：实现', '- 让锁定的验收测试全绿。以下测试文件不许修改：')
    if (lockedTests.length === 0) lines.push('  - （本任务没有登记锁定测试；仍不许删改已有测试）')
    for (const p of lockedTests) lines.push(`  - ${p}`)
    lines.push('- 认为测试与规格矛盾时，写进 result.json 的 questions，不要改测试。', '- 不许为了让测试通过而删掉业务校验、安全控制或租户隔离。', '')
  } else if (role === 'review') {
    // 第二轮起的评审编号带 -r<n>（规格第 15.4 节），报告仍写在原任务名下
    const target = id.replace(/^XR-/, '').replace(/-r\d+$/, '')
    lines.push(
      '## 本次角色：交叉评审',
      `- 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/${target}-cross-review.md，`,
      `  并经 node tools/eng/collab.mjs verify-review docs/engineering/reviews/${target}-cross-review.md 检查。`,
      '- 不改实现代码，也不改评审报告以外的任何文件；发现按高、中、低分级写清楚。',
      ...(implementer ? [`- 报告里“实现作者”写 ${implementer}。`] : []),
      ...(family ? [`- 报告里“评审作者”写 ${family}；“评审结论”单独一行，只写 APPROVED 或 CHANGES_REQUESTED 之一。`] : []),
      '',
    )
  }
  if (handoff) lines.push('## 上一个工位的交接', String(handoff), '')
  return lines.join('\n')
}
