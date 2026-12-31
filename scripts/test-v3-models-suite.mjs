import { runSuite } from './lib/test-suite.mjs'
import assert from 'node:assert/strict'

await runSuite(import.meta.url, async (ok, compile) => {
  // 1. approval-keys
  {
    const m = await compile('src/renderer/src/features/session/approval-keys.ts')
    assert.equal(m.revealHiddenChars('a\tb\nc'), 'a\tb\nc')
    assert.equal(m.revealHiddenChars('rm\u202Efdp.exe\u0007'), 'rm[U+202E]fdp.exe[U+0007]')
    assert.equal(m.revealHiddenChars('中文 path'), '中文 path')
    const key = (over = {}) => ({ key: '', altKey: false, ctrlKey: false, metaKey: false, ...over })
    for (const k of ['Enter', ' ', 'Spacebar']) assert.equal(m.isActivationKey(key({ key: k })), true)
    for (const o of [{ key: 'y' }, { key: 'Tab' }, { key: 'Escape' }, { key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }]) assert.equal(m.isActivationKey(key(o)), false)
    assert.equal(m.classifyApprovalShortcut(key({ key: 'y', altKey: true }), false), 'once')
    assert.equal(m.classifyApprovalShortcut(key({ key: 'Y', altKey: true }), false), 'once')
    assert.equal(m.classifyApprovalShortcut(key({ key: 'n', altKey: true }), false), 'deny')
    assert.equal(m.classifyApprovalShortcut(key({ key: 'N', altKey: true }), false), 'deny')
    for (const o of [{ key: 'Enter', altKey: true }, { key: 'y' }, { key: 'y', altKey: true, ctrlKey: true }, { key: 'y', altKey: true, metaKey: true }, { key: 'y', altKey: true, isComposing: true }, { key: 'n', altKey: true, keyCode: 229 }, { key: 'y', altKey: true, repeat: true }]) {
      assert.equal(m.classifyApprovalShortcut(key(o), false), null)
    }
    assert.equal(m.classifyApprovalShortcut(key({ key: 'y', altKey: true }), true), null)
    assert.equal(m.isComposingEvent(key({ isComposing: true })), true)
    assert.equal(m.isComposingEvent(key({ keyCode: 229 })), true)
    assert.equal(m.isComposingEvent(key({})), false)
    assert.equal(m.allowsPointerPress('keyboard'), false)
    for (const p of ['mouse', 'pen', 'touch', 'virtual', undefined, '']) assert.equal(m.allowsPointerPress(p), true)
    assert.equal(m.ownsApproval([{ id: 'A' }, { id: 'B' }], 'A'), true)
    assert.equal(m.ownsApproval([{ id: 'A' }, { id: 'B' }], 'B'), false)
    assert.equal(m.ownsApproval(undefined, 'A'), false)
    const gate = m.createApprovalGate()
    assert.equal(gate.begin('A'), true); assert.equal(gate.begin('A'), false); assert.equal(gate.begin('B'), true)
    assert.equal(gate.hasPending(), true); gate.release('A'); assert.equal(gate.begin('A'), true)
    gate.release('A'); gate.release('B'); assert.equal(gate.hasPending(), false); assert.equal(gate.begin(''), false)
    const commit = (o = {}, ctx = {}) => m.isApprovalCommitKey(key({ key: 'Enter', ctrlKey: true, ...o }), { modalOpen: false, insideCard: false, editableFocus: false, ...ctx })
    assert.equal(commit(), true); assert.equal(commit({ ctrlKey: false, metaKey: true }), true); assert.equal(commit({}, { editableFocus: true, insideCard: true }), true)
    for (const [o, c] of [[{ ctrlKey: false }], [{}, { editableFocus: true }], [{}, { modalOpen: true }], [{ repeat: true }], [{ altKey: true }], [{ shiftKey: true }], [{ isComposing: true }]]) assert.equal(commit(o, c), false)
    const menu = (o = {}, modal = false) => m.isApprovalMenuKey(key({ key: 'ArrowDown', altKey: true, ...o }), modal)
    assert.equal(menu(), true)
    for (const [o, modal] of [[{ altKey: false }], [{ key: 'ArrowUp' }], [{ ctrlKey: true }], [{ metaKey: true }], [{ shiftKey: true }], [{ repeat: true }], [{ isComposing: true }], [{}, true]]) assert.equal(menu(o, modal), false)
    assert.equal(m.isEditableElement({ tagName: 'TEXTAREA' }), true); assert.equal(m.isEditableElement({ tagName: 'INPUT', type: 'text' }), true)
    assert.equal(m.isEditableElement({ tagName: 'INPUT', type: 'checkbox' }), false); assert.equal(m.isEditableElement({ tagName: 'DIV', isContentEditable: true }), true)
    assert.equal(m.isEditableElement({ tagName: 'BUTTON' }), false); assert.equal(m.isEditableElement(null), false)
    let now = 0
    const arm = m.createApprovalArming(() => now)
    arm.arm('A'); now = m.APPROVAL_ARM_MS - 1; assert.equal(arm.isArmed('A'), false)
    now = m.APPROVAL_ARM_MS; assert.equal(arm.isArmed('A'), true); arm.arm('A'); assert.equal(arm.isArmed('A'), true)
    arm.arm('B'); assert.equal(arm.isArmed('B'), false); assert.equal(arm.isArmed('A'), false); arm.arm(null); assert.equal(arm.isArmed('B'), false)
    assert.equal(m.APPROVAL_ARM_MS, 400)
    assert.equal(m.isApprovingChoice('deny'), false)
    for (const c of ['once', 'session', 'remember']) assert.equal(m.isApprovingChoice(c), true)
    ok(true, 'approval-keys 键盘/快捷键/武装/归属策略全部通过')
  }

  // 2. artifact-forms & mermaid-theme
  {
    const model = await compile('src/renderer/src/features/artifacts/model.ts')
    const mermaid = await compile('src/renderer/src/features/artifacts/mermaid-theme.ts')
    assert.equal(model.inlineMaxHeight(1000), 700); assert.equal(model.inlineMaxHeight(2000), 720)
    assert.equal(model.clampInlineHeight(900, 1000), 700); assert.equal(model.clampInlineHeight(400, 1000), 400)
    assert.equal(model.clampInlineHeight(Number.NaN, 1000), model.INLINE_MIN_HEIGHT)
    assert.equal(model.inlineOverflows(700, 1000), false); assert.equal(model.inlineOverflows(702, 1000), true); assert.equal(model.inlineOverflows(Number.NaN, 1000), false)
    const cap = model.ATTACHED_INLINE_CAP
    assert.equal(model.inlineMaxHeight(2000, cap), cap.px); assert.equal(model.inlineMaxHeight(600, cap), Math.round(600 * cap.vh))
    assert.ok(model.inlineMaxHeight(1000, cap) < model.inlineMaxHeight(1000))
    assert.equal(model.inlineOverflows(cap.px + 2, 2000, cap), true); assert.equal(model.inlineOverflows(cap.px + 2, 2000), false)
    const vp = { width: 1280, height: 800 }
    const fb = model.defaultPipRect(vp)
    assert.deepEqual(fb, { x: 904, y: 484, width: 360, height: 300 })
    const mv = model.moveFrame({ x: 100, y: 100, width: 360, height: 300 }, 5000, 5000, vp)
    assert.equal(mv.x, vp.width - 360 - model.PIP_VIEWPORT_MARGIN); assert.equal(mv.y, vp.height - 300 - model.PIP_VIEWPORT_MARGIN)
    assert.equal(model.moveFrame({ x: 900, y: 480, width: 360, height: 300 }, -5000, -5000, vp).x, model.PIP_VIEWPORT_MARGIN)
    const rs = model.resizeFrame({ x: 40, y: 40, width: 360, height: 300 }, 5000, 5000, vp)
    assert.deepEqual({ width: rs.width, height: rs.height }, model.PIP_SIZE.max)
    const sh = model.resizeFrame({ x: 40, y: 40, width: 360, height: 300 }, -5000, -5000, vp)
    assert.deepEqual({ width: sh.width, height: sh.height }, model.PIP_SIZE.min)
    assert.deepEqual([...model.ARTIFACT_FORMS], ['inline', 'panel', 'fullscreen', 'pip'])
    assert.equal(model.isArtifactForm('hologram'), false)
    assert.equal(model.identityKey({ sessionId: 's1', messageId: 'm1', partIndex: 2 }), model.identityKey({ sessionId: 's1', messageId: 'm1', partIndex: 2 }))
    assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-border'], '--line2'); assert.equal(mermaid.MERMAID_COLOR_TOKENS['--pele-line'], '--fg3')
    for (let i = 1; i <= 8; i++) assert.equal(mermaid.MERMAID_COLOR_TOKENS[`--pele-series-${i}`], `--data-${i}`)
    for (const [k, v] of Object.entries(mermaid.mermaidThemeStyle())) { assert.match(k, /^--pele-/); assert.match(v, /^var\(--[a-z0-9-]+\)$/) }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" class="pele" viewBox="0 0 200 50" width="200" height="50" style="max-width:100%;height:auto"></svg>'
    assert.match(mermaid.withMinWidth(svg, 200), /^<svg[^>]* style="min-width:111px;max-width:100%/)
    assert.equal(mermaid.withMinWidth(svg, Number.NaN), svg)
    assert.match(mermaid.inlineMermaidTheme(svg, { '--pele-bg': 'rgb(1, 2, 3)', '--pele-font': '"Segoe UI", sans-serif' }), /style="--pele-bg:rgb\(1, 2, 3\);--pele-font:&quot;Segoe UI&quot;, sans-serif;background-color:rgb\(1, 2, 3\);max-width/)
    assert.equal(mermaid.inlineMermaidTheme(svg, {}), svg)
    ok(true, 'artifact-forms 与 mermaid-theme 几何、形态与令牌全部通过')
  }

  // 3. ascii-field-model
  {
    const m = await compile('src/renderer/src/features/ambient/ascii-field-model.ts')
    const n1 = m.valueNoise3(1.2, 3.4, 5.6, 7), f = m.fbm(0.4, 0.9, 0.1, 3)
    assert.equal(n1, m.valueNoise3(1.2, 3.4, 5.6, 7)); assert.ok(n1 >= 0 && n1 < 1 && f >= 0 && f < 1)
    assert.ok(!/[一-鿿\s]/.test(m.CHARSET) && /[A-Za-z]/.test(m.CORE) && /[0-9]/.test(m.CORE) && !/[A-Za-z0-9]/.test(m.DUST))
    assert.deepEqual(m.animationPolicy({ visible: true, focused: true, reducedMotion: false }), { active: true, fps: m.TARGET_FPS })
    assert.deepEqual(m.animationPolicy({ visible: true, focused: false, reducedMotion: false }), { active: false, fps: 0 })
    assert.deepEqual(m.animationPolicy({ visible: true, focused: true, reducedMotion: true }), { active: false, fps: 0 })
    assert.equal(m.TARGET_FPS, 30); assert.equal(m.frameInterval(30), 1000 / 30); assert.equal(m.frameInterval(0), Number.POSITIVE_INFINITY)
    assert.equal(m.asciiBackgroundEnabled(undefined), true); assert.equal(m.asciiBackgroundEnabled({ asciiBackground: false }), false)
    assert.deepEqual(m.asciiBackgroundPatch(false), { asciiBackground: false })
    ok(true, 'ascii-field-model 噪声/字符集/节拍/开关全部通过')
  }

  // 4. capabilities/model
  {
    const m = await compile('src/renderer/src/features/settings/capabilities/model.ts')
    assert.deepEqual(m.SKILL_ORIGIN_ORDER, ['session', 'user', 'pi', 'other'])
    for (const o of ['session', 'user', 'pi', 'bundled', 'other']) assert.equal(m.skillOriginOf(o), o)
    assert.equal(m.skillOriginOf(undefined), 'other'); assert.equal(m.skillOriginOf('mystery'), 'other')
    const sk = (id, origin) => ({ id, title: id, description: '', origin })
    const grouped = m.groupSkills([sk('a', 'other'), sk('b', 'session'), sk('c', 'bundled'), sk('d', 'session'), sk('e', 'user'), sk('f', 'pi')])
    assert.deepEqual(grouped.map((g) => g.origin), ['session', 'user', 'pi', 'other'])
    assert.deepEqual(grouped[0].skills.map((s) => s.id), ['b', 'd'])
    assert.equal(m.groupSkills([]).length, 0)
    assert.deepEqual(m.promptCommands([{ name: 'a', source: 'pi', executable: true }, { name: 'b', source: 'prompt', executable: true }, { name: 'c', source: 'prompt', executable: true, hiddenInMenu: true }]).map((p) => p.name), ['b', 'c'])
    assert.equal(m.WINDOWS_MCP_SERVER_ID, 'windows-mcp')
    assert.deepEqual(['ready', 'connecting', 'error', 'cancelled', 'stale'].map(m.verificationTone), ['run', 'accent', 'fail', 'neutral', 'neutral'])
    assert.deepEqual(m.marketRange(0, 0), { from: 0, to: 0, safeOffset: 0 })
    assert.deepEqual(m.marketRange(100, 24, 24), { from: 25, to: 48, safeOffset: 24 })
    assert.deepEqual(m.marketRange(100, 999, 24), { from: 97, to: 100, safeOffset: 96 })
    assert.deepEqual(m.marketRange(-3, -5), { from: 0, to: 0, safeOffset: 0 })
    ok(true, 'capabilities/model 分组/命令/状态色/分页范围全部通过')
  }

  // 5. changes-scope
  {
    const m = await compile('src/renderer/src/features/changes/changes-scope.ts')
    assert.deepEqual(m.scopeToRequest(m.WORKING_SCOPE), { kind: 'working' })
    assert.deepEqual(m.scopeToRequest({ kind: 'branch', sha: '' }), { kind: 'branch' })
    assert.deepEqual(m.scopeToRequest({ kind: 'commit', sha: 'ABCD1234' }), { kind: 'commit', sha: 'abcd1234' })
    for (const bad of ['', 'xyz1', 'abc']) assert.equal(m.scopeToRequest({ kind: 'commit', sha: bad }), null)
    assert.ok(m.isValidSha('abcd') && m.isValidSha(' ABCDEF0 ') && m.isValidSha('a'.repeat(64)) && !m.isValidSha('a'.repeat(65)) && !m.isValidSha('abcg') && !m.isValidSha(''))
    assert.equal(m.scopeKey(m.WORKING_SCOPE), 'working'); assert.equal(m.shortSha('0123456789abcdef'), '0123456'); assert.equal(m.shortSha(null), '')
    for (const p of ['a.png', 'dir/B.JPG', 'x.jpeg', 'x.gif', 'x.webp', 'x.bmp', 'x.svg', 'x.ico', 'x.avif']) assert.equal(m.isImagePath(p), true)
    for (const p of ['a.ts', 'png', 'a.png.txt', 'a.pngx']) assert.equal(m.isImagePath(p), false)
    assert.deepEqual(m.resolvePatchSource('a.ts', { state: 'inline', patch: 'diff' }), { kind: 'inline', patch: 'diff' })
    assert.deepEqual(m.resolvePatchSource('a.ts', { state: 'deferred' }), { kind: 'fetch' })
    assert.deepEqual(m.resolvePatchSource('a.bin', { state: 'binary' }), { kind: 'binary' })
    assert.deepEqual(m.resolvePatchSource('a.png', { state: 'binary' }), { kind: 'image' })
    assert.equal(m.compareLabel({ kind: 'branch', sha: '' }, { baseRef: 'origin/main', baseSha: '1234567890' }), 'origin/main')
    assert.equal(m.compareLabel({ kind: 'commit', sha: 'abcdef0123' }, { baseRef: null, baseSha: null, targetSha: 'fedcba9876' }), 'fedcba9')
    assert.deepEqual([0, 512, 2048, 20 * 1024, 3 * 1024 * 1024, -1].map(m.formatBytes), ['0 B', '512 B', '2.0 KB', '20 KB', '3.0 MB', ''])
    ok(true, 'changes-scope SHA/图片/补丁来源/字节格式全部通过')
  }

  // 6. composer-layout
  {
    const l = await compile('src/renderer/src/features/composer/composer-layout.ts')
    assert.ok(l.composerMode('!ls') === 'bash' && l.composerMode('/model') === 'cmd' && l.composerMode('你好') === null)
    assert.ok(l.composerLocalCommand('!ls', []) && l.composerLocalCommand('/ultracode', [{ source: 'yan', name: 'ultracode' }]) && !l.composerLocalCommand('/ultracode 审一遍', [{ source: 'yan', name: 'ultracode' }]) && l.composerLocalCommand('/login extra', []) && l.composerLocalCommand('/model x', [{ source: 'yan', name: 'Model' }]) && !l.composerLocalCommand('/model x', [{ source: 'pi', name: 'model' }]) && !l.composerLocalCommand(' /login', []) && !l.composerLocalCommand('  !ls', []) && !l.composerLocalCommand('/modely', [{ source: 'yan', name: 'model' }]))
    for (const v of ['!!!急：帮我改一下', '!急', '!', '!!', '!ls桌面']) assert.equal(l.composerMode(v), null)
    assert.ok(l.composerMode('! git status') === 'bash' && l.composerMode('!!npm test') === 'bash')
    for (const v of ['!!./工具.sh 参数', '!! { echo hello; }', '!!C:\\目录\\脚本.exe', '!!"/我的 目录/工具"', '!!~/工具', '!!../工具']) {
      const sh = l.shellInputOf(v); assert.ok(l.composerMode(v) === 'bash' && sh?.excludeFromContext && sh.command === v.slice(2).trim())
    }
    for (const v of ['!!', '!!   ', '!!好的', '!!工具', '!!{ 你好; }', '!!{ echo hello', '!!??', '  !!npm test']) assert.ok(l.composerLocalCommand(v, []) && !l.shellInputOf(v) && l.composerMode(v) === null)
    for (const v of ['!!!急', '!!! npm test', '!!!!', '!./工具.sh', '!{ echo hello; }']) assert.ok(!l.composerLocalCommand(v, []) && !l.shellInputOf(v))
    assert.ok(l.shellInputOf('!!  npm run dev ')?.command === 'npm run dev' && l.shellInputOf('!./build.sh')?.command === './build.sh' && l.shellInputOf('!"C:/a b/x.exe"')?.excludeFromContext === false)
    assert.ok(l.slashGroupOf({ source: 'yan', name: 'compact' }) === 'common' && l.slashGroupOf({ source: 'pi', name: 'help' }) === 'advanced' && l.slashGroupOf({ source: 'skill', name: 'x' }) === 'skill')
    assert.ok(l.slashGroupRank({ source: 'yan', name: 'new' }) < l.slashGroupRank({ source: 'skill', name: 'x' }) && l.slashGroupRank({ source: 'skill', name: 'x' }) < l.slashGroupRank({ source: 'yan', name: 'trust' }))
    assert.equal(l.composerPlaceholderKey({ bash: true, session: true, firstRun: true }), 'composer.phBash')
    assert.equal(l.composerPlaceholderKey({ bash: false, session: true, firstRun: false }), 'composer.phSession')
    assert.equal(l.composerPlaceholderKey({ bash: false, session: false, firstRun: true }), 'composer.phFirst')
    assert.equal(l.composerPlaceholderKey({ bash: false, session: false, firstRun: false }), 'composer.phDraft')
    ok(true, 'composer-layout 模式/shellInput/斜杠分组/占位符全部通过')
  }

  // 7. context-settings & usage-model & settings/types
  {
    const limits = await compile('src/shared/context-limits.ts')
    assert.ok(!('CONTEXT_TRIM_STEPS' in limits) && !('contextTrimAt' in limits))
    assert.equal(limits.autoCompactAt(375_000, 1_000_000), 375_000); assert.equal(limits.autoCompactAt(375_000, 300_000), 270_000); assert.equal(limits.autoCompactAt(375_000, 0), 375_000)
    assert.equal(limits.normalizeAutoCompactTokens(375_000), 375_000)
    for (const bad of [99_000, 800_001, 250_500, '250000', Infinity, NaN]) assert.equal(limits.normalizeAutoCompactTokens(bad), undefined)
    const ctl = await compile('src/renderer/src/features/settings/context/compaction-limit-control.ts')
    assert.deepEqual([...ctl.COMPACTION_LIMIT_STOPS], [250_000, 400_000, 600_000, 800_000])
    assert.deepEqual([242_000, 407_000, 589_000, 789_000, 375_000, 146_000, 504_000, 693_000, 520_000, 100_000].map(ctl.snapCompactionLimit), [250_000, 400_000, 600_000, 800_000, 375_000, 150_000, 500_000, 700_000, 520_000, 100_000])
    assert.deepEqual(['375k', '375000', '375', ' 250 K ', '901k', '250.5k', '2e5', ''].map(ctl.parseCompactionLimit), [375_000, 375_000, 375_000, 250_000, null, null, null, null])
    const usage = await compile('src/renderer/src/features/settings/usage/usage-model.ts')
    assert.equal(usage.DAILY_MAX_DAYS, 30)
    const bars = usage.usageBars([{ key: 'a', value: 100 }, { key: 'b', value: 50 }, { key: 'c', value: 0 }])
    assert.ok(bars[0].ratio === 1 && bars[1].share === 50 / 150 && bars[1].ratio === 0.5 && bars[2].ratio === 0 && usage.usageBars([{ key: 'x', value: 0 }])[0].share === 0)
    const heat = Array.from({ length: 40 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, tokens: i }))
    assert.ok(usage.dailyEntries(heat, '7d').length === 7 && usage.dailyEntries(heat, '7d').at(-1).value === 39 && usage.dailyEntries(heat, 'all').length === 30 && usage.dailyEntries([], 'all').length === 0)
    const types = await compile('src/renderer/src/features/settings/types.ts')
    assert.ok(types.SETTINGS_SECTIONS.some((s) => s.id === 'session') && !types.isSettingsSectionId('context'))
    assert.deepEqual(types.resolveLegacyView('context'), { kind: 'section', view: 'context', section: 'session' })
    ok(true, 'context-limits/compaction-limit/usage-model/settings-types 全部通过')
  }

  // 8. settings-search
  {
    const search = await compile('src/renderer/src/features/settings/search/search-model.ts')
    const { SETTINGS_SEARCH_ENTRIES } = await compile('src/renderer/src/features/settings/search/entries.ts')
    const label = (s) => s, ids = (hits) => hits.map((h) => h.id)
    const fx = [
      { id: 'theme', section: 'appearance', zh: '主题', en: 'Theme', keywords: ['暗色', 'dark'] },
      { id: 'language', section: 'appearance', zh: '语言', en: 'Language', keywords: ['English', 'lang'] },
      { id: 'compact-at', section: 'session', zh: '自动压缩上限', en: 'Auto-compaction limit', keywords: ['阈值', 'threshold'] }
    ]
    assert.ok(search.matchSettings(fx, '', 'zh-CN', label).length === 0 && search.matchSettings(fx, '   ', 'zh-CN', label).length === 0)
    assert.equal(ids(search.matchSettings(fx, '主题', 'zh-CN', label)).join(), 'theme')
    assert.equal(ids(search.matchSettings(fx, 'Theme', 'zh-CN', label)).join(), 'theme')
    assert.equal(ids(search.matchSettings(fx, '语言', 'en-US', label)).join(), 'language')
    assert.equal(ids(search.matchSettings(fx, 'dark', 'en-US', label)).join(), 'theme')
    assert.equal(ids(search.matchSettings(fx, '  auto  ', 'en-US', label)).join(), 'compact-at')
    assert.equal(ids(search.matchSettings(fx, 'appear', 'en-US', label)).join(), 'theme,language')
    assert.equal(ids(search.matchSettings(fx, '语言', 'zh-CN', (s) => (s === 'appearance' ? '语言与外观' : s)))[0], 'language')
    assert.equal(search.matchSettings(fx, 'o', 'en-US', label, 1).length, 1)
    assert.ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '本地模型', 'zh-CN', label, 60)).includes('session-prompt-suggestions-local'))
    assert.equal(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '费用', 'zh-CN', label, 60))[0], 'usage-profile')
    assert.ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '关掉提醒', 'zh-CN', label, 60)).includes('notifications-event-question'))
    assert.equal(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '改成英文', 'zh-CN', label, 60))[0], 'appearance-language')
    assert.ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, '黑色主题', 'zh-CN', label, 60)).includes('appearance-theme'))
    assert.ok(ids(search.matchSettings(SETTINGS_SEARCH_ENTRIES, 'turn off notifications', 'en-US', label, 60)).includes('notifications-system'))
    assert.equal(search.searchTerms('怎么把语言改成英文').terms.join(), '语言,英文')
    const sectionOf = (id) => SETTINGS_SEARCH_ENTRIES.find((e) => e.id === id)?.section
    assert.ok(['appearance-language', 'appearance-send-key', 'appearance-time-format', 'login-startup', 'session-keep-awake'].every((id) => sectionOf(id) === 'general'))
    assert.ok(['appearance-code-wrap', 'appearance-diff-whitespace', 'appearance-files-show-hidden'].every((id) => sectionOf(id) === 'codeview'))
    assert.equal(sectionOf('session-subagent-notify'), 'session')
    assert.equal(search.settingSelector('a"b\\c'), '[data-setting-id="abc"]')
    const unique = new Set(SETTINGS_SEARCH_ENTRIES.map((e) => e.id))
    assert.ok(SETTINGS_SEARCH_ENTRIES.every((e) => /^[a-z0-9-]+$/.test(e.id)) && unique.size === SETTINGS_SEARCH_ENTRIES.length)
    let fired = 0
    const unsub = search.subscribeSettingReveal(() => { fired++ })
    search.requestSettingReveal({ section: 'session', id: 'session-compact-at' })
    search.requestSettingReveal({ section: 'capabilities', tab: 'mcp', id: 'caps-mcp-login' })
    const beforeUnsub = fired; unsub()
    search.requestSettingReveal({ section: 'appearance', id: 'appearance-theme' })
    assert.ok(fired === beforeUnsub && search.getSettingReveal().revision > 1)
    ok(true, 'settings-search 匹配排序/条目唯一/选择器安全/定位订阅全部通过')
  }

  // 9. settings-shortcuts
  {
    const b = await compile('src/renderer/src/features/settings/shortcuts/bindings.ts')
    const s = await compile('src/renderer/src/app/shortcuts.ts')
    const stroke = (o = {}) => ({ key: 'a', ctrl: false, meta: false, alt: false, shift: false, ...o })
    assert.deepEqual(b.bindingFromKeyStroke(stroke({ key: 'b', ctrl: true, alt: true })), ['Ctrl', 'Alt', 'B'])
    assert.deepEqual(b.bindingFromKeyStroke(stroke({ key: 'B', meta: true })), ['Ctrl', 'B'])
    assert.deepEqual(b.bindingFromKeyStroke(stroke({ key: 'ArrowLeft', alt: true })), ['Alt', '←'])
    assert.deepEqual(b.bindingFromKeyStroke(stroke({ key: ' ' })), ['Space'])
    assert.deepEqual(b.bindingFromKeyStroke(stroke({ key: 'F8' })), ['F8'])
    for (const o of [{ key: 'Control', ctrl: true }, { key: 'k', ctrl: true, composing: true }, { key: 'k', ctrl: true, altGraph: true }]) assert.equal(b.bindingFromKeyStroke(stroke(o)), null)
    for (const def of s.SHORTCUTS.filter((d) => d.terminalsYield)) assert.equal(def.rebindable, false)
    assert.deepEqual(b.rebindShortcut('newSession', [], {}), { ok: false, reason: 'empty' })
    assert.deepEqual(b.rebindShortcut('toggleSidebar', ['Ctrl', 'Alt', 'Y'], {}), { ok: false, reason: 'fixed' })
    assert.deepEqual(b.rebindShortcut('newSession', ['A'], {}), { ok: false, reason: 'unmodified' })
    assert.equal(b.rebindShortcut('newSession', ['F8'], {}).ok, true)
    assert.equal(b.rebindShortcut('newSession', ['Ctrl', 'K'], {}).conflictId, 'commandPalette')
    assert.equal(b.rebindShortcut('newSession', ['Alt', 'Ctrl', 'B'], {}).conflictId, 'toggleWorkspace')
    assert.equal(b.rebindShortcut('newSession', ['Ctrl', 'Alt', 'N'], { openSettings: ['Alt', 'Ctrl', 'N'] }).conflictId, 'openSettings')
    assert.deepEqual(b.rebindShortcut('newSession', ['Ctrl', 'Alt', 'N'], {}).overrides, { newSession: ['Ctrl', 'Alt', 'N'] })
    assert.deepEqual(s.sanitizeShortcutOverrides({ newSession: ['Ctrl', 'Alt', 'N'], toggleSidebar: ['Ctrl', 'Alt', 'T'], bogus: ['X'], goBack: [], openSettings: ['Ctrl', ',', 7] }), { newSession: ['Ctrl', 'Alt', 'N'] })
    assert.deepEqual(s.shortcutOverridesFromSettings(null), {})
    assert.deepEqual(b.clearShortcutOverrides({ openSettings: ['Ctrl', 'Alt', ','] }, 'openSettings'), {})
    assert.deepEqual(s.findShortcutConflicts(s.SHORTCUTS), [])
    assert.equal(s.findShortcutConflicts(b.applyShortcutOverrides({ newSession: ['Ctrl', 'K'] })).length, 1)
    ok(true, 'settings-shortcuts 改绑/冲突/清洗/恢复默认全部通过')
  }

  // 10. trace-model
  {
    const { traceRounds, traceRoundStats } = await compile('src/renderer/src/features/workbench/trace-model.ts')
    const call = (id, extra = {}) => ({ id, name: 'bash', status: 'ok', args: {}, ...extra })
    const rounds = traceRounds([
      { id: 'ctx', role: 'note', text: 'Context' },
      { id: 'first', role: 'user', text: 'First request' },
      { id: 'a', role: 'assistant', text: '', toolCalls: [call('outer')] },
      { id: 'b', role: 'assistant', text: 'Finished', toolCalls: [call('inner', { parentToolCallId: 'outer', status: 'error', startedAt: 1000, endedAt: 1330 })] },
      { id: 'second', role: 'user', text: '', images: [{}] }
    ])
    const nested = rounds[1].events.find((e) => e.call?.id === 'inner')
    const stats = traceRoundStats(rounds[1])
    const [timed] = traceRounds([
      { id: 'measured', role: 'assistant', text: '', thinking: 'plan', thinkingMs: 3200, elapsedMs: 783000 },
      { id: 'mixed', role: 'assistant', text: 'Progress', thinking: 'check', thinkingMs: 4500, elapsedMs: 800000 },
      { id: 'missing', role: 'assistant', text: '', thinking: 'history', elapsedMs: 815000 },
      { id: 'live', role: 'assistant', text: '', thinkingLive: true, thinkingMs: 4500, elapsedMs: 825000 },
      { id: 'recorded-empty', role: 'assistant', text: '', thinkingEmpty: true, elapsedMs: 830000 }
    ])
    ok(rounds.map((r) => r.number).join() === '0,1,2' && nested?.depth === 1 && nested.failed && nested.ms === 330 && stats.steps === 1 && stats.failed === 1 && JSON.stringify(timed.events.map(({ kind, ms }) => [kind, ms])) === JSON.stringify([['thinking', 3200], ['thinking', 4500], ['assistant', null], ['thinking', null], ['thinking', null], ['thinking', null]]), 'trace-model 轮次/子调用/实测思考耗时全部通过')
  }

  // 11. turn-changes
  {
    const { collectTurnChanges, splitChangePath, isInsideCwd, changeRows, collectFileEdits } = await compile('src/renderer/src/features/session/turn-changes.ts')
    const diff = (path, added, removed, status = 'modified') => ({ fileDiff: { path, added, removed, status, patch: '', before: { text: '' }, after: { text: '' } } })
    const call = (id, details, status = 'success') => ({ id, name: 'edit', status, args: {}, details })
    assert.equal(collectTurnChanges([]), null); assert.equal(collectTurnChanges([call('a', {})]), null)
    assert.equal(collectTurnChanges([call('a', diff('x.ts', 3, 1, 'unchanged'))]), null)
    assert.equal(collectTurnChanges([call('a', diff('x.ts', 3, 1), 'running')]), null)
    const merged = collectTurnChanges([call('a', diff('src/a.ts', 3, 1)), call('b', diff('src/b.ts', 5, 0, 'created')), call('c', diff('src/a.ts', 2, 2))])
    assert.ok(merged.files.length === 2 && merged.files[0].added === 5 && merged.added === 10 && merged.removed === 3)
    const aliases = collectTurnChanges([call('a', diff('src/A.ts', 1, 0, 'created')), call('b', diff('e:/PROJ/src/./a.ts', 2, 1))], 'E:/proj')
    assert.ok(aliases.files.length === 1 && aliases.added === 3)
    assert.equal(collectTurnChanges([call('a', diff('src/A.ts', 1, 0)), call('b', diff('/proj/src/a.ts', 2, 1))], '/proj').files.length, 2)
    assert.equal(collectTurnChanges([call('a', diff('a.ts', -1, -1)), call('b', diff('b.ts', 2, 1))]).added, -1)
    assert.ok(isInsideCwd('E:\\proj\\src\\a.ts', 'e:/proj') && !isInsideCwd('E:\\proj-other\\a.ts', 'E:\\proj') && !isInsideCwd('../x.ts', '/proj/sub') && isInsideCwd('//SERVER/Share/Project/a.ts', '//server/share/project') && !isInsideCwd('//server/other/../share/project/a.ts', '//server/share/project') && !isInsideCwd('/proj/Src/a.ts', '/proj/src'))
    const scoped = collectTurnChanges([call('a', diff('E:\\proj\\src\\a.ts', 1, 0)), call('b', diff('C:\\Temp\\yan-news\\na.json', 1, 2)), call('c', diff('rel/b.ts', 2, 0, 'created'))], 'E:\\proj')
    assert.ok(scoped.files.length === 2 && scoped.added === 3)
    assert.deepEqual(splitChangePath('E:\\proj\\docs\\DESIGN_SYSTEM.md', 'e:/proj'), { dir: 'docs/', base: 'DESIGN_SYSTEM.md' })
    assert.deepEqual(splitChangePath('/tmp/a/b.txt', '/proj'), { dir: '…/a/', base: 'b.txt' })
    const rows = changeRows([
      { path: 'E:\\proj\\scripts\\x.mjs', status: 'modified', added: -1, removed: -1 },
      { path: 'E:\\proj\\.local-docs\\evidence\\r\\notes.md', status: 'created', added: 47, removed: 0 },
      { path: 'E:\\proj\\README.md', status: 'modified', added: 1, removed: 1 },
      { path: 'E:\\proj\\.local-docs\\STATUS.md', status: 'modified', added: 1, removed: 0 }
    ], 'E:\\proj')
    ok(rows.map((r) => r.dir + r.base).join('|') === '.local-docs/evidence/r/notes.md|.local-docs/STATUS.md|README.md|scripts/x.mjs', 'turn-changes 合并/cwd 过滤/路径拆分/排序全部通过')
    const edits = collectFileEdits([
      call('1', diff('E:\\proj\\a.ts', 3, 0, 'created')),
      call('2', diff('E:\\proj\\b.ts', 1, 1)),
      call('3', diff('e:/proj/A.ts', 1, 2)),
      call('4', diff('E:\\other\\c.ts', 1, 0)),
      call('5', diff('E:\\proj\\b.ts', 0, 0, 'unchanged')),
      { ...call('6', diff('E:\\proj\\b.ts', 9, 9)), status: 'running' },
      call('7', {})
    ], 'E:\\proj', (item) => (item.id === '7' ? { path: 'd.ts', status: 'deleted', added: -1, removed: -1 } : null))
    assert.deepEqual([...edits].map(([path, list]) => [path, list.map((edit) => `${edit.call.id}${edit.diff ? '' : '?'}`)]), [
      ['E:\\proj\\a.ts', ['1', '3']],
      ['E:\\proj\\b.ts', ['2']],
      ['d.ts', ['7?']]
    ])
    ok(true, 'turn-changes 右栏「本轮」：每个文件按先后列出这一轮的每次改动，路径写法不同也归到同一个文件')
  }

  // 12. workbench ownership
  {
    const { deriveWorkspaceOwner, viewIdentity } = await compile('src/renderer/src/features/workbench/ownership.ts')
    const session = { sessionId: 's1', sessionFile: 'C:/data/s1.jsonl', cwd: 'C:/proj/one' }
    const runner = (o = {}) => ({ id: 'r1', runId: 'r1', sessionId: 's1', sessionFile: 'C:/data/s1.jsonl', cwd: 'C:/proj/one', generation: 4, isActive: true, ...o })
    const base = { peekedSessionId: null, peekedPath: null, session, pendingActivation: null, activeRunnerId: 'r1', runners: [runner()], sessions: [{ id: 's1', path: 'C:/data/s1.jsonl', cwd: 'C:/proj/one' }] }
    const active = deriveWorkspaceOwner(base)
    const pending = deriveWorkspaceOwner({ ...base, peekedSessionId: 's2', peekedPath: 'C:/data/s2.jsonl', pendingActivation: { sessionId: 's2', sessionFile: 'C:/data/s2.jsonl', cwd: 'C:/proj/two' }, sessions: [...base.sessions, { id: 's2', path: 'C:/data/s2.jsonl', cwd: 'C:/proj/two' }] })
    const switched = deriveWorkspaceOwner({ ...base, peekedSessionId: 's2', peekedPath: 'C:/data/s2.jsonl', sessions: [...base.sessions, { id: 's2', path: 'C:/data/s2.jsonl', cwd: 'C:/proj/two' }] })
    const norm = deriveWorkspaceOwner({ ...base, session: { sessionId: 's1', sessionFile: 'c:\\data\\S1.jsonl', cwd: 'C:/proj/one' } })
    const empty = deriveWorkspaceOwner({ peekedSessionId: null, peekedPath: null, session: null, pendingActivation: null, activeRunnerId: null, runners: [], sessions: [] })
    ok(active.active && active.runId === 'r1' && active.key.includes('s1.jsonl') && !pending.active && pending.cwd === 'C:/proj/two' && !switched.active && switched.cwd === 'C:/proj/two' && norm.active && empty.active && empty.cwd === '' && viewIdentity({ ...base, peekedSessionId: 's9', peekedPath: 'C:/data/s9.jsonl' }).sessionId === 's9', 'workbench ownership 激活/待激活/路径归一/空视图全部通过')
  }
})
