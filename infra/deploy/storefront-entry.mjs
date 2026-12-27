#!/usr/bin/env node
// 测试服买家站进程启动引导：
//   1. 先通过 B-017 runStorefrontBootGuard 启动守卫；
//   2. 若当前启动进程携带合法 40 位 APP_COMMIT，使用当前进程加载的编译器将同版测试探针站点原子编译发布到
//      STOREFRONT_STATIC_ROOT 下的 storefront.local 路由（页面底部印有当前进程运行版本 commit:<sha>），
//      确保部署核验经 nginx 从 storefront.local 读回的 HTML 只能来自本次已重启生效的进程与同版渲染器；
//   3. 编译公开示例站（storefront-sample.mjs：标明示例、没有询盘表单、引导注册）并挂载到
//      storefront.residential-agent.com 与 www.storefront.residential-agent.com（异常隔离，绝不阻塞边缘网关启动）；
//   4. 启动真实的 startStorefrontServer（默认 127.0.0.1:3400，按 Host 头托管 STOREFRONT_STATIC_ROOT 并接入 pgEdge 探库）。
import { compileStaticSiteRelease } from '../../apps/renderer/src/compiler.ts'
import { buildDemoCompileInput } from '../../apps/renderer/src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../../apps/renderer/src/extended-blocks.ts'
import { writeCompiledReleaseToStaticRoot } from '../../apps/renderer/src/release-writer.ts'
import { runStorefrontBootGuard, startStorefrontServer } from '../../apps/storefront-worker/src/serve.ts'
import { buildSampleCompileInput, compileSampleRelease } from './storefront-sample.mjs'

const SMOKE_HOSTNAME = 'storefront.local'
const PUBLIC_STOREFRONT_HOSTS = ['storefront.residential-agent.com', 'www.storefront.residential-agent.com']

runStorefrontBootGuard({
  nodeEnv: process.env.NODE_ENV,
  env: process.env,
  exit: (code) => process.exit(code),
  log: (msg) => console.error(msg),
})

const port = Number(process.argv[2] ?? process.env.PORT ?? 3400)
const bindHost = (process.env.HOST ?? '').trim() || '127.0.0.1'
const staticRoot = (process.env.STOREFRONT_STATIC_ROOT ?? '').trim()
const appCommit = (process.env.APP_COMMIT ?? '').trim().toLowerCase()

if (staticRoot && /^[0-9a-f]{40}$/.test(appCommit)) {
  const base = buildDemoCompileInput()
  const releaseId = `boot-${appCommit}`
  const smokeCompileInput = {
    ...base,
    releaseId,
    baseUrl: `http://${SMOKE_HOSTNAME}`,
    // as merchant sites: without it the server adds the human check on the way out and the page no longer matches the file on disk
    turnstileSiteKey: process.env.TURNSTILE_SITE_KEY?.trim() || undefined,
    site: {
      ...base.site,
      settings: {
        ...base.site.settings,
        footer: {
          ...base.site.settings.footer,
          copyright: {
            en: `Northlight Test Storefront · commit:${appCommit}`,
            'zh-CN': `诺光测试买家站 · commit:${appCommit}`,
          },
        },
      },
    },
  }
  const smokeArtifact = compileStaticSiteRelease(smokeCompileInput, FULL_BLOCK_REGISTRY)
  await writeCompiledReleaseToStaticRoot({
    staticRootDir: staticRoot,
    tenantId: base.tenantId,
    releaseId,
    hostname: SMOKE_HOSTNAME,
    artifact: smokeArtifact,
    trustLevel: smokeCompileInput.trustLevel,
    servingState: smokeCompileInput.servingState,
  })

  try {
    const publicReleaseId = `sample-${appCommit.slice(0, 12)}`
    const sampleInput = buildSampleCompileInput({ releaseId: publicReleaseId, baseUrl: `https://${PUBLIC_STOREFRONT_HOSTS[0]}` })
    const sampleArtifact = compileSampleRelease(sampleInput)
    for (const publicHost of PUBLIC_STOREFRONT_HOSTS) {
      await writeCompiledReleaseToStaticRoot({
        staticRootDir: staticRoot,
        tenantId: sampleInput.tenantId,
        releaseId: publicReleaseId,
        hostname: publicHost,
        artifact: sampleArtifact,
        trustLevel: sampleInput.trustLevel,
        servingState: sampleInput.servingState,
      })
    }
  } catch (err) {
    console.error('编译公开示例站静态产物异常（不影响边缘网关启动）：', err)
  }
}

const server = await startStorefrontServer({
  port,
  host: bindHost,
  env: process.env,
  connectEdgeDbFromEnv: Boolean(process.env.DATABASE_URL?.trim()),
})
console.log(`买家站点网关（${server.profile}）已启动：${server.url}/`)
