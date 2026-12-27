// B1-03 file scanner adapter: the clamd protocol, spoken to a FAKE clamd that runs inside this test process.
// The fake is not a virus scanner. It only parses the INSTREAM framing and answers what the test tells it to.
// Rule under test: only a complete, literal "stream: OK" to a completely sent file is clean; everything else is not.
import { randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createClamdFileScanner, createFileScannerFromEnv } from '../src/file-scan-clamd.ts'

// The EICAR test string is put together at run time so that no scanner ever flags this repository.
const EICAR = ['X5O!P%@AP[4', '\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-', 'ANTIVIRUS-TEST-', 'FILE!$H+H*'].join('')
const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'))

interface Session {
  /** every byte the client sent, exactly as sent */
  raw: Buffer
  chunks: Buffer[]
  /** the file as the fake put it together again */
  body: Buffer
  /** the zero-length chunk arrived */
  finished: boolean
  closed: boolean
}
type Answer = (body: Buffer, socket: Socket, end: string) => void

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const undo of cleanups.splice(0).reverse()) await undo()
})

/** FAKE clamd. `answer` runs once, when the zero-length chunk has arrived. */
async function fakeClamd(answer: Answer, options: { onConnect?: (socket: Socket) => void } = {}) {
  const sessions: Session[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    const session: Session = { raw: Buffer.alloc(0), chunks: [], body: Buffer.alloc(0), finished: false, closed: false }
    sessions.push(session)
    sockets.add(socket)
    const received: Buffer[] = []
    socket.on('error', () => {})
    socket.on('close', () => {
      session.closed = true
      sockets.delete(socket)
    })
    socket.on('data', (data) => {
      received.push(data)
      session.raw = Buffer.concat(received)
      if (session.finished) return
      const command = /^(?:zINSTREAM\0|nINSTREAM\n)/.exec(session.raw.toString('latin1', 0, 10))?.[0]
      if (!command) {
        if (session.raw.length >= 10) socket.end('UNKNOWN COMMAND\0')
        return
      }
      const chunks: Buffer[] = []
      let at = command.length
      while (at + 4 <= session.raw.length) {
        const length = session.raw.readUInt32BE(at)
        if (length === 0) {
          session.finished = true
          session.chunks = chunks
          session.body = Buffer.concat(chunks)
          answer(session.body, socket, command.endsWith('\0') ? '\0' : '\n')
          return
        }
        if (at + 4 + length > session.raw.length) return
        chunks.push(session.raw.subarray(at + 4, at + 4 + length))
        at += 4 + length
      }
    })
    options.onConnect?.(socket)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const stop = () =>
    new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy()
      server.close(() => resolve())
    })
  cleanups.push(stop)
  const address = { host: '127.0.0.1', port: (server.address() as { port: number }).port }
  return { address, sessions, stop }
}

const says =
  (reply: string): Answer =>
  (_body, socket, end) =>
    socket.end(`${reply}${end}`)
const likeClamd: Answer = (body, socket, end) => socket.end(body.includes(EICAR, 0, 'latin1') ? `stream: Eicar-Test-Signature FOUND${end}` : `stream: OK${end}`)
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((r) => setTimeout(r, 10))
  expect(condition()).toBe(true)
}

describe('clamd file scanner: what goes over the wire', () => {
  it('sends INSTREAM, 4-byte big-endian length, the data, then one zero-length chunk and nothing else', async () => {
    const clamd = await fakeClamd(says('stream: OK'))
    expect(await createClamdFileScanner({ ...clamd.address }).scan(bytes('hello'))).toEqual({ status: 'clean' })
    const raw = clamd.sessions[0]?.raw.toString('latin1') ?? ''
    expect(['zINSTREAM\0', 'nINSTREAM\n']).toContain(raw.slice(0, 10))
    expect(Buffer.from(raw.slice(10), 'latin1').toString('hex')).toBe('00000005' + '68656c6c6f' + '00000000')
  })

  it('delivers a file of several hundred kilobytes byte for byte', async () => {
    const clamd = await fakeClamd(says('stream: OK'))
    const file = new Uint8Array(randomBytes(700_001))
    const before = Buffer.from(file)
    expect(await createClamdFileScanner({ ...clamd.address }).scan(file)).toEqual({ status: 'clean' })
    const session = clamd.sessions[0]
    expect(session?.body.equals(before)).toBe(true)
    // command + one length per chunk + data + zero chunk: no stray byte
    expect(session?.raw.length).toBe(10 + (session?.chunks.length ?? 0) * 4 + file.length + 4)
    expect(Buffer.from(file).equals(before)).toBe(true)
  })
})

describe('clamd file scanner: what the answer means', () => {
  it('names the signature of an infected file, and keeps parallel scans apart', async () => {
    const clamd = await fakeClamd(likeClamd)
    const scanner = createClamdFileScanner({ ...clamd.address })
    const infected = { status: 'infected', signature: 'Eicar-Test-Signature' }
    expect(await Promise.all([scanner.scan(bytes('one')), scanner.scan(bytes(`x${EICAR}`)), scanner.scan(bytes('two'))])).toEqual([
      { status: 'clean' },
      infected,
      { status: 'clean' },
    ])
  })

  it('reads an answer that arrives in pieces', async () => {
    const slowly =
      (...parts: string[]): Answer =>
      (_body, socket, end) => {
        parts.forEach((part, i) => {
          setTimeout(() => (i === parts.length - 1 ? socket.end(`${part}${end}`) : socket.write(part)), i * 25)
        })
      }
    const ok = await fakeClamd(slowly('stre', 'am: ', 'OK'))
    expect(await createClamdFileScanner({ ...ok.address, timeoutMs: 3000 }).scan(bytes('x'))).toEqual({ status: 'clean' })
    const bad = await fakeClamd(slowly('stream: Win.Test.OK', '-1 FOU', 'ND'))
    expect(await createClamdFileScanner({ ...bad.address, timeoutMs: 3000 }).scan(bytes('x'))).toEqual({ status: 'infected', signature: 'Win.Test.OK-1' })
  })

  it.each([
    'stream: OKAY',
    'stream: NOT OK',
    'OK',
    'PONG',
    '',
    'stream: ',
    'UNKNOWN COMMAND',
    "stream: Can't allocate memory ERROR",
    'stream: OK ERROR',
    'other: OK',
  ])('treats the odd answer %j as an error, not as clean', async (reply) => {
    const clamd = await fakeClamd(says(reply))
    expect(await createClamdFileScanner({ ...clamd.address, timeoutMs: 3000 }).scan(bytes('x'))).toEqual({ status: 'error', reason: 'bad_reply' })
  })

  it('does not stop reading at a first OK when more was answered', async () => {
    const clamd = await fakeClamd((_body, socket, end) => socket.end(`stream: OK${end}stream: Eicar-Test-Signature FOUND${end}`))
    expect((await createClamdFileScanner({ ...clamd.address, timeoutMs: 3000 }).scan(bytes('x'))).status).not.toBe('clean')
  })

  it('treats an answer without its end mark as cut off, even when it reads OK', async () => {
    for (const cut of ['stream: OK', 'stream: Eicar-Te', '']) {
      const clamd = await fakeClamd((_body, socket) => socket.end(cut))
      expect(await createClamdFileScanner({ ...clamd.address, timeoutMs: 3000 }).scan(bytes('x')), cut).toEqual({ status: 'error', reason: 'bad_reply' })
    }
  })

  it('never calls a file clean when the scanner answered OK before it had the whole file', async () => {
    const clamd = await fakeClamd(
      () => {
        throw new Error('the fake must not have received the whole file')
      },
      {
        onConnect: (socket) => {
          socket.once('data', () => {
            socket.pause()
            socket.end('stream: OK\0')
          })
        },
      },
    )
    // far more than the socket buffers hold, so most of it can not have been sent yet
    const result = await createClamdFileScanner({ ...clamd.address, timeoutMs: 5000 }).scan(new Uint8Array(40 * 1024 * 1024))
    expect(result.status).toBe('error')
  })
})

describe('clamd file scanner: limits and missing scanner', () => {
  it('gives up after the time limit in total, also when single bytes keep trickling in, and hangs up', async () => {
    const silent = await fakeClamd(() => {})
    const started = Date.now()
    expect(await createClamdFileScanner({ ...silent.address, timeoutMs: 200 }).scan(bytes('x'))).toEqual({ status: 'error', reason: 'timeout' })
    expect(Date.now() - started).toBeLessThan(2000)
    await until(() => silent.sessions[0]?.closed === true)

    const trickle = await fakeClamd((_body, socket) => {
      const timer = setInterval(() => (socket.destroyed ? clearInterval(timer) : socket.write('s')), 40)
      cleanups.push(() => clearInterval(timer))
    })
    const again = Date.now()
    expect(await createClamdFileScanner({ ...trickle.address, timeoutMs: 300 }).scan(bytes('x'))).toEqual({ status: 'error', reason: 'timeout' })
    expect(Date.now() - again).toBeLessThan(2000)
  })

  it('refuses a file over the size limit without sending any of it, and accepts one at the limit', async () => {
    const clamd = await fakeClamd(says('stream: OK'))
    const scanner = createClamdFileScanner({ ...clamd.address, maxBytes: 10 })
    expect(await scanner.scan(new Uint8Array(11))).toEqual({ status: 'error', reason: 'too_large' })
    expect(clamd.sessions).toHaveLength(0)
    expect(await scanner.scan(new Uint8Array(10))).toEqual({ status: 'clean' })
  })

  it('takes the largest allowed upload, 50 MB, with its default limits', async () => {
    let received = 0
    const server = createServer((socket) => {
      let tail = Buffer.alloc(0)
      socket.on('error', () => {})
      socket.on('data', (data) => {
        received += data.length
        tail = Buffer.concat([tail, data]).subarray(-5)
        // the file is all 0x01, so four zero bytes at the end are the closing chunk
        if (tail.equals(Buffer.from([1, 0, 0, 0, 0]))) socket.end('stream: OK\0')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const size = 50 * 1024 * 1024
    const scanner = createClamdFileScanner({ host: '127.0.0.1', port: (server.address() as { port: number }).port })
    expect(await scanner.scan(new Uint8Array(size).fill(1))).toEqual({ status: 'clean' })
    expect(received).toBeGreaterThan(size)
  })

  it("reports clamd's own size limit as too large", async () => {
    const clamd = await fakeClamd(says('INSTREAM size limit exceeded. ERROR'))
    expect(await createClamdFileScanner({ ...clamd.address }).scan(bytes('x'))).toEqual({ status: 'error', reason: 'too_large' })
  })

  it('reports a scanner that is not there as unavailable', async () => {
    const gone = await fakeClamd(says('stream: OK'))
    await gone.stop()
    expect(await createClamdFileScanner({ ...gone.address }).scan(bytes('x'))).toEqual({ status: 'error', reason: 'unavailable' })
  })

  it('is "not configured" only when CLAMD_HOST and CLAMD_PORT are both missing', async () => {
    for (const env of [{}, { CLAMD_HOST: '', CLAMD_PORT: '' }, { CLAMD_HOST: '  ', CLAMD_PORT: undefined }]) {
      expect(await createFileScannerFromEnv(env).scan(bytes('x')), JSON.stringify(env)).toEqual({ status: 'not_configured' })
    }
  })

  it('reports half an address or a bad port as an error, never as clean and never as "not configured"', async () => {
    const clamd = await fakeClamd(says('stream: OK'))
    const host = '127.0.0.1'
    const port = String(clamd.address.port)
    for (const env of [
      { CLAMD_HOST: host },
      { CLAMD_HOST: host, CLAMD_PORT: ' ' },
      { CLAMD_PORT: port },
      { CLAMD_HOST: host, CLAMD_PORT: '0' },
      { CLAMD_HOST: host, CLAMD_PORT: '-1' },
      { CLAMD_HOST: host, CLAMD_PORT: '65536' },
      { CLAMD_HOST: host, CLAMD_PORT: 'clamd' },
      { CLAMD_HOST: host, CLAMD_PORT: `${port}abc` },
      { CLAMD_HOST: host, CLAMD_PORT: `${port}.5` },
    ]) {
      expect(await createFileScannerFromEnv(env).scan(bytes('x')), JSON.stringify(env)).toEqual({ status: 'error', reason: 'misconfigured' })
    }
    expect(clamd.sessions).toHaveLength(0)
  })

  it('takes the address from CLAMD_HOST and CLAMD_PORT', async () => {
    const clamd = await fakeClamd(likeClamd)
    const scanner = createFileScannerFromEnv({ CLAMD_HOST: ` ${clamd.address.host} `, CLAMD_PORT: ` ${clamd.address.port} ` })
    expect(await scanner.scan(bytes(EICAR))).toEqual({ status: 'infected', signature: 'Eicar-Test-Signature' })
    expect(await scanner.scan(bytes('a photo'))).toEqual({ status: 'clean' })
  })
})

// The only test here that meets a REAL clamd. Reported as skipped unless both variables are set in the test environment.
const realClamd = Boolean(process.env.CLAMD_HOST?.trim() && process.env.CLAMD_PORT?.trim())
describe.skipIf(!realClamd)('real clamd at CLAMD_HOST and CLAMD_PORT', () => {
  it('calls a small clean file clean and the EICAR test file infected', async () => {
    const scanner = createFileScannerFromEnv(process.env)
    expect(await scanner.scan(bytes('A plain text file without anything harmful.\n'))).toEqual({ status: 'clean' })
    const infected = await scanner.scan(bytes(EICAR))
    expect(infected.status).toBe('infected')
    // the exact name depends on the signature database
    expect(infected.status === 'infected' ? infected.signature : '').toMatch(/eicar/i)
  }, 60_000)
})
