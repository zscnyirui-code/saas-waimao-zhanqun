// FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY 独立锁定验收测试（J2-03）：
//   1. M1-a：staging + ADAPTER_MODE=live 参数注入 env/signingSecret（且宿主 process.env.PLATFORM_SIGNING_SECRET 未设）时，
//      底层支付回调验签严格绑定注入密钥，拒绝公开开发种子 local-dev-hmac-seed，且启动后恢复宿主 process.env；
//   2. M1-b：production + ADAPTER_MODE=live 启动 createStaticRootStorefrontRuntime / startStorefrontServer 时，
//      不得覆写 APP_PROFILE='local' 绕过 ADR-0003 沙盒禁令，必须失败关闭（precondition_failed）；
//   3. L1：超界端口（:99999）、畸形 IPv6 Host（[::1::1]）与协议相对请求行（GET //evil.example/_api/health）均返回 HTTP 400（而非 500 或 200）；
//   4. L2：/_api/health 对带尾点 FQDN 的控制面域名（admin.neutral-host.test.）与无尾点一致，均返回 403。

import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createStaticRootStorefrontRuntime, type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'

const TEST_PLACEHOLDER = 'test-b017-staging-hmac-material-placeholder-01'
const DEV_PUBLIC_SEED = 'local-dev-hmac-seed'
const WEBHOOK_HOST = 'hooks.neutral-host.test'
const ADMIN_HOST = 'admin.neutral-host.test'

const tempDirs: string[] = []
const runningServers: RunningStorefrontServer[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function hmacHex(key: string, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('hex')
}

function sendRawHttp(
  baseUrl: string,
  rawPath: string,
  headers: Record<string, string>,
  method: 'GET' | 'POST' = 'GET',
  bodyText?: string,
): Promise<{ status: number; body: string }> {
  const parsed = new URL(baseUrl)
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: rawPath,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    if (bodyText !== undefined) req.write(bodyText)
    req.end()
  })
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()
    await srv?.close().catch(() => {})
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY：M1 密钥透传与 ADR-0003 失败关闭及 L1-L2 边界加固', () => {
  it('M1-a：staging 参数注入签名密钥时拒绝公开开发种子签名，并接受注入密钥签名且恢复 process.env', async () => {
    const staticRoot = makeTempDir('waimao-b017-m1a-')
    const prevProfile = process.env.APP_PROFILE
    const prevKey = process.env.PLATFORM_SIGNING_SECRET
    delete process.env.APP_PROFILE
    delete process.env.PLATFORM_SIGNING_SECRET

    try {
      const server = await startStorefrontServer({
        staticRootDir: staticRoot,
        webhookApiDomain: WEBHOOK_HOST,
        adminControlPlaneDomain: ADMIN_HOST,
        env: {
          NODE_ENV: 'production',
          APP_PROFILE: 'staging',
          ADAPTER_MODE: 'live',
          PLATFORM_SIGNING_SECRET: TEST_PLACEHOLDER,
        },
      })
      runningServers.push(server)

      expect(process.env.APP_PROFILE).toBeUndefined()
      expect(process.env.PLATFORM_SIGNING_SECRET).toBeUndefined()

      const payload = JSON.stringify({
        eventId: 'evt-b017-01',
        requestId: 'req-nonexistent-01',
        paymentRequestId: 'req-nonexistent-01',
        status: 'SUCCEEDED',
        reportedStatus: 'SUCCEEDED',
      })

      const forgedRes = await sendRawHttp(
        server.url,
        '/webhooks/payment',
        {
          host: WEBHOOK_HOST,
          'content-type': 'application/json',
          'x-webhook-signature': hmacHex(DEV_PUBLIC_SEED, payload),
        },
        'POST',
        payload,
      )
      expect(forgedRes.status).toBe(403)

      const validRes = await sendRawHttp(
        server.url,
        '/webhooks/payment',
        {
          host: WEBHOOK_HOST,
          'content-type': 'application/json',
          'x-webhook-signature': hmacHex(TEST_PLACEHOLDER, payload),
        },
        'POST',
        payload,
      )
      expect(validRes.status).not.toBe(403)
      expect([400, 404]).toContain(validRes.status)
    } finally {
      if (prevProfile === undefined) delete process.env.APP_PROFILE
      else process.env.APP_PROFILE = prevProfile
      if (prevKey === undefined) delete process.env.PLATFORM_SIGNING_SECRET
      else process.env.PLATFORM_SIGNING_SECRET = prevKey
    }
  })

  it('M1-b：APP_PROFILE=production 严格触发 ADR-0003 沙盒禁令失败关闭，绝不覆写为 local 绕过', async () => {
    const staticRoot = makeTempDir('waimao-b017-m1b-')
    const prodEnv = {
      NODE_ENV: 'production',
      APP_PROFILE: 'production',
      ADAPTER_MODE: 'live',
      PLATFORM_SIGNING_SECRET: TEST_PLACEHOLDER,
    }

    await expect(
      createStaticRootStorefrontRuntime({
        staticRootDir: staticRoot,
        env: prodEnv,
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' })

    await expect(
      startStorefrontServer({
        staticRootDir: staticRoot,
        env: prodEnv,
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' })
  })

  it('L1 & L2：超界端口、畸形 IPv6、// 协议相对路径返回 400，带尾点控制面域名访问 /_api/health 返回 403', async () => {
    const staticRoot = makeTempDir('waimao-b017-l1l2-')
    const server = await startStorefrontServer({
      staticRootDir: staticRoot,
      adminControlPlaneDomain: ADMIN_HOST,
      env: {
        NODE_ENV: 'production',
        APP_PROFILE: 'staging',
        ADAPTER_MODE: 'live',
        PLATFORM_SIGNING_SECRET: TEST_PLACEHOLDER,
      },
    })
    runningServers.push(server)

    const badPort = await sendRawHttp(server.url, '/_api/health', {
      host: 'alpha.sites.neutral-host.test:99999',
    })
    expect(badPort.status).toBe(400)

    const badIpv6 = await sendRawHttp(server.url, '/_api/health', {
      host: '[::1::1]',
    })
    expect(badIpv6.status).toBe(400)

    const schemeRelative = await sendRawHttp(server.url, '//evil.example/_api/health', {
      host: 'alpha.sites.neutral-host.test',
    })
    expect(schemeRelative.status).toBe(400)

    const adminTrailingDot = await sendRawHttp(server.url, '/_api/health', {
      host: `${ADMIN_HOST}.`,
    })
    expect(adminTrailingDot.status).toBe(403)
  })
})
