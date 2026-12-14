'use server'
// 独立发布 Server Action 入口：供 EditorClient 调用，避免影响既有单测对 ./actions 的局部 mock。
import { type PublishReleaseResult, runPublishRelease } from '@/server/editor-publish'

export type { PublishReleaseResult }

export async function publishReleaseAction(data: unknown, localeInput: unknown): Promise<PublishReleaseResult> {
  return runPublishRelease(data, localeInput)
}
