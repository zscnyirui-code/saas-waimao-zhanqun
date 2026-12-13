// C7-07/08 现代 Web 性能预算与核心指标（LCP / INP / CLS / 零第三方脚本）静态编译产物审计器。

import { gzipSync } from 'node:zlib'
import type { CompiledReleaseArtifact, PerformanceBudgetAudit } from './types.ts'

export const MAX_COMPRESSED_SCRIPT_BYTES = 70 * 1024
export const MAX_DEFERRED_MOTION_BYTES = 120 * 1024

function extractAttr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const m = re.exec(tag)
  if (!m) return null
  return m[1] ?? m[2] ?? m[3] ?? ''
}

function isPositiveDimension(raw: string | null): boolean {
  if (!raw) return false
  const n = Number(raw.trim())
  return Number.isFinite(n) && n > 0
}

function isExternalScriptSrc(src: string): boolean {
  const trimmed = src.trim()
  if (!trimmed) return false
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')
}

export function auditCompiledReleasePerformance(artifact: CompiledReleaseArtifact, entryHtmlPath = 'index.html'): PerformanceBudgetAudit {
  const violations: string[] = []
  const entry = artifact.files[entryHtmlPath]
  const html = entry?.content ?? ''

  if (!entry) {
    violations.push(`Missing entry HTML file: ${entryHtmlPath}`)
  }

  // 1. 统计第三方外部脚本与本地加载脚本的 gzip 压缩体积
  let thirdPartyScriptCount = 0
  let measuredLocalScriptBytes = 0
  const measuredAssetKeys = new Set<string>()

  const scriptTags = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? []
  for (const tag of scriptTags) {
    const openEnd = tag.indexOf('>')
    const openTag = openEnd >= 0 ? tag.slice(0, openEnd + 1) : tag
    const typeAttr = extractAttr(openTag, 'type')
    if (typeAttr?.toLowerCase() === 'application/ld+json') continue

    const src = extractAttr(openTag, 'src')
    if (src) {
      if (isExternalScriptSrc(src)) {
        thirdPartyScriptCount += 1
        violations.push(`Disallowed third-party script: ${src}`)
      } else {
        const key = src.replace(/^\/+/, '')
        if (!measuredAssetKeys.has(key)) {
          measuredAssetKeys.add(key)
          const assetFile = artifact.files[key]
          if (assetFile) {
            measuredLocalScriptBytes += gzipSync(Buffer.from(assetFile.content, 'utf8')).byteLength
          }
        }
      }
    } else {
      const inner = openEnd >= 0 ? tag.slice(openEnd + 1, tag.lastIndexOf('<')) : ''
      if (inner.trim().length > 0) {
        measuredLocalScriptBytes += gzipSync(Buffer.from(inner, 'utf8')).byteLength
      }
    }
  }

  if (artifact.hashedInteractiveJsPath) {
    const jsKey = artifact.hashedInteractiveJsPath.replace(/^\/+/, '')
    if (!measuredAssetKeys.has(jsKey)) {
      const jsFile = artifact.files[jsKey]
      if (jsFile) {
        measuredAssetKeys.add(jsKey)
        measuredLocalScriptBytes += gzipSync(Buffer.from(jsFile.content, 'utf8')).byteLength
      }
    }
  }

  const compressedScriptBytes = Math.max(measuredLocalScriptBytes, artifact.interactiveScriptGzipBytes)
  if (compressedScriptBytes > MAX_COMPRESSED_SCRIPT_BYTES) {
    violations.push(`Compressed script bytes (${compressedScriptBytes}) exceed budget (${MAX_COMPRESSED_SCRIPT_BYTES})`)
  }

  // 1b. C7-08 第二级预算：首屏后延迟加载的动效层（<= 120 KB，自托管、零第三方 URL）
  let measuredMotionBytes = 0
  if (artifact.hashedMotionJsPath) {
    if (isExternalScriptSrc(artifact.hashedMotionJsPath)) {
      thirdPartyScriptCount += 1
      violations.push(`Disallowed external motion layer script: ${artifact.hashedMotionJsPath}`)
    } else {
      const motionKey = artifact.hashedMotionJsPath.replace(/^\/+/, '')
      const motionFile = artifact.files[motionKey]
      if (motionFile) {
        measuredMotionBytes = gzipSync(Buffer.from(motionFile.content, 'utf8')).byteLength
        if (/https?:\/\//i.test(motionFile.content)) {
          thirdPartyScriptCount += 1
          violations.push(`Disallowed third-party URL inside motion layer script: ${motionKey}`)
        }
      }
    }
  }
  const deferredMotionScriptBytes = Math.max(measuredMotionBytes, artifact.motionScriptGzipBytes ?? 0)
  if (deferredMotionScriptBytes > MAX_DEFERRED_MOTION_BYTES) {
    violations.push(`Deferred motion script bytes (${deferredMotionScriptBytes}) exceed budget (${MAX_DEFERRED_MOTION_BYTES})`)
  }

  // 2. 检查首屏主图 fetchpriority="high"（禁 loading="lazy"）、屏下图片 loading="lazy" 及全部图片显式宽高防 CLS
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)
  const bodyHtml = mainMatch?.[1] ?? html
  const allImgTags = html.match(/<img\b[^>]*>/gi) ?? []
  const contentImgTags = bodyHtml.match(/<img\b[^>]*>/gi) ?? []

  let allImagesHaveDimensions = true
  for (const imgTag of allImgTags) {
    const hasWidth = isPositiveDimension(extractAttr(imgTag, 'width'))
    const hasHeight = isPositiveDimension(extractAttr(imgTag, 'height'))
    if (!hasWidth || !hasHeight) {
      allImagesHaveDimensions = false
      violations.push(`Image missing explicit width/height attributes: ${imgTag.slice(0, 100)}`)
    }
  }

  let hasLcpHeroHighPriority = true
  let allOffscreenImagesLazy = true

  if (contentImgTags.length > 0) {
    const highPriorityImgs = contentImgTags.filter((tag) => extractAttr(tag, 'fetchpriority')?.toLowerCase() === 'high')
    const validHighPriorityImgs = highPriorityImgs.filter((tag) => extractAttr(tag, 'loading')?.toLowerCase() !== 'lazy')

    if (validHighPriorityImgs.length === 0) {
      hasLcpHeroHighPriority = false
      violations.push('Missing LCP hero <img> with fetchpriority="high" and without loading="lazy"')
    }
    if (highPriorityImgs.some((tag) => extractAttr(tag, 'loading')?.toLowerCase() === 'lazy')) {
      hasLcpHeroHighPriority = false
      violations.push('LCP hero <img> must not set loading="lazy"')
    }

    for (const imgTag of contentImgTags) {
      const isLogo = extractAttr(imgTag, 'data-brand-logo') === 'true'
      const isHigh = extractAttr(imgTag, 'fetchpriority')?.toLowerCase() === 'high'
      if (isLogo || isHigh) continue
      const isLazy = extractAttr(imgTag, 'loading')?.toLowerCase() === 'lazy'
      if (!isLazy) {
        allOffscreenImagesLazy = false
        violations.push(`Offscreen image missing loading="lazy": ${imgTag.slice(0, 100)}`)
      }
    }
  }

  return {
    withinBudget: violations.length === 0,
    compressedScriptBytes,
    maxAllowedScriptBytes: MAX_COMPRESSED_SCRIPT_BYTES,
    deferredMotionScriptBytes,
    maxAllowedMotionScriptBytes: MAX_DEFERRED_MOTION_BYTES,
    hasLcpHeroHighPriority,
    allOffscreenImagesLazy,
    allImagesHaveDimensions,
    thirdPartyScriptCount,
    violations,
  }
}
