// 页面会把地址里的带横线 UUID 换成短码，所以地址用不带横线的写法
export const contentUrl = (id: string) => `/api/merchant/assets/${id.replaceAll('-', '')}/content`
