export const REACT_SHIM_CORE = `const rt = () => globalThis.__V3_HOOKS
export const Fragment = Symbol.for('v3.fragment')
export function useState(init) { return rt().useState(init) }
export function useEffect(fn, deps) { return rt().useEffect(fn, deps) }
export function useLayoutEffect(fn, deps) { return rt().useEffect(fn, deps) }
export function useRef(init) { return rt().useRef(init) }
export function useId() { return rt().useId() }
export function forwardRef(fn) { return fn }
export function memo(fn) { return fn }
`

export const JSX_SHIM = `import { createElement, Fragment } from './react-shim.mjs'
export { Fragment }
export function jsx(type, props, key) {
  const element = createElement(type, props)
  if (key !== undefined) element.key = key
  return element
}
export const jsxs = jsx
export const jsxDEV = jsx
`

const sameDeps = (previous, next) => !!previous && !!next && previous.length === next.length &&
  previous.every((value, index) => Object.is(value, next[index]))

export function makeHookRuntime(wireTree, { trackCleanups = false } = {}) {
  const cleanups = []
  const cached = (kind, fn, deps) => {
    const cell = rt.slot(kind)
    if (!cell.has || !sameDeps(cell.deps, deps)) {
      cell.value = fn()
      cell.deps = deps ? [...deps] : undefined
      cell.has = true
    }
    return cell.value
  }
  const rt = {
    cells: [],
    idx: 0,
    effects: [],
    dirty: false,
    seq: 0,
    slot(kind) {
      const i = rt.idx++
      let c = rt.cells[i]
      if (!c || c.kind !== kind) c = rt.cells[i] = { kind, has: false, value: undefined, deps: undefined }
      return c
    },
    useState(init) {
      const c = rt.slot('state')
      if (!c.has) {
        c.value = typeof init === 'function' ? init() : init
        c.has = true
      }
      const set = (v) => {
        const next = typeof v === 'function' ? v(c.value) : v
        if (!Object.is(next, c.value)) {
          c.value = next
          rt.dirty = true
        }
      }
      return [c.value, set]
    },
    useRef(init) {
      const c = rt.slot('ref')
      if (!c.has) {
        c.value = { current: init }
        c.has = true
      }
      return c.value
    },
    useMemo(fn, deps) { return cached('memo', fn, deps) },
    useCallback(fn, deps) { return cached('callback', () => fn, deps) },
    useEffect(fn, deps) {
      const c = rt.slot('effect')
      if (c.has && sameDeps(c.deps, deps)) return
      c.deps = deps ? [...deps] : undefined
      c.has = true
      if (trackCleanups && typeof c.cleanup === 'function') cleanups.push(c.cleanup)
      rt.effects.push(trackCleanups ? () => { c.cleanup = fn() } : fn)
    },
    useId() {
      return `v3id-${rt.seq++}`
    },
    unmount() {
      for (const cell of rt.cells) {
        if (typeof cell?.cleanup === 'function') cell.cleanup()
        if (cell) cell.cleanup = undefined
      }
    },
    render(Component, props) {
      let tree
      let guard = 0
      do {
        rt.dirty = false
        rt.idx = 0
        rt.effects = []
        cleanups.length = 0
        tree = Component(props || {})
        for (const cleanup of cleanups) cleanup()
        for (const fn of rt.effects) fn()
      } while (rt.dirty && ++guard < 100)
      if (guard >= 100) throw new Error('浅渲染未收敛')
      return wireTree ? wireTree(tree) : tree
    }
  }
  return rt
}

export function collect(node, pred, out = []) {
  if (Array.isArray(node)) {
    for (const n of node) collect(n, pred, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  const kids = node.props?.children
  if (kids !== undefined) collect(kids, pred, out)
  return out
}

function findCollapsibleHeader(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findCollapsibleHeader(item)
      if (hit) return hit
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  if (typeof node.type === 'function' && /^CollapsibleHeader\d*$/.test(node.type.name)) return node
  if (node.props && 'isExpanded' in node.props) return null
  return node.props?.children !== undefined ? findCollapsibleHeader(node.props.children) : null
}
function wireCollapsibles(node) {
  if (Array.isArray(node)) {
    for (const item of node) wireCollapsibles(item)
    return node
  }
  if (!node || typeof node !== 'object') return node
  const props = node.props
  if (props && 'isExpanded' in props && typeof props.onExpandedChange === 'function') {
    const head = findCollapsibleHeader(props.children)
    if (head) {
      head.type = 'button'
      head.props = { ...head.props, 'aria-expanded': !!props.isExpanded, onClick: () => props.onExpandedChange(!props.isExpanded) }
    }
  }
  if (props?.children !== undefined) wireCollapsibles(props.children)
  return node
}

export function makeHookRuntimeWithCollapsibles() {
  return makeHookRuntime(wireCollapsibles)
}

export function installSsrGlobals() {
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => storage.set(String(k), String(v)),
    removeItem: (k) => storage.delete(String(k)),
    clear: () => storage.clear()
  }
  function ElementShim() {}
  ElementShim.prototype = { focus() {}, blur() {}, addEventListener() {}, removeEventListener() {} }
  globalThis.HTMLElement = ElementShim
  globalThis.Element = ElementShim
  globalThis.Node = ElementShim
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
  globalThis.window = {
    yan: new Proxy({}, { get: () => async () => undefined }),
    HTMLElement: ElementShim,
    Element: ElementShim,
    Node: ElementShim,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: globalThis.getComputedStyle,
    screen: { orientation: { angle: 0 } },
    location: { href: 'http://localhost/' }
  }
  globalThis.document = {
    readyState: 'loading',
    addEventListener: () => {},
    removeEventListener: () => {},
    documentElement: {},
    visibilityState: 'visible'
  }
}

export function installSsrGlobalsWithTimers() {
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => storage.set(String(k), String(v)),
    removeItem: (k) => storage.delete(String(k)),
    clear: () => storage.clear(),
    key: () => null,
    length: 0
  }
  globalThis.requestAnimationFrame = (fn) => {
    try {
      fn(0)
    } catch {
    }
    return 0
  }
  globalThis.cancelAnimationFrame = () => {}
  globalThis.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} })
  }
}

export async function flushRenders(rt, Component, props, rounds = 6) {
  let tree = null
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
    await Promise.resolve()
    tree = rt.render(Component, props)
  }
  return tree
}

export function controlledTransport() {
  const pending = []
  return {
    calls: [],
    pending,
    request(request) {
      return new Promise((res) => {
        this.calls.push(request)
        pending.push({ request, resolve: res })
      })
    }
  }
}

export function childrenArray(children) {
  if (children === undefined || children === null || typeof children === 'boolean') return []
  return Array.isArray(children) ? children.flatMap(childrenArray) : [children]
}

export function treeQueries(additionalChildren = () => []) {
  function walk(node, visit) {
    if (!node || typeof node !== 'object') return
    visit(node)
    for (const child of childrenArray(node.props?.children)) walk(child, visit)
    for (const child of additionalChildren(node)) walk(child, visit)
  }
  function findAll(node, matches) {
    const hits = []
    walk(node, (element) => { if (matches(element)) hits.push(element) })
    return hits
  }
  const findAllByTestId = (node, id) => findAll(node, element => element.props?.['data-testid'] === id)
  const findAllByType = (node, type) => findAll(node, element => element.type === type)
  return {
    findAll,
    findAllByTestId,
    findAllByType,
    findByTestId: (node, id) => findAllByTestId(node, id)[0] ?? null,
    findByType: (node, type) => findAllByType(node, type)[0] ?? null
  }
}
