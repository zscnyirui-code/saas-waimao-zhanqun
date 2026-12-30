// What "Roll back to this version" does, said before and after the click. Kept in step with what the compile reads in
// assembleRollbackSite: pages (and, when the version recorded them, menu and languages) and design come from the
// release, everything else is read as it is now.
export function rollbackWords(locale: string, recordsSite = true) {
  return locale.startsWith('zh')
    ? {
        scope: `回滚会恢复该版本的页面、页面文字${recordsSite ? '、菜单、语言' : ''}和设计（主题、配色、Logo）。产品、证书、已确认事实、公司名称、联系方式和询盘表单仍按现在的内容。`,
        keeps: '菜单和语言仍按现在的。',
        live: (version: number, from: number | null) => `v${version} 已上线${from === null ? '' : `（回滚到 v${from}）`}。`,
        drafts: `页面草稿没有改动，再次发布会让草稿重新上线。设置中的主题、配色和 Logo 现在是所恢复版本的。${recordsSite ? '再次发布时，菜单、语言和页面标题也会回到现在的设置。' : ''}`,
      }
    : {
        scope: `Rolling back brings back the pages, page text${recordsSite ? ', menu, languages' : ''} and design (theme, colours, logo) of that version. Products, certificates, confirmed facts, company name, contact details and the inquiry form stay as they are now.`,
        keeps: "Keeps today's menu and languages.",
        live: (version: number, from: number | null) => `Version v${version} is now live${from === null ? '' : `, rolled back to v${from}`}.`,
        drafts: `Your page drafts were not changed; publishing puts them online again. The theme, colours and logo in your settings are now those of the restored version.${recordsSite ? " Publishing also brings back today's menu, languages and page titles." : ''}`,
      }
}
