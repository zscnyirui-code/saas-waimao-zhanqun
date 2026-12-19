// B024-STOREFRONT-SYSTEMD-MOUNT（J2-03 测试先行）：验证测试服 waimao-storefront.service 挂载、INIT_VERSION=6、
// 五服务回环端口零冲突（admin:3100、www:3200、ops:3300、storefront:3400、stack:4000）、
// 三段式 Nginx 域名分流（后台保留 Basic Auth、测试买家域免后台登录直达 3400、未知域边缘 421 拦截不进应用）、
// run-storefront.mjs 最小权限 app_login_edge 角色与运行版本固化，以及 verify-storefront.sh 实际读回同版页面核验运行版本（绝不以入参 SHA 替代）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { compileStaticSiteRelease } from '../../../apps/renderer/src/compiler.ts'
import { buildDemoCompileInput } from '../../../apps/renderer/src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../../../apps/renderer/src/extended-blocks.ts'
import { writeCompiledReleaseToStaticRoot } from '../../../apps/renderer/src/release-writer.ts'
import { startStorefrontServer } from '../../../apps/storefront-worker/src/serve.ts'
import { verifyStorefrontReceipt } from '../../../infra/deploy/verify-storefront-receipt.mjs'

const ROOT = resolve(import.meta.dirname, '../../..')
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8')

function extractWaimaoSiteHeredoc(script) {
  const marker = 'cat >"$NGINX_TMP" <<\'NGINX\'\n'
  const start = script.indexOf(marker)
  assert.notEqual(start, -1, 'server-init.sh 必须通过 NGINX_TMP heredoc 生成 /etc/nginx/sites-available/waimao')
  const rest = script.slice(start + marker.length)
  const end = rest.indexOf('\nNGINX\n')
  assert.notEqual(end, -1, '未找到 NGINX heredoc 结束标记')
  return rest.slice(0, end)
}

function extractNginxServerBlocks(script) {
  const blocks = []
  const lines = script.split('\n')
  let cur = null
  let depth = 0
  for (const line of lines) {
    if (cur === null && /^server\s*\{\s*$/.test(line)) {
      cur = [line]
      depth = 1
      continue
    }
    if (cur !== null) {
      cur.push(line)
      for (const ch of line) {
        if (ch === '{') depth += 1
        else if (ch === '}') depth -= 1
      }
      if (depth === 0) {
        blocks.push(cur.join('\n'))
        cur = null
      }
    }
  }
  return blocks
}

function spawnAsync(command, args, opts) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, opts)
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', rejectPromise)
    child.on('close', (status) => {
      resolvePromise({ status, stdout, stderr })
    })
  })
}

test('B-024(1): server-init.sh 升级至 INIT_VERSION=6，五服务端口零冲突，配置三段式 Nginx 分流（后台保留认证、买家域免后台登录直达 3400、未知域 default_server 421 不进应用）', () => {
  const init = readText('infra/deploy/server-init.sh')
  const ver = init.match(/^INIT_VERSION=(\d+)$/m)?.[1]
  assert.equal(ver, '6', 'server-init.sh 必须将 INIT_VERSION 升级为 6（区分 V5 三端与 V6 四应用+数据库）')
  assert.match(init, /storefront-static/, 'server-init.sh 必须初始化 /srv/waimao/storefront-static 静态产物目录')
  assert.match(init, /waimao-www\.service/, 'server-init.sh 必须保留 waimao-www.service（3200）')
  assert.match(init, /waimao-ops\.service/, 'server-init.sh 必须保留 waimao-ops.service（3300）')
  assert.match(init, /waimao-storefront\.service/, 'server-init.sh 必须安装并启用 waimao-storefront.service（3400）')
  assert.match(init, /PartOf=waimao-admin\.service/, '从属服务必须声明 PartOf=waimao-admin.service 随后台同步重启')
  assert.match(init, /^Wants=.*\bwaimao-stack\.service\b.*\bwaimao-storefront\.service\b/m, 'waimao-admin.service 必须声明 Wants 拉起买家站服务')
  assert.match(init, /ExecStart=\/usr\/bin\/env node infra\/deploy\/run-storefront\.mjs/, 'waimao-storefront 必须通过 run-storefront.mjs 启动')

  const waimaoConf = extractWaimaoSiteHeredoc(init)
  const blocks = extractNginxServerBlocks(waimaoConf)
  assert.equal(blocks.length, 3, '/etc/nginx/sites-available/waimao 必须恰好包含 3 个 server 块（未知域拦截块 + 后台认证块 + 买家公开块）')

  const defaultBlock = blocks.find((b) => /default_server/.test(b))
  const adminBlock = blocks.find((b) => /127\.0\.0\.1:3100/.test(b))
  const buyerBlock = blocks.find((b) => /127\.0\.0\.1:3400/.test(b))
  assert.ok(defaultBlock, '必须存在 default_server 未知域兜底 server 块')
  assert.ok(adminBlock, '必须存在转发 127.0.0.1:3100 的后台 server 块')
  assert.ok(buyerBlock, '必须存在转发 127.0.0.1:3400 的买家域 server 块（与 www:3200、ops:3300 零冲突）')

  // 1) 未知域 default_server 必须在边缘直接拒绝，不套后台登录也不转发任何应用
  assert.doesNotMatch(defaultBlock, /proxy_pass/, '未知域 default_server 不得 proxy_pass 到后台或买家应用')
  assert.match(defaultBlock, /return\s+421\b/, '未知域 default_server 必须在边缘直接返回 421')
  assert.doesNotMatch(defaultBlock, /waimao\.htpasswd/, '未知域 default_server 不得挂载后台密码文件')

  // 2) 后台块保留 Basic Auth 登录保护与显式后台域名/DEPLOY_HOST，不再充当 default_server
  assert.doesNotMatch(adminBlock, /default_server/, '后台 server 块不得再作为未知 Host 的 default_server 兜底')
  assert.match(adminBlock, /server_name\s+__ADMIN_SERVER_NAMES__;/, '后台 server 块必须绑定显式后台域名与主机地址清单')
  assert.match(adminBlock, /auth_basic\s+"waimao test";/, '后台 server 块必须保留 Basic Auth')
  assert.match(adminBlock, /auth_basic_user_file\s+\/etc\/nginx\/waimao\.htpasswd;/, '后台 server 块必须保留 waimao.htpasswd')

  // 3) 买家域块必须关闭 auth_basic，严禁引用后台密码文件，且只转发 127.0.0.1:3400
  assert.doesNotMatch(buyerBlock, /default_server/, '买家 server 块不得作为 default_server')
  assert.match(buyerBlock, /server_name\s+__STOREFRONT_SERVER_NAMES__;/, '买家 server 块必须绑定已批准的买家域名清单')
  assert.match(buyerBlock, /auth_basic\s+off;/, '买家域必须显式关闭 auth_basic（买家入口不套后台登录）')
  assert.doesNotMatch(buyerBlock, /waimao\.htpasswd/, '买家域严禁引用后台密码文件 waimao.htpasswd')
  assert.doesNotMatch(buyerBlock, /127\.0\.0\.1:3[123]00/, '买家域严禁转发至后台 3100、官网 3200 或运营台 3300 端口')

  // deploy-init.yml 透传 DEPLOY_HOST，README 说明 INIT_VERSION 5 -> 6 暂停窗口与恢复办法
  const deployInitYml = readText('.github/workflows/deploy-init.yml')
  assert.match(deployInitYml, /DEPLOY_HOST=\$DEPLOY_HOST/, 'deploy-init.yml 必须向 server-init.sh 透传 DEPLOY_HOST')
  const readme = readText('infra/deploy/README.md')
  assert.match(readme, /自动部署暂停窗口/, 'infra/deploy/README.md 必须明确说明 INIT_VERSION 提升后的自动部署暂停窗口与恢复办法')
})

test('B-024(2): run-storefront.mjs 严格执行 APP_PROFILE=local 启动前守卫、监听 127.0.0.1:3400、使用 app_login_edge 角色、剥离高权变量并固化 .release-commit', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'storefront-launcher-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (rel, body) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body)
  }
  const copy = (rel) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    copyFileSync(join(ROOT, rel), full)
  }

  copy('infra/deploy/run-storefront.mjs')
  copy('tools/dev/app-env.mjs')
  mkdirSync(join(dir, 'static-root'), { recursive: true })
  const expectedSha = 'a1b2c3d4'.repeat(5)
  put('.release-commit', `${expectedSha}\n`)
  put(
    '.data/secrets.json',
    JSON.stringify({
      pg_edge_password: 'test_fake_edge_pw',
      session_secret: 'test_fake_session_secret_0000000000000000',
      field_encryption_key: 'test_fake_field_key_00000000000000000000',
    }),
  )
  put('apps/storefront-worker/src/serve.ts', '// stub presence check\n')
  put(
    'infra/deploy/storefront-entry.mjs',
    `
    import fs from 'node:fs'
    const keys = ['APP_PROFILE', 'NODE_ENV', 'HOST', 'PORT', 'DB_ENTRY', 'DATABASE_URL', 'STOREFRONT_SERVER_MODE', 'STOREFRONT_STATIC_ROOT', 'APP_COMMIT', 'DATABASE_OWNER_URL', 'PGPASSWORD']
    const picked = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
    fs.writeFileSync('launched.json', JSON.stringify({ argv: process.argv.slice(2), picked }))
    `,
  )

  // 未显式设置 APP_PROFILE=local 时必须在读密钥前拒绝启动
  const bad = spawnSync(process.execPath, ['infra/deploy/run-storefront.mjs'], {
    cwd: dir,
    env: { HOME: dir, PATH: process.env.PATH, NODE_ENV: 'production' },
    encoding: 'utf8',
  })
  assert.notEqual(bad.status, 0)
  assert.equal(existsSync(join(dir, 'launched.json')), false)

  // 显式 APP_PROFILE=local 时使用 app_login_edge、默认端口 3400、固化 .release-commit 且覆盖外部伪造 APP_COMMIT
  const good = spawnSync(process.execPath, ['infra/deploy/run-storefront.mjs'], {
    cwd: dir,
    env: {
      HOME: dir,
      PATH: process.env.PATH,
      APP_PROFILE: 'local',
      APP_COMMIT: 'f'.repeat(40),
      STOREFRONT_STATIC_ROOT: join(dir, 'static-root'),
      DATABASE_OWNER_URL: 'must-strip-owner',
      PGPASSWORD: 'must-strip-pgpassword',
    },
    encoding: 'utf8',
  })
  assert.equal(good.status, 0, good.stderr + good.stdout)
  const launched = JSON.parse(readFileSync(join(dir, 'launched.json'), 'utf8'))
  assert.equal(launched.picked.APP_PROFILE, 'local')
  assert.equal(launched.picked.NODE_ENV, 'production')
  assert.equal(launched.picked.HOST, '127.0.0.1')
  assert.equal(launched.picked.PORT, '3400')
  assert.equal(launched.picked.DB_ENTRY, 'edge')
  assert.equal(launched.picked.STOREFRONT_SERVER_MODE, 'live')
  assert.equal(launched.picked.STOREFRONT_STATIC_ROOT, join(dir, 'static-root'))
  assert.equal(launched.picked.APP_COMMIT, expectedSha)
  assert.match(launched.picked.DATABASE_URL, /^postgres:\/\/app_login_edge:test_fake_edge_pw@127\.0\.0\.1:54329\/platform$/)
  assert.equal(launched.picked.DATABASE_OWNER_URL, undefined)
  assert.equal(launched.picked.PGPASSWORD, undefined)
})

test('B-024(3): verify-storefront.sh 经三段式反代实测买家域同版页面与运行版本，拒绝旧运行版本（入参 SHA 不能替代）、买家域误套 401、后台缺 401 及未知域进应用', async (t) => {
  const wf = readText('.github/workflows/deploy.yml')
  assert.match(wf, /verify-storefront\.sh/, 'deploy.yml 必须调用 infra/deploy/verify-storefront.sh')
  assert.match(wf, /verify-storefront-receipt\.mjs/, 'deploy.yml 必须调用 verify-storefront-receipt.mjs 核验回执')
  for (const sh of ['infra/deploy/server-init.sh', 'infra/deploy/verify-storefront.sh']) {
    const checkSyntax = spawnSync('bash', ['-n', join(ROOT, sh)], { encoding: 'utf8' })
    assert.equal(checkSyntax.status, 0, checkSyntax.stderr)
  }

  const staticRoot = mkdtempSync(join(tmpdir(), 'b024-static-root-'))
  t.after(() => rmSync(staticRoot, { recursive: true, force: true }))

  const bootedSha = '1234abcd'.repeat(5)
  const staleCandidateSha = '9999eeee'.repeat(5)

  // 按 storefront-entry.mjs 同一逻辑用当前编译器发布带进程运行版本水印的 storefront.local 页面
  const base = buildDemoCompileInput()
  const releaseId = `boot-${bootedSha}`
  const compileInput = {
    ...base,
    releaseId,
    baseUrl: 'http://storefront.local',
    site: {
      ...base.site,
      settings: {
        ...base.site.settings,
        footer: {
          ...base.site.settings.footer,
          copyright: {
            en: `Northlight Test Storefront · commit:${bootedSha}`,
            'zh-CN': `诺光测试买家站 · commit:${bootedSha}`,
          },
        },
      },
    },
  }
  const artifact = compileStaticSiteRelease(compileInput, FULL_BLOCK_REGISTRY)
  await writeCompiledReleaseToStaticRoot({
    staticRootDir: staticRoot,
    tenantId: base.tenantId,
    releaseId,
    hostname: 'storefront.local',
    artifact,
    trustLevel: compileInput.trustLevel,
    servingState: compileInput.servingState,
  })

  let dbHealthy = true
  const mockEdgeDb = {
    roles: ['app_public'],
    async asPublic(_ctx, fn) {
      if (!dbHealthy) throw new Error('edge db down')
      return fn({ query: async () => ({ rows: [{ ok: 1 }] }) })
    },
  }

  const sfServer = await startStorefrontServer({
    port: 0,
    host: '127.0.0.1',
    staticRootDir: staticRoot,
    env: {
      APP_PROFILE: 'local',
      NODE_ENV: 'production',
      STOREFRONT_SERVER_MODE: 'live',
      STOREFRONT_STATIC_ROOT: staticRoot,
    },
    pgEdge: { edgeDb: mockEdgeDb },
  })
  t.after(() => sfServer.close())

  // 本地模拟 server-init.sh 生成的三段式 Nginx Host 路由网关，支持注入故障模式验证 verify-storefront.sh 失败关闭
  let faultMode = 'none'
  const proxy = createServer((req, res) => {
    const host = String(req.headers.host ?? '')
      .split(':', 1)[0]
      .trim()
      .toLowerCase()
    const isAdminHost = ['127.0.0.1', 'localhost', 'admin.neutral-host.test', 'admin.local'].includes(host)
    const isBuyerHost =
      host === 'storefront.local' || host.endsWith('.sites.neutral-host.test') || host.endsWith('.site.local') || host.endsWith('.preview.local')

    if (isAdminHost) {
      if (faultMode === 'admin_open') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('admin leaked without auth')
        return
      }
      res.writeHead(401, { 'www-authenticate': 'Basic realm="waimao test"' })
      res.end('Unauthorized')
      return
    }

    if (isBuyerHost) {
      if (faultMode === 'buyer_auth_basic') {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="waimao test"' })
        res.end('Unauthorized')
        return
      }
      const upstream = httpRequest(
        {
          hostname: '127.0.0.1',
          port: sfServer.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers)
          upRes.pipe(res)
        },
      )
      req.pipe(upstream)
      return
    }

    // 未知 Host：正常模式下边缘直接返回 421，故障模式下模拟误落入后台 401
    if (faultMode === 'unknown_falls_to_admin') {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="waimao test"' })
      res.end('Unauthorized')
      return
    }
    res.writeHead(421, {
      'content-type': 'text/plain',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end('Unconfigured host\n')
  })

  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  t.after(() => proxy.close())
  const proxyPort = proxy.address().port
  const origin = `http://127.0.0.1:${proxyPort}`

  const runVerify = (targetSha) =>
    spawnAsync('bash', [join(ROOT, 'infra/deploy/verify-storefront.sh'), targetSha], {
      cwd: ROOT,
      env: {
        ...process.env,
        STOREFRONT_STATIC_ROOT: staticRoot,
        STOREFRONT_VERIFY_ORIGIN: origin,
      },
    })

  // 1) 正例：买家域匿名直达并读回同版页面与实际运行版本 bootedSha，后台 401，未知域 421 -> 五行回执通过核验
  const okRun = await runVerify(bootedSha)
  assert.equal(okRun.status, 0, okRun.stderr)
  const verifiedText = verifyStorefrontReceipt(okRun.stdout, bootedSha)
  assert.match(verifiedText, new RegExp(`买家站运行版本：${bootedSha}`))

  // 2) 反例 A（关键红线）：传入新候选 SHA，但线上买家站仍服务旧版本 bootedSha -> 必须失败关闭，绝不能拿入参 SHA 冒充运行版本
  const staleRun = await runVerify(staleCandidateSha)
  assert.notEqual(staleRun.status, 0, '线上运行版本与传入目标 SHA 不一致时必须拒绝通过')
  assert.equal(staleRun.stdout.trim(), '', '失败时不得输出成功回执到 stdout')

  // 3) 反例 B：买家域误套后台 401 Basic Auth -> 必须拒绝
  faultMode = 'buyer_auth_basic'
  const buyerAuthRun = await runVerify(bootedSha)
  assert.notEqual(buyerAuthRun.status, 0, '买家域被套用 401 Basic Auth 时必须拒绝')

  // 4) 反例 C：后台域丢失匿名 401 保护 -> 必须拒绝
  faultMode = 'admin_open'
  const adminOpenRun = await runVerify(bootedSha)
  assert.notEqual(adminOpenRun.status, 0, '后台域未返回 401 时必须拒绝')

  // 5) 反例 D：未知域落入后台或应用（非 421） -> 必须拒绝
  faultMode = 'unknown_falls_to_admin'
  const unknownLeakRun = await runVerify(bootedSha)
  assert.notEqual(unknownLeakRun.status, 0, '未知域未在边缘以 421 拦截时必须拒绝')

  // 6) 反例 E：买家站 pgEdge 断连返回 503 -> 必须拒绝
  faultMode = 'none'
  dbHealthy = false
  const dbDownRun = await runVerify(bootedSha)
  assert.notEqual(dbDownRun.status, 0, '买家站 /_api/health 返回 503 时必须拒绝')
})
