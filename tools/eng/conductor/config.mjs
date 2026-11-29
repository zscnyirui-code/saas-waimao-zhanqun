import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_CONFIG } from './defaults.mjs'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 深拷贝（只处理 JSON 能表达的值） */
export function clone(v) {
  if (Array.isArray(v)) return v.map(clone)
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]))
  return v
}

/** 对象逐键合并，数组与标量整体替换；不修改入参 */
export function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return clone(over === undefined ? base : over)
  const out = clone(base)
  for (const [k, v] of Object.entries(over)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : clone(v)
  }
  return out
}

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if (e && e.code === 'ENOENT') return undefined
    throw new Error(`调度器配置读取失败：${file}：${e.message}`)
  }
}

/**
 * 读 <root>/.eng/conductor.json 并与默认配置深合并；文件不存在时返回默认配置的深拷贝。
 * 之后再叠加本机专用的 <root>/.eng/runtime/conductor.local.json（不入库，放某台机器才需要的设置，
 * 例如云端容器里 Claude Code 要经代理的 ANTHROPIC_BASE_URL）。
 */
export function loadConfig(root) {
  let cfg = clone(DEFAULT_CONFIG)
  const shared = readJsonIfExists(path.join(root, '.eng', 'conductor.json'))
  if (shared !== undefined) cfg = deepMerge(cfg, shared)
  const local = readJsonIfExists(path.join(root, '.eng', 'runtime', 'conductor.local.json'))
  if (local !== undefined) cfg = deepMerge(cfg, local)
  return cfg
}
