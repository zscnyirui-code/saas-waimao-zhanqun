// C3-06 2 秒防抖自动保存控制器（纯逻辑，浏览器与 Node 均可直接复用）：
// - 停止操作 2 秒后触发保存，期间继续编辑会重置计时，只保存最后一次内容；
// - 飞行中若又有新修改，第一轮完成后自动补存，不丢编辑；
// - 版本冲突时停下来提示冲突，绝不静默覆盖；网络异常时保留待存稿，重连后 flush() 立即恢复。

export const AUTOSAVE_DEBOUNCE_MS = 2000
/** A save that has not been answered by now is not waited for any longer */
export const HOLD_WAIT_MS = 15_000

export type AutosaveSaveResult = { ok: true; draftVersion: number } | { ok: false; conflict: true; currentVersion: number } | { ok: false; issues: string[] }

export type AutosaveState =
  | { kind: 'idle'; version: number }
  | { kind: 'dirty'; version: number }
  | { kind: 'saving'; version: number }
  | { kind: 'saved'; version: number; savedAt: string }
  | { kind: 'conflict'; version: number; currentVersion: number }
  | { kind: 'error'; version: number; message: string }

export interface AutosaveControllerOptions<TPayload> {
  initialVersion: number
  debounceMs?: number
  save: (payload: TPayload, baseVersion: number) => Promise<AutosaveSaveResult>
  onStateChange?: (state: AutosaveState) => void
  formatTime?: (now: Date) => string
}

export interface AutosaveController<TPayload> {
  schedule(payload: TPayload): void
  flush(): Promise<void>
  /** `saved`: what was waiting is stored as this version already */
  resetVersion(version: number, saved?: boolean): void
  /** For a save made beside this one: sends nothing until `resume`, and waits (not for ever) for a save on its way */
  hold(): Promise<void>
  /** `unsaved`: what that save left to be stored, or null */
  resume(unsaved: TPayload | null): void
  getState(): AutosaveState
  getVersion(): number
  dispose(): void
}

const defaultFormatTime = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

export function createAutosaveController<TPayload>(opts: AutosaveControllerOptions<TPayload>): AutosaveController<TPayload> {
  const debounceMs = opts.debounceMs ?? AUTOSAVE_DEBOUNCE_MS
  const formatTime = opts.formatTime ?? defaultFormatTime

  let version = opts.initialVersion
  let state: AutosaveState = { kind: 'idle', version }
  let pending: TPayload | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let disposed = false
  let held = false
  // the save whose answer counts; one that was given up is not listened to
  let sent = 0

  const emit = (next: AutosaveState): void => {
    state = next
    if (!disposed) opts.onStateChange?.(next)
  }

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const armTimer = (): void => {
    clearTimer()
    if (disposed || held || pending === null) return
    timer = setTimeout(() => {
      timer = null
      void runSave()
    }, debounceMs)
  }

  const runSave = async (): Promise<void> => {
    if (disposed || held || inFlight !== null || pending === null) return
    if (state.kind === 'conflict') return

    const payload = pending
    pending = null
    const baseVersion = version
    emit({ kind: 'saving', version })
    const mine = ++sent

    const work = (async (): Promise<void> => {
      try {
        const res = await opts.save(payload, baseVersion)
        if (disposed || mine !== sent) return
        if (res.ok) {
          version = res.draftVersion
          // 回执只确认本次提交；排队中的新修改还没有保存。
          emit(pending !== null ? { kind: 'dirty', version } : { kind: 'saved', version, savedAt: formatTime(new Date()) })
          if (pending !== null) armTimer()
        } else if ('conflict' in res) {
          pending = payload
          emit({ kind: 'conflict', version, currentVersion: res.currentVersion })
        } else {
          // 保留待存稿（若期间用户没有更新的版本）以便恢复或重试
          if (pending === null) pending = payload
          emit({ kind: 'error', version, message: res.issues.join('; ') || 'save failed' })
        }
      } catch (e) {
        if (disposed || mine !== sent) return
        if (pending === null) pending = payload
        emit({ kind: 'error', version, message: e instanceof Error ? e.message : String(e) })
      } finally {
        if (mine === sent) inFlight = null
      }
    })()

    inFlight = work
    await work
  }

  return {
    schedule(payload) {
      if (disposed) return
      pending = payload
      if (state.kind === 'conflict') return
      if (inFlight === null) {
        emit({ kind: 'dirty', version })
        armTimer()
      }
    },
    async flush() {
      if (disposed) return
      clearTimer()
      if (inFlight !== null) await inFlight
      if (pending !== null && state.kind !== 'conflict') {
        await runSave()
      }
    },
    resetVersion(nextVersion, saved) {
      version = nextVersion
      if (saved) {
        pending = null
        // a save that is still unanswered was made from an older version: it has nothing more to say
        sent++
        inFlight = null
      }
      clearTimer()
      emit({ kind: 'idle', version })
    },
    async hold() {
      held = true
      clearTimer()
      if (inFlight === null) return
      let limit: ReturnType<typeof setTimeout> | undefined
      await Promise.race([inFlight, new Promise<void>((done) => (limit = setTimeout(done, HOLD_WAIT_MS)))])
      clearTimeout(limit)
    },
    resume(unsaved) {
      held = false
      pending = unsaved
      // after a conflict nothing is sent by itself
      if (disposed || state.kind === 'conflict' || inFlight !== null) return
      if (unsaved === null) {
        if (state.kind !== 'saved') emit({ kind: 'idle', version })
        return
      }
      emit({ kind: 'dirty', version })
      armTimer()
    },
    getState() {
      return state
    },
    getVersion() {
      return version
    },
    dispose() {
      disposed = true
      clearTimer()
    },
  }
}
