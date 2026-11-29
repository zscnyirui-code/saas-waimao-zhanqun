// 反偷懒扫描（规格第 5 节）：合并前在差异里找删安全控制、跳测试、改锁定测试的痕迹。

const RLS_RE = /ENABLE ROW LEVEL SECURITY|FORCE ROW LEVEL SECURITY|CREATE POLICY/i
const CHECK_RE = /\bCHECK\s*\(/i
const SKIP_RES = [/\b(it|test|describe)\.(skip|only|todo)\s*\(/, /\{\s*(skip|only|todo)\s*:\s*true/]
const HEADER_RE = /^(diff --git|index |@@|---|\+\+\+)/

function isTestFile(p) {
  if (!p) return false
  if (p.includes('/tests/') || p.includes('/test/') || p.startsWith('tests/') || p.startsWith('test/')) return true
  const base = p.split('/').pop()
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(base)
}

const stripPrefix = (s, pre) => (s.startsWith(pre) ? s.slice(pre.length) : s)

export function scanDiff(diffText, { lockedPaths = [] } = {}) {
  const findings = []
  const locked = new Set(lockedPaths)
  const reportedLocked = new Set()
  let file = null
  let minusPath = null
  // 只有文件头区域（diff --git 之后、第一个 @@ 之前）的 ---/+++ 才是头部行；
  // 区块里以 --- 开头的是被删掉的 “-- …” SQL 注释之类的内容行
  let inHeader = true
  for (const raw of String(diffText ?? '').split('\n')) {
    if (raw.startsWith('diff --git')) {
      file = null
      minusPath = null
      inHeader = true
      continue
    }
    if (raw.startsWith('@@')) {
      inHeader = false
      continue
    }
    if (inHeader && raw.startsWith('--- ')) {
      const p = raw.slice(4).trim()
      minusPath = p === '/dev/null' ? null : stripPrefix(p, 'a/')
      continue
    }
    if (inHeader && raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim()
      file = p === '/dev/null' ? minusPath : stripPrefix(p, 'b/')
      continue
    }
    if (inHeader && HEADER_RE.test(raw)) continue
    const sign = raw[0]
    if (sign !== '+' && sign !== '-') continue
    if (!file) continue
    const line = raw.slice(1)
    if (locked.has(file) && !reportedLocked.has(file)) {
      reportedLocked.add(file)
      findings.push({ rule: 'locked-test-modified', file, line })
    }
    if (sign === '-') {
      if (RLS_RE.test(line)) findings.push({ rule: 'rls-removed', file, line })
      if (file.endsWith('.sql') && CHECK_RE.test(line)) findings.push({ rule: 'check-removed', file, line })
    } else if (isTestFile(file) && SKIP_RES.some((re) => re.test(line))) {
      findings.push({ rule: 'test-skipped', file, line })
    }
  }
  return findings
}
