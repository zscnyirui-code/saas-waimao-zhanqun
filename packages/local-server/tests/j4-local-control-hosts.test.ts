// J4-LOCAL-CONTROL-HOSTS · 独立验收：控制面的四个入口必须在启动时就能区分。
// 只使用公开集群入口和合成 Request；不监听端口，不请求外网。
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalClusterHostConfig, type LocalPlatformClusterDeps } from '../src/index.ts'

const keys = ['adminHost', 'opsHost', 'wwwHost', 'webhookHost'] as const
const defaults = {
  adminHost: 'admin.platform.local',
  opsHost: 'ops.platform.local',
  wwwHost: 'www.platform.local',
  webhookHost: 'webhooks.platform.local',
} as const

const network = vi.fn(() => {
  throw new Error('External network is not part of this fixture')
})

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  network.mockClear()
  vi.stubGlobal('fetch', network)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  expect(network).not.toHaveBeenCalled()
})

function rejected(deps: LocalPlatformClusterDeps): AppError {
  let error: unknown
  try {
    createLocalPlatformCluster(deps)
  } catch (err) {
    error = err
  }
  expect(error).toBeInstanceOf(AppError)
  expect((error as AppError).code).toBe('precondition_failed')
  return error as AppError
}

describe('J4 · 控制面主机名须在启动时规范化、判空和去重', () => {
  for (const key of keys) {
    for (const value of ['', ' \t ', '  ...  ']) {
      it(`拒绝 ${key} 规范化后为空：${JSON.stringify(value)}`, () => {
        rejected({ hosts: { [key]: value } })
      })
    }
  }

  for (const [index, first] of keys.entries()) {
    for (const second of keys.slice(index + 1)) {
      it(`${first} 与 ${second} 的覆盖值规范化后重合，拒绝且不回显配置`, () => {
        const err = rejected({ hosts: { [first]: '  Canary-364.Example.TEST... ', [second]: 'canary-364.example.test' } })
        expect(err.message.toLowerCase()).not.toContain('canary-364')
      })

      it(`${second} 不能覆盖未显式配置的 ${first} 默认值`, () => {
        const err = rejected({ hosts: { [second]: ` ${defaults[first].toUpperCase()}. ` } })
        expect(err.message.toLowerCase()).not.toContain(defaults[first])
      })
    }
  }

  it('原样相等时也须在读取注入的运行时之前拒绝', () => {
    const readRuntime = vi.fn((): never => {
      throw new Error('Lazy runtime must not be touched')
    })
    const err = rejected({
      hosts: { adminHost: 'same-364.test', webhookHost: 'same-364.test' },
      get runtime() {
        return readRuntime()
      },
    })
    expect(readRuntime).not.toHaveBeenCalled()
    expect(err.message.toLowerCase()).not.toContain('same-364')
  })

  it('生产构建缺少档位时沿用原有档位错误，优先于主机冲突', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', undefined)
    const err = rejected({ hosts: { adminHost: 'same-364.test', opsHost: 'same-364.test' } })
    expect(err.message).toContain('APP_PROFILE')
    expect(err.message).not.toContain('same-364')
  })
})

async function checkRouting(hosts: LocalClusterHostConfig | undefined, target: Required<LocalClusterHostConfig>) {
  const cluster = createLocalPlatformCluster({ hosts })
  const admin = await cluster.fetch(new Request(`https://${target.adminHost}/`))
  expect(admin.status).toBe(403)
  const ops = await cluster.fetch(new Request(`https://${target.opsHost}/`))
  expect(ops.status).toBe(404)
  expect(await ops.json()).toMatchObject({ error: { code: 'not_found', message: 'Ops endpoint not found' } })
  const web = await cluster.fetch(new Request(`https://${target.wwwHost}/en`))
  expect(web.status).toBe(200)
  expect(web.headers.get('content-type')).toContain('text/html')
  const hook = await cluster.fetch(new Request(`https://${target.webhookHost}/webhooks/email`))
  expect(hook.status).toBe(405)
  expect(await hook.json()).toMatchObject({ error: { code: 'invalid_input' } })
}

it('四个默认主机仍分别路由到原有入口', async () => {
  await checkRouting(undefined, defaults)
})

it('不同的合法覆盖值沿用大小写、首尾空格和末尾句点规范化，四个入口仍可用', async () => {
  await checkRouting(
    { adminHost: ' ADMIN.SAMPLE.TEST... ', opsHost: ' Ops.sample.test.', wwwHost: 'www.Sample.Test ', webhookHost: ' HOOK.sample.test..' },
    { adminHost: 'admin.sample.test', opsHost: 'ops.sample.test', wwwHost: 'www.sample.test', webhookHost: 'hook.sample.test' },
  )
})
