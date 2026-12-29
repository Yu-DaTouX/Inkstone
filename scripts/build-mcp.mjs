import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 单文件、不带依赖：Claude 用自己的 Node 或砚的 yan-node 直接运行，不读 asar
export function buildMcp(outfile = resolve('out/mcp/inkstone-mcp.mjs')) {
  return build({
    entryPoints: [resolve('src/main/inkstone-mcp/index.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    minifySyntax: true,
    legalComments: 'eof',
    logLevel: 'warning',
    // ws 的两个可选原生加速包，不装也能用
    external: ['bufferutil', 'utf-8-validate'],
    define: { __INKSTONE_MCP_VERSION__: JSON.stringify(JSON.parse(readFileSync('package.json', 'utf8')).version) },
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await buildMcp()
