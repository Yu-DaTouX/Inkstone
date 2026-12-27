// 日期版本 年.月日.时分：更新器和 npm 只认不带前导零的 x.y.z，且 Windows 文件版本每段不能超过 65535
const DATED_VERSION = /^(20\d{2})\.(\d{3,4})\.(\d{1,4})$/

export function displayVersion(version: string): string {
  const dated = DATED_VERSION.exec(version)
  if (!dated) return version
  const day = dated[2]!.padStart(4, '0')
  return `V${dated[1]}.${day.slice(0, 2)}.${day.slice(2)} ${dated[3]!.padStart(4, '0')}`
}
