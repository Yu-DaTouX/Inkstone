import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, _compile, { compileInline }) => {
  const { translateText, generateTitle, results } = await compileInline(`
    export { translateText } from './src/main/translate'
    export { generateTitle } from './src/main/title'
    export { results } from './protocol'
  `, { electron: true, plugins: [{
    name: 'prompt-rejection',
    setup(b) {
      b.onResolve({ filter: /^\.\/protocol$/ }, () => ({ path: 'fake', namespace: 'rpc' }))
      b.onLoad({ filter: /.*/, namespace: 'rpc' }, () => ({ contents: `
        import { EventEmitter } from 'node:events'
        export const results = []
        export class PiRpc extends EventEmitter {
          spawn() {}
          async close() { this.closed = true }
          async command(name) {
            if (name !== 'prompt') return { success: true }
            setImmediate(() => {
              results.push(!!this.closed)
              this.emit('exit', 1)
            })
            return { success: false, error: 'fixture rejected' }
          }
        }
      ` }))
    }
  }] })
  const [translation, title] = await Promise.all([
    translateText('Reject this fixture.', { service: 'model', model: 'fixture/rejected', target: 'zh-Hans' }),
    generateTitle({ sessionId: 'fixture', samples: ['分析一次失败的模型调用'], cwd: process.cwd(), force: true, model: 'fixture/rejected', persist: false })
  ])
  await new Promise(resolve => setImmediate(resolve))
  ok(!translation.ok && title === null && results.length === 2 && results.every(Boolean), `prompt 明确被拒时翻译和标题不等退出就关闭 RPC：${results}`)
})
