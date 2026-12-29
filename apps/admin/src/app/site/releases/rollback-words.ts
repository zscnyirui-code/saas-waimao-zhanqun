// What a rollback brings back and what it leaves, said the same on every screen that offers it. The list follows
// assembleRollbackSite: pages, menu, languages and design come from the release, everything else is read as it is now.

export function rollbackWords(locale: string) {
  return locale.startsWith('zh')
    ? {
        scope: '回滚会恢复该版本的页面、页面文字、菜单、语言和设计（主题、配色、Logo）。产品、证书、已确认事实、公司名称、联系方式和询盘表单仍按现在的内容。',
        live: (version: number, from: number | null) => `v${version} 已上线${from === null ? '' : `（回滚到 v${from}）`}。`,
        drafts: '页面草稿没有改动，再次发布会让草稿重新上线。设置中的主题、配色和 Logo 现在是所恢复版本的。',
      }
    : {
        scope:
          'Rolling back brings back the pages, page text, menu, languages and design (theme, colours, logo) of that version. Products, certificates, confirmed facts, company name, contact details and the inquiry form stay as they are now.',
        live: (version: number, from: number | null) => `Version v${version} is now live${from === null ? '' : `, rolled back to v${from}`}.`,
        drafts:
          'Your page drafts were not changed; publishing puts them online again. The theme, colours and logo in your settings are now those of the restored version.',
      }
}
