// 验收测试：区块属性里反复用到的字段类型。
// 规格出处：C1-05（文案字段分语言、不加载第三方脚本）、C1-07（不允许自定义代码：统计代码只填编号，嵌入只允许 YouTube、Vimeo）、
//           C1-03（属性值可以是 {"$fact": "<事实编号>"}）、C2-03（事实只能以引用形式出现）。
// 期望值来自规格与公开标准（HTML 标签的写法、URL 的协议），不来自实现。

import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  analyticsSchema,
  embedSchema,
  factOnly,
  idSchema,
  imageSchema,
  isSafeUrl,
  linkSchema,
  localized,
  plainText,
  richTextSchema,
  richTextToPlain,
  safeUrl,
  textOrFact,
} from '../src/index.ts'

/** 合法的第 4 版 UUID（版本位 4，变体位 8） */
const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const accepts = (schema: z.ZodType, value: unknown): boolean => schema.safeParse(value).success

describe('编号字段', () => {
  it('接受 UUID，拒绝别的字符串', () => {
    expect(accepts(idSchema, uuid(1))).toBe(true)
    expect(accepts(idSchema, 'not-a-uuid')).toBe(false)
    expect(accepts(idSchema, '')).toBe(false)
    expect(accepts(idSchema, 42)).toBe(false)
  })
})

describe('纯文本字段（C1-07：商户不能插入任意 HTML 或脚本）', () => {
  const text = plainText(200)

  it.each([
    ['成对的标签', '<b>bold</b>'],
    ['脚本标签', '<script>alert(1)</script>'],
    ['带事件属性的图片标签', '<img src=x onerror=alert(1)>'],
    ['只有结束标签', 'hello</div>'],
    ['自闭合标签', 'line one<br/>line two'],
    ['大写标签', '<IFRAME SRC="https://evil.example"></IFRAME>'],
    ['注释', '<!-- hidden -->'],
    ['文档类型声明', '<!DOCTYPE html>'],
    ['跨行的标签', '<a\nhref="https://evil.example">x</a>'],
    ['夹在正常文字中间的标签', 'Best <em>LED</em> lights'],
    ['带 javascript: 的链接标签', '<a href="javascript:alert(1)">click</a>'],
    ['style 标签', '<style>body{display:none}</style>'],
    ['svg 标签', '<svg onload=alert(1)>'],
  ])('拒绝 HTML：%s', (_name, value) => {
    expect(accepts(text, value)).toBe(false)
  })

  it.each([
    ['小于号两边有空格', 'a < b'],
    ['大于和小于的比较', '3 > 2 and 2 < 3'],
    ['技术参数里的比较', 'CRI > 90, THD < 10%'],
    ['小于号后面是数字', 'a<5 and b>3'],
    ['小于等于', 'x <= y'],
    ['箭头', 'A <-> B'],
    ['爱心符号', 'I <3 LED'],
    ['and 符号', 'R&D & QC'],
    ['引号', 'The "best" supplier\'s choice'],
    ['电气参数', 'Input: 100-240V~ 50/60Hz'],
    ['中文', '功率 < 50 瓦，光效 > 120 流明每瓦'],
    ['表情符号', 'Bright idea 💡'],
  ])('不误伤正常文字：%s', (_name, value) => {
    expect(accepts(text, value)).toBe(true)
  })

  // C5-01、C5-02：R1 的英文、简体、繁体，加上 R2 候选的各种语言，正常的文字都不该被当成控制字符拒掉
  it.each([
    ['繁体中文', '高天井燈具，適用於倉庫與廠房'],
    ['西班牙语', 'Fabricación de iluminación LED — señalética'],
    ['德语', 'Größe und Maße für Büroräume'],
    ['法语', 'Éclairage intérieur à haute efficacité'],
    ['葡萄牙语', 'Iluminação de baixo consumo'],
    ['阿拉伯语（从右到左）', 'مصنع إضاءة LED'],
    ['俄语', 'Светодиодные светильники'],
    ['日语', '高天井照明器具のメーカー'],
    ['越南语（带组合声调符号）', 'Đèn LED nhà xưởng tiết kiệm điện'],
    ['印尼语', 'Lampu sorot LED untuk gudang'],
    ['用零宽连接符拼成的表情', '👨‍👩‍👧 family business'],
    ['不换行空格', 'Shenzhen City'],
  ])('不误伤各语言的正常文字：%s', (_name, value) => {
    expect(accepts(text, value)).toBe(true)
  })

  it.each([
    ['空字符 NUL', 'abc\u0000def'],
    ['响铃 BEL', 'abc\u0007def'],
    ['退格 BS', 'abc\u0008def'],
    ['转义 ESC', '\u001b[31mred\u001b[0m'],
    ['单元分隔符 US', 'abc\u001fdef'],
    ['删除 DEL', 'abc\u007fdef'],
  ])('拒绝控制字符：%s', (_name, value) => {
    expect(accepts(text, value)).toBe(false)
  })

  it('C1 区的控制字符（U+0080 到 U+009F）同样是控制字符，也拒绝', () => {
    // Unicode 的控制字符（Cc 类）是 U+0000–U+001F、U+007F–U+009F；HTML 标准同样不允许文本里出现后一段
    const c1 = ['\u0080', '\u0085', '\u008d', '\u009b', '\u009f']
    const leaked = c1.filter((ch) => accepts(text, `abc${ch}def`)).map((ch) => `U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
    expect(leaked).toEqual([])
  })

  it('换行和制表符是正常排版，不算要拒绝的控制字符', () => {
    expect(accepts(text, 'Line one\nLine two')).toBe(true)
    expect(accepts(text, 'Model\tPower')).toBe(true)
  })

  it('从 Windows 上粘贴来的换行（回车加换行）同样是正常排版', () => {
    expect(accepts(text, 'Line one\r\nLine two')).toBe(true)
  })

  it('长度受限（C2-08：标题、描述长度受组件限制）', () => {
    expect(accepts(plainText(5), 'abcde')).toBe(true)
    expect(accepts(plainText(5), 'abcdef')).toBe(false)
    expect(accepts(plainText(5), '')).toBe(true)
    expect(accepts(plainText(5, 1), '')).toBe(false)
    expect(accepts(plainText(5, 1), 'a')).toBe(true)
  })

  it.each([
    ['数字', 123],
    ['空值', null],
    ['对象', { text: 'x' }],
    ['数组', ['x']],
    ['布尔', true],
  ])('只接受字符串：拒绝%s', (_name, value) => {
    expect(accepts(text, value)).toBe(false)
  })
})

describe('事实引用（C1-03、C2-03）', () => {
  const ref = { $fact: uuid(7) }

  it('可手写可绑定的字段：文字与事实引用都接受', () => {
    expect(accepts(textOrFact(100), 'Shenzhen, China')).toBe(true)
    expect(accepts(textOrFact(100), ref)).toBe(true)
  })

  it.each([
    ['带 HTML 的文字', '<b>Shenzhen</b>'],
    ['编号不是 UUID 的引用', { $fact: 'power' }],
    ['引用里夹带字面量', { $fact: uuid(7), fallback: '50 W' }],
    ['不是引用的对象', { value: '50 W' }],
    ['数字', 50],
    ['空值', null],
  ])('可手写可绑定的字段拒绝：%s', (_name, value) => {
    expect(accepts(textOrFact(100), value)).toBe(false)
  })

  it('可手写可绑定的字段也守长度上限', () => {
    expect(accepts(textOrFact(5), 'abcdef')).toBe(false)
    expect(accepts(textOrFact(5, 1), '')).toBe(false)
  })

  it('只能绑定事实的字段：接受形如 {"$fact": "<事实编号>"} 的引用', () => {
    expect(accepts(factOnly, ref)).toBe(true)
  })

  it.each([
    ['数字加单位的字面量', '50 W'],
    ['纯数字', 50],
    ['数字字符串', '50'],
    ['引用里夹带字面量', { $fact: uuid(7), value: '50 W' }],
    ['键名不对', { fact: uuid(7) }],
    ['编号不是 UUID', { $fact: 'ce-certificate' }],
    ['编号不是字符串', { $fact: 123 }],
    ['空对象', {}],
    ['空值', null],
    ['引用放在数组里', [{ $fact: uuid(7) }]],
  ])('只能绑定事实的字段拒绝：%s', (_name, value) => {
    expect(accepts(factOnly, value)).toBe(false)
  })
})

describe('分语言的文案（C1-05、C5-01）', () => {
  it('R1 的三个语言版本都能各存一份', () => {
    expect(accepts(localized(40), { en: 'Home', 'zh-CN': '首页', 'zh-TW': '首頁' })).toBe(true)
  })

  it('只填一部分语言也合法', () => {
    expect(accepts(localized(40), { en: 'Home' })).toBe(true)
  })

  it('不认识的语言代码被拒绝', () => {
    expect(accepts(localized(40), { en: 'Home', klingon: 'juH' })).toBe(false)
  })

  it('每种语言的文字都按纯文本检查', () => {
    expect(accepts(localized(40), { en: 'Home', 'zh-CN': '<b>首页</b>' })).toBe(false)
    expect(accepts(localized(5), { en: 'abcdef' })).toBe(false)
  })

  it('不接受不分语言的单个字符串', () => {
    expect(accepts(localized(40), 'Home')).toBe(false)
  })
})

describe('外链（C1-07：只认 https、mailto、tel）', () => {
  it.each([
    ['https 网址', 'https://example.com'],
    ['带路径、查询和锚点的 https 网址', 'https://example.com/catalog/led?page=2#specs'],
    ['带端口的 https 网址', 'https://example.com:8443/'],
    ['邮件地址', 'mailto:sales@example.com'],
    ['电话', 'tel:+8613800138000'],
  ])('接受：%s', (_name, value) => {
    expect(isSafeUrl(value)).toBe(true)
    expect(accepts(safeUrl, value)).toBe(true)
  })

  it.each([
    ['javascript:', 'javascript:alert(1)'],
    ['大写的 JAVASCRIPT:', 'JAVASCRIPT:alert(1)'],
    ['夹了制表符的 javascript:（浏览器会忽略制表符）', 'java\tscript:alert(1)'],
    ['夹了换行的 javascript:', 'java\nscript:alert(1)'],
    ['前面带控制字符的 javascript:', '\u0001javascript:alert(1)'],
    ['data:', 'data:text/html,<script>alert(1)</script>'],
    ['data: 的图片', 'data:image/png;base64,iVBORw0KGgo='],
    ['vbscript:', 'vbscript:msgbox(1)'],
    ['http:', 'http://example.com'],
    ['大写的 HTTP:', 'HTTP://example.com'],
    ['ftp:', 'ftp://example.com/file.zip'],
    ['file:', 'file:///etc/passwd'],
    ['blob:', 'blob:https://example.com/9c1f2d3e-0000-4000-8000-000000000000'],
    ['ws:', 'ws://example.com'],
    ['wss:', 'wss://example.com'],
    ['sms:', 'sms:+8613800138000'],
    ['带账号和口令', 'https://admin:secret@example.com/'],
    ['只带账号', 'https://admin@example.com/'],
    ['用账号冒充域名', 'https://example.com:pass@evil.example/'],
    ['前面有空格', ' https://example.com'],
    ['后面有空格', 'https://example.com '],
    ['前面有换行', '\nhttps://example.com'],
    ['后面有换行', 'https://example.com\n'],
    ['前面有制表符', '\thttps://example.com'],
    ['后面有制表符', 'https://example.com\t'],
    ['省略协议的地址', '//evil.example/x'],
    ['没有协议的域名', 'example.com'],
    ['没有主机的 https', 'https://'],
    ['空字符串', ''],
  ])('拒绝：%s', (_name, value) => {
    expect(isSafeUrl(value)).toBe(false)
    expect(accepts(safeUrl, value)).toBe(false)
  })

  it('外链字段只接受字符串', () => {
    expect(accepts(safeUrl, 42)).toBe(false)
    expect(accepts(safeUrl, null)).toBe(false)
    expect(accepts(safeUrl, { href: 'https://example.com' })).toBe(false)
  })
})

describe('链接', () => {
  it.each([
    ['站内页面', { kind: 'page', pageId: uuid(1) }],
    ['产品', { kind: 'product', productId: uuid(2) }],
    ['分类', { kind: 'category', categoryId: uuid(3) }],
    ['https 外链', { kind: 'url', href: 'https://example.com/catalog.pdf' }],
    ['新窗口打开的外链', { kind: 'url', href: 'https://example.com', newTab: true }],
    ['邮件', { kind: 'url', href: 'mailto:sales@example.com' }],
    ['电话', { kind: 'url', href: 'tel:+8613800138000' }],
    ['打开询盘表单', { kind: 'inquiry' }],
  ])('接受：%s', (_name, value) => {
    expect(accepts(linkSchema, value)).toBe(true)
  })

  it.each([
    ['javascript: 外链', { kind: 'url', href: 'javascript:alert(1)' }],
    ['data: 外链', { kind: 'url', href: 'data:text/html,<script>alert(1)</script>' }],
    ['http: 外链', { kind: 'url', href: 'http://example.com' }],
    ['带账号口令的外链', { kind: 'url', href: 'https://admin:secret@example.com/' }],
    ['前后有空白的外链', { kind: 'url', href: ' https://example.com ' }],
    ['不认识的链接种类', { kind: 'html', html: '<a href="https://example.com">x</a>' }],
    ['页面编号不是 UUID', { kind: 'page', pageId: '/about' }],
    ['站内页面链接夹带网址', { kind: 'page', pageId: uuid(1), href: 'javascript:alert(1)' }],
    ['询盘链接夹带脚本', { kind: 'inquiry', onclick: 'alert(1)' }],
    ['裸字符串', 'https://example.com'],
    ['缺少种类', { href: 'https://example.com' }],
  ])('拒绝：%s', (_name, value) => {
    expect(accepts(linkSchema, value)).toBe(false)
  })
})

describe('图片只引用素材库里的素材（C6-02：图片缺失要能查出来）', () => {
  it('接受素材编号加替代文本；纯装饰的图替代文本留空', () => {
    expect(accepts(imageSchema, { assetId: uuid(9), alt: 'LED panel light, front view' })).toBe(true)
    expect(accepts(imageSchema, { assetId: uuid(9), alt: '' })).toBe(true)
  })

  it.each([
    ['外部图片地址', { src: 'https://evil.example/tracker.gif', alt: '' }],
    ['素材之外再夹带地址', { assetId: uuid(9), alt: '', src: 'https://evil.example/tracker.gif' }],
    ['素材编号不是 UUID', { assetId: 'https://evil.example/tracker.gif', alt: '' }],
    ['替代文本里带 HTML', { assetId: uuid(9), alt: '"><script>alert(1)</script>' }],
    ['裸地址字符串', 'https://example.com/a.png'],
  ])('拒绝：%s', (_name, value) => {
    expect(accepts(imageSchema, value)).toBe(false)
  })
})

describe('嵌入内容（C1-07：只允许 YouTube、Vimeo，只存视频编号）', () => {
  it('接受 YouTube 的视频编号', () => {
    expect(accepts(embedSchema, { provider: 'youtube', videoId: 'dQw4w9WgXcQ' })).toBe(true)
    expect(accepts(embedSchema, { provider: 'youtube', videoId: 'a-B_c1D2e3F' })).toBe(true)
  })

  it('接受 Vimeo 的视频编号', () => {
    expect(accepts(embedSchema, { provider: 'vimeo', videoId: '76979871' })).toBe(true)
    expect(accepts(embedSchema, { provider: 'vimeo', videoId: '824804225' })).toBe(true)
  })

  it.each([
    ['不在白名单里的来源 bilibili', { provider: 'bilibili', videoId: 'BV1xx411c7mD' }],
    ['不在白名单里的来源 tiktok', { provider: 'tiktok', videoId: '7234567890123456789' }],
    ['不在白名单里的来源 dailymotion', { provider: 'dailymotion', videoId: 'x8abcde' }],
    ['任意 iframe', { provider: 'iframe', src: 'https://evil.example/embed' }],
    ['没有来源', { videoId: 'dQw4w9WgXcQ' }],
    ['YouTube 填了整条网址', { provider: 'youtube', videoId: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
    ['YouTube 编号后面拖着参数', { provider: 'youtube', videoId: 'dQw4w9WgXcQ&autoplay=1' }],
    ['YouTube 编号里是脚本', { provider: 'youtube', videoId: '"><script>alert(1)</script>' }],
    ['YouTube 编号里有斜杠', { provider: 'youtube', videoId: '../../evil/x' }],
    ['YouTube 编号是空的', { provider: 'youtube', videoId: '' }],
    ['Vimeo 填了整条网址', { provider: 'vimeo', videoId: 'https://vimeo.com/76979871' }],
    ['Vimeo 编号不是数字', { provider: 'vimeo', videoId: 'abcdefgh' }],
    ['Vimeo 编号后面拖着参数', { provider: 'vimeo', videoId: '76979871?autoplay=1' }],
    ['夹带嵌入代码', { provider: 'youtube', videoId: 'dQw4w9WgXcQ', html: '<iframe src="https://evil.example"></iframe>' }],
    ['夹带网址', { provider: 'vimeo', videoId: '76979871', url: 'https://evil.example/player.js' }],
    ['裸的嵌入代码字符串', '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>'],
  ])('拒绝：%s', (_name, value) => {
    expect(accepts(embedSchema, value)).toBe(false)
  })
})

describe('统计代码只填编号（C1-07：GA4、Meta Pixel）', () => {
  it('接受 GA4 的衡量编号', () => {
    expect(accepts(analyticsSchema, { ga4MeasurementId: 'G-2ABC3DEF4G' })).toBe(true)
  })

  it('接受 Meta Pixel 的编号', () => {
    expect(accepts(analyticsSchema, { metaPixelId: '1234567890123456' })).toBe(true)
  })

  it('两个都填、都不填都合法', () => {
    expect(accepts(analyticsSchema, { ga4MeasurementId: 'G-2ABC3DEF4G', metaPixelId: '1234567890123456' })).toBe(true)
    expect(accepts(analyticsSchema, {})).toBe(true)
  })

  it.each([
    ['GA4 填了整段脚本', { ga4MeasurementId: '<script async src="https://www.googletagmanager.com/gtag/js?id=G-2ABC3DEF4G"></script>' }],
    ['GA4 编号后面拖着脚本', { ga4MeasurementId: "G-2ABC3DEF4G');alert(1);//" }],
    ['GA4 填了跟踪代码管理器的容器编号（它能加载任意脚本）', { ga4MeasurementId: 'GTM-ABC1234' }],
    ['GA4 填了旧版统计的编号', { ga4MeasurementId: 'UA-123456-1' }],
    ['GA4 编号是空的', { ga4MeasurementId: '' }],
    ['GA4 只有前缀', { ga4MeasurementId: 'G-' }],
    ['GA4 填了网址', { ga4MeasurementId: 'https://www.googletagmanager.com/gtag/js?id=G-2ABC3DEF4G' }],
    ['Meta Pixel 填了整段脚本', { metaPixelId: "<script>fbq('init','1234567890123456')</script>" }],
    ['Meta Pixel 编号后面拖着脚本', { metaPixelId: "1234567890123456');alert(1);//" }],
    ['Meta Pixel 编号不是数字', { metaPixelId: 'my-pixel' }],
    ['Meta Pixel 编号是空的', { metaPixelId: '' }],
    ['夹带跟踪代码管理器', { gtmContainerId: 'GTM-ABC1234' }],
    ['夹带自定义脚本', { ga4MeasurementId: 'G-2ABC3DEF4G', customScript: 'alert(1)' }],
    ['夹带自定义 HTML', { headHtml: '<script src="https://evil.example/x.js"></script>' }],
  ])('拒绝：%s', (_name, value) => {
    expect(accepts(analyticsSchema, value)).toBe(false)
  })
})

describe('富文本是结构化的数据，不是 HTML（C1-07）', () => {
  const p = (text: string) => ({ type: 'p', children: [{ text }] })

  it('接受段落、小标题、无序与有序列表、引用', () => {
    const doc = {
      blocks: [
        { type: 'h', level: 2, children: [{ text: 'Why choose us' }] },
        p('Fifteen years of making lights.'),
        { type: 'h', level: 3, children: [{ text: 'Quality' }] },
        { type: 'ul', items: [[{ text: 'Incoming inspection' }], [{ text: 'Aging test' }]] },
        { type: 'h', level: 4, children: [{ text: 'Process' }] },
        { type: 'ol', items: [[{ text: 'Sample' }], [{ text: 'Mass production' }]] },
        { type: 'quote', children: [{ text: 'Delivered on time, every time.' }] },
      ],
    }
    expect(accepts(richTextSchema, doc)).toBe(true)
  })

  it('行内接受加粗、斜体、链接', () => {
    const doc = {
      blocks: [
        {
          type: 'p',
          children: [
            { text: 'Read ' },
            { text: 'our catalog', bold: true, italic: true, link: { kind: 'url', href: 'https://example.com/catalog.pdf' } },
            { text: ' or ' },
            { text: 'ask for a quote', link: { kind: 'inquiry' } },
          ],
        },
      ],
    }
    expect(accepts(richTextSchema, doc)).toBe(true)
  })

  it('行内接受事实引用（C1-03）', () => {
    const doc = { blocks: [{ type: 'p', children: [{ text: 'Rated power: ' }, { $fact: uuid(5) }] }] }
    expect(accepts(richTextSchema, doc)).toBe(true)
  })

  it.each([
    ['整段 HTML 字符串', '<p>Hello</p>'],
    ['blocks 是 HTML 字符串', { blocks: '<p>Hello</p>' }],
    ['段落直接是字符串', { blocks: ['Hello'] }],
    ['脚本类型的块', { blocks: [{ type: 'script', children: [{ text: 'alert(1)' }] }] }],
    ['原始 HTML 类型的块', { blocks: [{ type: 'html', html: '<div onclick="alert(1)">x</div>' }] }],
    ['iframe 类型的块', { blocks: [{ type: 'iframe', src: 'https://evil.example' }] }],
    ['图片标签类型的块', { blocks: [{ type: 'img', src: 'https://evil.example/x.gif' }] }],
    ['块没有类型', { blocks: [{ children: [{ text: 'x' }] }] }],
    ['段落夹带多余属性', { blocks: [{ type: 'p', children: [{ text: 'x' }], style: 'position:fixed' }] }],
    ['段落的 children 是字符串', { blocks: [{ type: 'p', children: 'x' }] }],
    ['小标题没有级别', { blocks: [{ type: 'h', children: [{ text: 'x' }] }] }],
    ['小标题级别不存在', { blocks: [{ type: 'h', level: 7, children: [{ text: 'x' }] }] }],
    ['列表没有条目字段', { blocks: [{ type: 'ul', children: [{ text: 'x' }] }] }],
    ['列表条目是字符串', { blocks: [{ type: 'ol', items: ['one', 'two'] }] }],
    ['文字里带 HTML 标签', { blocks: [p('<b>bold</b>')] }],
    ['文字里带脚本标签', { blocks: [p('<script>alert(1)</script>')] }],
    ['行内节点夹带原始 HTML', { blocks: [{ type: 'p', children: [{ text: 'x', html: '<b>x</b>' }] }] }],
    ['行内节点夹带样式', { blocks: [{ type: 'p', children: [{ text: 'x', style: 'color:red' }] }] }],
    ['行内节点夹带事件', { blocks: [{ type: 'p', children: [{ text: 'x', onclick: 'alert(1)' }] }] }],
    ['行内节点的文字不是字符串', { blocks: [{ type: 'p', children: [{ text: 42 }] }] }],
    ['行内节点直接是字符串', { blocks: [{ type: 'p', children: ['x'] }] }],
    ['行内链接是 javascript:', { blocks: [{ type: 'p', children: [{ text: 'x', link: { kind: 'url', href: 'javascript:alert(1)' } }] }] }],
    ['行内链接是裸字符串', { blocks: [{ type: 'p', children: [{ text: 'x', link: 'https://example.com' }] }] }],
    ['行内的事实引用编号不是 UUID', { blocks: [{ type: 'p', children: [{ $fact: 'rated-power' }] }] }],
    ['行内的事实引用夹带字面量', { blocks: [{ type: 'p', children: [{ $fact: uuid(5), text: '50 W' }] }] }],
    ['列表条目里的文字带 HTML', { blocks: [{ type: 'ul', items: [[{ text: '<i>x</i>' }]] }] }],
    ['文档夹带多余属性', { blocks: [], html: '<div>x</div>' }],
    ['没有 blocks', {}],
    ['空值', null],
  ])('拒绝：%s', (_name, value) => {
    expect(accepts(richTextSchema, value)).toBe(false)
  })
})

describe('富文本压成纯文字（给声明扫描、搜索描述用）', () => {
  /** 按行比较：块与块之间、列表条目之间至少隔一个换行 */
  const lines = (plain: string): string[] => plain.split(/\n+/)

  it('每个块、每个列表条目各占一行，顺序与文档一致', () => {
    const doc = richTextSchema.parse({
      blocks: [
        { type: 'h', level: 2, children: [{ text: 'Why choose us' }] },
        { type: 'p', children: [{ text: 'Fifteen years of making lights.' }] },
        { type: 'ul', items: [[{ text: 'Incoming inspection' }], [{ text: 'Aging test' }]] },
        { type: 'ol', items: [[{ text: 'Sample' }], [{ text: 'Mass production' }]] },
        { type: 'quote', children: [{ text: 'Delivered on time.' }] },
      ],
    })
    expect(lines(richTextToPlain(doc))).toEqual([
      'Why choose us',
      'Fifteen years of making lights.',
      'Incoming inspection',
      'Aging test',
      'Sample',
      'Mass production',
      'Delivered on time.',
    ])
  })

  it('同一段里的行内片段直接相连，加粗、斜体、链接只留下文字', () => {
    const doc = richTextSchema.parse({
      blocks: [
        {
          type: 'p',
          children: [
            { text: 'Read ' },
            { text: 'our catalog', bold: true, italic: true, link: { kind: 'url', href: 'https://example.com/catalog.pdf' } },
            { text: ' today.' },
          ],
        },
      ],
    })
    const plain = richTextToPlain(doc)
    expect(plain).toBe('Read our catalog today.')
    expect(plain).not.toContain('https://')
  })

  it('事实引用留一个占位，不把事实编号漏进文字里', () => {
    const doc = richTextSchema.parse({
      blocks: [{ type: 'p', children: [{ text: 'Rated power: ' }, { $fact: uuid(5) }, { text: ' at full load.' }] }],
    })
    const plain = richTextToPlain(doc, '[fact]')
    expect(plain).toBe('Rated power: [fact] at full load.')
    expect(plain).not.toContain(uuid(5))
  })

  it('不指定占位符时也有一个非空的占位，不会把引用悄悄吞掉', () => {
    const doc = richTextSchema.parse({ blocks: [{ type: 'p', children: [{ text: 'A' }, { $fact: uuid(5) }, { text: 'B' }] }] })
    const plain = richTextToPlain(doc)
    expect(plain.startsWith('A')).toBe(true)
    expect(plain.endsWith('B')).toBe(true)
    expect(plain.length).toBeGreaterThan(2)
    expect(plain).not.toContain(uuid(5))
  })

  it('列表条目里的事实引用同样留占位', () => {
    const doc = richTextSchema.parse({ blocks: [{ type: 'ul', items: [[{ text: 'CCT: ' }, { $fact: uuid(6) }], [{ text: 'IP65' }]] }] })
    expect(lines(richTextToPlain(doc, '#'))).toEqual(['CCT: #', 'IP65'])
  })

  it('空文档压出来是空字符串', () => {
    expect(richTextToPlain(richTextSchema.parse({ blocks: [] }))).toBe('')
  })
})
