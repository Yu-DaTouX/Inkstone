import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PiEffectiveStackSnapshot } from '../../../../../shared/pi-custom'
import { useI18n } from '../../../i18n'
import { useStore } from '../../../state/store'
import { AlertTriangle, ChevronDown, FolderOpen, RefreshCw, SendHorizontal, ShieldCheck } from '../../../ui/icons'
import { Button } from '../coss/kit'
import { Done, Group, IconAction, ListSkeleton, Panel, Warn } from './rows'
import './pi-custom.css'

type InspectorTab = 'instructions' | 'extensions' | 'mcps' | 'files'

export function EffectiveStackPanel(): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd ?? '')
  const sessionId = useStore((s) => s.session?.sessionId ?? null)

  const [snapshot, setSnapshot] = useState<PiEffectiveStackSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [tab, setTab] = useState<InspectorTab>('instructions')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const next = await window.yan.piCustom.stack(cwd)
      setSnapshot(next)
      if (!next.ok && next.error) setError(next.error)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [cwd])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const reloadNow = async (): Promise<void> => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const res = await window.yan.piCustom.reloadSession()
      if (!res.ok) setError(res.error ?? (en ? 'Reload failed' : '重载失败'))
      else {
        setNotice(res.message ?? (en ? 'Reloaded.' : '已热重载当前会话。'))
        await refresh()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const openNativePath = async (targetPath: string): Promise<void> => {
    setError('')
    const res = await window.yan.piCustom.openPath(targetPath, cwd)
    if (!res.ok && res.error) setError(res.error)
  }

  const activeInstructions = snapshot?.instructions.filter((i) => i.exists) ?? []
  const hasSystemOverride = activeInstructions.some((i) => i.overridesBase)
  const enabledLocalExts = snapshot?.localExtensions.filter((e) => e.enabled).length ?? 0
  const enabledMcps = snapshot?.mcps.filter((m) => m.enabled).length ?? 0

  return (
    <Panel label={en ? 'Effective Stack (pi Native)' : '当前会话生效栈（pi 原生检查器）'}>
      <Group
        title={en ? 'Effective Runtime Stack (pi Native)' : '当前会话生效栈（pi 原生检查器）'}
        desc={en
          ? 'Inspect the exact instructions, extensions, packages, MCP servers, and native files loaded by pi.'
          : '一眼核对 pi 实际加载的指令层、扩展、pi 包、MCP 暴露策略与原生配置文件。'}
        settingId="caps-effective-stack"
        actions={
          <>
            <IconAction
              label={en ? 'Refresh stack' : '刷新生效栈'}
              icon={RefreshCw}
              busy={loading}
              disabled={busy}
              onClick={() => void refresh()}
              testId="pi-stack-refresh"
            />
            {sessionId ? (
              <IconAction
                label={en ? 'Hot-reload current session' : '热重载当前会话'}
                icon={SendHorizontal}
                busy={busy}
                disabled={loading || busy}
                onClick={() => void reloadNow()}
                testId="pi-stack-reload"
              />
            ) : null}
            <Button
              variant="outline"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              data-testid="pi-stack-toggle"
            >
              <span>{expanded ? (en ? 'Collapse' : '收起详情') : (en ? 'Inspect' : '展开检查')}</span>
              <ChevronDown className={expanded ? 'size-3.5 rotate-180 transition-transform' : 'size-3.5 transition-transform'} />
            </Button>
          </>
        }
      >
        {loading && !snapshot ? (
          <ListSkeleton rows={1} />
        ) : snapshot ? (
          <>
            <div className="pi-custom-bar" data-testid="pi-stack-summary">
              <span className="pi-custom-pill" data-tone={hasSystemOverride ? 'warn' : 'ok'}>
                {en ? `Instructions ${activeInstructions.length}` : `生效指令 ${activeInstructions.length} 层`}
                {hasSystemOverride ? (en ? ' (SYSTEM override)' : '（含 SYSTEM 覆写）') : ''}
              </span>
              <span className="pi-custom-pill">
                {en ? `Local Exts ${enabledLocalExts}` : `本地扩展 ${enabledLocalExts}`}
              </span>
              <span className="pi-custom-pill">
                {en ? `pi Packages ${snapshot.packages.length}` : `pi 包 ${snapshot.packages.length}`}
              </span>
              <span className="pi-custom-pill">
                {en ? `MCP ${enabledMcps}/${snapshot.mcps.length}` : `MCP ${enabledMcps}/${snapshot.mcps.length}`}
              </span>
              <span className="pi-custom-pill">
                {en ? `Skills ${snapshot.skillCounts.total}` : `Skill ${snapshot.skillCounts.total}`}
              </span>
              <span className="pi-custom-pill">
                {en ? `Prompts ${snapshot.promptTemplateCount}` : `模板 ${snapshot.promptTemplateCount}`}
              </span>
              {snapshot.skippedExtensions.length > 0 ? (
                <span className="pi-custom-pill" data-tone="warn">
                  <AlertTriangle className="size-3" />
                  {en ? `${snapshot.skippedExtensions.length} skipped` : `${snapshot.skippedExtensions.length} 个扩展启动跳过`}
                </span>
              ) : null}
            </div>

            {notice ? <div className="px-4 pt-3"><Done>{notice}</Done></div> : null}
            {error ? <div className="px-4 pt-3"><Warn>{error}</Warn></div> : null}

            {expanded ? (
              <div data-testid="pi-stack-details">
                <div className="pi-custom-tabs" role="tablist">
                  {([
                    ['instructions', en ? 'Instruction Chain' : '4 层指令生效链'],
                    ['extensions', en ? 'Extensions & Packages' : '扩展与 pi 包'],
                    ['mcps', en ? 'MCP Exposure' : 'MCP 暴露策略'],
                    ['files', en ? 'Native Files' : '原生文件直达']
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={tab === key}
                      className="pi-custom-tab"
                      data-active={tab === key ? '1' : '0'}
                      onClick={() => setTab(key)}
                      data-testid={`pi-stack-tab-${key}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="pi-custom-body">
                  {tab === 'instructions' ? (
                    <div className="pi-custom-list">
                      {snapshot.instructions.map((layer) => (
                        <div key={layer.id} className="pi-custom-row">
                          <div className="pi-custom-row-main">
                            <div className="pi-custom-row-title">
                              <span className="font-mono">{layer.fileName}</span>
                              <span className="pi-layer-tag">
                                {layer.scope === 'global' ? (en ? 'Global' : '全局') : (en ? 'Project' : '当前项目')}
                              </span>
                              {layer.overridesBase && layer.exists ? (
                                <span className="pi-layer-tag" data-tone="warn">
                                  {en ? 'Replaces base prompt' : '覆写基础系统提示'}
                                </span>
                              ) : null}
                              <span className="pi-layer-tag" data-tone={layer.exists ? 'ok' : undefined}>
                                {layer.exists ? `${Math.max(1, Math.round(layer.sizeBytes / 102.4) / 10)} KB` : (en ? 'Not created' : '未创建')}
                              </span>
                            </div>
                            <div className="pi-custom-row-sub font-mono" title={layer.path}>
                              {layer.exists && layer.preview ? layer.preview : layer.path}
                            </div>
                          </div>
                          {layer.exists ? (
                            <Button variant="ghost" size="xs" onClick={() => void openNativePath(layer.path)}>
                              <FolderOpen className="size-3" /> {en ? 'Open' : '打开'}
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {tab === 'extensions' ? (
                    <div className="pi-custom-list">
                      {snapshot.skippedExtensions.map((skip, idx) => (
                        <div key={idx} className="pi-custom-row">
                          <div className="pi-custom-row-main">
                            <div className="pi-custom-row-title">
                              <AlertTriangle className="size-3.5" />
                              <span className="font-mono">{skip.path}</span>
                              <span className="pi-layer-tag" data-tone="warn">{en ? 'Skipped' : '启动已隔离跳过'}</span>
                            </div>
                            <div className="pi-custom-row-sub">{skip.reason}</div>
                          </div>
                        </div>
                      ))}
                      {snapshot.localExtensions.map((ext) => (
                        <div key={ext.id} className="pi-custom-row">
                          <div className="pi-custom-row-main">
                            <div className="pi-custom-row-title">
                              <span className="font-mono">{ext.name}</span>
                              <span className="pi-layer-tag" data-tone="accent">
                                {ext.scope === 'global' ? (en ? 'User local ext' : '用户本地扩展') : (en ? 'Project ext' : '项目扩展')}
                              </span>
                              <span className="pi-layer-tag" data-tone={ext.enabled ? 'ok' : undefined}>
                                {ext.enabled ? (en ? 'Enabled' : '已启用') : (en ? 'Disabled' : '已停用')}
                              </span>
                            </div>
                            <div className="pi-custom-row-sub font-mono">{ext.path}</div>
                          </div>
                        </div>
                      ))}
                      {snapshot.packages.map((pkg) => (
                        <div key={`${pkg.scope}:${pkg.source}`} className="pi-custom-row">
                          <div className="pi-custom-row-main">
                            <div className="pi-custom-row-title">
                              <span>{pkg.name}</span>
                              {pkg.version ? <span className="pi-layer-tag">v{pkg.version}</span> : null}
                              <span className="pi-layer-tag">{pkg.scope === 'project' ? (en ? 'Project' : '项目') : (en ? 'Global' : '全局')}</span>
                              {pkg.filtered ? <span className="pi-layer-tag" data-tone="accent">{en ? 'Component filtered' : '已组件裁剪'}</span> : null}
                            </div>
                            <div className="pi-custom-row-sub font-mono">{pkg.source}</div>
                          </div>
                        </div>
                      ))}
                      <div className="pi-custom-grid-2">
                        {snapshot.bundledExtensions.map((ext) => (
                          <div key={ext.name} className="pi-custom-row">
                            <div className="pi-custom-row-main">
                              <div className="pi-custom-row-title">
                                <span className="font-mono">{ext.name}</span>
                                <span className="pi-layer-tag" data-tone={ext.protected ? 'ok' : undefined}>
                                  {ext.protected ? (
                                    <><ShieldCheck className="size-3" /> {en ? 'Security guard' : '安全守卫·受保护'}</>
                                  ) : (en ? 'Host bundled' : '砚随包辅助')}
                                </span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {tab === 'mcps' ? (
                    <div className="pi-custom-list">
                      {snapshot.mcps.length === 0 ? (
                        <div className="pi-custom-row-sub">{en ? 'No MCP servers configured.' : '当前未配置 MCP 服务。'}</div>
                      ) : snapshot.mcps.map((mcp) => (
                        <div key={`${mcp.scope}:${mcp.name}`} className="pi-custom-row">
                          <div className="pi-custom-row-main">
                            <div className="pi-custom-row-title">
                              <span className="font-mono">{mcp.name}</span>
                              <span className="pi-layer-tag" data-tone={mcp.enabled ? 'ok' : undefined}>
                                {mcp.enabled ? (en ? 'On' : '启用') : (en ? 'Off' : '关闭')}
                              </span>
                              <span className="pi-layer-tag" data-tone="accent">{mcp.exposure}</span>
                              {mcp.toolExposureCount > 0 ? (
                                <span className="pi-layer-tag">
                                  {en ? `${mcp.toolExposureCount} tool rules` : `${mcp.toolExposureCount} 条工具规则`}
                                </span>
                              ) : null}
                              {mcp.hasOAuth ? <span className="pi-layer-tag">OAuth 2.1</span> : null}
                              {mcp.overridden ? <span className="pi-layer-tag" data-tone="warn">{en ? 'Project override' : '项目覆写'}</span> : null}
                            </div>
                            <div className="pi-custom-row-sub">
                              {mcp.transport.toUpperCase()} · {mcp.scope === 'project' ? (en ? 'Project' : '项目') : (en ? 'Global' : '全局')}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {tab === 'files' ? (
                    <div className="pi-custom-grid-2">
                      {snapshot.nativeFiles.map((file) => (
                        <div key={file.id} className="pi-custom-row">
                          <div className="pi-custom-row-main">
                            <div className="pi-custom-row-title">
                              <span className="font-mono">{file.label}</span>
                              <span className="pi-layer-tag">
                                {file.scope === 'global' ? (en ? 'Global' : '全局') : (en ? 'Project' : '项目')}
                              </span>
                              {!file.exists ? <span className="pi-layer-tag">{en ? 'Not yet created' : '未创建'}</span> : null}
                            </div>
                            <div className="pi-custom-row-sub font-mono" title={file.path}>{file.path}</div>
                          </div>
                          <Button variant="ghost" size="xs" onClick={() => void openNativePath(file.path)}>
                            <FolderOpen className="size-3" /> {file.exists ? (en ? 'Open' : '打开') : (en ? 'Folder' : '目录')}
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </Group>
    </Panel>
  )
}
