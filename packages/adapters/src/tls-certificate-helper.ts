// Calls the server's certificate helper (infra/deploy/waimao-cert.cjs). Arguments are passed as an array, never
// through a shell. The helper prints one JSON line.
import { execFile } from 'node:child_process'

export interface TlsCertificateResult {
  readonly ok: boolean
  readonly reason?: string
  readonly notAfter?: string
}

export interface TlsCertificateHelper {
  issue(hostname: string): Promise<TlsCertificateResult>
  remove(hostname: string): Promise<TlsCertificateResult>
}

export function createTlsCertificateHelper(command: readonly [string, ...string[]]): TlsCertificateHelper {
  const [file, ...prefix] = command
  const run = (op: 'issue' | 'remove', hostname: string) =>
    new Promise<TlsCertificateResult>((resolve) => {
      execFile(file, [...prefix, op, hostname], { timeout: 10 * 60 * 1000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        try {
          const parsed = JSON.parse(stdout.trim().split('\n').pop() ?? '') as TlsCertificateResult
          if (typeof parsed.ok === 'boolean') return resolve(parsed)
        } catch {
          // no answer from the helper
        }
        // Missing binary or sudo refusing to run it: the service is not installed on this server
        resolve({ ok: false, reason: error && !error.killed ? 'NOT_INSTALLED' : 'BUSY' })
      })
    })
  return { issue: (hostname) => run('issue', hostname), remove: (hostname) => run('remove', hostname) }
}
