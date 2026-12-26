import './lib/test-isolate.mjs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const { redactPatch, isSecretFile, splitPatch } = await importTestBundle({
    stdin: { contents: `export * from './src/shared/redact-patch'; export { splitPatch } from './src/web-remote/src/api/patch'`, resolveDir: process.cwd(), loader: 'ts' },
    alias: { '@shared': './src/shared' }
  })
  const added = (...lines) => redactPatch(['diff --git a/x b/x', '--- a/x', '+++ b/x', `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n'))

  // 样本都是拼出来的假值
  const body = 'Ab3'.repeat(12)
  const secrets = {
    'JWT': [`"access":"eyJ${body}.${body}.${body}"`, body],
    'refresh token': [`"refresh":"rt_${body}"`, body],
    'AWS 访问键': [`id: AKIA${'A1B2'.repeat(4)}`, 'A1B2A1B2'],
    'Slack': [`hook xoxb-${body}`, body],
    '.env 风格': [`DB_PASS=${body}`, body],
    '.env 风格的私钥': [`export PRIVATE_KEY=${body}`, body],
    '驼峰键名': [`"clientSecret": "${body}"`, body],
    '赋值': [`const dbPassword = '${body}'`, body],
    'OpenAI 风格': [`key sk-${body}`, body]
  }
  const leaked = Object.entries(secrets).filter(([, [line, secret]]) => added(line).includes(secret)).map(([name]) => name)
  ok(!leaked.length, '常见密钥都遮住', leaked.join())

  const pem = added('before', '-----BEGIN OPENSSH PRIVATE KEY-----', 'c2hvcnQ=', body.repeat(2), '-----END OPENSSH PRIVATE KEY-----', 'after')
  ok(!pem.includes('c2hvcnQ=') && !pem.includes(body) && pem.includes('+before') && pem.endsWith('+after'), '私钥块从头到尾遮住，前后的行照常')
  const cut = redactPatch(['diff --git a/k b/k', '@@ -1 +1 @@', '+-----BEGIN RSA PRIVATE KEY-----', 'diff --git a/x b/x', '@@ -1 +1 @@', '+plain'].join('\n'))
  ok(cut.endsWith('+plain'), '没有结尾的私钥块不会连累下一个文件')

  const source = ['diff --git a/c.yml b/c.yml', '--- a/c.yml', '+++ b/c.yml', '@@ -1,2 +1,5 @@', ' top: 1', '+secret:', '+  name: foo', '+token = "没有收尾', '+next: 1', '-old: 1', ''].join('\n')
  const safe = redactPatch(source)
  const shape = (text) => splitPatch(text).map((file) => file.lines.map((line) => `${line.kind}${line.no ?? ''}`).join()).join('|')
  ok(shape(safe) === shape(source) && safe.includes('+  name: foo') && safe.includes('+next: 1'), '遮蔽不跨行，行数、行号和增删标记都不变')
  ok(redactPatch('') === '' && redactPatch('+a\r\n+b\r\n') === '+a\r\n+b\r\n', '空补丁和 CRLF 原样')
  ok(added('const max = 3', 'if (!token) return null', 'tokenCount: 12').endsWith('+const max = 3\n+if (!token) return null\n+tokenCount: 12'), '普通代码不误伤')

  const began = performance.now()
  redactPatch(`+${'a-'.repeat(60_000)}`)
  redactPatch(Array.from({ length: 400 }, () => `+${'a-'.repeat(499)}`).join('\n'))
  const spent = performance.now() - began
  ok(spent < 2_000, '很长的不间断串不会拖住主进程', `${Math.round(spent)}ms`)

  const yes = ['.env', 'app/.env.local', 'a\\b\\.env', '.npmrc', 'k/id_ed25519', 'x/server.key', 'auth.json', 'auth.json.bak', 'codex-accounts.json', 'backup-accounts-2026.json', '.aws/credentials']
  const no = ['.env.example', 'src/environment.ts', 'src/auth.ts', 'src/tokens.json', 'docs/keyboard.md', 'src/monkey.ts', 'src/accounts.ts']
  ok(yes.every(isSecretFile) && !no.some(isSecretFile), '按文件名认出凭据文件', [...yes.filter((path) => !isSecretFile(path)), ...no.filter(isSecretFile)].join())
})
