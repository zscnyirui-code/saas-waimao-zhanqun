#!/usr/bin/env node
// 测试服买家站进程启动引导：
//   1. 先通过 B-017 runStorefrontBootGuard 启动守卫；
//   2. 若当前启动进程携带合法 40 位 APP_COMMIT，使用当前进程加载的编译器将同版测试探针站点原子编译发布到
//      STOREFRONT_STATIC_ROOT 下的 storefront.local 路由（页面底部印有当前进程运行版本 commit:<sha>），
//      确保部署核验经 nginx 从 storefront.local 读回的 HTML 只能来自本次已重启生效的进程与同版渲染器；
//   3. 同步编译并挂载正式多语商业旗舰买家站至 storefront.residential-agent.com 与 www.storefront.residential-agent.com
//      （使用 T1 可索引信任等级、正式商业主文案与联系邮箱，零演示占位与工程哈希字样，且异常隔离绝不阻塞边缘网关启动）；
//   4. 启动真实的 startStorefrontServer（默认 127.0.0.1:3400，按 Host 头托管 STOREFRONT_STATIC_ROOT 并接入 pgEdge 探库）。
import { compileStaticSiteRelease } from '../../apps/renderer/src/compiler.ts'
import { buildDemoCompileInput } from '../../apps/renderer/src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../../apps/renderer/src/extended-blocks.ts'
import { writeCompiledReleaseToStaticRoot } from '../../apps/renderer/src/release-writer.ts'
import { runStorefrontBootGuard, startStorefrontServer } from '../../apps/storefront-worker/src/serve.ts'

const SMOKE_HOSTNAME = 'storefront.local'
const PUBLIC_STOREFRONT_HOSTS = ['storefront.residential-agent.com', 'www.storefront.residential-agent.com']

function buildFlagshipPages(basePages) {
  return basePages.map((page) => {
    if (page.type === 'HOME') {
      const enLoc = page.document.locales.en
      const zhLoc = page.document.locales['zh-CN']
      const patchHero = (loc, headline, subheadline) => ({
        ...loc,
        content: loc.content.map((block) =>
          block.type === 'Hero'
            ? {
                ...block,
                props: {
                  ...block.props,
                  headline,
                  subheadline,
                },
              }
            : block,
        ),
      })
      return {
        ...page,
        document: {
          ...page.document,
          locales: {
            ...page.document.locales,
            en: patchHero(
              enLoc,
              'Northlight Architectural Lighting — Commercial LED Systems',
              'ISO 9001 factory-direct architectural LED luminaires, IES photometric files, and global project engineering support.',
            ),
            'zh-CN': patchHero(
              zhLoc,
              '诺光工程照明 — 商业与工业 LED 照明系统制造商',
              'ISO 9001 工厂直供商业工程灯具、完整配光曲线与全球项目定制支持，欢迎直接提交询盘。',
            ),
          },
        },
      }
    }
    if (page.type === 'PRIVACY') {
      const enLoc = page.document.locales.en
      return {
        ...page,
        document: {
          ...page.document,
          locales: {
            ...page.document.locales,
            en: {
              ...enLoc,
              content: [
                {
                  type: 'RichText',
                  props: {
                    id: 'flagship-privacy',
                    _v: 1,
                    width: 'normal',
                    content: {
                      blocks: [
                        {
                          type: 'p',
                          children: [
                            {
                              text: 'Business contact details submitted through inquiry forms are used strictly to prepare quotations, technical documentation, and project follow-ups.',
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
      }
    }
    return page
  })
}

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

  try {
    const publicReleaseId = `flagship-${appCommit.slice(0, 12)}`
    const commercialInput = {
      ...base,
      releaseId: publicReleaseId,
      baseUrl: `https://${PUBLIC_STOREFRONT_HOSTS[0]}`,
      ...(process.env.TURNSTILE_SITE_KEY ? { turnstileSiteKey: process.env.TURNSTILE_SITE_KEY } : {}),
      trustLevel: 'T1',
      site: {
        ...base.site,
        pages: buildFlagshipPages(base.site.pages),
        settings: {
          ...base.site.settings,
          contact: {
            ...base.site.settings.contact,
            email: 'sales@northlight-lighting.com',
          },
          seo: {
            ...base.site.settings.seo,
            titleTemplate: {
              en: '%s · Northlight Architectural Lighting',
              'zh-CN': '%s · 诺光工程照明制造',
            },
          },
          footer: {
            ...base.site.settings.footer,
            copyright: {
              en: '© 2026 Northlight Architectural Lighting Co., Ltd. All rights reserved.',
              'zh-CN': '© 2026 诺光工程照明制造有限公司。保留所有权利。',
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
  } catch (err) {
    console.error('编译正式旗舰买家站静态产物异常（不影响边缘网关启动）：', err)
  }
}

const server = await startStorefrontServer({
  port,
  host: bindHost,
  env: process.env,
  connectEdgeDbFromEnv: Boolean(process.env.DATABASE_URL?.trim()),
})
console.log(`买家站点网关（${server.profile}）已启动：${server.url}/`)
