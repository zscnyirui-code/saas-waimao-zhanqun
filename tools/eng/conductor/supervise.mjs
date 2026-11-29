// 运行监督（规格第 9 节）：墙钟上限与无进展看门狗。
import { spawn } from 'node:child_process'

const KEEP = 5 * 1024 * 1024

function appendTail(buf, chunk) {
  const s = buf + chunk
  return s.length > KEEP ? s.slice(s.length - KEEP) : s
}

export function runSupervised({ cmd, args = [], cwd, env, wallMs, stallMs, probe, probeEveryMs = 60_000, killGraceMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let stalled = false
    let finished = false
    let lastProgress = Date.now()
    let lastProbe
    const timers = []

    let child
    try {
      // 单独的进程组：终止时连同工位留下的后台孙进程一起杀（否则管道不关，Promise 永不返回）
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    } catch (e) {
      resolve({ code: 127, signal: null, stdout: '', stderr: String(e?.message ?? e), timedOut: false, stalled: false, durationMs: 0 })
      return
    }

    const finish = (code, signal) => {
      if (finished) return
      finished = true
      for (const t of timers) {
        clearTimeout(t)
        clearInterval(t)
      }
      resolve({ code, signal: signal ?? null, stdout, stderr, timedOut, stalled, durationMs: Date.now() - started })
    }

    const signalGroup = (sig) => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig)
        else child.kill(sig)
      } catch {
        try {
          child.kill(sig)
        } catch {}
      }
    }
    const kill = () => {
      signalGroup('SIGTERM')
      timers.push(
        setTimeout(() => {
          if (!finished) signalGroup('SIGKILL')
        }, killGraceMs),
      )
    }

    child.stdout.on('data', (d) => {
      stdout = appendTail(stdout, d.toString())
      lastProgress = Date.now()
    })
    child.stderr.on('data', (d) => {
      stderr = appendTail(stderr, d.toString())
      lastProgress = Date.now()
    })
    child.on('error', (e) => {
      stderr = appendTail(stderr, String(e?.message ?? e))
      finish(127, null)
    })
    child.on('close', (code, signal) => finish(code === null ? (signal ? 128 : 1) : code, signal))
    // 直接子进程退出但管道被孙进程占着时，close 不会来：killGraceMs 后按 exit 的结果结束，并清掉进程组
    child.on('exit', (code, signal) => {
      timers.push(
        setTimeout(() => {
          if (finished) return
          signalGroup('SIGKILL')
          finish(code === null ? (signal ? 128 : 1) : code, signal)
        }, killGraceMs),
      )
    })

    if (Number.isFinite(wallMs) && wallMs > 0) {
      timers.push(
        setTimeout(() => {
          if (finished) return
          timedOut = true
          kill()
        }, wallMs),
      )
    }

    if (Number.isFinite(stallMs) && stallMs > 0) {
      const every = Math.max(10, Math.min(probeEveryMs, stallMs))
      const iv = setInterval(async () => {
        if (finished || timedOut || stalled) return
        if (typeof probe === 'function') {
          try {
            const sig = await probe()
            if (lastProbe !== undefined && sig !== lastProbe) lastProgress = Date.now()
            lastProbe = sig
          } catch {}
        }
        if (Date.now() - lastProgress >= stallMs) {
          stalled = true
          kill()
        }
      }, every)
      timers.push(iv)
    }
  })
}
