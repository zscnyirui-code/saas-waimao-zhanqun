// DEPLOY-ACCESS-GATE-PAGE 部署侧验收测试（所有者 2026-12-18 指示）：
// 官网 residential-agent.com / www. 对公众开放；admin. / ops. 仍要访问密码，但由应用内的访问密码网页把关，
// 不再弹浏览器 Basic Auth 框；按服务器地址访问的后台入口保持原有 Basic Auth（b024 锁定测试）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

/** 取出 server_name 精确匹配的全部 server 块 */
function blocks(text, serverName) {
  const out = []
  const re = /server\s*\{/g
  let m
  while ((m = re.exec(text))) {
    let depth = 1
    let i = re.lastIndex
    while (depth > 0 && i < text.length) {
      if (text[i] === '{') depth++
      else if (text[i] === '}') depth--
      i++
    }
    const body = text.slice(m.index, i)
    const sn = body.match(/server_name\s+([^;]+);/)?.[1].trim()
    if (sn === serverName) out.push(body)
  }
  return out
}

for (const file of ['infra/deploy/server-init.sh', 'infra/deploy/nginx-residential-agent.conf']) {
  test(`${file}：官网对公众开放，不套 Basic Auth`, () => {
    const official = blocks(read(file), 'residential-agent.com www.residential-agent.com').filter((b) => b.includes('proxy_pass'))
    assert.ok(official.length >= 1, '应有官网反代块')
    for (const b of official) {
      assert.match(b, /auth_basic\s+off;/)
      assert.doesNotMatch(b, /auth_basic_user_file/)
      assert.match(b, /proxy_pass http:\/\/127\.0\.0\.1:3200;/)
    }
  })

  test(`${file}：admin. / ops. 不再弹浏览器密码框，改由应用内访问密码页把关`, () => {
    for (const [host, port] of [
      ['admin.residential-agent.com', 3100],
      ['ops.residential-agent.com', 3300],
    ]) {
      const bs = blocks(read(file), host).filter((b) => b.includes('proxy_pass'))
      assert.ok(bs.length >= 1, `应有 ${host} 反代块`)
      for (const b of bs) {
        assert.match(b, /auth_basic\s+off;/)
        assert.doesNotMatch(b, /auth_basic_user_file/)
        assert.match(b, new RegExp(`proxy_pass http://127\\.0\\.0\\.1:${port};`))
        assert.match(b, /proxy_set_header\s+X-Forwarded-Proto\s+\$scheme;/)
      }
    }
  })
}

test('server-init.sh：按服务器地址访问的后台入口仍保留 Basic Auth', () => {
  const init = read('infra/deploy/server-init.sh')
  assert.match(init, /__ADMIN_SERVER_NAMES__[\s\S]*?auth_basic\s+"waimao test";/)
})

for (const launcher of ['infra/deploy/run-admin.mjs', 'infra/deploy/run-ops.mjs']) {
  test(`${launcher}：从 site-password.txt 读访问密码交给应用，不打印密码`, () => {
    const src = read(launcher)
    assert.match(src, /site-password\.txt/)
    assert.match(src, /ACCESS_GATE_PASSWORD/)
    assert.doesNotMatch(src, /console\.(log|error|info)\([^)]*accessPassword/)
  })
}

test('admin 与 ops 的 proxy.ts 都先过访问密码网关', () => {
  for (const app of ['admin', 'ops']) {
    const src = read(`apps/${app}/src/proxy.ts`)
    assert.match(src, /from '@platform\/access-gate'/)
    assert.match(src, /accessGate\(/)
    assert.match(src, /process\.env\.ACCESS_GATE_PASSWORD/)
    const pkg = JSON.parse(read(`apps/${app}/package.json`))
    assert.equal(pkg.dependencies['@platform/access-gate'], 'workspace:*')
  }
})
