export function probeResult(body, code, driven) {
  const combined = [body, driven?.text].filter(Boolean).join('\n')
  const crashed = /探针出错|探针异常|probe threw/i.test(combined)
  const checks = combined.match(/^[ \t]*✓[ \t]+\S/gm)?.length ?? 0
  const hint = /✗/.test(combined) ? '输出里有 ✗ 的行'
    : crashed ? '探针在断言前就抛错了（不算通过）'
    : !checks ? '探针和驱动都没有输出通过的断言'
    : undefined
  return { ok: !hint && code === 0 && (driven?.ok ?? true), checks, text: combined + '\n', hint }
}
