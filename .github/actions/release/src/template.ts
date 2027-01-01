/** A value a template can read, which nests the way the manifest does */
export type TemplateValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | TemplateValue[]
  | { [key: string]: TemplateValue }

/** The values a template fills in */
export type TemplateValues = Record<string, TemplateValue>

/**
 * Reads a dotted path out of a value tree, so a template can name nested values.
 * @param data the values to read from
 * @param path a dotted path such as url.macos_arm64
 * @returns the value at that path, or undefined when it is missing
 */
function lookup(data: TemplateValues, path: string): TemplateValue {
  return path.split(".").reduce<TemplateValue>((node, key) => {
    if (node === null || node === undefined || typeof node !== "object" || Array.isArray(node)) {
      return undefined
    }
    return node[key]
  }, data)
}

/**
 * Fills a template in, replacing every {{ dotted.path }} with the value under that path.
 * A missing value throws, so a formula never goes out with a blank in it.
 * @param source the template text
 * @param data the values to fill in
 * @returns the rendered text
 */
export function render(source: string, data: TemplateValues): string {
  return source.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match: string, path: string) => {
    const value = lookup(data, path)
    if (value === undefined || value === null) {
      throw new Error(`the template wants ${path} and the values have no such path`)
    }
    return String(value)
  })
}
