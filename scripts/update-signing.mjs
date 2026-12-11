#!/usr/bin/env node
// 砚自动更新的签名工具。只在你自己的电脑上运行；私钥不进仓库、不进 CI。
//
//   node scripts/update-signing.mjs keygen            生成密钥对：私钥存到仓库外，公钥写进 src/main/update-public-keys.ts
//   node scripts/update-signing.mjs sign <发布目录>    给 latest.yml 指向的安装包签名，生成 <安装包>.sig
//   node scripts/update-signing.mjs verify <发布目录>  用仓库里的公钥检查 .sig
//
// 私钥默认位置：~/.inkstone-release/update-signing-key.pem，可用 --key <路径> 或环境变量 INKSTONE_UPDATE_KEY 改。
// 设置 INKSTONE_UPDATE_KEY_PASSPHRASE 时，keygen 会用它加密私钥，sign 也用它解密。
//
// 第一次（只做一次）：
//   1. keygen，把私钥备份到安全的地方（密码管理器或加密 U 盘）。弄丢了，已安装的砚就收不到后续自动更新。
//   2. 提交 src/main/update-public-keys.ts。公钥列表为空时 release-assets.mjs 会报错，防止发出以后收不到更新的版本。
//   之后只在换密钥时再跑 keygen（私钥已存在时它也不会覆盖）。
//
// 每次发版：release-assets.mjs release/public 之后运行 sign release/public，把 .sig 和安装包、latest.yml 一起上传。
// 云端打包（release-windows.yml 的 cloud_package）时，把草稿里的安装包和 latest.yml 下载到本机签名，再 gh release upload 补上 .sig。
// 漏传 .sig 时，已安装的砚会提示签名校验没通过；补传后在设置 → 关于里重新下载即可。
//
// 过渡：0.19.x 及更早版本没有这段校验，会照旧装下一个版本。第一个带校验的版本必须已经内置公钥。
//
// 换密钥：keygen --key <新路径> 把新公钥追加到列表；先用旧私钥签发一版认新旧两把公钥的版本，
// 之后改用新私钥签名，再在某一版里删掉旧公钥。
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const PUBLIC_KEYS_FILE = join(REPO, 'src', 'main', 'update-public-keys.ts')
export const DEFAULT_KEY = join(homedir(), '.inkstone-release', 'update-signing-key.pem')

// 必须与 src/main/update-signature.ts 的 updateSignatureMessage 保持一致
export function signatureMessage(version, file, sha512) {
  return `Inkstone update signature v1\nversion: ${version}\nfile: ${file}\nsha512: ${sha512}\n`
}

export function readPublicKeys(file = PUBLIC_KEYS_FILE) {
  const text = readFileSync(file, 'utf8')
  const list = /UPDATE_PUBLIC_KEYS[^=]*=\s*\[([\s\S]*?)\]/.exec(text)?.[1] ?? ''
  return [...list.matchAll(/'([A-Za-z0-9+/=]+)'/g)].map((match) => match[1])
}

export function fingerprint(publicKeyBase64) {
  return createHash('sha256').update(Buffer.from(publicKeyBase64, 'base64')).digest('hex').slice(0, 16)
}

function insideRepo(path) {
  const rel = relative(REPO, resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function keygen({ keyPath = DEFAULT_KEY, publicKeysFile = PUBLIC_KEYS_FILE, passphrase } = {}) {
  if (insideRepo(keyPath)) throw new Error(`私钥不能放在仓库里：${keyPath}`)
  if (existsSync(keyPath)) throw new Error(`私钥已存在，不覆盖：${keyPath}`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem', ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}) })
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 })
  writeFileSync(keyPath, pem, { mode: 0o600, flag: 'wx' })
  try { chmodSync(keyPath, 0o600) } catch {}
  const publicBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const text = readFileSync(publicKeysFile, 'utf8')
  const keys = readPublicKeys(publicKeysFile)
  const next = [...keys, publicBase64].map((key) => `  '${key}'`).join(',\n')
  const updated = text.replace(/(UPDATE_PUBLIC_KEYS[^=]*=\s*)\[[\s\S]*?\]/, `$1[\n${next}\n]`)
  if (updated === text) throw new Error(`没能把公钥写进 ${publicKeysFile}`)
  writeFileSync(publicKeysFile, updated)
  return { keyPath, publicKey: publicBase64, fingerprint: fingerprint(publicBase64) }
}

function readLatest(dir) {
  const latest = readFileSync(join(dir, 'latest.yml'), 'utf8')
  const version = /^version:\s*(.+)$/m.exec(latest)?.[1]?.trim()
  const name = (/^path:\s*(.+)$/m.exec(latest)?.[1] ?? /url:\s*(.+)$/m.exec(latest)?.[1])?.trim()
  const sha512 = /^sha512:\s*(.+)$/m.exec(latest)?.[1]?.trim()
  if (!version || !name || !sha512) throw new Error('latest.yml 里缺少 version、path 或 sha512')
  if (/[\\/]/.test(name)) throw new Error(`latest.yml 里的安装包名不是单个文件名：${name}`)
  return { version, name, sha512 }
}

function releaseMessage(dir) {
  const { version, name, sha512 } = readLatest(dir)
  const actual = createHash('sha512').update(readFileSync(join(dir, name))).digest('base64')
  if (actual !== sha512) throw new Error(`${name} 的 SHA-512 和 latest.yml 不一致`)
  return { version, name, message: signatureMessage(version, name, actual) }
}

export function signRelease(dir, { keyPath = DEFAULT_KEY, passphrase, publicKeys = readPublicKeys() } = {}) {
  const privateKey = createPrivateKey({ key: readFileSync(keyPath), ...(passphrase ? { passphrase } : {}) })
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('私钥不是 Ed25519')
  const publicBase64 = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64')
  if (!publicKeys.includes(publicBase64)) throw new Error(`这把私钥的公钥（${fingerprint(publicBase64)}）不在 src/main/update-public-keys.ts 里，装了这一版的人会拒绝它`)
  const { name, version, message } = releaseMessage(dir)
  const signature = sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64')
  const out = join(dir, `${name}.sig`)
  writeFileSync(out, `${signature}\n`)
  return { version, name, file: out, fingerprint: fingerprint(publicBase64) }
}

export function verifyRelease(dir, publicKeys = readPublicKeys()) {
  const { name, version, message } = releaseMessage(dir)
  const signature = Buffer.from(readFileSync(join(dir, `${name}.sig`), 'utf8').trim(), 'base64')
  const matched = publicKeys.find((key) => {
    try {
      return verify(null, Buffer.from(message, 'utf8'), createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), signature)
    } catch {
      return false
    }
  })
  if (!matched) throw new Error(`${name}.sig 与仓库里的公钥都对不上`)
  return { version, name, fingerprint: fingerprint(matched) }
}

function option(args, name) {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}

async function main(argv) {
  const [command, ...args] = argv
  const keyPath = resolve(option(args, '--key') ?? process.env.INKSTONE_UPDATE_KEY ?? DEFAULT_KEY)
  const passphrase = process.env.INKSTONE_UPDATE_KEY_PASSPHRASE || undefined
  const dir = args.find((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--key')
  if (command === 'keygen') {
    const result = keygen({ keyPath, passphrase })
    console.log(`私钥：${result.keyPath}（只存在这台电脑上，请另外备份，千万不要提交或上传）`)
    console.log(`公钥指纹：${result.fingerprint}，已写入 ${relative(REPO, PUBLIC_KEYS_FILE)}，请提交这个文件`)
    return
  }
  if ((command === 'sign' || command === 'verify') && dir) {
    if (command === 'sign') {
      const result = signRelease(resolve(dir), { keyPath, passphrase })
      console.log(`已签名 ${result.name}（${result.version}，公钥指纹 ${result.fingerprint}）→ ${basename(result.file)}`)
      console.log(`把 ${basename(result.file)} 和安装包、latest.yml 一起上传到 v${result.version} 的发布页`)
    }
    const checked = verifyRelease(resolve(dir))
    console.log(`校验通过：${checked.name}（${checked.version}，公钥指纹 ${checked.fingerprint}）`)
    return
  }
  console.error('用法：node scripts/update-signing.mjs keygen [--key <私钥路径>]\n      node scripts/update-signing.mjs sign <发布目录> [--key <私钥路径>]\n      node scripts/update-signing.mjs verify <发布目录>')
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
