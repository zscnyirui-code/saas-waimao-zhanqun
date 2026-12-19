// 校验测试服买家站部署回执（与 infra/deploy/verify-storefront.sh 标准输出五行契约严格对齐）：
// 必须确认买家站服务健康、同版页面 SHA-256 摘要、从页面实际读回的 40 位运行版本（与目标提交完全一致）、
// 后台域匿名 401 保护保持不变、以及未配置未知域在边缘以 421 拦截不进应用。

export function verifyStorefrontReceipt(text, expectedSha) {
  if (!/^[0-9a-f]{40}$/.test(String(expectedSha ?? ''))) {
    throw new Error('缺少有效的 40 位小写目标提交 SHA')
  }
  const lines = String(text ?? '')
    .replace(/\r?\n$/, '')
    .split(/\r?\n/)
  if (lines.length !== 5) {
    throw new Error(`买家站回执必须是标准五行，实际收到 ${lines.length} 行`)
  }

  const [healthLine, pageLine, commitLine, adminLine, unknownLine] = lines
  if (healthLine !== '买家站服务健康：200 {"ok":true,"service":"storefront-worker","db":"ok"}') {
    throw new Error('买家站服务健康回执不符')
  }
  const pageMatch = /^买家站同版页面：200 sha256=([0-9a-f]{64})$/.exec(pageLine)
  if (!pageMatch) {
    throw new Error('买家站同版页面回执缺失有效的 64 位 SHA-256 摘要')
  }
  const commitMatch = /^买家站运行版本：([0-9a-f]{40})$/.exec(commitLine)
  if (!commitMatch || commitMatch[1] !== expectedSha) {
    throw new Error('买家站实际运行版本与目标部署提交不一致')
  }
  if (adminLine !== '后台域匿名保护：401') {
    throw new Error('后台域匿名 401 保护回执不符')
  }
  if (unknownLine !== '未知域边缘拦截：421') {
    throw new Error('未知域边缘 421 拦截回执不符')
  }
  return lines.join('\n')
}
