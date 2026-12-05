import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const font = 'helvetiker_bold.typeface.json'

export async function buildArtifactThree() {
  const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.three
  const installed = JSON.parse(await readFile(new URL('../node_modules/three/package.json', import.meta.url), 'utf8')).version
  if (installed !== version) throw new Error(`Expected three@${version}, found three@${installed}`)
  const result = await build({
    stdin: {
      contents: `
        export * from 'three'
        export { TextGeometry } from 'three/addons/geometries/TextGeometry.js'
        export { FontLoader, Font } from 'three/addons/loaders/FontLoader.js'
        export { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
        import helvetikerBold from './resources/skills/artifact/vendor/${font}'
        export const fonts = { helvetikerBold }
      `,
      resolveDir: root,
      loader: 'js'
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'THREE',
    minify: true,
    target: 'chrome120',
    legalComments: 'inline',
    banner: { js: `/*! three.js ${version} (MIT) with TextGeometry, FontLoader, RoomEnvironment; ${font} from MgOpen fonts (see LICENSE-mgopen-fonts.txt) */` }
  })
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const out = new URL('../out/main/artifact-libs/', import.meta.url)
  const code = await buildArtifactThree()
  await mkdir(out, { recursive: true })
  await writeFile(new URL('three.min.js', out), code)
  console.log(`three.js -> ${fileURLToPath(out)}three.min.js`)
}
