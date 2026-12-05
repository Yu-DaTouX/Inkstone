export function iconSymbol(name, geometry, { grid, strokeWidth, linecap, linejoin }) {
  return `<symbol id="i-${name}" viewBox="0 0 ${grid} ${grid}" fill="none" stroke="currentColor" ` +
    `stroke-width="${strokeWidth}" stroke-linecap="${linecap}" stroke-linejoin="${linejoin}">` +
    `<path d="${geometry}" vector-effect="non-scaling-stroke"/></symbol>`
}
