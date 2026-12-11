import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useT, type TFunc } from '../../../i18n'
import { useStore } from '../../../state/store'
import type { GitInstallProgress, GitRuntimeStatus, ToolchainStatus, ToolStatus } from '../../../../../shared/ipc'
import { useConfirm } from './confirm'
import { Badge, Button, SettingsCard, SettingsInlineAlert, SettingsLine, SettingsProgress } from '../coss/kit'

const BUSY_PHASES: ReadonlySet<GitInstallProgress['phase']> = new Set(['downloading', 'verifying', 'extracting'])

function toolBadge(tool: ToolStatus | undefined, name: string, t: TFunc): ReactElement {
  if (!tool) return <Badge variant="secondary">{name}</Badge>
  if (!tool.ok) return <Badge variant="error">{t('git.toolMissing', { name })}</Badge>
  return <Badge variant="success">{tool.managed ? t('git.toolManaged', { name }) : t('git.toolSystem', { name })}</Badge>
}

function InstallProgress({ progress, onCancel }: { progress: GitInstallProgress; onCancel: () => void }): ReactElement {
  const t = useT()
  const downloading = progress.phase === 'downloading'
  const pct = progress.total ? Math.min(100, Math.round(((progress.received ?? 0) / progress.total) * 100)) : 0
  const label = downloading ? t('git.downloading', { pct }) : progress.phase === 'verifying' ? t('git.verifying') : t('git.extracting')
  return (
    <div className="mt-2 flex items-center gap-3" data-testid="git-install-progress" data-phase={progress.phase}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-muted-foreground text-xs" role="status">{label}</span>
        <SettingsProgress label={label} value={downloading ? pct : null} className="mt-0" />
      </div>
      <Button variant="outline" size="sm" onClick={onCancel} data-testid="git-install-cancel">
        {t('git.cancel')}
      </Button>
    </div>
  )
}

export function GitRuntimeSection(): ReactElement | null {
  const t = useT()
  const confirm = useConfirm()
  const progress = useStore((s) => s.gitInstall)
  const installGit = useStore((s) => s.installGit)
  const cancelGitInstall = useStore((s) => s.cancelGitInstall)
  const [cancelled, setCancelled] = useState(false)
  const [runtime, setRuntime] = useState<GitRuntimeStatus | null>(null)
  const [tools, setTools] = useState<ToolchainStatus | null>(null)
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState('')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [nextRuntime, nextTools] = await Promise.all([window.yan.gitRuntimeStatus(), window.yan.toolchainStatus()])
      if (!alive.current) return
      setRuntime(nextRuntime)
      setTools(nextTools)
    } catch {
      if (alive.current) setRuntime(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (progress.phase === 'done' || progress.phase === 'error') void refresh()
  }, [progress.phase, refresh])

  if (!runtime?.supported) return null

  const busy = BUSY_PHASES.has(progress.phase) || runtime.installing
  const healthy = !!tools?.git.ok && !!tools?.bash.ok
  const sizeMb = Math.round(runtime.downloadSize / 1024 / 1024)

  const install = (): void => {
    setCancelled(false)
    void installGit()
  }

  const cancel = (): void => {
    setCancelled(true)
    void cancelGitInstall()
  }

  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: t('git.removeTitle'),
      body: healthy && tools?.git.managed ? t('git.removeBodyLast') : t('git.removeBody'),
      confirmLabel: t('git.remove'),
      tone: 'danger'
    })
    if (!ok) return
    setRemoving(true)
    setRemoveError('')
    try {
      await window.yan.gitRuntimeRemove()
    } catch (cause) {
      if (alive.current) setRemoveError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current) setRemoving(false)
    }
    if (alive.current) await refresh()
  }

  const gitMeta = runtime.managedInstalled
    ? t('git.managedVersion', { v: runtime.managedVersion ?? '?' })
    : healthy
      ? t('git.systemOk')
      : t('notice.toolsMissing')

  return (
    <div data-testid="cap-git-runtime">
      <SettingsCard title={t('git.sectionTitle')} description={t('git.sectionDesc')}>
        <SettingsLine
          label={
            <span className="flex flex-wrap items-center gap-1.5">
              {toolBadge(tools?.git, 'Git', t)}
              {toolBadge(tools?.bash, 'bash', t)}
            </span>
          }
          description={
            <>
              {gitMeta}
              {busy && BUSY_PHASES.has(progress.phase) ? <InstallProgress progress={progress} onCancel={cancel} /> : null}
              {progress.phase === 'error' && cancelled ? <span className="block">{t('git.cancelled')}</span> : null}
              {progress.phase === 'error' && !cancelled ? (
                <SettingsInlineAlert>
                  <span data-testid="git-install-error">{progress.message}</span>
                </SettingsInlineAlert>
              ) : null}
              {progress.phase === 'done' && runtime.managedInstalled ? <span className="block">{progress.message ?? t('git.installed')}</span> : null}
              {removeError ? <SettingsInlineAlert>{removeError}</SettingsInlineAlert> : null}
            </>
          }
          actions={busy ? undefined : (
            <>
              {!healthy || runtime.managedInstalled ? (
                <Button
                  variant={healthy ? 'outline' : 'default'}
                  size="sm"
                  disabled={removing}
                  onClick={install}
                  data-testid="git-install-start"
                >
                  {progress.phase === 'error' && !cancelled
                    ? t('git.retry')
                    : runtime.managedInstalled
                      ? t('git.reinstall', { mb: sizeMb })
                      : t('git.install', { mb: sizeMb })}
                </Button>
              ) : null}
              <Button variant="outline" size="sm" disabled={removing} onClick={() => void refresh()}>
                {t('set.extRecheck')}
              </Button>
              {runtime.managedInstalled ? (
                <Button
                  variant="destructive-outline"
                  size="sm"
                  disabled={removing}
                  loading={removing}
                  onClick={() => void remove()}
                  data-testid="git-remove"
                >
                  {t('git.remove')}
                </Button>
              ) : null}
            </>
          )}
        />
        {tools?.pwsh ? (
          <div data-testid="cap-pwsh-runtime">
            <SettingsLine
              label={toolBadge(tools.pwsh, 'PowerShell 7', t)}
              description={tools.pwsh.ok ? undefined : (
                <>
                  {t('git.pwshInstallHint')}
                  <code className="mt-1 block font-mono text-xs select-text">winget install --id Microsoft.PowerShell --exact</code>
                </>
              )}
              control={tools.pwsh.ok ? undefined : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void window.yan.browser.openExternal('https://learn.microsoft.com/powershell/scripting/install/install-powershell-on-windows')}
                >
                  {t('git.pwshInstallGuide')}
                </Button>
              )}
            />
          </div>
        ) : null}
      </SettingsCard>
    </div>
  )
}
