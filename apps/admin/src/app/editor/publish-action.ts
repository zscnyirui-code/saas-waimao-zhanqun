'use server'
// 独立发布 Server Action 入口：供 EditorClient 调用，避免影响既有单测对 ./actions 的局部 mock。
import { type EditorPublishTargetInput, type PublishReleaseResult, runPublishRelease } from '@/server/editor-publish'

export type { EditorPublishTargetInput, PublishReleaseResult }

export async function publishReleaseAction(data: unknown, localeInput: unknown, ...rest: [targetInput?: unknown]): Promise<PublishReleaseResult> {
  if (rest.length > 0) {
    return runPublishRelease(data, localeInput, { hasExplicitTarget: true, target: rest[0] })
  }
  return runPublishRelease(data, localeInput)
}
