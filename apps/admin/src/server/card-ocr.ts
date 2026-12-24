// D4-07 名片识别：本机跑开源 OCR（tesseract.js，Apache-2.0），语言数据随 npm 包发布，不走 CDN、不外发图片，也不落盘。
import path from 'node:path'
import { createWorker, OEM } from 'tesseract.js'

export const CARD_IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** 低于这个置信度的行多半是底纹、图标认出来的乱码 */
const MIN_LINE_CONFIDENCE = 40

export function isCardImage(bytes: Uint8Array): boolean {
  const starts = (offset: number, ...sig: number[]) => sig.every((b, i) => bytes[offset + i] === b)
  return starts(0, 0xff, 0xd8, 0xff) || starts(0, 0x89, 0x50, 0x4e, 0x47) || (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50))
}

/** 读出名片上的文字行；图片解不开就返回空数组 */
export async function readCardLines(image: Buffer): Promise<string[]> {
  // next start 与测试的工作目录都是 apps/admin（infra/deploy/run-admin.mjs）
  const langPath = path.join(process.cwd(), 'node_modules/@tesseract.js-data/eng/4.0.0_best_int')
  // errorHandler 必须给：默认实现会在消息回调里抛出，进程级未捕获异常
  const worker = await createWorker('eng', OEM.LSTM_ONLY, { langPath, gzip: true, cacheMethod: 'none', errorHandler: () => {} })
  try {
    const { data } = await worker.recognize(image, { rotateAuto: true }, { blocks: true })
    return (data.blocks ?? [])
      .flatMap((block) => block.paragraphs.flatMap((p) => p.lines))
      .filter((line) => line.confidence >= MIN_LINE_CONFIDENCE)
      .map((line) => line.text.trim())
      .filter(Boolean)
  } catch {
    return []
  } finally {
    await worker.terminate()
  }
}
