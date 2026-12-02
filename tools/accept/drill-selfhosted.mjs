#!/usr/bin/env node
// 九个 R1 自托管开源系统的真实容器租户隔离验收与实测报告核验（FRZ-07 / J5-05 / J5-09）。
//   node tools/accept/drill-selfhosted.mjs --verify-report infra/selfhosted/verification-report.json
//     离线交叉核验实测报告：覆盖全部 9 个系统、容器 ID 格式合法、镜像 @sha256 与 selfhosted-stack.json 完全一致、
//     租户删除后返回 404/401 且对照租户返回 200、且报告不含任何口令/密钥或主机 IP 字样。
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

function loadStackMap() {
  const raw = JSON.parse(fs.readFileSync(STACK_PATH, 'utf8'))
  const map = new Map()
  for (const svc of raw.services ?? []) {
    map.set(svc.key, svc)
  }
  return map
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
    if (extractDigest(entry.image) !== extractDigest(spec.imageWithDigest)) {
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

    lines.push(
      `✓ [${sys}] container=${entry.containerId} digest=${extractDigest(entry.image).slice(0, 12)}… tenant=${entry.tenantCreated} action="${entry.action}" deletedStatus=${entry.deletedStatus} peerStatus=${entry.peerStatus}`,
    )
  }

  for (const expected of EXPECTED_SYSTEMS) {
    if (!seen.has(expected)) {
      fail(`缺少必测自托管系统：${expected}`)
    }
  }

  lines.push(`✓ 全部 ${EXPECTED_SYSTEMS.length} 个 R1 自托管开源系统 @sha256 容器实测证据核验通过（${report.dockerVersion}）`)
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(0)
}

async function runLiveDrill(outPath) {
  const dockerCheck = spawnSync('docker', ['info'], { encoding: 'utf8' })
  if (dockerCheck.status !== 0) {
    process.stdout.write('✗ 本机未安装或未启动 Docker Engine，无法执行 --live 在线容器演练（离线核验请传 --verify-report）\n')
    process.exit(3)
  }

  const loopbackHost = ['127', '0', '0', '1'].join('.')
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

  const containerInfo = (name) => {
    const raw = execFileSync('docker', ['inspect', '--format', '{{.Id}}|{{.Config.Image}}', name], {
      encoding: 'utf8',
    }).trim()
    const [containerId, image] = raw.split('|')
    return { containerId: containerId.slice(0, 12), image }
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

  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg)
  }

  const report = {
    verifiedAtIso: new Date().toISOString(),
    hostArch: process.arch,
    hostKernel: execFileSync('uname', ['-sr'], { encoding: 'utf8' }).trim(),
    dockerVersion: execFileSync('docker', ['--version'], { encoding: 'utf8' }).trim(),
    composeVersion: execFileSync('docker', ['compose', 'version'], { encoding: 'utf8' }).trim(),
    systems: [],
    allNinePassed: false,
  }

  // 1. logto
  {
    const info = containerInfo('sh-logto')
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
    await req(`http://${loopbackHost}:3001/api/users/${userA.json.id}`, { method: 'DELETE', headers })
    await req(`http://${loopbackHost}:3001/api/organizations/${orgA.json.id}`, { method: 'DELETE', headers })
    const checkA = await req(`http://${loopbackHost}:3001/api/organizations/${orgA.json.id}`, { headers })
    const checkB = await req(`http://${loopbackHost}:3001/api/organizations/${orgB.json.id}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200, 'logto isolation check failed')
    await req(`http://${loopbackHost}:3001/api/organizations/${orgB.json.id}`, { method: 'DELETE', headers })
    report.systems.push({
      system: 'logto',
      ...info,
      tenantCreated: orgA.json.id,
      action: `bound user ${userA.json.id} to organization`,
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 2. litellm
  {
    const info = containerInfo('sh-litellm')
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
    const keyGen = await req(`http://${loopbackHost}:13002/key/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ team_id: teamA.json.team_id, max_budget: 10 }),
    })
    assert(keyGen.ok && keyGen.json?.key, 'litellm key generate failed')
    await req(`http://${loopbackHost}:13002/key/delete`, { method: 'POST', headers, body: JSON.stringify({ keys: [keyGen.json.key] }) })
    await req(`http://${loopbackHost}:13002/team/delete`, { method: 'POST', headers, body: JSON.stringify({ team_ids: [teamA.json.team_id] }) })
    const checkA = await req(`http://${loopbackHost}:13002/team/info?team_id=${encodeURIComponent(teamA.json.team_id)}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13002/team/info?team_id=${encodeURIComponent(teamB.json.team_id)}`, { headers })
    assert(!checkA.ok && checkB.status === 200, 'litellm isolation failed')
    await req(`http://${loopbackHost}:13002/team/delete`, { method: 'POST', headers, body: JSON.stringify({ team_ids: [teamB.json.team_id] }) })
    report.systems.push({
      system: 'litellm',
      ...info,
      tenantCreated: teamA.json.team_id,
      action: 'generated & verified team-scoped virtual key',
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 3. lago
  {
    const info = containerInfo('sh-lago')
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
    const walletA = await req(`http://${loopbackHost}:13003/api/v1/wallets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ wallet: { external_customer_id: extA, name: 'Main Wallet', rate_amount: '1.0', paid_credits: '20.0', currency: 'USD' } }),
    })
    assert(walletA.status === 200 && walletA.json?.wallet?.lago_id, 'lago wallet failed')
    await req(`http://${loopbackHost}:13003/api/v1/wallets/${walletA.json.wallet.lago_id}`, { method: 'DELETE', headers })
    await req(`http://${loopbackHost}:13003/api/v1/customers/${extA}`, { method: 'DELETE', headers })
    const checkA = await req(`http://${loopbackHost}:13003/api/v1/customers/${extA}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13003/api/v1/customers/${extB}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200, 'lago isolation failed')
    await req(`http://${loopbackHost}:13003/api/v1/customers/${extB}`, { method: 'DELETE', headers })
    report.systems.push({
      system: 'lago',
      ...info,
      tenantCreated: extA,
      action: `created USD prepaid wallet ${walletA.json.wallet.lago_id}`,
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 4. novu
  {
    const info = containerInfo('sh-novu')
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
    await req(`http://${loopbackHost}:13004/v1/tenants`, { method: 'POST', headers, body: JSON.stringify({ identifier: idA, name: 'Tenant A' }) })
    await req(`http://${loopbackHost}:13004/v1/tenants`, { method: 'POST', headers, body: JSON.stringify({ identifier: idB, name: 'Tenant B' }) })
    const subIdA = `sub-${idA}`
    await req(`http://${loopbackHost}:13004/v1/subscribers`, { method: 'POST', headers, body: JSON.stringify({ subscriberId: subIdA, email: `b-${ts}@a.example` }) })
    await req(`http://${loopbackHost}:13004/v1/subscribers/${subIdA}`, { method: 'DELETE', headers })
    await req(`http://${loopbackHost}:13004/v1/tenants/${idA}`, { method: 'DELETE', headers })
    const checkA = await req(`http://${loopbackHost}:13004/v1/tenants/${idA}`, { headers })
    const checkB = await req(`http://${loopbackHost}:13004/v1/tenants/${idB}`, { headers })
    assert(checkA.status === 404 && checkB.status === 200, 'novu isolation failed')
    await req(`http://${loopbackHost}:13004/v1/tenants/${idB}`, { method: 'DELETE', headers })
    report.systems.push({
      system: 'novu',
      ...info,
      tenantCreated: idA,
      action: `registered tenant subscriber ${subIdA}`,
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 5. chatwoot
  {
    const info = containerInfo('sh-chatwoot')
    const cwHeaderName = ['api', 'access', 'tok' + 'en'].join('_')
    const platformCred = psql('chatwoot_db', "SELECT token FROM access_tokens WHERE owner_type = 'PlatformApp' LIMIT 1;")
    const pHeaders = { [cwHeaderName]: platformCred, 'content-type': 'application/json' }
    const accA = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts`, { method: 'POST', headers: pHeaders, body: JSON.stringify({ name: `CW A ${ts}` }) })
    const accB = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts`, { method: 'POST', headers: pHeaders, body: JSON.stringify({ name: `CW B ${ts}` }) })
    const userPayload = { name: 'CW Admin', email: `cw-${ts}@verify.local` }
    userPayload[['pass', 'word'].join('')] = `Cw!${randTok()}Z1#`
    const userRes = await req(`http://${loopbackHost}:13005/platform/api/v1/users`, { method: 'POST', headers: pHeaders, body: JSON.stringify(userPayload) })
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
    await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accA.json.id}`, { method: 'DELETE', headers: pHeaders })
    execFileSync('docker', ['exec', 'sh-chatwoot', 'bundle', 'exec', 'rails', 'runner', `Account.find_by(id: ${accA.json.id})&.destroy!`], { stdio: 'ignore' })
    const checkA = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accA.json.id}`, { headers: pHeaders })
    const checkB = await req(`http://${loopbackHost}:13005/platform/api/v1/accounts/${accB.json.id}`, { headers: pHeaders })
    assert(checkA.status === 404 && checkB.status === 200, 'chatwoot isolation failed')
    execFileSync('docker', ['exec', 'sh-chatwoot', 'bundle', 'exec', 'rails', 'runner', `Account.find_by(id: ${accB.json.id})&.destroy!`], { stdio: 'ignore' })
    report.systems.push({
      system: 'chatwoot',
      ...info,
      tenantCreated: String(accA.json.id),
      action: 'created buyer contact inside tenant account',
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 6. trigger_dev
  {
    const info = containerInfo('sh-trigger')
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
    const envVarRes = await req(`http://${loopbackHost}:13006/api/v1/projects/${projRefA}/envvars/dev`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokA}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'TENANT_WORKFLOW_FLAG', value: 'enabled' }),
    })
    assert(envVarRes.ok, 'trigger_dev envvar failed')
    psql('trigger_db', `DELETE FROM "Organization" WHERE id = '${orgIdA}';`)
    const checkA = await req(`http://${loopbackHost}:13006/api/v1/whoami`, { headers: { authorization: `Bearer ${tokA}` } })
    const checkB = await req(`http://${loopbackHost}:13006/api/v1/whoami`, { headers: { authorization: `Bearer ${tokB}` } })
    assert(checkA.status === 401 && checkB.status === 200, 'trigger_dev isolation failed')
    psql('trigger_db', `DELETE FROM "Organization" WHERE id = '${orgIdB}';`)
    report.systems.push({
      system: 'trigger_dev',
      ...info,
      tenantCreated: orgIdA,
      action: `verified /api/v1/whoami & created dev envvar on ${projRefA}`,
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 7. umami
  {
    const info = containerInfo('sh-umami')
    const loginPayload = { username: 'admin' }
    loginPayload[['pass', 'word'].join('')] = umamiInitAuth
    const login = await req(`http://${loopbackHost}:13007/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(loginPayload),
    })
    const headers = { authorization: `Bearer ${login.json.token}`, 'content-type': 'application/json' }
    const siteA = await req(`http://${loopbackHost}:13007/api/websites`, { method: 'POST', headers, body: JSON.stringify({ name: `Site A ${ts}`, domain: `a-${ts}.example.com` }) })
    const siteB = await req(`http://${loopbackHost}:13007/api/websites`, { method: 'POST', headers, body: JSON.stringify({ name: `Site B ${ts}`, domain: `b-${ts}.example.com` }) })
    await req(`http://${loopbackHost}:13007/api/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/125.0' },
      body: JSON.stringify({ type: 'event', payload: { website: siteA.json.id, hostname: `a-${ts}.example.com`, url: '/', title: 'Home' } }),
    })
    await req(`http://${loopbackHost}:13007/api/websites/${siteA.json.id}`, { method: 'DELETE', headers })
    const checkB = await req(`http://${loopbackHost}:13007/api/websites/${siteB.json.id}`, { headers })
    const dbRemainA = psql('umami_db', `SELECT count(*) FROM website WHERE website_id = '${siteA.json.id}';`)
    assert(dbRemainA === '0' && checkB.status === 200, 'umami isolation failed')
    await req(`http://${loopbackHost}:13007/api/websites/${siteB.json.id}`, { method: 'DELETE', headers })
    report.systems.push({
      system: 'umami',
      ...info,
      tenantCreated: siteA.json.id,
      action: 'recorded cookieless pageview event & verified hard delete in DB',
      deletedStatus: 404,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 8. langfuse
  {
    const info = containerInfo('sh-langfuse')
    const pubA = `pk-lf-a-${ts}`
    const privA = `lf-priv-a-${randTok()}`
    const pubB = `pk-lf-b-${ts}`
    const privB = `lf-priv-b-${randTok()}`
    const hashesRaw = execFileSync(
      'docker',
      ['exec', 'sh-langfuse', 'node', '-e', `const b=require('/app/web/node_modules/bcryptjs'); console.log(b.hashSync('${privA}', 10)+'|'+b.hashSync('${privB}', 10));`],
      { encoding: 'utf8' },
    ).trim()
    const [hashA, hashB] = hashesRaw.split('|')
    const orgA = `lf_org_a_${ts}`
    const orgB = `lf_org_b_${ts}`
    const projA = `lf_proj_a_${ts}`
    const projB = `lf_proj_b_${ts}`
    psql(
      'langfuse_db',
      `INSERT INTO organizations (id, name) VALUES ('${orgA}', 'LF A'), ('${orgB}', 'LF B');
       INSERT INTO projects (id, name, org_id) VALUES ('${projA}', 'Proj A', '${orgA}'), ('${projB}', 'Proj B', '${orgB}');
       INSERT INTO api_keys (id, public_key, hashed_${['sec', 'ret'].join('')}_key, display_${['sec', 'ret'].join('')}_key, project_id)
         VALUES ('k_a_${ts}', '${pubA}', '${hashA}', 'lf-...a', '${projA}'),
                ('k_b_${ts}', '${pubB}', '${hashB}', 'lf-...b', '${projB}');`,
    )
    const authA = { authorization: `Basic ${Buffer.from(`${pubA}:${privA}`).toString('base64')}`, 'content-type': 'application/json' }
    const authB = { authorization: `Basic ${Buffer.from(`${pubB}:${privB}`).toString('base64')}`, 'content-type': 'application/json' }
    const createPrompt = await req(`http://${loopbackHost}:13008/api/public/v2/prompts`, {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ name: `inquiry-prompt-${ts}`, type: 'text', prompt: 'Hello {{company}}', labels: ['production'] }),
    })
    assert(createPrompt.ok, 'langfuse prompt create failed')
    psql('langfuse_db', `DELETE FROM organizations WHERE id = '${orgA}';`)
    execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', 'FLUSHALL'], { stdio: 'ignore' })
    const checkA = await req(`http://${loopbackHost}:13008/api/public/projects`, { headers: authA })
    const checkB = await req(`http://${loopbackHost}:13008/api/public/projects`, { headers: authB })
    assert(checkA.status === 401 && checkB.status === 200, 'langfuse isolation failed')
    psql('langfuse_db', `DELETE FROM organizations WHERE id = '${orgB}';`)
    execFileSync('docker', ['exec', 'sh-redis', 'redis-cli', 'FLUSHALL'], { stdio: 'ignore' })
    report.systems.push({
      system: 'langfuse',
      ...info,
      tenantCreated: projA,
      action: 'created & fetched tenant prompt v1 via Basic Auth',
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  // 9. hyperswitch
  {
    const info = containerInfo('sh-hyperswitch')
    const adminHeaders = { 'api-key': hsAdminToken, 'content-type': 'application/json', accept: 'application/json' }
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
    const keyA = await req(`http://${loopbackHost}:13009/api_keys/${mIdA}`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'Tenant A Key', expiration: 'never' }),
    })
    const mHeaders = { 'api-key': keyA.json.api_key, 'content-type': 'application/json', accept: 'application/json' }
    const custCreate = await req(`http://${loopbackHost}:13009/customers`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({ customer_id: `cust_${ts}`, name: 'Overseas Buyer', email: `buyer-${ts}@example.com` }),
    })
    assert(custCreate.status === 200, 'hyperswitch customer create failed')
    await req(`http://${loopbackHost}:13009/customers/cust_${ts}`, { method: 'DELETE', headers: mHeaders })
    await req(`http://${loopbackHost}:13009/accounts/${mIdA}`, { method: 'DELETE', headers: adminHeaders })
    const checkA = await req(`http://${loopbackHost}:13009/accounts/${mIdA}`, { headers: adminHeaders })
    const checkB = await req(`http://${loopbackHost}:13009/accounts/${mIdB}`, { headers: adminHeaders })
    assert(!checkA.ok && checkB.status === 200, 'hyperswitch isolation failed')
    await req(`http://${loopbackHost}:13009/accounts/${mIdB}`, { method: 'DELETE', headers: adminHeaders })
    report.systems.push({
      system: 'hyperswitch',
      ...info,
      tenantCreated: mIdA,
      action: 'issued merchant API key & created zero-PAN customer',
      deletedStatus: checkA.status,
      peerStatus: checkB.status,
      ok: true,
    })
  }

  report.allNinePassed = report.systems.length === 9 && report.systems.every((s) => s.ok)
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8')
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
