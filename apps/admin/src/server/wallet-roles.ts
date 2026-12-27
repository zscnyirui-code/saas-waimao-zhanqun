// 00-共用规范.md "钱包、充值与预算": owner and finance read and change, admin only reads, editor, sales and viewer see nothing.
export const WALLET_READ_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN', 'FINANCE'])
export const WALLET_WRITE_ROLES: ReadonlySet<string> = new Set(['OWNER', 'FINANCE'])
