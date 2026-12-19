'use server'
// 独立发布 Server Action 入口：供 EditorClient 调用，直连 #1215 publishSiteReleaseInDb + STOREFRONT_STATIC_ROOT 原子静态落盘管线，避免影响既有单测对 ./actions 的局部 mock。
import { type EditorPublishTargetInput, executeEditorAtomicPublish, type PublishArtifactMode, type PublishReleaseResult } from './static-root-publish'

export type { EditorPublishTargetInput, PublishArtifactMode, PublishReleaseResult }

export async function publishReleaseAction(data: unknown, localeInput: unknown, ...rest: [targetInput?: unknown]): Promise<PublishReleaseResult> {
  if (rest.length > 0) {
    return executeEditorAtomicPublish(data, localeInput, { hasExplicitTarget: true, target: rest[0] })
  }
  return executeEditorAtomicPublish(data, localeInput)
}
