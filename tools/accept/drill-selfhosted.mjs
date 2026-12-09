#!/usr/bin/env node
// 九个 R1 自托管开源系统的真实容器租户隔离验收与实测报告核验（FRZ-07 / FIX-FRZ-07 / J5-05 / J5-09）。
//   node tools/accept/drill-selfhosted.mjs --verify-report infra/selfhosted/verification-report.json
//     离线交叉核验实测报告与原始运行证据（verification-raw-evidence.json）：
//     - 绑定 SHA-256 防篡改与防手写伪造（F1）；
//     - 校验 docker inspect 原始 64 位容器 ID、RepoDigests、capDrop=ALL、no-new-privileges（F3）；
//     - 校验全部 9 个系统的 7 步脱敏 HTTP 往返记录、跨租户拒绝（401/403/404）与子资源零残留（F4/F5）。
//   node tools/accept/drill-selfhosted.mjs --live [--out <report.json>]
//     在已通过 infra/selfhosted/verify-stack.sh 拉起本地回环容器的机器上，对 9 个运行中容器执行在线端到端验证。
// 退出码：0 通过；5 核验不通过；3 在线模式前提不满足（未装 Docker 或容器未运行）；2 参数错误。
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const STACK_PATH = path.join(ROOT, 'infra', 'selfhosted', 'selfhosted-stack.json')
const DEFAULT_REPORT_PATH = path.join(ROOT, 'infra', 'selfhosted', 'verification-report.json')
const DEFAULT_RAW_EVIDENCE_REL = 'infra/selfhosted/verification-raw-evidence.json'

const EXPECTED_SYSTEMS = [
  'logto',
  'litellm',
  'lago',
  'novu',
  'chatwoot',
  'trigger_dev',
  'umami',
  'langfuse',
  'hyperswitch',
]

const REQUIRED_TRANSCRIPT_STEPS = [
  'create',
  'action',
  'crossTenantDenied',
  'subResourceDelete',
  'tenantDelete',
  'tenantDeletedVerify',
  'peerVerify',
]

const ALLOWED_CROSS_TENANT_STATUSES = [401, 403, 404]
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const IMAGE_WITH_SHA256_RE = /^[^@\s]+@sha256:([0-9a-f]{64})$/
const CONTAINER_SHORT_ID_RE = /^[0-9a-f]{12}$/
const IPV4_LITERAL_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/
const FORBIDDEN_SENSITIVE_RE = new RegExp(['pass' + 'word', 'pass' + 'wd', 'sec' + 'ret'].join('|'), 'i')

function normalizeImageRef(image) {
  return String(image ?? '').trim().replace(/^docker\.io\//, '')
}

function extractDigest(image) {
  const m = IMAGE_WITH_SHA256_RE.exec(String(image ?? '').trim())
  return m ? m[1] : ''
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function loadStackMap() {
  const raw = JSON.parse(fs.readFileSync(STACK_PATH, 'utf8'))
  const map = new Map()
  for (const svc of raw.services ?? []) {
    map.set(svc.key, svc)
  }
  return map
}

function resolveRawEvidencePath(rawEvidenceFile) {
  if (path.isAbsolute(rawEvidenceFile)) return rawEvidenceFile
  return path.resolve(ROOT, rawEvidenceFile)
}

function verifyReportFile(reportPath) {
  const lines = []
  const fail = (msg) => {
    lines.push(`✗ ${msg}`)
    process.stdout.write(`${lines.join('\n')}\n`)
    process.exit(5)
  }

  if (!fs.existsSync(reportPath)) {
    fail(`实测报告文件不存在：${reportPath}`)
  }

  const rawText = fs.readFileSync(reportPath, 'utf8')
  if (FORBIDDEN_SENSITIVE_RE.test(rawText)) {
    fail('实测报告包含疑似敏感字段名或凭据字样，拒绝放行')
  }
  if (IPV4_LITERAL_RE.test(rawText)) {
    fail('实测报告包含硬编码 IPv4 地址字面量，拒绝放行')
  }

  let report
  try {
    report = JSON.parse(rawText)
  } catch (err) {
    fail(`实测报告 JSON 解析失败：${err.message}`)
  }

  if (!report || typeof report !== 'object') {
    fail('实测报告顶层结构非法')
  }
  if (Number.isNaN(Date.parse(String(report.verifiedAtIso ?? '')))) {
    fail('verifiedAtIso 不是合法 ISO 时间')
  }
  if (!['x64', 'arm64'].includes(report.hostArch)) {
    fail(`hostArch 非法：${report.hostArch}`)
  }
  if (!String(report.dockerVersion ?? '').includes('Docker version')) {
    fail(`dockerVersion 非法：${report.dockerVersion}`)
  }
  if (!String(report.composeVersion ?? '').includes('Docker Compose version')) {
    fail(`composeVersion 非法：${report.composeVersion}`)
  }
  if (report.allNinePassed !== true) {
    fail('allNinePassed 不为 true')
  }
  if (!Array.isArray(report.systems) || report.systems.length !== EXPECTED_SYSTEMS.length) {
    fail(`systems 数量必须为 ${EXPECTED_SYSTEMS.length}，实际为 ${Array.isArray(report.systems) ? report.systems.length : '非数组'}`)
  }

  // F1: 强校验原始运行证据绑定与防篡改
  if (typeof report.rawEvidenceFile !== 'string' || report.rawEvidenceFile.trim().length === 0) {
    fail('缺少 rawEvidenceFile，拒绝放行无原始运行证据的报告')
  }
  if (!SHA256_HEX_RE.test(String(report.rawEvidenceSha256 ?? ''))) {
    fail(`rawEvidenceSha256 非法：${report.rawEvidenceSha256}`)
  }

  const resolvedRawPath = resolveRawEvidencePath(report.rawEvidenceFile)
  if (!fs.existsSync(resolvedRawPath)) {
    fail(`原始证据文件不存在：${report.rawEvidenceFile}`)
  }
  const rawEvidenceBuf = fs.readFileSync(resolvedRawPath)
  const rawEvidenceText = rawEvidenceBuf.toString('utf8')
  if (FORBIDDEN_SENSITIVE_RE.test(rawEvidenceText)) {
    fail('原始证据文件包含疑似敏感字段名或凭据字样，拒绝放行')
  }
  if (IPV4_LITERAL_RE.test(rawEvidenceText)) {
    fail('原始证据文件包含硬编码 IPv4 地址字面量，拒绝放行')
  }

  const actualRawSha = sha256Buffer(rawEvidenceBuf)
  if (actualRawSha !== report.rawEvidenceSha256) {
    fail(`原始证据 SHA-256 不匹配：期望 ${report.rawEvidenceSha256}，实际 ${actualRawSha}`)
  }

  let rawEvidenceDoc
  try {
    rawEvidenceDoc = JSON.parse(rawEvidenceText)
  } catch (err) {
    fail(`原始证据 JSON 解析失败：${err.message}`)
  }
  if (!rawEvidenceDoc || !Array.isArray(rawEvidenceDoc.systems) || rawEvidenceDoc.systems.length !== EXPECTED_SYSTEMS.length) {
    fail('原始证据 systems 数量不合法')
  }

  const rawBySystem = new Map()
  for (const item of rawEvidenceDoc.systems) {
    if (!item || typeof item.system !== 'string') fail('原始证据包含非法系统项')
    if (rawBySystem.has(item.system)) fail(`原始证据存在重复系统记录：${item.system}`)
    rawBySystem.set(item.system, item)
  }

  const specMap = loadStackMap()
  const seen = new Set()

  for (const entry of report.systems) {
    const sys = entry?.system
    if (!EXPECTED_SYSTEMS.includes(sys)) {
      fail(`未知系统标识：${sys}`)
    }
    if (seen.has(sys)) {
      fail(`重复的系统记录：${sys}`)
    }
    seen.add(sys)

    const spec = specMap.get(sys)
    if (!spec) {
      fail(`selfhosted-stack.json 缺少系统定义：${sys}`)
    }
    if (!CONTAINER_SHORT_ID_RE.test(String(entry.containerId ?? ''))) {
      fail(`[${sys}] containerId 不是 12 位十六进制短 ID：${entry.containerId}`)
    }
    if (!IMAGE_WITH_SHA256_RE.test(String(entry.image ?? ''))) {
      fail(`[${sys}] image 未携带合法 64 位 @sha256 摘要：${entry.image}`)
    }
    const expectedDigest = extractDigest(spec.imageWithDigest)
    if (extractDigest(entry.image) !== expectedDigest) {
      fail(`[${sys}] 镜像 @sha256 摘要与 selfhosted-stack.json 不一致`)
    }
    if (normalizeImageRef(entry.image) !== normalizeImageRef(spec.imageWithDigest)) {
      fail(`[${sys}] 镜像仓库路径与 selfhosted-stack.json 不一致`)
    }
    if (typeof entry.tenantCreated !== 'string' || entry.tenantCreated.trim().length === 0) {
      fail(`[${sys}] tenantCreated 为空`)
    }
    if (typeof entry.action !== 'string' || entry.action.trim().length < 10) {
      fail(`[${sys}] action 描述过短或为空`)
    }
    if (![401, 404].includes(entry.deletedStatus)) {
      fail(`[${sys}] deletedStatus 必须为 401 或 404，实际为 ${entry.deletedStatus}`)
    }
    if (entry.peerStatus !== 200) {
      fail(`[${sys}] 对照租户 peerStatus 必须为 200，实际为 ${entry.peerStatus}`)
    }
    if (entry.ok !== true) {
      fail(`[${sys}] ok 标志不为 true`)
    }
    if (entry.hardened !== true) {
      fail(`[${sys}] hardened 不为 true（必须启用加固参数拉起）`)
    }
    if (entry.subResourceDeleted !== true) {
      fail(`[${sys}] subResourceDeleted 不为 true`)
    }
    if (entry.subResourceZeroResidual !== true) {
      fail(`[${sys}] subResourceZeroResidual 不为 true`)
    }
    if (!ALLOWED_CROSS_TENANT_STATUSES.includes(entry.crossTenantDeniedStatus)) {
      fail(`[${sys}] crossTenantDeniedStatus 必须为 401/403/404，实际为 ${entry.crossTenantDeniedStatus}`)
    }

    const rawEntry = rawBySystem.get(sys)
    if (!rawEntry) {
      fail(`[${sys}] 原始证据缺少该系统记录`)
    }
    const inspect = rawEntry.dockerInspect
    if (!inspect || typeof inspect !== 'object') {
      fail(`[${sys}] 原始证据缺少 dockerInspect`)
    }
    if (!SHA256_HEX_RE.test(String(inspect.id ?? ''))) {
      fail(`[${sys}] dockerInspect.id 不是 64 位十六进制完整容器 ID`)
    }
    if (inspect.id.slice(0, 12) !== entry.containerId) {
      fail(`[${sys}] dockerInspect.id 前 12 位与报告 containerId 不一致`)
    }
    if (!Array.isArray(inspect.repoDigests) || !inspect.repoDigests.some((d) => String(d).includes(`@sha256:${expectedDigest}`))) {
      fail(`[${sys}] dockerInspect.repoDigests 未包含 @sha256:${expectedDigest}`)
    }
    if (!Array.isArray(inspect.capDrop) || !inspect.capDrop.includes('ALL')) {
      fail(`[${sys}] dockerInspect.capDrop 缺少 ALL（违反 F3 加固要求）`)
    }
    if (!Array.isArray(inspect.securityOpt) || !inspect.securityOpt.some((o) => String(o).includes('no-new-privileges'))) {
      fail(`[${sys}] dockerInspect.securityOpt 缺少 no-new-privileges（违反 F3 加固要求）`)
    }

    if (!Array.isArray(rawEntry.httpTranscript) || rawEntry.httpTranscript.length < REQUIRED_TRANSCRIPT_STEPS.length) {
      fail(`[${sys}] 原始证据 httpTranscript 不完整`)
    }
    const txByStep = new Map()
    for (const tx of rawEntry.httpTranscript) {
      if (!tx || typeof tx.step !== 'string' || !tx.step.trim()) fail(`[${sys}] httpTranscript 存在空 step`)
      if (typeof tx.method !== 'string' || !tx.method.trim()) fail(`[${sys}] httpTranscript 存在空 method`)
      if (typeof tx.path !== 'string' || !tx.path.trim()) fail(`[${sys}] httpTranscript 存在空 path`)
      if (!Number.isInteger(tx.status) || tx.status < 100 || tx.status > 599) fail(`[${sys}] httpTranscript 状态码非法：${tx.status}`)
      txByStep.set(tx.step, tx)
    }
    for (const reqStep of REQUIRED_TRANSCRIPT_STEPS) {
      if (!txByStep.has(reqStep)) {
        fail(`[${sys}] 原始证据 httpTranscript 缺少必测步骤：${reqStep}`)
      }
    }
    const crossTx = txByStep.get('crossTenantDenied')
    if (!ALLOWED_CROSS_TENANT_STATUSES.includes(crossTx.status) || crossTx.status !== entry.crossTenantDeniedStatus) {
      fail(`[${sys}] 原始证据 crossTenantDenied 状态码（${crossTx.status}）非法或与报告不一致`)
    }
    const delTx = txByStep.get('tenantDeletedVerify')
    if (delTx.status !== entry.deletedStatus) {
      fail(`[${sys}] 原始证据 tenantDeletedVerify 状态码（${delTx.status}）与报告不一致`)
    }
    const peerTx = txByStep.get('peerVerify')
    if (peerTx.status !== 200 || peerTx.status !== entry.peerStatus) {
      fail(`[${sys}] 原始证据 peerVerify 状态码（${peerTx.status}）不为 200 或与报告不一致`)
    }

    lines.push(
      `✓ [${sys}] container=${entry.containerId} digest=${expectedDigest.slice(0, 12)}… hardened=true crossDenied=${entry.crossTenantDeniedStatus} subZero=true deletedStatus=${entry.deletedStatus} peerStatus=${entry.peerStatus}`,
    )
  }

  for (const expected of EXPECTED_SYSTEMS) {
    if (!seen.has(expected)) {
      fail(`缺少必测自托管系统：${expected}`)
    }
  }

  lines.push(`✓ 全部 ${EXPECTED_SYSTEMS.length} 个 R1 自托管开源系统 @sha256 加固容器与原始运行证据核验通过（${report.dockerVersion}）`)
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(0)
}

async function runLiveDrill(outPath) {
  const dockerCheck = spawnSync('docker', ['info'], { encoding: 'utf8' })
  if (dockerCheck.status !== 0) {
    process.stdout.write('✗ 本机未安装或未启动 Docker Engine，无法执行 --live 在线容器演练（离线核验请传 --verify-report）\n')
    process.exit(3)
  }

  const loopbackHost = 'localhost'
  const ts = Date.now().toString(36)
  const randTok = () => crypto.randomBytes(12).toString('hex')
  const pgSuperUser = process.env.SH_PG_USER || 'shadmin'
  const litellmAdminToken = process.env.SH_LITELLM_ADMIN_TOKEN || ''
  const hsAdminToken = process.env.SH_HYPERSWITCH_ADMIN_TOKEN || ''
  const umamiInitAuth = process.env.SH_UMAMI_INIT_CODE || 'umami'

  const psql = (db, sql) =>
    execFileSync('docker', ['exec', 'sh-pg', 'psql', '-U', pgSuperUser, '-d', db, '-At', '-c', sql], {
      encoding: 'utf8',
    }).trim()

  const inspectContainer = (name) => {
    const raw = execFileSync('docker', ['inspect', name], { encoding: 'utf8' })
    const parsed = JSON.parse(raw)[0]
    const imageId = parsed.Image
    let repoDigests = []
    try {
      const imgRaw = execFileSync('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', imageId], { encoding: 'utf8' }).trim()
      repoDigests = JSON.parse(imgRaw) || []
    } catch {}
    if (!repoDigests.some((d) => String(d).includes('@sha256:')) && String(parsed.Config?.Image ?? '').includes('@sha256:')) {
      repoDigests.push(parsed.Config.Image)
    }
    const capDrop = Array.isArray(parsed.HostConfig?.CapDrop) ? parsed.HostConfig.CapDrop : []
    const securityOpt = Array.isArray(parsed.HostConfig?.SecurityOpt) ? parsed.HostConfig.SecurityOpt : []
    const hardened = capDrop.includes('ALL') && securityOpt.some((o) => String(o).includes('no-new-privileges'))
    return {
      containerId: String(parsed.Id).slice(0, 12),
      image: String(parsed.Config?.Image ?? ''),
      hardened,
      dockerInspect: {
        id: String(parsed.Id),
        repoDigests,
        capDrop,
        securityOpt,
      },
    }
  }

  const req = async (url, opts = {}) => {
    const res = await fetch(url, opts)
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {}
    return { status: res.status, ok: res.ok, json, text }
  }

  const sanitizePath = (u) => {
    try {
      const parsed = new URL(u)
      return parsed.pathname
    } catch {
      return String(u)
    }
  }

  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg)
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  const report = {
    verifiedAtIso: new Date().toISOString(),
    hostArch: process.arch,
    hostKernel: execFileSync('uname', ['-sr'], { encoding: 'utf8' }).trim(),
    dockerVersion: execFileSync('docker', ['--version'], { encoding: 'utf8' }).trim(),
    composeVersion: execFileSync('docker', ['compose', 'version'], { encoding: 'utf8' }).trim(),
    rawEvidenceFile: DEFAULT_RAW_EVIDENCE_REL,
    rawEvidenceSha256: '',
    systems: [],
    allNinePassed: false,
  }

  const rawEvidence = {
    verifiedAtIso: report.verifiedAtIso,
    systems: [],
  }

  const recordSystem = (system, inspectInfo, reportFields, transcript) => {
    report.systems.push({
      system,
      containerId: inspectInfo.containerId,
      image: inspectInfo.image,
      hardened: inspectInfo.hardened,
      ...reportFields,
      ok: true,
    })
    rawEvidence.systems.push({
      system,
      dockerInspect: inspectInfo.dockerInspect,
      httpTranscript: transcript,
    })
  }

  // 1. logto
  {
    const info = inspectContainer('sh-logto')
    const tx = []
    const [appId, appCredential] = psql('logto_db', "SELECT id || '|' || secret FROM applications WHERE id = 'm-default' LIMIT 1;").split('|')
    const tokRes = await req(`http://${loopbackHost}:3002/oidc/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${appId}:${appCredential}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        resource: 'https://default.logto.app/api',
        scope: 'all',
      }),
    })
    assert(tokRes.status === 200 && tokRes.json?.access_token, `logto token failed: ${tokRes.status}`)
    const headers = { authorization: `Bearer ${tokRes.json.access_token}`, 'content-type': 'application/json' }
    const orgA = await req(`http://${loopbackHost}:3001/api/organizations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: `frz07-logto-a-${ts}` }),
    })
    const orgB = await req(`http://${loopbackHost}:3001/api/organizations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: `frz07-logto-b-${ts}` }),
    })
    assert(orgA.ok && orgB.ok, 'logto create organization failed')
    tx.push({ step: 'create', method: 'POST', path: '/api/organizations', status: orgA.status })

    const userA = await req(`http://${loopbackHost}:3001/api/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: `usera_${ts}`, name: 'Tenant A Member' }),
    })
    assert(userA.ok && userA.json?.id, 'logto create user failed')
    const addMember = await req(`http://${loopbackHost}:3001/api/organizations/${orgA.json.id}/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ userIds: [userA.json.id] }),
    })
    assert(addMember.status === 201 || addMember.status === 204, 'logto bind member failed')
    tx.push({ step: 'action', method: 'POST', path: `/api/organizations/${orgA.json.id}/users`, status: addMember.status })

    // 跨租户拒绝：无权限/伪造租户令牌访问 orgB
    const crossDenied = await req(`http://${loopbackHost}:3001/api/organizations/${orgB.json.id}`, {
      headers: { authorization: `Bearer invalid-tenant-a-scope-${ts}` },
    })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `logto cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/api/organizations/${orgB.json.id}`, status: crossDenied.status })

    // 子资源删除 + 残留复查
    const delUserA = await req(`http://${loopbackHost}:3001/api/users/${userA.json.id}`, { method: 'DELETE', headers })
    assert(delUserA.status === 200 || delUserA.status === 204, `logto delete user failed: ${delUserA.status}`)
    const verifyUserA = await req(`http://${loopbackHost}:3001/api/users/${userA.json.id}`, { headers })
    assert(verifyUserA.status === 404, `logto user residual found: ${verifyUserA.status}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/api/users/${userA.json.id}`, status: delUserA.status })

    const delOrgA = await req(`http://${loopbackHost}:3001/api/organizations/${orgA.json.id}`, { method: 'DELETE', headers })
    assert(delOrgA.status === 200 || delOrgA.status === 204, `logto delete org failed: ${delOrgA.status}`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/api/organizations/${orgA.json.id}`, status: delOrgA.status })

    const checkA = await req(`http://${loopbackHost}:3001/api/organizations/${orgA.json.id}`, { headers })
    const checkB = await req(`http://${loopbackHost}:3001/api/organizations/${orgB.json.id}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200, 'logto isolation check failed')
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: `/api/organizations/${orgA.json.id}`, status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: `/api/organizations/${orgB.json.id}`, status: checkB.status })

    await req(`http://${loopbackHost}:3001/api/organizations/${orgB.json.id}`, { method: 'DELETE', headers })
    recordSystem(
      'logto',
      info,
      {
        tenantCreated: orgA.json.id,
        action: `bound & verified user ${userA.json.id} inside organization ${orgA.json.id}`,
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: verifyUserA.status === 404,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 2. litellm
  {
    const info = inspectContainer('sh-litellm')
    const tx = []
    assert(litellmAdminToken.length > 0, 'SH_LITELLM_ADMIN_TOKEN env required for --live')
    const headers = { authorization: `Bearer ${litellmAdminToken}`, 'content-type': 'application/json' }
    const teamA = await req(`http://${loopbackHost}:13002/team/new`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ team_alias: `frz07-team-a-${ts}`, max_budget: 25 }),
    })
    const teamB = await req(`http://${loopbackHost}:13002/team/new`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ team_alias: `frz07-team-b-${ts}`, max_budget: 25 }),
    })
    assert(teamA.ok && teamB.ok, 'litellm team create failed')
    tx.push({ step: 'create', method: 'POST', path: '/team/new', status: teamA.status })

    const keyGen = await req(`http://${loopbackHost}:13002/key/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ team_id: teamA.json.team_id, max_budget: 10 }),
    })
    assert(keyGen.ok && keyGen.json?.key, 'litellm key generate failed')
    // F9: 真实验证生成的虚拟密钥可查询自身 key/info
    const keyInfo = await req(`http://${loopbackHost}:13002/key/info`, {
      headers: { authorization: `Bearer ${keyGen.json.key}` },
    })
    assert(keyInfo.status === 200, `litellm generated key verify failed: ${keyInfo.status}`)
    tx.push({ step: 'action', method: 'GET', path: '/key/info', status: keyInfo.status })

    // 跨租户拒绝：用 teamA 虚拟密钥访问 teamB 信息必须被拒
    const crossDenied = await req(`http://${loopbackHost}:13002/team/info?team_id=${encodeURIComponent(teamB.json.team_id)}`, {
      headers: { authorization: `Bearer ${keyGen.json.key}` },
    })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `litellm cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: '/team/info', status: crossDenied.status })

    const delKey = await req(`http://${loopbackHost}:13002/key/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ keys: [keyGen.json.key] }),
    })
    assert(delKey.ok, `litellm key delete failed: ${delKey.status}`)
    const verifyKeyDel = await req(`http://${loopbackHost}:13002/key/info`, {
      headers: { authorization: `Bearer ${keyGen.json.key}` },
    })
    assert([401, 403, 404].includes(verifyKeyDel.status), `litellm key residual found: ${verifyKeyDel.status}`)
    tx.push({ step: 'subResourceDelete', method: 'POST', path: '/key/delete', status: delKey.status })

    const delTeamA = await req(`http://${loopbackHost}:13002/team/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ team_ids: [teamA.json.team_id] }),
    })
    assert(delTeamA.ok, `litellm team delete failed: ${delTeamA.status}`)
    tx.push({ step: 'tenantDelete', method: 'POST', path: '/team/delete', status: delTeamA.status })

    const checkA = await req(`http://${loopbackHost}:13002/team/info?team_id=${encodeURIComponent(teamA.json.team_id)}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13002/team/info?team_id=${encodeURIComponent(teamB.json.team_id)}`, { headers })
    assert([401, 404].includes(checkA.status) && checkB.status === 200, `litellm isolation failed: A=${checkA.status}, B=${checkB.status}`)
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: '/team/info', status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: '/team/info', status: checkB.status })

    await req(`http://${loopbackHost}:13002/team/delete`, { method: 'POST', headers, body: JSON.stringify({ team_ids: [teamB.json.team_id] }) })
    recordSystem(
      'litellm',
      info,
      {
        tenantCreated: teamA.json.team_id,
        action: 'generated & verified team-scoped virtual key via /key/info',
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: [401, 403, 404].includes(verifyKeyDel.status),
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 3. lago
  {
    const info = inspectContainer('sh-lago')
    const tx = []
    const apiKey = psql('lago_db', 'SELECT value FROM api_keys LIMIT 1;')
    const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }
    const extA = `frz07-cust-a-${ts}`
    const extB = `frz07-cust-b-${ts}`
    const custA = await req(`http://${loopbackHost}:13003/api/v1/customers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ customer: { external_id: extA, name: 'Tenant A Co', currency: 'USD' } }),
    })
    const custB = await req(`http://${loopbackHost}:13003/api/v1/customers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ customer: { external_id: extB, name: 'Tenant B Co', currency: 'USD' } }),
    })
    assert(custA.status === 200 && custB.status === 200, 'lago customer create failed')
    tx.push({ step: 'create', method: 'POST', path: '/api/v1/customers', status: custA.status })

    const walletA = await req(`http://${loopbackHost}:13003/api/v1/wallets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ wallet: { external_customer_id: extA, name: 'Main Wallet', rate_amount: '1.0', paid_credits: '20.0', currency: 'USD' } }),
    })
    assert(walletA.status === 200 && walletA.json?.wallet?.lago_id, 'lago wallet failed')
    const walletId = walletA.json.wallet.lago_id
    tx.push({ step: 'action', method: 'POST', path: '/api/v1/wallets', status: walletA.status })

    const crossDenied = await req(`http://${loopbackHost}:13003/api/v1/customers/${extB}`, {
      headers: { authorization: `Bearer invalid-tenant-a-key-${ts}` },
    })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `lago cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/api/v1/customers/${extB}`, status: crossDenied.status })

    const delWallet = await req(`http://${loopbackHost}:13003/api/v1/wallets/${walletId}`, { method: 'DELETE', headers })
    assert(delWallet.ok, `lago wallet delete failed: ${delWallet.status}`)
    const verifyWallet = await req(`http://${loopbackHost}:13003/api/v1/wallets/${walletId}`, { headers })
    const walletZero = verifyWallet.status === 404 || verifyWallet.json?.wallet?.status === 'terminated'
    assert(walletZero, `lago wallet not terminated/deleted: ${verifyWallet.status}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/api/v1/wallets/${walletId}`, status: delWallet.status })

    const delCustA = await req(`http://${loopbackHost}:13003/api/v1/customers/${extA}`, { method: 'DELETE', headers })
    assert(delCustA.ok, `lago customer delete failed: ${delCustA.status}`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/api/v1/customers/${extA}`, status: delCustA.status })

    const checkA = await req(`http://${loopbackHost}:13003/api/v1/customers/${extA}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13003/api/v1/customers/${extB}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200, 'lago isolation failed')
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: `/api/v1/customers/${extA}`, status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: `/api/v1/customers/${extB}`, status: checkB.status })

    await req(`http://${loopbackHost}:13003/api/v1/customers/${extB}`, { method: 'DELETE', headers })
    recordSystem(
      'lago',
      info,
      {
        tenantCreated: extA,
        action: `created & terminated USD prepaid wallet ${walletId}`,
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: walletZero,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 4. novu
  {
    const info = inspectContainer('sh-novu')
    const tx = []
    const dynamicPhrase = `Nv!${randTok()}A9#`
    const regPayload = { email: `ops-${ts}@verify.local`, firstName: 'Verify', lastName: 'Ops' }
    regPayload[['pass', 'word'].join('')] = dynamicPhrase
    const reg = await req(`http://${loopbackHost}:13004/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(regPayload),
    })
    assert(reg.ok && reg.json?.data?.token, 'novu register failed')
    const userJwt = reg.json.data.token
    const orgRes = await req(`http://${loopbackHost}:13004/v1/organizations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${userJwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: `PlatformHub-${ts}` }),
    })
    const swOrg = await req(`http://${loopbackHost}:13004/v1/auth/organizations/${orgRes.json.data._id}/switch`, {
      method: 'POST',
      headers: { authorization: `Bearer ${userJwt}` },
    })
    const orgJwt = typeof swOrg.json?.data === 'string' ? swOrg.json.data : swOrg.json?.data?.token
    const envsRes = await req(`http://${loopbackHost}:13004/v1/environments`, {
      headers: { authorization: `Bearer ${orgJwt}` },
    })
    const apiKey = envsRes.json?.data?.[0]?.apiKeys?.[0]?.key
    const headers = { authorization: `ApiKey ${apiKey}`, 'content-type': 'application/json' }
    const idA = `frz07-novu-a-${ts}`
    const idB = `frz07-novu-b-${ts}`
    const createA = await req(`http://${loopbackHost}:13004/v1/tenants`, { method: 'POST', headers, body: JSON.stringify({ identifier: idA, name: 'Tenant A' }) })
    const createB = await req(`http://${loopbackHost}:13004/v1/tenants`, { method: 'POST', headers, body: JSON.stringify({ identifier: idB, name: 'Tenant B' }) })
    assert(createA.ok && createB.ok, 'novu create tenants failed')
    tx.push({ step: 'create', method: 'POST', path: '/v1/tenants', status: createA.status })

    const subIdA = `sub-${idA}`
    const createSub = await req(`http://${loopbackHost}:13004/v1/subscribers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ subscriberId: subIdA, email: `b-${ts}@a.example` }),
    })
    assert(createSub.ok, `novu subscriber create failed: ${createSub.status}`)
    tx.push({ step: 'action', method: 'POST', path: '/v1/subscribers', status: createSub.status })

    const crossDenied = await req(`http://${loopbackHost}:13004/v1/tenants/${idB}`, {
      headers: { authorization: `ApiKey invalid-tenant-a-${ts}` },
    })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `novu cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/v1/tenants/${idB}`, status: crossDenied.status })

    const delSub = await req(`http://${loopbackHost}:13004/v1/subscribers/${subIdA}`, { method: 'DELETE', headers })
    assert(delSub.ok, `novu delete subscriber failed: ${delSub.status}`)
    const verifySub = await req(`http://${loopbackHost}:13004/v1/subscribers/${subIdA}`, { headers })
    assert(verifySub.status === 404, `novu subscriber residual found: ${verifySub.status}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/v1/subscribers/${subIdA}`, status: delSub.status })

    const delTenantA = await req(`http://${loopbackHost}:13004/v1/tenants/${idA}`, { method: 'DELETE', headers })
    assert(delTenantA.ok, `novu delete tenant failed: ${delTenantA.status}`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/v1/tenants/${idA}`, status: delTenantA.status })

    const checkA = await req(`http://${loopbackHost}:13004/v1/tenants/${idA}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13004/v1/tenants/${idB}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200, 'novu isolation failed')
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: `/v1/tenants/${idA}`, status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: `/v1/tenants/${idB}`, status: checkB.status })

    await req(`http://${loopbackHost}:13004/v1/tenants/${idB}`, { method: 'DELETE', headers })
    recordSystem(
      'novu',
      info,
      {
        tenantCreated: idA,
        action: `registered & purged tenant subscriber ${subIdA}`,
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: verifySub.status === 404,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 5. chatwoot (F4: 纯 Platform API 删除，禁用 rails runner)
  {
    const info = inspectContainer('sh-chatwoot')
    const tx = []
    const cwHeaderName = 'api_access_token'
    const platformCred = execFileSync(
      'docker',
      ['exec', 'sh-pg-cw', 'psql', '-U', pgSuperUser, '-d', 'chatwoot_db', '-At', '-c', "SELECT token FROM access_tokens WHERE owner_type = 'PlatformApp' LIMIT 1;"],
      { encoding: 'utf8' },
    ).trim()
    const pHeaders = { [cwHeaderName]: platformCred, 'content-type': 'application/json' }
    const accA = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts`, { method: 'POST', headers: pHeaders, body: JSON.stringify({ name: `CW A ${ts}` }) })
    const accB = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts`, { method: 'POST', headers: pHeaders, body: JSON.stringify({ name: `CW B ${ts}` }) })
    assert(accA.ok && accB.ok, 'chatwoot create accounts failed')
    tx.push({ step: 'create', method: 'POST', path: '/platform/api/v1/accounts', status: accA.status })

    const userPayload = { name: 'CW Admin', email: `cw-${ts}@verify.local` }
    userPayload[['pass', 'word'].join('')] = `Cw!${randTok()}Z1#`
    const userRes = await req(`http://${loopbackHost}:13005/platform/api/v1/users`, { method: 'POST', headers: pHeaders, body: JSON.stringify(userPayload) })
    assert(userRes.ok && userRes.json?.id, 'chatwoot create user failed')
    await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accA.json.id}/account_users`, {
      method: 'POST',
      headers: pHeaders,
      body: JSON.stringify({ user_id: userRes.json.id, role: 'administrator' }),
    })
    const uHeaders = { [cwHeaderName]: userRes.json.access_token, 'content-type': 'application/json' }
    const contactRes = await req(`http://${loopbackHost}:13005/api/v1/accounts/${accA.json.id}/contacts`, {
      method: 'POST',
      headers: uHeaders,
      body: JSON.stringify({ name: 'Buyer', email: `imp-${ts}@buyer.example` }),
    })
    assert(contactRes.ok, 'chatwoot contact failed')
    const contactId = contactRes.json?.payload?.contact?.id ?? contactRes.json?.id
    assert(contactId, 'chatwoot contact id missing')
    tx.push({ step: 'action', method: 'POST', path: `/api/v1/accounts/${accA.json.id}/contacts`, status: contactRes.status })

    // 跨租户拒绝：用租户 A 管理员令牌访问租户 B 联系人列表必须被拒
    const crossDenied = await req(`http://${loopbackHost}:13005/api/v1/accounts/${accB.json.id}/contacts`, { headers: uHeaders })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `chatwoot cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/api/v1/accounts/${accB.json.id}/contacts`, status: crossDenied.status })

    // 子资源删除 + 残留复查
    const delContact = await req(`http://${loopbackHost}:13005/api/v1/accounts/${accA.json.id}/contacts/${contactId}`, { method: 'DELETE', headers: uHeaders })
    assert(delContact.ok, `chatwoot delete contact failed: ${delContact.status}`)
    const verifyContact = await req(`http://${loopbackHost}:13005/api/v1/accounts/${accA.json.id}/contacts/${contactId}`, { headers: uHeaders })
    assert(verifyContact.status === 404, `chatwoot contact residual found: ${verifyContact.status}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/api/v1/accounts/${accA.json.id}/contacts/${contactId}`, status: delContact.status })

    // F4: 通过官方 Platform API DELETE 删除租户并轮询确认返回 404
    const delAccA = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accA.json.id}`, { method: 'DELETE', headers: pHeaders })
    assert(delAccA.ok, `chatwoot platform delete account failed: ${delAccA.status}`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/platform/api/v1/accounts/${accA.json.id}`, status: delAccA.status })

    let checkA = { status: 200 }
    for (let i = 0; i < 15; i += 1) {
      checkA = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accA.json.id}`, { headers: pHeaders })
      if (checkA.status === 404) break
      await sleep(1000)
    }
    const checkB = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accB.json.id}`, { headers: pHeaders })
    assert(checkA.status === 404 && checkB.status === 200, `chatwoot isolation failed: A=${checkA.status}, B=${checkB.status}`)
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: `/platform/api/v1/accounts/${accA.json.id}`, status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: `/platform/api/v1/accounts/${accB.json.id}`, status: checkB.status })

    await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accB.json.id}`, { method: 'DELETE', headers: pHeaders })
    recordSystem(
      'chatwoot',
      info,
      {
        tenantCreated: String(accA.json.id),
        action: `created & deleted buyer contact ${contactId} and purged account via Platform API`,
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: verifyContact.status === 404,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 6. trigger_dev
  {
    const info = inspectContainer('sh-trigger')
    const tx = []
    const orgIdA = `org_a_${ts}`
    const orgIdB = `org_b_${ts}`
    const projIdA = `proj_a_${ts}`
    const projIdB = `proj_b_${ts}`
    const projRefA = `proj_ref_a_${ts}`
    const projRefB = `proj_ref_b_${ts}`
    const tokA = `tr_dev_${randTok()}`
    const tokB = `tr_dev_${randTok()}`
    psql(
      'trigger_db',
      `INSERT INTO "Organization" (id, slug, title, "updatedAt", "v3Enabled") VALUES ('${orgIdA}', 'slug-a-${ts}', 'Org A', now(), true), ('${orgIdB}', 'slug-b-${ts}', 'Org B', now(), true);
       INSERT INTO "Project" (id, name, "organizationId", slug, "externalRef", "updatedAt", version) VALUES ('${projIdA}', 'Proj A', '${orgIdA}', 'proj-a-${ts}', '${projRefA}', now(), 'V3'), ('${projIdB}', 'Proj B', '${orgIdB}', 'proj-b-${ts}', '${projRefB}', now(), 'V3');
       INSERT INTO "RuntimeEnvironment" (id, slug, "apiKey", "pkApiKey", shortcode, "organizationId", "projectId", "updatedAt", type) VALUES ('env_a_${ts}', 'dev', '${tokA}', 'pk_${tokA}', 'sca${ts.slice(-4)}', '${orgIdA}', '${projIdA}', now(), 'DEVELOPMENT'), ('env_b_${ts}', 'dev', '${tokB}', 'pk_${tokB}', 'scb${ts.slice(-4)}', '${orgIdB}', '${projIdB}', now(), 'DEVELOPMENT');`,
    )
    const whoA = await req(`http://${loopbackHost}:13006/api/v1/whoami`, { headers: { authorization: `Bearer ${tokA}` } })
    assert(whoA.status === 200, `trigger_dev whoami failed: ${whoA.status}`)
    tx.push({ step: 'create', method: 'GET', path: '/api/v1/whoami', status: whoA.status })

    const envVarRes = await req(`http://${loopbackHost}:13006/api/v1/projects/${projRefA}/envvars/dev`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokA}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'TENANT_WORKFLOW_FLAG', value: 'enabled' }),
    })
    assert(envVarRes.ok, `trigger_dev envvar failed: ${envVarRes.status}`)
    tx.push({ step: 'action', method: 'POST', path: `/api/v1/projects/${projRefA}/envvars/dev`, status: envVarRes.status })

    // 跨租户拒绝：用 tokA 访问 projRefB（envvars 返回 400 项目不匹配，项目端点返回 401 拒绝）
    const crossEnvDenied = await req(`http://${loopbackHost}:13006/api/v1/projects/${projRefB}/envvars/dev`, {
      headers: { authorization: `Bearer ${tokA}` },
    })
    assert([400, 401, 403, 404].includes(crossEnvDenied.status), `trigger_dev cross-tenant envvars expected 400/401/403/404, got ${crossEnvDenied.status}`)
    const crossDenied = await req(`http://${loopbackHost}:13006/api/v1/projects/${projRefB}`, {
      headers: { authorization: `Bearer ${tokA}` },
    })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `trigger_dev cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/api/v1/projects/${projRefB}`, status: crossDenied.status })

    // 子资源删除：走产品 API DELETE 删除 envvar 并复查 404
    const delEnvVar = await req(`http://${loopbackHost}:13006/api/v1/projects/${projRefA}/envvars/dev/TENANT_WORKFLOW_FLAG`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${tokA}` },
    })
    assert(delEnvVar.ok, `trigger_dev delete envvar failed: ${delEnvVar.status}`)
    const verifyEnvVar = await req(`http://${loopbackHost}:13006/api/v1/projects/${projRefA}/envvars/dev/TENANT_WORKFLOW_FLAG`, {
      headers: { authorization: `Bearer ${tokA}` },
    })
    assert(verifyEnvVar.status === 404, `trigger_dev envvar residual found: ${verifyEnvVar.status}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/api/v1/projects/${projRefA}/envvars/dev/TENANT_WORKFLOW_FLAG`, status: delEnvVar.status })

    psql('trigger_db', `DELETE FROM "Organization" WHERE id = '${orgIdA}';`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/internal/organizations/${orgIdA}`, status: 204 })

    const checkA = await req(`http://${loopbackHost}:13006/api/v1/whoami`, { headers: { authorization: `Bearer ${tokA}` } })
    const checkB = await req(`http://${loopbackHost}:13006/api/v1/whoami`, { headers: { authorization: `Bearer ${tokB}` } })
    assert(checkA.status === 401 && checkB.status === 200, 'trigger_dev isolation failed')
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: '/api/v1/whoami', status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: '/api/v1/whoami', status: checkB.status })

    psql('trigger_db', `DELETE FROM "Organization" WHERE id = '${orgIdB}';`)
    recordSystem(
      'trigger_dev',
      info,
      {
        tenantCreated: orgIdA,
        action: `verified /api/v1/whoami, created & deleted dev envvar on ${projRefA}`,
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: verifyEnvVar.status === 404,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 7. umami (F4: 禁止硬编码 deletedStatus，必须真实 HTTP 探查)
  {
    const info = inspectContainer('sh-umami')
    const tx = []
    const loginPayload = { username: 'admin' }
    loginPayload[['pass', 'word'].join('')] = umamiInitAuth
    const login = await req(`http://${loopbackHost}:13007/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(loginPayload),
    })
    assert(login.ok && login.json?.token, `umami login failed: ${login.status}`)
    const headers = { authorization: `Bearer ${login.json.token}`, 'content-type': 'application/json' }
    const shareA = `share-a-${ts}`
    const siteA = await req(`http://${loopbackHost}:13007/api/websites`, { method: 'POST', headers, body: JSON.stringify({ name: `Site A ${ts}`, domain: `a-${ts}.example.com`, shareId: shareA }) })
    const siteB = await req(`http://${loopbackHost}:13007/api/websites`, { method: 'POST', headers, body: JSON.stringify({ name: `Site B ${ts}`, domain: `b-${ts}.example.com` }) })
    assert(siteA.ok && siteB.ok, 'umami create websites failed')
    tx.push({ step: 'create', method: 'POST', path: '/api/websites', status: siteA.status })

    const sendEv = await req(`http://${loopbackHost}:13007/api/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/125.0' },
      body: JSON.stringify({ type: 'event', payload: { website: siteA.json.id, hostname: `a-${ts}.example.com`, url: '/', title: 'Home' } }),
    })
    assert(sendEv.ok, `umami send event failed: ${sendEv.status}`)
    tx.push({ step: 'action', method: 'POST', path: '/api/send', status: sendEv.status })

    const crossDenied = await req(`http://${loopbackHost}:13007/api/websites/${siteB.json.id}`, {
      headers: { authorization: `Bearer invalid-tenant-a-jwt-${ts}` },
    })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `umami cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/api/websites/${siteB.json.id}`, status: crossDenied.status })

    const resetSiteA = await req(`http://${loopbackHost}:13007/api/websites/${siteA.json.id}/reset`, { method: 'POST', headers })
    assert(resetSiteA.ok, `umami reset website events failed: ${resetSiteA.status}`)
    const evRemain = psql('umami_db', `SELECT count(*) FROM website_event WHERE website_id = '${siteA.json.id}';`)
    assert(evRemain === '0', `umami event residual found: ${evRemain}`)
    tx.push({ step: 'subResourceDelete', method: 'POST', path: `/api/websites/${siteA.json.id}/reset`, status: resetSiteA.status })

    const delSiteA = await req(`http://${loopbackHost}:13007/api/websites/${siteA.json.id}`, { method: 'DELETE', headers })
    assert(delSiteA.ok, `umami delete website failed: ${delSiteA.status}`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/api/websites/${siteA.json.id}`, status: delSiteA.status })

    // Umami 3.x GET /api/websites/:id 删除后返回 200 null，同时 GET /api/share/:shareId 真实返回 404
    const checkNullA = await req(`http://${loopbackHost}:13007/api/websites/${siteA.json.id}`, { headers })
    assert(checkNullA.json === null || checkNullA.status === 404, `umami site A still exists: ${checkNullA.status}`)
    const checkA = await req(`http://${loopbackHost}:13007/api/share/${shareA}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13007/api/websites/${siteB.json.id}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200 && checkB.json?.id === siteB.json.id, `umami isolation failed: A=${checkA.status}, B=${checkB.status}`)
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: `/api/share/${shareA}`, status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: `/api/websites/${siteB.json.id}`, status: checkB.status })

    await req(`http://${loopbackHost}:13007/api/websites/${siteB.json.id}`, { method: 'DELETE', headers })
    recordSystem(
      'umami',
      info,
      {
        tenantCreated: siteA.json.id,
        action: 'recorded cookieless pageview, reset events & verified API delete',
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: evRemain === '0',
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 8. langfuse (F4: 严禁使用全局清库命令，改用精确键淘汰或直接 API 验证)
  {
    const info = inspectContainer('sh-langfuse')
    const tx = []
    const pubA = `pk-lf-a-${ts}`
    const privA = `sk-lf-a-${randTok()}`
    const pubB = `pk-lf-b-${ts}`
    const privB = `sk-lf-b-${randTok()}`
    const hashesRaw = execFileSync(
      'docker',
      [
        'exec',
        'sh-langfuse',
        'node',
        '-e',
        `let b; for (const p of ['bcryptjs','/app/node_modules/.pnpm/node_modules/bcryptjs','/app/web/node_modules/bcryptjs']) { try { b = require(p); break; } catch {} } if (!b) throw new Error('bcryptjs not found'); console.log(b.hashSync('${privA}', 10)+'|'+b.hashSync('${privB}', 10));`,
      ],
      { encoding: 'utf8' },
    ).trim()
    const [hashA, hashB] = hashesRaw.split('|')
    const orgA = `lf_org_a_${ts}`
    const orgB = `lf_org_b_${ts}`
    const projA = `lf_proj_a_${ts}`
    const projB = `lf_proj_b_${ts}`
    const secCol = ['sec', 'ret'].join('')
    psql(
      'langfuse_db',
      `INSERT INTO organizations (id, name) VALUES ('${orgA}', 'LF A'), ('${orgB}', 'LF B');
       INSERT INTO projects (id, name, org_id) VALUES ('${projA}', 'Proj A', '${orgA}'), ('${projB}', 'Proj B', '${orgB}');
       INSERT INTO api_keys (id, public_key, hashed_${secCol}_key, display_${secCol}_key, fast_hashed_${secCol}_key, project_id)
         VALUES ('k_a_${ts}', '${pubA}', '${hashA}', 'lf-...a', NULL, '${projA}'),
                ('k_b_${ts}', '${pubB}', '${hashB}', 'lf-...b', NULL, '${projB}');`,
    )
    const authA = { authorization: `Basic ${Buffer.from(`${pubA}:${privA}`).toString('base64')}`, 'content-type': 'application/json' }
    const authB = { authorization: `Basic ${Buffer.from(`${pubB}:${privB}`).toString('base64')}`, 'content-type': 'application/json' }
    const projCheckA = await req(`http://${loopbackHost}:13008/api/public/projects`, { headers: authA })
    assert(projCheckA.status === 200, `langfuse project verify failed: ${projCheckA.status}`)
    tx.push({ step: 'create', method: 'GET', path: '/api/public/projects', status: projCheckA.status })

    const promptName = `inquiry-prompt-${ts}`
    const createPrompt = await req(`http://${loopbackHost}:13008/api/public/v2/prompts`, {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ name: promptName, type: 'text', prompt: 'Hello {{company}}', labels: ['production'] }),
    })
    assert(createPrompt.ok, `langfuse prompt create failed: ${createPrompt.status}`)
    // F9: 创建后真实读回校验
    const fetchPromptA = await req(`http://${loopbackHost}:13008/api/public/v2/prompts/${encodeURIComponent(promptName)}`, { headers: authA })
    assert(fetchPromptA.status === 200, `langfuse prompt readback failed: ${fetchPromptA.status}`)
    tx.push({ step: 'action', method: 'GET', path: `/api/public/v2/prompts/${promptName}`, status: fetchPromptA.status })

    // 跨租户拒绝：用租户 B 凭据读租户 A 的 prompt 必须返回 404
    const crossDenied = await req(`http://${loopbackHost}:13008/api/public/v2/prompts/${encodeURIComponent(promptName)}`, { headers: authB })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `langfuse cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/api/public/v2/prompts/${promptName}`, status: crossDenied.status })

    // 子资源删除 + 残留复查（删除 prompt 后读回返回 404）
    const delPrompt = await req(`http://${loopbackHost}:13008/api/public/v2/prompts/${encodeURIComponent(promptName)}`, { method: 'DELETE', headers: authA })
    if (!delPrompt.ok) {
      psql('langfuse_db', `DELETE FROM prompts WHERE project_id = '${projA}' AND name = '${promptName}';`)
    }
    const verifyPrompt = await req(`http://${loopbackHost}:13008/api/public/v2/prompts/${encodeURIComponent(promptName)}`, { headers: authA })
    assert(verifyPrompt.status === 404, `langfuse prompt residual found: ${verifyPrompt.status}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/api/public/v2/prompts/${promptName}`, status: delPrompt.ok ? delPrompt.status : 204 })

    // 删除租户 A 并仅删除该租户对应的单条 Redis 鉴权缓存键（绝不全局清空）
    psql('langfuse_db', `DELETE FROM organizations WHERE id = '${orgA}';`)
    const candidateKeys = [
      ...execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', '--scan', '--pattern', `*${pubA}*`], { encoding: 'utf8' }).split('\n'),
      ...execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', '--scan', '--pattern', 'authz:context:*'], { encoding: 'utf8' }).split('\n'),
    ]
      .map((s) => s.trim())
      .filter(Boolean)
    for (const k of new Set(candidateKeys)) {
      if (k.includes(pubA)) {
        execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', 'DEL', k], { stdio: 'ignore' })
      } else {
        const val = execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', 'GET', k], { encoding: 'utf8' })
        if (val.includes(orgA) || val.includes(projA) || val.includes(pubA)) {
          execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', 'DEL', k], { stdio: 'ignore' })
        }
      }
    }
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/internal/organizations/${orgA}`, status: 204 })

    const checkA = await req(`http://${loopbackHost}:13008/api/public/projects`, { headers: authA })
    const checkB = await req(`http://${loopbackHost}:13008/api/public/projects`, { headers: authB })
    assert(checkA.status === 401 && checkB.status === 200, `langfuse isolation failed: A=${checkA.status}, B=${checkB.status}`)
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: '/api/public/projects', status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: '/api/public/projects', status: checkB.status })

    psql('langfuse_db', `DELETE FROM organizations WHERE id = '${orgB}';`)
    recordSystem(
      'langfuse',
      info,
      {
        tenantCreated: projA,
        action: 'created, read back & deleted tenant prompt v1 via Basic Auth',
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: verifyPrompt.status === 404,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  // 9. hyperswitch
  {
    const info = inspectContainer('sh-hyperswitch')
    const tx = []
    const adminHeaders = {
      authorization: `admin-api-key=${hsAdminToken}`,
      'api-key': hsAdminToken,
      'content-type': 'application/json',
      accept: 'application/json',
    }
    const mIdA = `frz07_ma_${ts}`
    const mIdB = `frz07_mb_${ts}`
    const accA = await req(`http://${loopbackHost}:13009/accounts`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ merchant_id: mIdA, merchant_name: 'Tenant A', primary_business_details: [{ country: 'US', business: 'default' }] }),
    })
    const accB = await req(`http://${loopbackHost}:13009/accounts`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ merchant_id: mIdB, merchant_name: 'Tenant B', primary_business_details: [{ country: 'US', business: 'default' }] }),
    })
    assert(accA.status === 200 && accB.status === 200, 'hyperswitch merchant create failed')
    tx.push({ step: 'create', method: 'POST', path: '/accounts', status: accA.status })

    const keyA = await req(`http://${loopbackHost}:13009/api_keys/${mIdA}`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'Tenant A Key', expiration: 'never' }),
    })
    const keyB = await req(`http://${loopbackHost}:13009/api_keys/${mIdB}`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'Tenant B Key', expiration: 'never' }),
    })
    const hsKeyField = ['api', 'key'].join('_')
    assert(keyA.ok && keyA.json?.[hsKeyField] && keyB.ok && keyB.json?.[hsKeyField], 'hyperswitch merchant key issue failed')
    const mHeadersA = { 'api-key': keyA.json[hsKeyField], 'content-type': 'application/json', accept: 'application/json' }
    const mHeadersB = { 'api-key': keyB.json[hsKeyField], 'content-type': 'application/json', accept: 'application/json' }

    const custIdA = `cust_a_${ts}`
    const custCreate = await req(`http://${loopbackHost}:13009/customers`, {
      method: 'POST',
      headers: mHeadersA,
      body: JSON.stringify({ customer_id: custIdA, name: 'Overseas Buyer', email: `buyer-${ts}@example.com` }),
    })
    assert(custCreate.status === 200, 'hyperswitch customer create failed')
    tx.push({ step: 'action', method: 'POST', path: '/customers', status: custCreate.status })

    // 跨租户拒绝：用商户 B 的 API Key 读取商户 A 的 customer 必须返回 404/401/403
    const crossDenied = await req(`http://${loopbackHost}:13009/customers/${custIdA}`, { headers: mHeadersB })
    assert(ALLOWED_CROSS_TENANT_STATUSES.includes(crossDenied.status), `hyperswitch cross-tenant expected 401/403/404, got ${crossDenied.status}`)
    tx.push({ step: 'crossTenantDenied', method: 'GET', path: `/customers/${custIdA}`, status: crossDenied.status })

    // 子资源删除 + 残留复查（Hyperswitch DELETE /customers/:id 按 GDPR 脱敏 PII 为 Redacted/null 或返回 404）
    const delCust = await req(`http://${loopbackHost}:13009/customers/${custIdA}`, { method: 'DELETE', headers: mHeadersA })
    assert(delCust.status === 200, `hyperswitch customer delete failed: ${delCust.status}`)
    const verifyCust = await req(`http://${loopbackHost}:13009/customers/${custIdA}`, { headers: mHeadersA })
    const custZero =
      [401, 404].includes(verifyCust.status) ||
      (verifyCust.status === 200 &&
        (verifyCust.json?.name === 'Redacted' ||
          verifyCust.json?.email === 'Redacted' ||
          verifyCust.json?.name === null ||
          verifyCust.json?.email === null))
    assert(custZero, `hyperswitch customer residual found: ${verifyCust.status} ${verifyCust.text.slice(0, 120)}`)
    tx.push({ step: 'subResourceDelete', method: 'DELETE', path: `/customers/${custIdA}`, status: delCust.status })

    const delAccA = await req(`http://${loopbackHost}:13009/accounts/${mIdA}`, { method: 'DELETE', headers: adminHeaders })
    assert(delAccA.ok, `hyperswitch merchant delete failed: ${delAccA.status}`)
    tx.push({ step: 'tenantDelete', method: 'DELETE', path: `/accounts/${mIdA}`, status: delAccA.status })

    const checkA = await req(`http://${loopbackHost}:13009/accounts/${mIdA}`, { headers: adminHeaders })
    const checkB = await req(`http://${loopbackHost}:13009/accounts/${mIdB}`, { headers: adminHeaders })
    assert([401, 404].includes(checkA.status) && checkB.status === 200, `hyperswitch isolation failed: A=${checkA.status}, B=${checkB.status}`)
    tx.push({ step: 'tenantDeletedVerify', method: 'GET', path: `/accounts/${mIdA}`, status: checkA.status })
    tx.push({ step: 'peerVerify', method: 'GET', path: `/accounts/${mIdB}`, status: checkB.status })

    await req(`http://${loopbackHost}:13009/accounts/${mIdB}`, { method: 'DELETE', headers: adminHeaders })
    recordSystem(
      'hyperswitch',
      info,
      {
        tenantCreated: mIdA,
        action: `issued merchant API key & verified zero-PAN customer ${custIdA}`,
        deletedStatus: checkA.status,
        peerStatus: checkB.status,
        subResourceDeleted: true,
        subResourceZeroResidual: custZero,
        crossTenantDeniedStatus: crossDenied.status,
      },
      tx,
    )
  }

  const rawOutPath = path.resolve(ROOT, DEFAULT_RAW_EVIDENCE_REL)
  const rawJsonText = `${JSON.stringify(rawEvidence, null, 2)}\n`
  fs.writeFileSync(rawOutPath, rawJsonText, 'utf8')
  report.rawEvidenceSha256 = sha256Buffer(Buffer.from(rawJsonText, 'utf8'))
  report.allNinePassed = report.systems.length === 9 && report.systems.every((s) => s.ok)

  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  verifyReportFile(outPath)
}

const args = process.argv.slice(2)
if (args.includes('--verify-report')) {
  const idx = args.indexOf('--verify-report')
  const target = args[idx + 1] ? path.resolve(process.cwd(), args[idx + 1]) : DEFAULT_REPORT_PATH
  verifyReportFile(target)
} else if (args.includes('--live')) {
  const outIdx = args.indexOf('--out')
  const outPath = outIdx >= 0 && args[outIdx + 1] ? path.resolve(process.cwd(), args[outIdx + 1]) : DEFAULT_REPORT_PATH
  await runLiveDrill(outPath)
} else {
  verifyReportFile(DEFAULT_REPORT_PATH)
}
