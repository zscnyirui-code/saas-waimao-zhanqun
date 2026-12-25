// 未知法律文档与未发布版本号必须在代理层就返回 404：根级 loading.tsx 使页面内 notFound() 只能得到 HTTP 200。
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { proxy } from '../src/proxy'

const run = (path: string) => proxy(new NextRequest(`http://www.example.invalid${path}`)).headers.get('x-middleware-rewrite')

describe('/legal 未知地址的 404 守卫', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('未知文档、多段路径与未发布版本改写到 404；已发布文档与版本放行', () => {
    vi.stubEnv('WWW_APPROVED_LEGAL_VERSIONS', JSON.stringify({ terms: ['v2.0'] }))
    for (const path of ['/legal/nope', '/legal/terms/x', '/legal/terms?version=v9', '/legal?version=v9', '/legal/ai?version=v2.0']) {
      expect(run(path), path).toContain('/__www_status_incident_not_found__')
    }
    for (const path of ['/legal', '/legal/terms', '/legal/privacy', '/legal/dpa', '/legal/ai', '/legal/aup', '/legal/terms?version=v2.0']) {
      expect(run(path), path).toBeNull()
    }
  })
})
