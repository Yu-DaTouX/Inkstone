import { createRequire } from 'node:module'
import * as nodeFs from 'node:fs'

type Fs = typeof nodeFs

// Electron's patched fs treats every *.asar file as an archive, so copying a plugin's .asar fails with
// "Invalid package" and lstat reports it as a folder. Data moves need plain byte copies; plain Node (tests) has no original-fs.
function load(): Fs {
  try {
    // Any absolute path works as the base: original-fs is a builtin. import.meta would break CJS-transpiled test loaders.
    return createRequire(process.execPath)('original-fs') as Fs
  } catch {
    return nodeFs
  }
}

export const rawFs: Fs = load()
export const rawFsp: Fs['promises'] = rawFs.promises
