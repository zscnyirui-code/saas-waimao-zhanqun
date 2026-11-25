// 绝不写盘的取状态方式，给会话启动 Hook 这类“只读、永不失败”的入口用。
import { deriveState } from './store.mjs'

export function deriveStateReadOnly(ctx, events) {
  return deriveState(ctx, events).state
}
