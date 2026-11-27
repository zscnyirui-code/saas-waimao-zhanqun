import { AppError, MAX_CONTENT_DEPTH, withinDepth } from '@platform/core'

const MAX_STRING_LENGTH = 512
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/
const ENC_KEY_SUFFIX = '_enc'

const isPlainRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * H2-04 校验工作流负载只带轻量编号与枚举：
 * 禁止深层嵌套、以 _enc 结尾的密文键、超过 512 字符的业务正文与邮箱等明显 PII。
 */
export function assertMinimalWorkflowPayload(payload: Record<string, unknown>): void {
  if (!isPlainRecord(payload)) {
    throw new AppError('invalid_input', 'workflow payload must be a plain object')
  }
  if (!withinDepth(payload, MAX_CONTENT_DEPTH)) {
    throw new AppError('invalid_input', `workflow payload exceeds maximum nesting depth of ${MAX_CONTENT_DEPTH}`)
  }

  type Frame = { value: unknown; path: string } | { leave: object }
  const stack: Frame[] = [{ value: payload, path: '' }]
  const onPath = new Set<object>()

  while (stack.length > 0) {
    const frame = stack.pop()
    if (!frame) continue
    if ('leave' in frame) {
      onPath.delete(frame.leave)
      continue
    }

    const { value, path } = frame
    if (typeof value === 'string') {
      if (value.length > MAX_STRING_LENGTH) {
        throw new AppError('invalid_input', `workflow payload string at "${path || '/'}" exceeds ${MAX_STRING_LENGTH} characters`)
      }
      if (EMAIL_RE.test(value)) {
        throw new AppError('invalid_input', `workflow payload string at "${path || '/'}" contains an email address`)
      }
      continue
    }

    if (value === null || typeof value !== 'object') continue

    if (onPath.has(value)) {
      throw new AppError('invalid_input', `workflow payload contains a circular reference at "${path || '/'}"`)
    }

    onPath.add(value)
    stack.push({ leave: value })

    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], path: `${path}[${i}]` })
      }
      continue
    }

    const entries = Object.entries(value)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]
      if (!entry) continue
      const [key, child] = entry
      if (key.toLowerCase().endsWith(ENC_KEY_SUFFIX)) {
        throw new AppError('invalid_input', `workflow payload must not contain encrypted field "${key}"`)
      }
      stack.push({ value: child, path: `${path}.${key}` })
    }
  }
}
