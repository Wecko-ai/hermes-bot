type Catalog = Record<string, unknown>

const files = import.meta.glob<Catalog>('./*.json', { eager: true, import: 'default' })
const catalog: Catalog = {}

for (const part of Object.values(files)) {
  for (const [key, value] of Object.entries(part)) {
    if (key in catalog) throw new Error(`i18n: key ${key} defined twice for fr`)
    catalog[key] = value
  }
}

export default catalog
