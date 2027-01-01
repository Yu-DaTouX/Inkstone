import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const result = await build({
  entryPoints: ['src/renderer/src/t3/adapters/composer-no-model.ts'],
  bundle: true,
  format: 'esm',
  write: false,
  plugins: [{
    name: 'availability-fixture',
    setup(build) {
      build.onResolve({ filter: /^(react|\.\.\/\.\.\/state\/.*)$/ }, () => ({ path: 'hooks', namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
        export const useEffect = effect => effect()
        export const useStore = select => select(globalThis.fixture)
        export const useAntigravityDiscovery = () => ({ discovery: globalThis.fixture.discovery, discover() {} })
      ` }))
    }
  }]
})
const { useComposerModelEntry, useNoUsableModel } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
const state = globalThis.fixture = { models: [], session: null }
assert.equal(useComposerModelEntry(), 'current')
state.session = { cwd: 'test', sessionId: 'a', model: { provider: 'unknown' } }
state.discovery = { models: [] }
assert.equal(useComposerModelEntry(), 'choose')
state.modelsLoadedFor = 'a'
state.discovery = undefined
assert.equal(useComposerModelEntry(), 'choose')
state.discovery = { loading: true }
assert.equal(useComposerModelEntry(), 'choose')
for (const discovery of [{ models: [] }, { error: 'CLI unavailable' }]) {
  state.discovery = discovery
  assert.equal(useComposerModelEntry(), 'connect')
  assert.equal(useNoUsableModel(), true)
}
state.discovery = { models: [{ id: 'external' }] }
assert.equal(useComposerModelEntry(), 'choose')
assert.equal(useNoUsableModel(), false)
state.discovery = { models: [] }
state.models = [{ provider: 'demo', id: 'test' }]
assert.equal(useComposerModelEntry(), 'choose')
state.session.model = state.models[0]
assert.equal(useComposerModelEntry(), 'current')
state.models = []
state.session.model = { provider: 'antigravity' }
assert.equal(useComposerModelEntry(), 'current')
state.session = { cwd: 'test', sessionId: 'b' }
assert.equal(useComposerModelEntry(), 'choose')
state.modelsLoadedFor = 'b'
assert.equal(useComposerModelEntry(), 'connect')
delete globalThis.fixture
