module.exports = async function afterPack(context) {
  const { checkPackage } = await import('./lib/package-size.mjs')
  const { config } = context.packager
  const { broken, oversized, summary } = checkPackage(context.appOutDir, { languages: config.electronLanguages ?? [], resourcesDir: context.packager.getResourcesDir(context.appOutDir) })
  console.log(`  • 体积核对  ${summary}`)
  const allowed = process.env.YAN_ALLOW_BIGGER_PACKAGE === '1'
  if (allowed) for (const line of oversized) console.warn(`  • 体积核对（已放行）  ${line}`)
  const problems = [...broken, ...(allowed ? [] : oversized)]
  if (problems.length) {
    throw new Error(`打包体积核对没过：\n${problems.map((line) => `- ${line}`).join('\n')}\n上限在 scripts/lib/package-size.mjs；只想先打出来就设 YAN_ALLOW_BIGGER_PACKAGE=1`)
  }
}
