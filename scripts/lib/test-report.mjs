import assert from 'node:assert/strict'

export function createCountingAssertions(logPrefix) {
  let passed = 0
  const record = (assertion, messageIndex) => (...args) => {
    assertion(...args)
    passed += 1
    if (logPrefix !== undefined) console.log(`${logPrefix}${args[messageIndex]}`)
  }
  return {
    ok: record(assert.ok, 1),
    equal: record(assert.equal, 2),
    deepEqual: record(assert.deepEqual, 2),
    count: () => passed
  }
}

export function testGroup(name) {
  process.stdout.write(`\n▌${name}\n`)
}

export function createTestReport() {
  const report = { pass: 0, fail: 0 }
  return {
    report,
    ok(condition, label, detail) {
      const passed = Boolean(condition)
      if (passed) report.pass += 1
      else report.fail += 1
      const extra = passed ? '' : `  ← 实际: ${detail === undefined ? '' : JSON.stringify(detail)}`
      process.stdout.write(`${passed ? '  ✓' : '  ✗'} ${label}${extra}\n`)
      return passed
    },
    async check(message, fn) {
      try {
        await fn()
        report.pass += 1
        process.stdout.write(`  ✓ ${message}\n`)
      } catch (error) {
        report.fail += 1
        process.stdout.write(`  ✗ ${message}\n    ${error instanceof Error ? error.message : String(error)}\n`)
      }
    }
  }
}
