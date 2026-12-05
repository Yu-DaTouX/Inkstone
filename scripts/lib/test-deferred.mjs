export function deferredSignal() {
  const { promise, resolve } = Promise.withResolvers()
  return { promise, resolve }
}
