// B1-03: a macro project is refused the CLEAN mark whatever the letter case of its name inside the Office package.
import { createServer, type Server } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { screenUpload } from '@/server/virus-scan'

let clamd: Server

beforeAll(async () => {
  // a local scanner that finds no virus
  clamd = createServer((socket) => {
    socket.once('data', () => socket.end('stream: OK\0'))
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
  const address = clamd.address() as { port: number }
  vi.stubEnv('CLAMD_ADDRESS', `127.0.0.1:${address.port}`)
})

afterAll(() => {
  vi.unstubAllEnvs()
  clamd.close()
})

/** Zip member names are stored as they are, so the name alone stands for the member here. */
const office = (member: string) => Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from(member, 'latin1')])

describe('virus scan: macro project names', () => {
  it('marks a package without a macro project CLEAN', async () => {
    expect(await screenUpload(office('word/document.xml'), 'sheet.docx')).toBe('CLEAN')
  })

  it.each(['word/vbaProject.bin', 'word/VBAProject.bin', 'word/VBAPROJECT.BIN', 'xl/vbaproject.bin'])('never marks %s CLEAN', async (member) => {
    const ext = member.startsWith('xl/') ? 'xlsx' : 'docx'
    expect(await screenUpload(office(member), `file.${ext}`)).toBe('PENDING')
  })
})
