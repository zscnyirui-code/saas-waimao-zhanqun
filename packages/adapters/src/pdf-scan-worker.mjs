// FU-M-I6-PDF-NORMALIZE：在 worker_threads 里用 pdf.js（legacy 构建）做只读语义扫描。
// 纯 .mjs，不依赖 TS 加载器；不联网、不写盘。结果经 postMessage 回传：{ pages } 或 { findings }。
import { parentPort, workerData } from 'node:worker_threads'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

const ACTION_KIND = { Launch: 'launch', GoToR: 'gotor', GoToE: 'gotor', ImportData: 'import_data', SubmitForm: 'submit_form' }
const SAFE_PROTOCOLS = ['http:', 'https:', 'mailto:']

const nonEmpty = (v) => v != null && (typeof v.size === 'number' ? v.size > 0 : Object.keys(v).length > 0)

/** 注释/大纲项的 unsafeUrl 判定（规格 A′.1） */
function classifyUnsafeUrl(unsafeUrl) {
  if (typeof unsafeUrl !== 'string') return null
  const u = unsafeUrl.trim().toLowerCase()
  if (u === '') return null
  if (u.startsWith('javascript:')) return 'uri_javascript'
  if (SAFE_PROTOCOLS.some((p) => u.startsWith(p))) return null
  return 'launch'
}

function checkTarget(item, where, findings) {
  if (item.action && ACTION_KIND[item.action]) findings.push({ kind: ACTION_KIND[item.action], where })
  const k = classifyUnsafeUrl(item.unsafeUrl)
  if (k) findings.push({ kind: k, where })
}

function walkOutline(items, where, findings) {
  for (const it of items ?? []) {
    checkTarget(it, where, findings)
    const empty = !it.dest && !it.url && !it.unsafeUrl && !it.action && !it.attachment && !it.setOCGState && !it.resetForm
    if (empty) findings.push({ kind: 'javascript', where: `${where}（大纲项动作无法解析）` })
    walkOutline(it.items, where, findings)
  }
}

async function scan(bytes) {
  const task = pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  })
  let doc
  try {
    doc = await task.promise
  } catch (e) {
    if (e?.name === 'PasswordException') return { findings: [{ kind: 'encrypted', where: 'document' }] }
    return { findings: [{ kind: 'parse_error', where: 'document' }] }
  }
  const findings = []
  try {
    if (nonEmpty(await doc.getJSActions())) findings.push({ kind: 'javascript', where: 'document' })
    const open = await doc.getOpenAction?.()
    if (open && (open.action === 'JavaScript' || open.js || open.JS)) findings.push({ kind: 'javascript', where: 'openAction' })
    if (nonEmpty(await doc.getAttachments())) findings.push({ kind: 'embedded_file', where: 'attachments' })
    if (await doc.isPureXfa) findings.push({ kind: 'xfa', where: 'document' })
    const fields = await doc.getFieldObjects()
    if (fields) {
      for (const [name, arr] of Object.entries(fields instanceof Map ? Object.fromEntries(fields) : fields)) {
        for (const o of arr) if (o.actions) findings.push({ kind: 'javascript', where: `field:${name}` })
      }
    }
    walkOutline(await doc.getOutline(), 'outline', findings)
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i)
      if (nonEmpty(await page.getJSActions())) findings.push({ kind: 'javascript', where: `page:${i}` })
      for (const a of await page.getAnnotations()) {
        const where = `page:${i}:annotation`
        if (a.actions) findings.push({ kind: 'javascript', where })
        if (a.file || a.annotationType === 17 /* FileAttachment */) findings.push({ kind: 'embedded_file', where })
        checkTarget(a, where, findings)
      }
    }
    // 无密码即可打开但带 /Encrypt（空用户口令）：无法完整审查，失败关闭
    if (/\/Encrypt\s*(?:<<|\d+\s+\d+\s+R)/.test(Buffer.from(bytes).toString('latin1'))) {
      findings.push({ kind: 'encrypted', where: 'document' })
    }
  } catch {
    return { findings: [{ kind: 'parse_error', where: 'document' }] }
  } finally {
    await task.destroy().catch(() => {})
  }
  return findings.length ? { findings } : { pages: doc.numPages }
}

try {
  parentPort.postMessage(await scan(new Uint8Array(workerData)))
} catch {
  parentPort.postMessage({ findings: [{ kind: 'parse_error', where: 'worker' }] })
}
