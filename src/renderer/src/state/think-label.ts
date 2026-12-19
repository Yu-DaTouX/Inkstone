const THINK_LABEL: Readonly<Record<string, string>> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}

export function thinkLevelLabel(level: string): string {
  return THINK_LABEL[level] ?? level
}
