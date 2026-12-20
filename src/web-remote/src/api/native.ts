interface PairScanner {
  scan: () => Promise<{ text?: string }>
}

interface NativeBridge {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: { InkstonePairScanner?: PairScanner }
}

function bridge(): NativeBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { Capacitor?: NativeBridge }).Capacitor
}

export function isNativeApp(): boolean {
  return Boolean(bridge()?.isNativePlatform?.())
}

export function pairScanner(): PairScanner | null {
  const cap = bridge()
  if (!cap?.isNativePlatform?.() || cap.getPlatform?.() !== 'android') return null
  const scanner = cap.Plugins?.InkstonePairScanner
  return typeof scanner?.scan === 'function' ? scanner : null
}

export async function scanPairingCode(scanner: PairScanner): Promise<
  { kind: 'scanned'; text: string } | { kind: 'cancelled' | 'denied' | 'unavailable' }
> {
  try {
    const { text } = await scanner.scan()
    return typeof text === 'string' ? { kind: 'scanned', text } : { kind: 'cancelled' }
  } catch (error) {
    const denied = error && typeof error === 'object' && 'code' in error && error.code === 'PERMISSION_DENIED'
    return { kind: denied ? 'denied' : 'unavailable' }
  }
}
