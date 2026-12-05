export function registerTestModules(builder, { namespace, imports, load, filter = /.*/ }) {
  for (const [pattern, path] of imports) {
    builder.onResolve({ filter: pattern }, () => ({ path, namespace }))
  }
  builder.onLoad({ filter, namespace }, load)
}

export function testModulePlugin(name, options) {
  return { name, setup: builder => registerTestModules(builder, options) }
}
