import './lib/test-isolate.mjs'
import { readFileSync } from 'node:fs'
import { importTestBundle } from './lib/test-bundle.mjs'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok) => {
  const sec = await importTestBundle({
    stdin: {
      contents: `export * from './src/shared/artifact-security'`,
      resolveDir: process.cwd(),
      loader: 'ts'
    }
  })

  ok(sec.isSafeArtifactId('report_1.html'), '合法成果 id 通过')
  ok(!sec.isSafeArtifactId('../secret.txt') && !sec.isSafeArtifactId('.') && !sec.isSafeArtifactId('a/b'), '拒绝路径穿越和斜杠成果 id')

  const htmlHeaders = sec.artifactResponseSecurityHeaders('text/html; charset=utf-8')
  ok(htmlHeaders['x-content-type-options'] === 'nosniff', 'HTML 成果附带 nosniff')
  ok(typeof htmlHeaders['content-security-policy'] === 'string' && htmlHeaders['content-security-policy'].includes('sandbox allow-scripts'), 'HTML 成果附带严格 CSP sandbox')
  ok(htmlHeaders['content-security-policy'].includes("connect-src 'none'"), 'HTML 成果禁止外联请求')

  const svgHeaders = sec.artifactResponseSecurityHeaders('image/svg+xml')
  ok(typeof svgHeaders['content-security-policy'] === 'string' && svgHeaders['content-security-policy'].includes('sandbox'), 'SVG 成果同样附加 CSP sandbox')

  const pngHeaders = sec.artifactResponseSecurityHeaders('image/png')
  ok(pngHeaders['x-content-type-options'] === 'nosniff' && !pngHeaders['content-security-policy'], '纯图片成果只带 nosniff 不破坏展示')

  ok(sec.isAllowedArtifactSubresourceUrl('about:blank'), '允许 about:blank')
  ok(sec.isAllowedArtifactSubresourceUrl('data:image/png;base64,AA=='), '允许图片 data URL')
  ok(!sec.isAllowedArtifactSubresourceUrl('data:text/html,<script>1</script>'), '拒绝 data:text/html')
  ok(!sec.isAllowedArtifactSubresourceUrl('file:///etc/passwd'), '拒绝 file:// 读取本机文件')
  ok(!sec.isAllowedArtifactSubresourceUrl('content://media/1'), '拒绝 Android content://')
  ok(!sec.isAllowedArtifactSubresourceUrl('https://evil.example/x'), '拒绝外网子资源请求')

  // 静态核对三端安全守卫没有在移植时丢失
  const remoteServer = readFileSync('src/main/remote-server.ts', 'utf8')
  ok(remoteServer.includes('artifactResponseSecurityHeaders'), 'remote-server.ts 成果路由已接入统一安全头')

  const androidWorkbench = readFileSync('android/app/src/main/java/com/yudatoux/yan/mobile/ui/Workbench.kt', 'utf8')
  ok(
    androidWorkbench.includes('blockNetworkLoads = true') &&
      androidWorkbench.includes('blockNetworkImage = true') &&
      androidWorkbench.includes('allowFileAccess = false') &&
      androidWorkbench.includes('allowContentAccess = false') &&
      androidWorkbench.includes('shouldInterceptRequest') &&
      androidWorkbench.includes('isAllowedArtifactSubresourceUrl'),
    'Android Workbench.kt 成果 WebView 已完整对齐离线隔离与子资源拦截'
  )

  const androidAsk = readFileSync('android/app/src/main/java/com/yudatoux/yan/mobile/ui/Ask.kt', 'utf8')
  ok(androidAsk.includes('approvalDigest == null || q.protectedKind == null'), 'Android 审批端保留敏感摘要校验守卫')
})
