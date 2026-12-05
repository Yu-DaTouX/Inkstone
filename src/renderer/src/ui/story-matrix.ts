export function matrixParameters(components: string[], states: string[], declared?: string[]) {
  return { stateMatrix: { components, states, ...(declared ? { declared } : {}) } }
}
