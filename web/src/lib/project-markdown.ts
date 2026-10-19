export type DocumentContext = { projectId: string; path: string; threadId?: string }

export function documentImageSource(source: string, context: DocumentContext) {
  if (/^https:\/\//i.test(source)) return source
  if (!source || source.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(source) || source.includes('\\')) return null
  let decoded: string
  try { decoded = decodeURIComponent(source.split(/[?#]/)[0]) } catch { return null }
  const parts = context.path.split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (part === '..') { if (!parts.length) return null; parts.pop() }
    else if (part && part !== '.') parts.push(part)
  }
  return `/api/workbench/content?${new URLSearchParams({ projectId: context.projectId, path: parts.join('/'), ...(context.threadId ? { threadId: context.threadId } : {}) })}`
}

type Node = { type: string; value?: string; children?: Node[]; url?: string; alt?: string }
// Recognize only image references in README HTML. Scripts, attributes and other
// raw HTML remain unrendered; the existing Markdown renderer owns the document.
export function projectHtmlImages() {
  return (tree: Node) => {
    const visit = (node: Node) => {
      for (const child of node.children ?? []) {
        if (child.type === 'html') {
          const images = [...(child.value ?? '').matchAll(/<img\b[^>]*>/gi)].flatMap(match => {
            const attribute = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(match[0])?.slice(1).find(value => value !== undefined)
            const source = attribute('src')
            return source ? [{ type: 'image', url: source, alt: attribute('alt') ?? '' }] : []
          })
          if (images.length) { child.type = 'paragraph'; delete child.value; child.children = images }
        } else visit(child)
      }
    }
    visit(tree)
  }
}
