// FIX-M-I6 独立验收测试（J2-03，非实现方编写）：I6-06 SSRF 防护与上传沙箱检查加固。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“只允许公网地址，解析后复核；上传文件在沙箱里处理”，
// 交叉评审 docs/engineering/reviews/M-I6-cross-review.md 发现 P6、P7。
// 约定：SSRF 拦截一律抛 AppError('forbidden') 且 ssrfBlockedCount 每次拦截 +1；上传检查返回 { safe: false, reason }。
// 纯函数测试，不连数据库，不做真实 DNS 解析（全部注入 resolveIps）。

import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const PUBLIC_V4 = '93.184.216.34'
const PUBLIC_V6 = '2606:2800:220:1:248:1893:25c8:1946'
const publicResolver = async () => [PUBLIC_V4]

async function expectSsrfBlocked(sec: ReturnType<typeof svc>, url: string, resolver: (h: string) => Promise<readonly string[]>, label: string) {
  const before = sec.getObservabilityMetrics().ssrfBlockedCount
  let caught: unknown
  try {
    await sec.assertSafePublicWebhookOrFetchUrl(url, resolver)
  } catch (err) {
    caught = err
  }
  expect(caught, `${label} 应被拦截`).toBeInstanceOf(AppError)
  expect((caught as AppError).code, `${label} 错误码`).toBe('forbidden')
  expect(sec.getObservabilityMetrics().ssrfBlockedCount, `${label} 计数`).toBe(before + 1)
}

describe('FIX-M-I6 · I6-06 SSRF：解析结果为私网的各种 IPv6 / IPv4 写法必须被拒', () => {
  const resolvedPrivate: Array<[string, string]> = [
    // NAT64 64:ff9b::/96 嵌入私网或元数据地址
    ['64:ff9b::a9fe:a9fe', 'NAT64 → 169.254.169.254'],
    ['64:ff9b::169.254.169.254', 'NAT64 点分写法 → 元数据'],
    ['64:ff9b::7f00:1', 'NAT64 → 127.0.0.1'],
    ['64:ff9b::a00:5', 'NAT64 → 10.0.0.5'],
    // IPv4 映射 / 兼容 IPv6
    ['::ffff:127.0.0.1', 'IPv4 映射回环'],
    ['::FFFF:169.254.169.254', 'IPv4 映射元数据（大写）'],
    ['::ffff:a9fe:a9fe', 'IPv4 映射元数据（十六进制）'],
    ['0:0:0:0:0:ffff:7f00:1', 'IPv4 映射回环（全展开）'],
    ['::a9fe:a9fe', 'IPv4 兼容地址 → 元数据'],
    ['::127.0.0.1', 'IPv4 兼容地址 → 回环'],
    // 6to4 嵌入私网
    ['2002:a9fe:a9fe::1', '6to4 → 169.254.169.254'],
    ['2002:7f00:1::1', '6to4 → 127.0.0.1'],
    // 回环 / 未指定地址的展开写法
    ['0:0:0:0:0:0:0:1', '展开写法回环'],
    ['0000::1', '前导零回环'],
    ['0:0:0:0:0:0:0:0', '展开写法未指定地址'],
    // 链路本地、站点本地、ULA
    ['fe80::1', 'IPv6 链路本地'],
    ['FE80::a9fe:a9fe', 'IPv6 链路本地（大写）'],
    ['febf::1', 'IPv6 链路本地上界'],
    ['fec0::1', 'IPv6 站点本地（已废弃）'],
    ['fd00:ec2::254', 'AWS IPv6 元数据（ULA）'],
    // 云元数据 IPv4
    ['169.254.169.254', 'AWS/GCP/Azure 元数据'],
    ['169.254.170.2', 'AWS ECS 任务元数据'],
    ['100.100.100.200', '阿里云元数据'],
    ['168.63.129.16', 'Azure WireServer'],
    // 其他保留
    ['0.0.0.0', '未指定地址'],
    ['127.255.255.254', '回环段上界'],
    ['255.255.255.255', '广播'],
  ]

  for (const [ip, label] of resolvedPrivate) {
    it(`拒绝解析到 ${ip}（${label}）`, async () => {
      const sec = svc()
      await expectSsrfBlocked(sec, 'https://hook.partner.example/cb', async () => [ip], label)
    })
  }

  it('解析结果里只要混有一个私网地址（含 NAT64 写法）就整体拒绝', async () => {
    const sec = svc()
    await expectSsrfBlocked(sec, 'https://mixed.partner.example/', async () => [PUBLIC_V4, PUBLIC_V6, '64:ff9b::a9fe:a9fe'], '混合解析')
  })
})

describe('FIX-M-I6 · I6-06 SSRF：URL 里直接写的非常规 IP 字面量必须被拒', () => {
  const literalUrls: Array<[string, string]> = [
    ['https://2130706433/', '十进制回环'],
    ['https://0x7f000001/', '十六进制回环'],
    ['https://0177.0.0.1/', '八进制回环'],
    ['https://0x7f.1/', '混合进制回环'],
    ['https://127.1/', '缩写回环'],
    ['https://0/', '零地址'],
    ['https://2852039166/', '十进制元数据 169.254.169.254'],
    ['https://0xa9fea9fe/', '十六进制元数据'],
    ['https://0251.0376.0251.0376/', '八进制元数据'],
    ['https://[::ffff:169.254.169.254]/', 'IPv4 映射元数据字面量'],
    ['https://[64:ff9b::169.254.169.254]/', 'NAT64 元数据字面量'],
    ['https://[0:0:0:0:0:0:0:1]/', '展开回环字面量'],
    ['https://[fe80::1]/', '链路本地字面量'],
    ['https://[::]/', '未指定地址字面量'],
  ]

  for (const [url, label] of literalUrls) {
    it(`拒绝 ${url}（${label}），即使注入的解析器返回公网地址`, async () => {
      const sec = svc()
      await expectSsrfBlocked(sec, url, publicResolver, label)
    })
  }
})

describe('FIX-M-I6 · I6-06 SSRF：内部主机名变体与协议白名单', () => {
  const blockedHosts: Array<[string, string]> = [
    ['https://localhost./', '带结尾点的 localhost'],
    ['https://LOCALHOST/', '大写 localhost'],
    ['https://api.localhost/', 'localhost 子域'],
    ['https://metadata.google.internal./', '带结尾点的 GCP 元数据主机名'],
    ['https://METADATA.GOOGLE.INTERNAL/', '大写 GCP 元数据主机名'],
    ['https://instance-data.ec2.internal/', 'AWS 元数据主机名'],
  ]
  for (const [url, label] of blockedHosts) {
    it(`拒绝 ${url}（${label}），即使解析器返回公网地址`, async () => {
      const sec = svc()
      await expectSsrfBlocked(sec, url, publicResolver, label)
    })
  }

  const blockedSchemes = [
    'ftp://files.partner.example/a',
    'gopher://partner.example:70/_x',
    'file:///etc/passwd',
    'data:text/plain,hello',
    'javascript:alert(1)',
    'ws://partner.example/socket',
    'wss://partner.example/socket',
    'dict://partner.example:11211/stat',
    'ldap://partner.example/',
    'jar:https://partner.example/a.jar!/',
  ]
  for (const url of blockedSchemes) {
    it(`协议只允许 http/https：拒绝 ${url.split(':')[0]}:`, async () => {
      const sec = svc()
      await expectSsrfBlocked(sec, url, publicResolver, url)
    })
  }

  it('解析器返回空数组、非 IP 字符串或抛错时一律拒绝（fail-closed）', async () => {
    const sec = svc()
    await expectSsrfBlocked(sec, 'https://empty.partner.example/', async () => [], '空解析')
    await expectSsrfBlocked(sec, 'https://garbage.partner.example/', async () => ['not-an-ip'], '非 IP')
    await expectSsrfBlocked(
      sec,
      'https://throws.partner.example/',
      async () => {
        throw new Error('dns down')
      },
      '解析抛错',
    )
  })

  it('对照组：公网 IPv4 与公网 IPv6 正常放行，返回规范化 URL 与解析出的 IP', async () => {
    const sec = svc()
    const v4 = await sec.assertSafePublicWebhookOrFetchUrl('https://hook.partner.example/cb', async () => [PUBLIC_V4])
    expect(v4.verifiedIps).toEqual([PUBLIC_V4])
    expect(v4.normalizedUrl).toBe('https://hook.partner.example/cb')
    const v6 = await sec.assertSafePublicWebhookOrFetchUrl('https://hook6.partner.example/cb', async () => [PUBLIC_V6])
    expect(v6.verifiedIps).toEqual([PUBLIC_V6])
    expect(sec.getObservabilityMetrics().ssrfBlockedCount).toBe(0)
  })
})

describe('FIX-M-I6 · I6-06 上传沙箱：MIME 伪装与主动内容', () => {
  const enc = (s: string) => new TextEncoder().encode(s)
  const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]
  const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]

  const blocked: Array<[string, { fileName: string; declaredMime: string; bytes: Uint8Array }]> = [
    ['声明 image/jpeg 实为 HTML', { fileName: 'photo.jpg', declaredMime: 'image/jpeg', bytes: enc('<html><script>alert(1)</script></html>') }],
    ['声明 image/gif 实为 HTML', { fileName: 'anim.gif', declaredMime: 'image/gif', bytes: enc('<!doctype html><script>alert(1)</script>') }],
    ['声明 image/webp 实为 HTML', { fileName: 'hero.webp', declaredMime: 'image/webp', bytes: enc('<html><body onload=alert(1)>') }],
    ['声明 image/jpeg 实为 PNG（魔数与声明不符）', { fileName: 'photo.jpg', declaredMime: 'image/jpeg', bytes: new Uint8Array(PNG_HEAD) }],
    ['声明 image/png 实为 JPEG（魔数与声明不符）', { fileName: 'photo.png', declaredMime: 'image/png', bytes: new Uint8Array(JPEG_HEAD) }],
    ['声明带参数且大小写混合的 IMAGE/PNG 实为 HTML', { fileName: 'p.png', declaredMime: 'IMAGE/PNG; charset=binary', bytes: enc('<html><script>x</script>') }],
    ['声明 image/png 前导空白/BOM 后是 HTML', { fileName: 'p.png', declaredMime: 'image/png', bytes: enc('﻿  \n<html><script>x</script>') }],
    ['声明 image/png 实为 ELF 可执行', { fileName: 'p.png', declaredMime: 'image/png', bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]) }],
    ['声明 application/pdf 实为 PE 可执行', { fileName: 'spec.pdf', declaredMime: 'application/pdf', bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]) }],
    [
      '声明 image/jpeg 实为 Java class / 胖 Mach-O（CAFEBABE）',
      { fileName: 'a.jpg', declaredMime: 'image/jpeg', bytes: new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00]) },
    ],
    ['text/html 内容配 .txt 后缀', { fileName: 'notes.txt', declaredMime: 'text/html', bytes: enc('<script>alert(1)</script>') }],
    [
      '.xhtml 文件',
      {
        fileName: 'page.xhtml',
        declaredMime: 'application/xhtml+xml',
        bytes: enc('<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>'),
      },
    ],
    ['.shtml 文件', { fileName: 'page.shtml', declaredMime: 'text/html', bytes: enc('<!--#exec cmd="id" -->') }],
    ['带 charset 参数的 SVG 内嵌脚本', { fileName: 'c.xml', declaredMime: 'image/svg+xml; charset=utf-8', bytes: enc('<svg><script>alert(1)</script></svg>') }],
    ['大写 MIME 的 SVG 内嵌脚本', { fileName: 'logo.bin', declaredMime: 'IMAGE/SVG+XML', bytes: enc('<svg><script>alert(1)</script></svg>') }],
    [
      'SVG 用实体编码的 javascript&#58;',
      {
        fileName: 'b.svg',
        declaredMime: 'image/svg+xml',
        bytes: enc(
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript&#58;alert(1)"><text>x</text></a></svg>',
        ),
      },
    ],
    [
      'SVG 用十六进制实体编码 javascript',
      {
        fileName: 'b.svg',
        declaredMime: 'image/svg+xml',
        bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><a href="&#x6a;avascript:alert(1)"><text>x</text></a></svg>'),
      },
    ],
    [
      'SVG 通过 data:text/html 引用外部主动内容',
      {
        fileName: 'b.svg',
        declaredMime: 'image/svg+xml',
        bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><a href="data:text/html;base64,PHNjcmlwdD4="><text>x</text></a></svg>'),
      },
    ],
    [
      '声明 application/octet-stream 但内容是 SVG 脚本、扩展名 .svg',
      { fileName: 'x.svg', declaredMime: 'application/octet-stream', bytes: enc('<svg><script>alert(1)</script></svg>') },
    ],
    [
      '声明 image/png 但内容是 SVG 脚本',
      { fileName: 'x.png', declaredMime: 'image/png', bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
    ],
  ]

  for (const [label, input] of blocked) {
    it(`拒绝：${label}`, () => {
      const sec = svc()
      const res = sec.inspectUntrustedUploadInSandbox(input)
      expect(res.safe, label).toBe(false)
      expect(typeof res.reason === 'string' && res.reason.length > 0, `${label} 应给出 reason`).toBe(true)
    })
  }

  it('对照组：魔数与声明一致的真 PNG、真 JPEG、真 PDF 放行', () => {
    const sec = svc()
    expect(sec.inspectUntrustedUploadInSandbox({ fileName: 'a.png', declaredMime: 'image/png', bytes: new Uint8Array(PNG_HEAD) }).safe).toBe(true)
    expect(sec.inspectUntrustedUploadInSandbox({ fileName: 'a.jpg', declaredMime: 'image/jpeg', bytes: new Uint8Array(JPEG_HEAD) }).safe).toBe(true)
    expect(
      sec.inspectUntrustedUploadInSandbox({
        fileName: 'a.pdf',
        declaredMime: 'application/pdf',
        bytes: enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'),
      }).safe,
    ).toBe(true)
  })

  it('maxBytes 非法（NaN、负数、Infinity）时不能放行任意大小文件（fail-closed）', () => {
    const sec = svc()
    const big = new Uint8Array(64 * 1024 * 1024)
    big.set(PNG_HEAD, 0)
    for (const maxBytes of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      let safe: boolean
      try {
        safe = sec.inspectUntrustedUploadInSandbox({ fileName: 'big.png', declaredMime: 'image/png', bytes: big, maxBytes }).safe
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
        safe = false
      }
      expect(safe, `maxBytes=${maxBytes}`).toBe(false)
    }
  })
})
