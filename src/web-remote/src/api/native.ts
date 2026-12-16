// 网页版也被打包进安卓 / iOS 套壳 App（mobile/，Capacitor）。壳里会注入 window.Capacitor，
// 用它区分「浏览器里打开」和「装在手机上的 App」，两边的提示和推送能力不一样
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false
  const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  return Boolean(cap?.isNativePlatform?.())
}
