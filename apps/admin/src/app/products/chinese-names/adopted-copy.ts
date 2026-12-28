/** What is saved for a product whose merchant takes their own Chinese name: the name, and nothing made up */
export const adoptedCopy = (nameZh: string) => ({
  expected: null,
  next: { locale: 'zh-CN', title: nameZh, description: null, sellingPoints: [], applications: [] },
  keepListed: true,
})
