// ADM-EDITOR-PUBLISH-RELEASE：编辑器正式发布直连 #1215 publishSiteReleaseInDb + STOREFRONT_STATIC_ROOT 原子静态落盘管线。
// 当配置 STOREFRONT_STATIC_ROOT（且未注入显式测试替身目标）时：
//   1) 在数据库发布事务 beforeCommitLive 阶段先将全部静态产物写入 objects/releases/<tenantId>/<releaseId>/...，
//      再原子落盘 releases/<tenantId>/<releaseId>.manifest.json（供 storefront-worker 跨进程热读 trustLevel / servingState / redirectMap），
//      最后在边缘路由切流阶段原子切换 routes/<hostname>.json；
//   2) 任一对象或清单落盘失败时绝不触碰既有 routes/<hostname>.json，若切流后外层数据库提交异常则自动补偿恢复旧版路由指针，
//      保持 PostgreSQL、边缘路由与买家端线上旧版本三方一致；
//   3) 向编辑器前端返回真实上线版本号、发布编号、storagePrefix、静态落盘模式、生效域名与产物文件数，并对异常信息脱敏（绝不泄露宿主机磁盘绝对路径）。
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { EdgeRoutePointer } from '@platform/adapters'
import { AppError } from '@platform/core'
import { isEnabledAdminLocale } from '@platform/i18n'
import { assertSafeStaticRootPath, type StaticReleaseDiskManifest } from '@platform/renderer/release-writer'
import { after } from 'next/server'
import { getLocale } from 'next-intl/server'
import { refreshPublishedBrandSites } from '@/server/brand-publish'
import { getDb } from '@/server/db'
import {
  type EditorPublishTargetInput,
  getConfiguredStorefrontPublishTarget,
  getDefaultStorefrontPublishBundle,
  runPublishRelease,
  type PublishReleaseResult as ServerPublishReleaseResult,
  type StorefrontPublishTarget,
} from '@/server/editor-publish'
import { markLiveArticlesPublished } from '@/server/marketing-evidence'
import { requireSession } from '@/server/session'

export type { EditorPublishTargetInput }

export type PublishArtifactMode = 'static_root' | 'configured_target' | 'local_memory'

export type PublishReleaseResult =
  | (Extract<ServerPublishReleaseResult, { ok: true }> & {
      readonly artifactMode?: PublishArtifactMode
      readonly hostname?: string | null
      readonly artifactFileCount?: number
    })
  | Exclude<ServerPublishReleaseResult, { ok: true }>

async function resolveUiLocale(): Promise<'zh-CN' | 'en'> {
  try {
    const l = await getLocale()
    return isEnabledAdminLocale(l) ? l : 'zh-CN'
  } catch {
    return 'zh-CN'
  }
}

function normalizeRelArtifactPath(rawPath: string): string {
  const cleaned = rawPath.replace(/^\/+/, '').trim()
  if (!cleaned || cleaned.includes('\0') || cleaned.includes('\\')) {
    throw new AppError('invalid_input', 'Invalid compiled static artifact path')
  }
  const segments = cleaned.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new AppError('invalid_input', 'Unsafe compiled static artifact path')
  }
  return segments.join('/')
}

async function assertValidStaticRootDirectory(staticRootDir: string): Promise<string> {
  const resolvedRoot = path.resolve(staticRootDir)
  await assertSafeStaticRootPath(resolvedRoot, resolvedRoot)
  try {
    const st = await lstat(resolvedRoot)
    if (!st.isDirectory()) {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must be a directory')
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  return resolvedRoot
}

async function writeAtomicStaticFile(rootDir: string, targetFile: string, content: Uint8Array | string): Promise<void> {
  await assertSafeStaticRootPath(rootDir, targetFile)
  const parentDir = path.dirname(targetFile)
  await mkdir(parentDir, { recursive: true })
  await assertSafeStaticRootPath(rootDir, parentDir)
  const tmpFile = `${targetFile}.tmp-${randomUUID()}`
  await assertSafeStaticRootPath(rootDir, tmpFile)
  try {
    await writeFile(tmpFile, content)
    await rename(tmpFile, targetFile)
  } catch (err) {
    await rm(tmpFile, { force: true }).catch(() => {})
    throw err
  }
}

function stripHostStaticRootPath(message: string, staticRootDir: string | null): string {
  if (!staticRootDir) return message
  let out = message
  const candidates = new Set<string>([staticRootDir, path.resolve(staticRootDir)])
  const rawEnv = (process.env.STOREFRONT_STATIC_ROOT ?? '').trim()
  if (rawEnv) {
    candidates.add(rawEnv)
    candidates.add(path.resolve(rawEnv))
  }
  for (const candidate of candidates) {
    if (candidate) {
      out = out.split(candidate).join('[static-root]')
    }
  }
  return out
}

function sanitizePublishFailureMessage(params: {
  readonly rawMessage: string
  readonly ui: 'zh-CN' | 'en'
  readonly staticRootDir: string | null
  readonly artifactInterrupted: boolean
}): string {
  const { rawMessage, ui, staticRootDir, artifactInterrupted } = params
  const scrubbed = stripHostStaticRootPath(rawMessage, staticRootDir).trim()

  if (artifactInterrupted || !scrubbed || scrubbed === 'internal error') {
    return ui === 'en'
      ? 'Atomic static artifact write or edge route cutover was interrupted; transaction rolled back and the existing live release remains unchanged.'
      : '静态产物原子落盘或边缘路由切换中断，本次发布事务已回滚，线上既有版本保持不变。'
  }
  return scrubbed
}

/** One follow-up at a time for each workspace: an older one that finishes late would put older pages back. */
const followUps = new Map<string, Promise<void>>()

/** Runs the work once the answer to this request is sent; a caller outside a request waits for it. Its failure is only logged. */
async function afterAnswer(tenantId: string, work: () => Promise<unknown>): Promise<void> {
  const inTurn = (): Promise<void> => {
    const turn = (followUps.get(tenantId) ?? Promise.resolve())
      .then(work)
      .then(
        () => {},
        (err: unknown) => console.error('[publish] follow-up failed:', err instanceof Error ? err.message : err),
      )
      .finally(() => {
        if (followUps.get(tenantId) === turn) followUps.delete(tenantId)
      })
    followUps.set(tenantId, turn)
    return turn
  }
  try {
    after(inTurn)
  } catch {
    await inTurn()
  }
}

export async function executeEditorAtomicPublish(
  data: unknown,
  localeInput: unknown,
  options?: {
    readonly target?: unknown
    readonly hasExplicitTarget?: boolean
    readonly storefrontTarget?: StorefrontPublishTarget | null
  },
): Promise<PublishReleaseResult> {
  const ui = await resolveUiLocale()
  // one read per action: the publish and the brand site refresh must see the same workspace
  const session = await requireSession()

  let artifactMode: PublishArtifactMode = 'local_memory'
  let staticRootDir: string | null = null
  let allocatedHostname: string | null = null
  let capturedTenantId: string | null = null
  let previousRoute: EdgeRoutePointer | null = null
  let cutoverApplied = false
  let fileCount = 0
  let artifactInterrupted = false
  let rollbackRouteCompensation: (() => Promise<void>) | null = null

  let effectiveStorefrontTarget: StorefrontPublishTarget | null | undefined = options?.storefrontTarget

  if (effectiveStorefrontTarget === undefined) {
    const configured = getConfiguredStorefrontPublishTarget()
    if (configured) {
      artifactMode = 'configured_target'
      effectiveStorefrontTarget = {
        now: configured.now,
        siteEngine: {
          validatePlatformSubdomain: (label) => configured.siteEngine.validatePlatformSubdomain(label),
          allocatePlatformSubdomain(tenantId, label) {
            const fqdn = configured.siteEngine.allocatePlatformSubdomain(tenantId, label)
            allocatedHostname = fqdn
            capturedTenantId = tenantId
            return fqdn
          },
          async publishStaticRelease(input) {
            try {
              const out = await configured.siteEngine.publishStaticRelease(input)
              fileCount = Object.keys(input.files).length
              return out
            } catch (err) {
              artifactInterrupted = true
              throw err
            }
          },
          ...(configured.siteEngine.readObject
            ? { readObject: (req: { tenantId: string; path: string }) => configured.siteEngine.readObject?.(req) ?? Promise.resolve(null) }
            : {}),
        },
        ...(configured.storage ? { storage: configured.storage } : {}),
        ...(configured.edgeKv
          ? {
              edgeKv: {
                ...(configured.edgeKv.resolveHost ? { resolveHost: (h: string) => configured.edgeKv?.resolveHost?.(h) ?? Promise.resolve(null) } : {}),
                async putRoute(pointer) {
                  try {
                    await configured.edgeKv?.putRoute(pointer)
                    cutoverApplied = true
                  } catch (err) {
                    artifactInterrupted = true
                    throw err
                  }
                },
              },
            }
          : {}),
      }
    } else {
      const bundle = getDefaultStorefrontPublishBundle()
      if (!bundle) {
        effectiveStorefrontTarget = null
      } else if (bundle.staticRootDir) {
        artifactMode = 'static_root'
        staticRootDir = bundle.staticRootDir
        const rootDir = bundle.staticRootDir

        rollbackRouteCompensation = async () => {
          if (!cutoverApplied || !allocatedHostname || !capturedTenantId) return
          if (previousRoute && previousRoute.tenantId === capturedTenantId) {
            await bundle.edgeKv.putRoute(previousRoute).catch(() => {})
          } else {
            await bundle.edgeKv.deleteRoute(allocatedHostname, capturedTenantId).catch(() => {})
          }
        }

        effectiveStorefrontTarget = {
          now: bundle.target.now,
          siteEngine: {
            validatePlatformSubdomain: (label) => bundle.siteEngine.validatePlatformSubdomain(label),
            allocatePlatformSubdomain(tenantId, label) {
              const fqdn = bundle.siteEngine.allocatePlatformSubdomain(tenantId, label)
              allocatedHostname = fqdn
              capturedTenantId = tenantId
              return fqdn
            },
            async publishStaticRelease(input) {
              try {
                const resolvedRoot = await assertValidStaticRootDirectory(rootDir)
                capturedTenantId = input.tenantId
                if (allocatedHostname) {
                  previousRoute = await bundle.edgeKv.resolveHost(allocatedHostname).catch(() => null)
                }

                const storagePrefix = `releases/${input.tenantId}/${input.releaseId}`
                const sortedEntries = Object.entries(input.files)
                  .map(([rawPath, file]) => [normalizeRelArtifactPath(rawPath), file] as const)
                  .sort(([a], [b]) => a.localeCompare(b))

                if (sortedEntries.length === 0 || !sortedEntries.some(([rel]) => rel === 'index.html' || rel.endsWith('/index.html'))) {
                  throw new AppError('invalid_input', 'Compiled release must contain at least one index.html entry')
                }

                for (const [cleanRelPath, file] of sortedEntries) {
                  await bundle.storage.putObject({
                    tenantId: input.tenantId,
                    path: `${storagePrefix}/${cleanRelPath}`,
                    body: file.content,
                    contentType: file.contentType,
                  })
                }

                const nowIso = (bundle.target.now ? bundle.target.now() : new Date()).toISOString()
                const manifest: StaticReleaseDiskManifest = {
                  schemaVersion: 1,
                  tenantId: input.tenantId,
                  releaseId: input.releaseId,
                  hostname: allocatedHostname ?? `${input.tenantId.slice(0, 8)}.sites.neutral-host.test`,
                  storagePrefix,
                  trustLevel: input.trustLevel,
                  servingState: input.servingState ?? 'NORMAL',
                  redirectMap: input.redirectMap ? { ...input.redirectMap } : {},
                  filePaths: sortedEntries.map(([rel]) => rel),
                  writtenAtIso: nowIso,
                }
                const manifestFile = path.resolve(resolvedRoot, 'releases', input.tenantId, `${input.releaseId}.manifest.json`)
                await writeAtomicStaticFile(resolvedRoot, manifestFile, JSON.stringify(manifest))

                fileCount = sortedEntries.length
                return { storagePrefix }
              } catch (err) {
                artifactInterrupted = true
                throw err
              }
            },
            readObject: (req: { tenantId: string; path: string }) => bundle.storage.getObject(req),
          },
          storage: bundle.storage,
          edgeKv: {
            resolveHost: (hostname) => bundle.edgeKv.resolveHost(hostname),
            async putRoute(pointer) {
              try {
                await bundle.edgeKv.putRoute(pointer)
                cutoverApplied = true
              } catch (err) {
                artifactInterrupted = true
                throw err
              }
            },
          },
        }
      } else {
        artifactMode = 'local_memory'
        effectiveStorefrontTarget = {
          now: bundle.target.now,
          siteEngine: {
            validatePlatformSubdomain: (label) => bundle.siteEngine.validatePlatformSubdomain(label),
            allocatePlatformSubdomain(tenantId, label) {
              const fqdn = bundle.siteEngine.allocatePlatformSubdomain(tenantId, label)
              allocatedHostname = fqdn
              capturedTenantId = tenantId
              return fqdn
            },
            async publishStaticRelease(input) {
              try {
                const out = await bundle.siteEngine.publishStaticRelease(input)
                fileCount = Object.keys(input.files).length
                return out
              } catch (err) {
                artifactInterrupted = true
                throw err
              }
            },
            readObject: (req: { tenantId: string; path: string }) => bundle.storage.getObject(req),
          },
          storage: bundle.storage,
          edgeKv: bundle.edgeKv,
        }
      }
    }
  }

  const outcome = await runPublishRelease(data, localeInput, {
    ...(options?.hasExplicitTarget ? { hasExplicitTarget: true, target: options.target } : {}),
    ...(options?.target !== undefined && !options?.hasExplicitTarget ? { target: options.target } : {}),
    storefrontTarget: effectiveStorefrontTarget,
    session,
  })

  if (!outcome.ok) {
    if (rollbackRouteCompensation) {
      await rollbackRouteCompensation()
    }
    if (outcome.code === 'failed') {
      return {
        ok: false,
        code: 'failed',
        message: sanitizePublishFailureMessage({
          rawMessage: outcome.message,
          ui,
          staticRootDir,
          artifactInterrupted,
        }),
      }
    }
    return outcome
  }
  // The site is live. What only follows from that must not hold back the answer: until it arrives, the editor cannot say so.
  await afterAnswer(session.tenantId, async () => {
    await markLiveArticlesPublished(await getDb(), session)
    // B3-09: published brand editions carry the same pages, so refresh them with the new release
    if (artifactMode === 'static_root') await refreshPublishedBrandSites(session)
  })

  void import('@/server/tenant-webhooks')
    .then(({ fireAndForgetTenantWebhookEvent }) =>
      fireAndForgetTenantWebhookEvent({
        session,
        eventType: 'site.published',
        payload: {
          releaseId: outcome.releaseId,
          versionNumber: outcome.version,
          artifactMode,
          hostname: allocatedHostname,
          artifactFileCount: fileCount,
        },
      }),
    )
    .catch(() => {})

  return {
    ...outcome,
    artifactMode,
    hostname: allocatedHostname,
    artifactFileCount: fileCount,
  }
}
