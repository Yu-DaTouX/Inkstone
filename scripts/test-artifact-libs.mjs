import './lib/test-isolate.mjs'
import { createCountingAssertions } from './lib/test-report.mjs'
import { withTestDir } from './lib/test-env.mjs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { importTestOutput } from './lib/test-bundle.mjs'
import { withArtifactLibraryFixture } from './lib/artifact-test-fixtures.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
await withTestDir('yan-artifact-libs-', async (dir) => {
  const { ok, count: checks } = createCountingAssertions()
  const outfile = join(dir, 'libs.mjs')
  const { inlineArtifactLibs, usesArtifactLibs, withPreviewRuntime, withBundledLibs } = await importTestOutput({
    stdin: {
      contents: [
        "export { inlineArtifactLibs, usesArtifactLibs } from './src/shared/html-artifact-libs'",
        "export { withPreviewRuntime } from './src/shared/html-artifact-preview'",
        "export { withBundledLibs } from './src/main/artifact-libs'"
      ].join('\n'),
      resolveDir: ROOT,
      loader: 'ts'
    },
    outfile,
    logLevel: 'silent'
  })
  const lib = 'var THREE={a:"$&$1",b:"</script>"}'
  const read = (name) => (name === 'three' ? lib : null)

  const html = '<!doctype html><head><script data-yan-lib="three"></script></head><body><p>x</p></body>'
  const out = inlineArtifactLibs(html, read)
  ok(out.includes('<script data-yan-lib-inline="three">var THREE={a:"$&$1"'), 'inlines the library and keeps $ sequences literally')
  ok(out.includes('b:"<\\/script>"') && !out.slice(0, out.lastIndexOf('</head>')).includes('"</script>"'), 'escapes </script inside the library')
  ok(!out.includes('data-yan-lib="three"'), 'the placeholder tag is gone')
  ok(usesArtifactLibs(html) && !usesArtifactLibs('<script src="a.js"></script>'), 'detects placeholder tags')

  for (const variant of ["<script data-yan-lib='three'></script>", '<script type="text/javascript" data-yan-lib=three defer></script>', '<SCRIPT DATA-YAN-LIB="THREE"> </SCRIPT>']) {
    ok(inlineArtifactLibs(variant, read).includes('data-yan-lib-inline="three"'), `accepts variant ${variant}`)
  }
  const unknown = '<script data-yan-lib="d3"></script>'
  ok(inlineArtifactLibs(unknown, read) === unknown, 'unknown libraries stay untouched')
  ok(inlineArtifactLibs(html, () => null) === html, 'a missing library file leaves the tag in place')
  ok(inlineArtifactLibs('<p>plain</p>', read) === '<p>plain</p>', 'pages without placeholders are unchanged')

  const served = inlineArtifactLibs(withPreviewRuntime(html, 'n'), read)
  ok(served.includes('data-yan-lib-inline="three"'), 'still inlines after source offsets are marked')
  const bodyOffset = html.indexOf('<body>')
  ok(new RegExp(`<body[^>]*="${bodyOffset}"`).test(served), 'source offsets after the library refer to the original file')

  await withArtifactLibraryFixture(dir, (real) => {
    ok(!/<\/script/i.test(real) && /three\.js 0\.\d+\.\d+ \(MIT\)/.test(real.slice(0, 200)), 'bundled three.min.js is safe to inline and carries its license banner')
    const bundledHtml = withBundledLibs(html)
    ok(bundledHtml === inlineArtifactLibs(html, () => real), 'reads the offline bundle from the packaged skill resource path')
    const THREE = runInNewContext(`${real}\nTHREE`)
    const font = new THREE.FontLoader().parse(THREE.fonts.helvetikerBold)
    const geometry = new THREE.TextGeometry('Inkstone', { font, size: 1, depth: 0.2 })
    ok(geometry.getAttribute('position').count > 0 && new THREE.RoomEnvironment().children.length > 0, 'exports the font, geometry and environment without remote resources')
  })

  console.log(`artifact-libs: ${checks()} checks passed`)
})
