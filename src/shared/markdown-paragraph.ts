type HastNode = { type: string; value?: string; tagName?: string; children?: HastNode[] }

export const hastText = (node: HastNode): string =>
  node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(hastText).join('')

export function isLeadParagraph(node?: HastNode): boolean {
  const kids = (node?.children ?? []).filter((child) => !(child.type === 'text' && !(child.value ?? '').trim()))
  if (kids.length !== 1 || kids[0].type !== 'element' || kids[0].tagName !== 'strong') return false
  const label = hastText(kids[0]).trim()
  return label.length > 0 && label.length <= LEAD_MAX_CHARS && !/[\u3002\uff01\uff1f.!?]$/.test(label)
}

const LEAD_MAX_CHARS = 32
