import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PiCustomActionResult, PiEffectiveStackSnapshot, PiProfilesView } from '../../../../../shared/pi-custom'
import { useStore } from '../../../state/store'
import { Folder, RotateCw } from '../../../ui/icons'
import { Button } from '../coss/kit'
import { ExtensionsSection } from './ExtensionsSection'
import { InstructionsSection } from './InstructionsSection'
import { PromptsSection } from './PromptsSection'
import { SkillsSection } from './SkillsSection'
import { ListSkeleton, Warn } from './rows'
import { useCapsText } from './text'
import { useViewedProject } from './use-viewed-project'

interface PageData {
  stack: PiEffectiveStackSnapshot
  profiles: PiProfilesView
}

export function SkillsPage(): ReactElement {
  const text = useCapsText()
  const project = useViewedProject()
  const [data, setData] = useState<PageData | null>(null)
  const [error, setError] = useState('')
  const [reloading, setReloading] = useState(false)
  const generation = useRef(0)
  const { cwd, sessionId } = project
  const skillSessionId = useStore(s => project.live ? s.session?.sessionId ?? null : null)

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++generation.current
    try {
      const [stack, profiles] = await Promise.all([window.yan.piCustom.stack(cwd), window.yan.piCustom.listProfiles(cwd)])
      if (request !== generation.current) return
      setData({ stack, profiles })
      setError(stack.error ?? profiles.error ?? '')
    } catch (cause) {
      if (request === generation.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [cwd])

  // 文件常在外部编辑器里改，回到窗口时重读
  useEffect(() => {
    const reread = (): void => void refresh()
    reread()
    window.addEventListener('focus', reread)
    return () => {
      generation.current++
      window.removeEventListener('focus', reread)
    }
  }, [refresh, sessionId])

  /** 统一收口：成功弹提示并重读，失败把原因留在页面顶部 */
  const run = useCallback(async (action: () => Promise<PiCustomActionResult>): Promise<boolean> => {
    setError('')
    let failure = ''
    try {
      const result = await action()
      if (result.ok) {
        if (result.message) useStore.getState().notify('info', result.message)
      } else failure = result.error ?? text('actionFailed')
    } catch (cause) {
      failure = cause instanceof Error ? cause.message : String(cause)
    }
    await refresh()
    if (failure) setError(failure)
    return !failure
  }, [refresh, text])

  const reload = async (): Promise<void> => {
    setReloading(true)
    await run(() => window.yan.piCustom.reloadSession())
    setReloading(false)
  }

  const stack = data?.stack
  const name = stack?.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  return (
    <>
      <div className="flex min-h-8 items-center gap-2 px-1" data-coss="" data-testid="caps-project">
        <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm" title={stack?.cwd}>{name || text('noProject')}</span>
        {project.live ? (
          <Button variant="outline" size="sm" loading={reloading} disabled={reloading} title={text('reloadSessionHint')} onClick={() => void reload()} data-testid="caps-reload-session">
            <RotateCw className="size-3.5" aria-hidden="true" />
            {text('reloadSession')}
          </Button>
        ) : null}
      </div>
      {error ? <Warn testId="caps-page-error">{error}</Warn> : null}
      {data ? (
        <InstructionsSection key={`instructions:${data.stack.cwd}`} stack={data.stack} profiles={data.profiles} run={run} />
      ) : error ? null : <ListSkeleton rows={2} />}
      <SkillsSection key={skillSessionId} cwd={stack?.cwd ?? cwd} sessionId={skillSessionId} run={run} />
      <ExtensionsSection stack={stack ?? null} run={run} refresh={refresh} />
      <PromptsSection live={project.live} />
    </>
  )
}
