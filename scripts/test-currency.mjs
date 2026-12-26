import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { runSuite } from './lib/test-suite.mjs'

await runSuite(import.meta.url, async (ok, compile) => {
  const c = await compile('src/shared/currency.ts')
  const view = await readFile('src/renderer/src/features/usage/UsageCurrency.tsx', 'utf8')
  const validate = view.slice(view.indexOf('  const nameError ='), view.indexOf('  const valueError ='))
  const invalidName = (nameDraft, touched = false) => runInNewContext(validate + '\nnameError', {
    nameDraft, touched, name: c.customCurrencyName(nameDraft)
  })
  assert.equal(invalidName('a'.repeat(13)), true, '超长时即时提示')
  assert.equal(invalidName('😀'.repeat(12)), false, '12 个双码元字符仍合法')
  assert.equal(invalidName(''), false)
  assert.equal(invalidName('', true), true)

  const boba = { currency: 'CUSTOM', custom: { name: '奶茶', unitValue: 15, base: 'CNY' }, rates: { CNY: 7.5 } }
  assert.deepEqual(c.normalizeUsageCurrency(boba), boba)
  ok(true, '合法自定义货币原样保留')
  ok(c.normalizeUsageCurrency({ currency: 'CUSTOM', custom: { name: '  奶茶 ', unitValue: 15 } }).custom.base === 'CNY'
    && c.normalizeUsageCurrency({ currency: 'CUSTOM', custom: { name: '  奶茶 ', unitValue: 15 } }).custom.name === '奶茶', '名称去首尾空白，基准缺省为人民币')
  ok(c.normalizeUsageCurrency({ currency: 'CUSTOM', custom: { name: '奶\u0000茶\u202e', unitValue: 2, base: 'USD' } }).custom.name === '奶茶', '剔除控制字符与双向覆盖字符')

  const invalid = [
    { name: '', unitValue: 1 },
    { name: '   ', unitValue: 1 },
    { name: '\u0007\u0008', unitValue: 1 },
    { name: '一二三四五六七八九十一二三', unitValue: 1 },
    { name: '奶茶', unitValue: 0 },
    { name: '奶茶', unitValue: -3 },
    { name: '奶茶', unitValue: 1e6 },
    { name: '奶茶', unitValue: '15' },
    { name: '奶茶', unitValue: Number.NaN },
    { name: 42, unitValue: 1 },
    null
  ]
  ok(invalid.every((custom) => c.normalizeUsageCurrency({ currency: 'CUSTOM', custom }) === undefined), '自定义无效时回退美元（默认不落盘）')
  ok(c.normalizeUsageCurrency({ currency: 'CUSTOM', custom: { name: '', unitValue: 1 }, rates: { CNY: 7 } }).currency === 'USD', '自定义无效但有汇率时 currency 回退为 USD')
  ok(Array.from('一二三四五六七八九十一二').length === 12 && c.normalizeUsageCurrency({ currency: 'CUSTOM', custom: { name: '一二三四五六七八九十一二', unitValue: 1 } })?.currency === 'CUSTOM', '12 个字的名称仍有效')
  ok(c.normalizeUsageCurrency({ currency: 'CUSTOM', custom: { name: '🧋🧋', unitValue: 1 } })?.custom.name === '🧋🧋', '按字符而不是 UTF-16 单元计长度')
  const remembered = c.normalizeUsageCurrency({ currency: 'EUR', custom: { name: '奶茶', unitValue: 15 } })
  ok(remembered.currency === 'EUR' && remembered.custom.name === '奶茶', '切到其他货币后保留自定义定义，切回时不用重填')
  ok(c.normalizeUsageCurrency({ currency: 'YUANSHI' }).currency === 'YUANSHI' && c.normalizeUsageCurrency({ currency: 'EUR', rates: { EUR: 0.9 } }).rates.EUR === 0.9, '旧设置保持兼容')

  const live = c.parseLiveUsdRates({ amount: 1, base: 'USD', date: '2026-12-18', rates: { CNY: 7.25, EUR: 0.95, JPY: 'x', XYZ: 3 } })
  ok(live?.date === '2026-12-18' && live.rates.CNY === 7.25 && live.rates.EUR === 0.95 && !('JPY' in live.rates) && !('XYZ' in live.rates), '联网汇率只收已知货币的有效数字')
  ok(c.parseLiveUsdRates({ base: 'EUR', date: '2026-12-18', rates: { CNY: 7 } }) === null && c.parseLiveUsdRates({ date: 'yesterday', rates: { CNY: 7 } }) === null && c.parseLiveUsdRates({ date: '2026-12-18', rates: {} }) === null, '基准不是美元、日期不对或没有汇率时不用')
  ok(c.usdRate({ currency: 'CNY' }, 'CNY', live) === 7.25 && c.rateSource({ currency: 'CNY' }, 'CNY', live) === 'live', '没手填时用联网汇率')
  ok(c.usdRate({ currency: 'CNY', rates: { CNY: 7 } }, 'CNY', live) === 7 && c.rateSource({ currency: 'CNY', rates: { CNY: 7 } }, 'CNY', live) === 'manual', '手填的汇率优先')
  ok(c.usdRate({ currency: 'CNY' }, 'CNY', null) === 7.1 && c.rateSource({ currency: 'CNY' }, 'CNY', null) === 'builtin', '取不到时用内置值')
  ok(c.formatMoney(2, { currency: 'CNY' }, 'zh-CN', false, live) === '¥14.50', '显示金额跟着联网汇率')
  ok(c.normalizeUsageCurrency({ currency: 'CNY', rates: { CNY: 7.1 } }).rates.CNY === 7.1, '手填值等于内置值也保留，不会被联网汇率盖掉')
  ok(c.neededRate(undefined) === null && c.neededRate({ currency: 'JPY' }) === 'JPY' && c.neededRate({ currency: 'YUANSHI' }) === 'CNY'
    && c.neededRate({ currency: 'CUSTOM', custom: { name: '咖啡', unitValue: 4, base: 'USD' } }) === null && c.neededRate(boba) === 'CNY', '只有要换算时才需要取汇率')
  ok(c.currencyShortLabel('CNY') === 'CNY' && c.currencyShortLabel('YUANSHI') === '原石' && c.currencyShortLabel('CUSTOM', 'zh-CN', boba.custom) === '奶茶' && c.currencyShortLabel('CUSTOM') === '自定义…', '小下拉用短名')

  ok(c.convertUsd(1, boba) === 0.5, '人民币基准：$1 × 7.5 ÷ 15 元 = 0.5 杯')
  ok(c.convertUsd(1, { currency: 'CUSTOM', custom: { name: '奶茶', unitValue: 14.2, base: 'CNY' } }) === 0.5, '未自定义汇率时用默认人民币汇率 7.1')
  ok(c.convertUsd(10, { currency: 'CUSTOM', custom: { name: '咖啡', unitValue: 4, base: 'USD' } }) === 2.5, '美元基准直接相除')
  ok(c.convertUsd(3, { currency: 'CUSTOM' }) === 3 && c.formatMoney(3, { currency: 'CUSTOM' }) === '$3.00', '缺定义的 CUSTOM 按美元显示')

  ok(c.formatMoney(1, boba) === '0.5 奶茶', '小于 10 保留 1 位小数，数字与名称间有空格')
  ok(c.formatMoney(100, boba) === '50 奶茶' && c.formatMoney(100, boba, 'en-US') === '50 奶茶', '大于等于 10 取整')
  ok(c.formatMoney(0, boba) === '0 奶茶', '零不带小数')
  ok(c.formatMoney(1_000_000, { currency: 'CUSTOM', custom: { name: 'Boba', unitValue: 1, base: 'USD' } }, 'en-US', true) === '1M Boba', 'compact 规则沿用')
  ok(c.formatMoney(1, { currency: 'YUANSHI', rates: { CNY: 7 } }) === '70 原石', '原石格式不变')

  ok(c.currencyLabel('CUSTOM', 'zh-CN', { name: '奶茶', unitValue: 15, base: 'CNY' }) === '奶茶（1 奶茶 = 15 元）', '中文标签')
  ok(c.currencyLabel('CUSTOM', 'zh-CN', { name: '咖啡', unitValue: 4.5, base: 'USD' }) === '咖啡（1 咖啡 = 4.5 美元）', '美元基准中文标签')
  ok(c.currencyLabel('CUSTOM', 'en-US', { name: 'Boba', unitValue: 15, base: 'CNY' }) === 'Boba (1 Boba = ¥15)', '英文标签')
  ok(c.currencyLabel('CUSTOM', 'zh-CN') === '自定义…' && c.currencyLabel('CUSTOM', 'en-US', { name: '', unitValue: 1, base: 'CNY' }) === 'Custom…', '未定义时显示「自定义…」')
  ok(c.USAGE_CURRENCIES.at(-1) === 'CUSTOM' && c.USAGE_CURRENCIES.includes('YUANSHI'), '选项列表末尾是自定义')
})
