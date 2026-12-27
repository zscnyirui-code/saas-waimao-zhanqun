// B1-03 virus scanner adapter: clamd over TCP, INSTREAM command. Only a complete "stream: OK" answer to a completely
// sent file is clean; every other outcome is an error, an infection or "no scanner configured".
import { connect } from 'node:net'

export type FileScanResult =
  | { status: 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'not_configured' }
  | { status: 'error'; reason: 'timeout' | 'too_large' | 'unavailable' | 'bad_reply' | 'misconfigured' }

export interface FileScanner {
  /** false: no scanner is set up at all, so there is nothing to ask */
  readonly configured?: boolean
  scan(bytes: Uint8Array): Promise<FileScanResult>
}

const CHUNK = 64 * 1024
const MAX_REPLY = 4096
const error = (reason: Extract<FileScanResult, { status: 'error' }>['reason']): FileScanResult => ({ status: 'error', reason })

/** What the whole answer of clamd means. */
function read(reply: string): FileScanResult {
  if (reply === 'stream: OK\0') return { status: 'clean' }
  const signature = /^stream: ([\x20-\x7e]{1,200}) FOUND\0$/.exec(reply)?.[1]
  if (signature) return { status: 'infected', signature }
  return error(/size limit exceeded\. ERROR\0$/.test(reply) ? 'too_large' : 'bad_reply')
}

/** `timeoutMs` limits one scan in total, not the pause between two bytes. */
export function createClamdFileScanner(o: { host: string; port: number; timeoutMs?: number; maxBytes?: number }): FileScanner {
  const { host, port, timeoutMs = 60_000, maxBytes = 50 * 1024 * 1024 } = o
  return {
    async scan(bytes) {
      if (bytes.byteLength > maxBytes) return error('too_large')
      return new Promise<FileScanResult>((resolve) => {
        const socket = connect({ host, port })
        const received: Buffer[] = []
        let size = 0
        let sent = false
        const done = (result: FileScanResult) => {
          clearTimeout(timer)
          socket.destroy()
          resolve(result)
        }
        const timer = setTimeout(() => done(error('timeout')), timeoutMs)
        const reply = () => Buffer.concat(received).toString('latin1')
        socket.on('data', (data) => {
          received.push(data)
          size += data.length
          if (size > MAX_REPLY) done(error('bad_reply'))
        })
        // one turn of the event loop first, so that the callback of the last write has run
        socket.on('end', () =>
          setImmediate(() => {
            const result = read(reply())
            done(result.status === 'clean' && !sent ? error('bad_reply') : result)
          }),
        )
        // clamd hangs up in the middle of a file that is over its own limit
        socket.on('error', () => done(error(/size limit exceeded/.test(reply()) ? 'too_large' : 'unavailable')))
        socket.write('zINSTREAM\0')
        for (let at = 0; at < bytes.byteLength; at += CHUNK) {
          const chunk = bytes.subarray(at, at + CHUNK)
          const length = Buffer.alloc(4)
          length.writeUInt32BE(chunk.byteLength)
          socket.write(length)
          socket.write(chunk)
        }
        socket.write(Buffer.alloc(4), (failed) => {
          sent = !failed
        })
      })
    },
  }
}

/** CLAMD_HOST and CLAMD_PORT. Both missing: no scanner. Half an address or a bad port is an error, never clean. */
export function createFileScannerFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): FileScanner {
  const host = env.CLAMD_HOST?.trim() ?? ''
  const port = env.CLAMD_PORT?.trim() ?? ''
  if (!host && !port) return { configured: false, scan: async () => ({ status: 'not_configured' }) }
  if (!host || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return { scan: async () => error('misconfigured') }
  return createClamdFileScanner({ host, port: Number(port) })
}
