// The one thing said about HTTPS certificates of custom domains, from certificateServiceConnected() on the server.
export const certificateStatement = (connected: boolean, locale: 'zh-CN' | 'en'): string => {
  if (locale === 'en')
    return connected
      ? 'An HTTPS certificate is issued automatically once both DNS records are correct.'
      : 'No certificate service is connected to this platform yet, so no HTTPS certificate can be issued.'
  return connected ? 'DNS 记录正确后自动签发 HTTPS 证书。' : '平台尚未接入证书服务，暂时无法签发 HTTPS 证书。'
}
