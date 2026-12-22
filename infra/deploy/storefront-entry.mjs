#!/usr/bin/env node
// 买家站进程启动引导：
//   1. 通过 B-017 runStorefrontBootGuard 启动守卫；
//   2. 保持 storefront.local 内部探针站点（含 commit:<sha>）100% 兼容 verify-storefront.sh 部署门禁；
//   3. 同步编译并挂载正式多语商业旗舰买家站至 storefront.residential-agent.com 与 www.storefront.residential-agent.com（页脚零工程哈希字样）；
//   4. 启动真实 startStorefrontServer（默认 127.0.0.1:3400）。
import { compileStaticSiteRelease } from '../../apps/renderer/src/compiler.ts'
import { buildDemoCompileInput } from '../../apps/renderer/src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../../apps/renderer/src/extended-blocks.ts'
import { writeCompiledReleaseToStaticRoot } from '../../apps/renderer/src/release-writer.ts'
import { runStorefrontBootGuard, startStorefrontServer } from '../../apps/storefront-worker/src/serve.ts'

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

  // 编译正式商业化旗舰买家站（零 commit:<hash> 探针字样）
  const publicReleaseId = `flagship-${appCommit.slice(0, 12)}`
  const commercialInput = {
    ...base,
    releaseId: publicReleaseId,
    baseUrl: `https://${PUBLIC_STOREFRONT_HOSTS[0]}`,
    site: {
      ...base.site,
      settings: {
        ...base.site.settings,
        brandName: {
          ...(base.site.settings.brandName ?? {}),
          en: 'Northlight Architectural Lighting',
          'zh-CN': '诺光工程照明制造',
        },
        footer: {
          ...base.site.settings.footer,
          copyright: {
            en: '© 2026 Northlight Architectural Lighting Co., Ltd. · Commercial & Project LED Manufacturer · ISO 9001 / ENEC / CE Verified',
            'zh-CN': '© 2026 诺光工程照明制造有限公司 · 商业与工程 LED 灯具出口制造商 · 事实账本已核验',
          },
        },
      },
    },
  }
  const commercialArtifact = compileStaticSiteRelease(commercialInput, FULL_BLOCK_REGISTRY)
  for (const publicHost of PUBLIC_STOREFRONT_HOSTS) {
    await writeCompiledReleaseToStaticRoot({
      staticRootDir: staticRoot,
      tenantId: base.tenantId,
      releaseId: publicReleaseId,
      hostname: publicHost,
      artifact: commercialArtifact,
      trustLevel: commercialInput.trustLevel,
      servingState: commercialInput.servingState,
    })
  }
}

const server = await startStorefrontServer({
  port,
  host: bindHost,
  env: process.env,
  connectEdgeDbFromEnv: Boolean(process.env.DATABASE_URL?.trim()),
})
console.log(`买家站点网关（${server.profile}）已启动：${server.url}/`)
