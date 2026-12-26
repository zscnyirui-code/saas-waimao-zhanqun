// scanForViruses against a stand-in that speaks the INSTREAM framing: only a definite "OK" may count as clean.

import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { scanForViruses } from '../src/clamav-scan.ts'

describe('clamd INSTREAM adapter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clamd-'))
  const socket = join(dir, 'clamd.sock')
  let reply: string | null = 'stream: OK'
  let received = Buffer.alloc(0)
  let server: Server

  beforeAll(async () => {
    server = createServer((c) => {
      received = Buffer.alloc(0)
      c.on('data', (chunk) => {
        received = Buffer.concat([received, chunk])
        if (received.subarray(-4).equals(Buffer.alloc(4)) && reply !== null) c.end(`${reply}\0`)
      })
    })
    await new Promise<void>((r) => server.listen(socket, r))
  })
  afterAll(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('sends the whole file in length-prefixed chunks', async () => {
    const bytes = Buffer.alloc(150_000, 7)
    expect(await scanForViruses(bytes, `unix:${socket}`)).toEqual({ status: 'clean' })
    let at = 'zINSTREAM\0'.length
    const parts: Buffer[] = []
    for (let size = received.readUInt32BE(at); size > 0; size = received.readUInt32BE(at)) {
      parts.push(received.subarray(at + 4, at + 4 + size))
      at += 4 + size
    }
    expect(Buffer.concat(parts).equals(bytes)).toBe(true)
  })

  it('reports a found signature, and treats limits, errors, silence and absence as unavailable', async () => {
    const scan = () => scanForViruses(Buffer.from('x'), socket, 300)
    reply = 'stream: Win.Test.Sample FOUND'
    expect(await scan()).toEqual({ status: 'infected', signature: 'Win.Test.Sample' })
    for (const answer of [
      'stream: Heuristics.Limits.Exceeded.MaxScanSize FOUND',
      'stream: Heuristics.Encrypted.PDF FOUND',
      'INSTREAM size limit exceeded. ERROR',
      '',
      null,
    ]) {
      reply = answer
      expect(await scan()).toEqual({ status: 'unavailable' })
    }
    expect(await scanForViruses(Buffer.from('x'), join(dir, 'missing.sock'))).toEqual({ status: 'unavailable' })
    expect(await scanForViruses(Buffer.from('x'), undefined)).toEqual({ status: 'unavailable' })
    expect(await scanForViruses(Buffer.from('x'), '10.0.0.5:3310')).toEqual({ status: 'unavailable' })
  })
})
