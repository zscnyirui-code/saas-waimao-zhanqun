// 预览 HTML 资源内联（F3）：渲染器输出引用外部 CSS/JS 文件，iframe srcdoc 无法加载外部路径，内联时对 </style 与 </script 均做不区分大小写转义。
export function inlineAssets(html: string, files: Readonly<Record<string, { content: string }>>): string {
  return html
    .replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (m, href: string) => {
      const f = files[href.replace(/^\//, '')]
      return f ? `<style>${f.content.replace(/<\/style/gi, '<\\/style')}</style>` : m
    })
    .replace(/<script\b[^>]*src="([^"]+)"[^>]*><\/script>/g, (m, src: string) => {
      const f = files[src.replace(/^\//, '')]
      return f ? `<script>${f.content.replace(/<\/script/gi, '<\\/script')}</script>` : m
    })
}
