import './lib/test-isolate.mjs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import { runSuite } from './lib/test-suite.mjs'

// 网页版组件里的 Hook 不能写在提前 return 之后：否则从提前返回的那一屏（如配对页）切到完整界面时，
// 同一个组件多出 Hook，React 报 #310 直接白屏。这里静态扫一遍，防止再写错位置。

const isHookName = (name) => /^use[A-Z0-9]/.test(name)
const isFunctionLike = (node) => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)

function hookCallee(call) {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return isHookName(callee.text) ? callee.text : null
  if (ts.isPropertyAccessExpression(callee) && isHookName(callee.name.text)) return callee.name.text
  return null
}

// 只看本函数这一层：嵌套函数里的 return 和调用不算
function findInOwnScope(node, match) {
  const found = []
  const visit = (child) => {
    if (isFunctionLike(child)) return
    const hit = match(child)
    if (hit) found.push(hit)
    ts.forEachChild(child, visit)
  }
  ts.forEachChild(node, visit)
  if (match(node)) found.unshift(match(node))
  return found
}

function componentName(node) {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) return node.parent.name.text
  return null
}

export function hooksAfterEarlyReturn(source, fileName = 'inline.tsx') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const problems = []
  const visit = (node) => {
    const name = isFunctionLike(node) ? componentName(node) : null
    if (name && (/^[A-Z]/.test(name) || isHookName(name)) && node.body && ts.isBlock(node.body)) {
      let returnedAt = null
      for (const statement of node.body.statements) {
        if (returnedAt !== null) {
          for (const call of findInOwnScope(statement, (n) => ts.isCallExpression(n) && hookCallee(n) ? n : null)) {
            const line = sf.getLineAndCharacterOfPosition(call.getStart(sf)).line + 1
            problems.push(`${fileName}:${line} ${name} 在第 ${returnedAt} 行的提前 return 之后调用了 ${hookCallee(call)}`)
          }
        } else if (findInOwnScope(statement, (n) => ts.isReturnStatement(n) ? n : null).length) {
          returnedAt = sf.getLineAndCharacterOfPosition(statement.getStart(sf)).line + 1
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return problems
}

async function listTsx(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await listTsx(path))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path)
  }
  return out
}

await runSuite(import.meta.url, async (ok) => {
  const buggy = `export function App() {
    const [a] = useState(0)
    if (!a) {
      return <Pair />
    }
    useEffect(() => {}, [a])
    return <Main />
  }`
  ok(hooksAfterEarlyReturn(buggy).length === 1, '能认出提前 return 之后的 useEffect（配对白屏的写法）')

  const fine = `export function App() {
    const [a] = useState(0)
    useEffect(() => {}, [a])
    const onClick = () => { if (a) return; doThing() }
    if (!a) return <Pair />
    const list = items.map((x) => { if (!x) return null; return <Row key={x} /> })
    return <Main onClick={onClick}>{list}</Main>
  }`
  ok(hooksAfterEarlyReturn(fine).length === 0, '嵌套函数里的 return、提前 return 之后的普通调用不误报')

  const files = await listTsx('src/web-remote/src')
  ok(files.some((f) => f.endsWith('App.tsx')), '扫到了网页版 App.tsx')
  const problems = []
  for (const file of files) problems.push(...hooksAfterEarlyReturn(await readFile(file, 'utf8'), file))
  ok(problems.length === 0, `网页版组件没有写在提前 return 之后的 Hook${problems.length ? `：\n${problems.join('\n')}` : ''}`)
})
