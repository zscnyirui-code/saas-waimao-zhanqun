// Virus scan through a local clamd (INSTREAM protocol). The address is a unix socket path or a loopback
// host:port from CLAMD_ADDRESS; clamd is never reached over a network. Anything that is not a definite
// answer (not configured, down, slow, size or encryption limit) is "unavailable", never "clean".
import { existsSync } from 'node:fs'
import { connect } from 'node:net'

export type VirusScanResult = { readonly status: 'clean' } | { readonly status: 'infected'; readonly signature: string } | { readonly status: 'unavailable' }

const UNAVAILABLE: VirusScanResult = { status: 'unavailable' }
const CHUNK = 64 * 1024

function target(address: string): { path: string } | { host: string; port: number } | null {
  const path = address.replace(/^unix:/, '')
  if (path.startsWith('/')) return { path }
  const tcp = /^(127\.0\.0\.1|localhost):(\d{1,5})$/.exec(address)
  return tcp ? { host: tcp[1] as string, port: Number(tcp[2]) } : null
}

export async function scanForViruses(bytes: Uint8Array, address?: string, timeoutMs?: number): Promise<VirusScanResult> {
  const result = await inspectForViruses(bytes, address, timeoutMs)
  return result.status === 'unscannable' ? UNAVAILABLE : result
}

/** Whether a scanner is set up here at all: a usable CLAMD_ADDRESS and, for a unix socket, the socket itself. */
export function virusScannerConfigured(address: string | undefined = process.env.CLAMD_ADDRESS): boolean {
  const to = address ? target(address.trim()) : null
  return to !== null && (!('path' in to) || existsSync(to.path))
}

/** As scanForViruses, but tells a file clamd cannot look inside ("unscannable") from a scanner that does not answer. */
export function inspectForViruses(
  bytes: Uint8Array,
  address: string | undefined = process.env.CLAMD_ADDRESS,
  timeoutMs = 30_000,
): Promise<VirusScanResult | { readonly status: 'unscannable' }> {
  const to = address ? target(address.trim()) : null
  if (!to) return Promise.resolve(UNAVAILABLE)
  return new Promise((resolve) => {
    const socket = connect(to)
    const reply: Buffer[] = []
    const done = (result: VirusScanResult | { readonly status: 'unscannable' }) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    // one deadline for the whole exchange, so a stalled or trickling daemon cannot hold the upload
    const timer = setTimeout(() => done(UNAVAILABLE), timeoutMs)
    socket.on('error', () => done(UNAVAILABLE))
    socket.on('data', (chunk) => {
      reply.push(chunk)
      if (chunk.includes(0)) done(parse(Buffer.concat(reply).toString('utf8')))
    })
    socket.on('end', () => done(parse(Buffer.concat(reply).toString('utf8'))))
    socket.on('connect', () => {
      socket.write('zINSTREAM\0')
      for (let at = 0; at < bytes.length; at += CHUNK) {
        const part = bytes.subarray(at, at + CHUNK)
        const size = Buffer.alloc(4)
        size.writeUInt32BE(part.length)
        socket.write(size)
        socket.write(part)
      }
      socket.write(Buffer.alloc(4))
    })
  })
}

function parse(reply: string): VirusScanResult | { readonly status: 'unscannable' } {
  const line = reply.replace(/\0.*$/s, '').trim()
  if (line === 'stream: OK') return { status: 'clean' }
  const signature = /^stream: (.+) FOUND$/.exec(line)?.[1]
  // "Heuristics.Limits.*" and "Heuristics.Encrypted.*" mean clamd could not look inside, not that it found a virus
  if (!signature) return UNAVAILABLE
  if (/^Heuristics\.(Limits|Encrypted)\./.test(signature)) return { status: 'unscannable' }
  return { status: 'infected', signature }
}
