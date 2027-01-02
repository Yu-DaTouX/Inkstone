import { createRequire } from 'node:module'; import { rmSync } from 'node:fs'
const asar = createRequire(process.cwd() + '/package.json')('@electron/asar'); const r = process.argv[2] + '/resources/app.asar'
asar.extractAll(r, 'asar-src'); rmSync(r); rmSync(r + '.unpacked', { recursive: true })
await asar.createPackageWithOptions('asar-src', r, { unpack: '{**/node-pty/**,**/@ff-labs/**,**/ffi-rs/**,**/@yuuang/**,**/*.woff2}' })
