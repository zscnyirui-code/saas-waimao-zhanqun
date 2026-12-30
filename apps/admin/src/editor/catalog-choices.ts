/** What the pickers of the page editor offer: the tenant's live products and its categories, named in the language being edited. */
export interface EditorCatalogChoices {
  products: { id: string; name: string; sku?: string }[]
  /** `path` is the category under its parents, "Lighting / Street lights" */
  categories: { id: string; name: string; path: string }[]
}
