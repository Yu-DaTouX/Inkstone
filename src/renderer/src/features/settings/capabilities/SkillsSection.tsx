import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useT } from '../../../i18n'
import { useStore } from '../../../state/store'
import type { CapabilitySettingsSnapshot, CapabilitySkillSettingView, ManagedSkillAction } from '../../../../../shared/ipc'
import { FolderOpen, Pin, Plus, RefreshCw, Trash2 } from '../../../ui/icons'
import { SettingsSwitch } from '../coss/kit'
import { fillCapsText, useCapsText } from './text'
import { useConfirm } from './confirm'
import { runConfirmedOperation } from './operation-state'
import { CreateAssetDialog } from './CreateAssetDialog'
import type { RunAction } from './InstructionsSection'
import { Done, Empty, Entry, Group, IconAction, ListSkeleton, MainAction, Panel, SubGroup, Warn } from './rows'
import { groupSkills } from './model'

export function SkillsSection({ cwd, sessionId, run }: { cwd: string; sessionId: string | null; run: RunAction }): ReactElement {
  const t = useT()
  const text = useCapsText()
  const confirm = useConfirm()
  const [snapshot, setSnapshot] = useState<CapabilitySettingsSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busySkill, setBusySkill] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const mounted = useRef(true)
  const generation = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++generation.current
    setLoading(true)
    try {
      const next = await window.yan.capabilities.snapshot(sessionId)
      if (!mounted.current || request !== generation.current) return
      setSnapshot(next)
      setError(null)
    } catch (cause) {
      if (mounted.current && request === generation.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mounted.current && request === generation.current) setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
    }
  }, [refresh, cwd, sessionId])

  const act = async (action: 'promote' | 'remove', skill: CapabilitySkillSettingView): Promise<void> => {
    setBusySkill(skill.id)
    setNotice(null)
    setProblem(null)
    const expectedSessionId = sessionId?.trim()
    if (!expectedSessionId) return
    try {
      if (action === 'promote') {
        const result = await window.yan.capabilities.sessionSkill('promote', skill.title, expectedSessionId)
        if (!result.ok) {
          setProblem(result.error ?? t('cap.skillActionFailed'))
        } else {
          setNotice(t('cap.skillPromoted'))
        }
        await refresh()
        return
      }
      const outcome = await runConfirmedOperation({
        captureScope: () => useStore.getState().session?.sessionId?.trim() || '',
        isMounted: () => mounted.current,
        confirm: () =>
          confirm({
            title: t('cap.skillRemove'),
            body: text('skillRemoveConfirm'),
            detail: skill.title,
            confirmLabel: t('cap.skillRemove'),
            tone: 'danger'
          }),
        run: async () => {
          const result = await window.yan.capabilities.sessionSkill('remove', skill.title, expectedSessionId)
          if (!result.ok) setProblem(result.error ?? t('cap.skillActionFailed'))
        }
      })
      if (outcome.phase === 'scope-changed' && mounted.current) {
        setProblem(text('skillRemoveScopeChanged'))
      }
      if (outcome.phase === 'done') await refresh()
    } catch (cause) {
      if (mounted.current) setProblem(cause instanceof Error ? cause.message : t('cap.skillActionFailed'))
    } finally {
      if (mounted.current) setBusySkill(null)
    }
  }

  const manage = async (action: ManagedSkillAction, skill: CapabilitySkillSettingView): Promise<void> => {
    if (!skill.manage) return
    if (action === 'trash') {
      const accepted = await confirm({
        title: text('skillTrash'),
        body: text('skillTrashConfirm'),
        detail: skill.title,
        confirmLabel: text('skillTrash'),
        tone: 'danger'
      })
      if (!accepted) return
    }
    setBusySkill(skill.id)
    setNotice(null)
    setProblem(null)
    try {
      const result = await window.yan.capabilities.manageSkill(action, skill.manage.scope, skill.manage.dir)
      if (!result.ok && mounted.current) setProblem(result.error ?? t('cap.skillActionFailed'))
      await refresh()
    } catch (cause) {
      if (mounted.current) setProblem(cause instanceof Error ? cause.message : t('cap.skillActionFailed'))
    } finally {
      if (mounted.current) setBusySkill(null)
    }
  }

  const reveal = async (skill: CapabilitySkillSettingView): Promise<void> => {
    if (!skill.location) return
    try {
      const result = await window.yan.capabilities.revealSkill(skill.location)
      if (!result.ok && mounted.current) setProblem(result.error ?? t('cap.skillActionFailed'))
    } catch (cause) {
      if (mounted.current) setProblem(cause instanceof Error ? cause.message : t('cap.skillActionFailed'))
    }
  }

  const groups = groupSkills(snapshot?.skills ?? []).filter(group => sessionId || group.origin !== 'session')

  return (
    <Panel label={t('cap.skillsTitle')}>
      {error ? <Warn>{`${text('loadFailed')}: ${error}`}</Warn> : null}

      <Group
        title={t('cap.skillsTitle')}
        desc={t('cap.skillsDesc')}
        settingId="caps-skills"
        actions={
          <>
            <IconAction label={text('sectionReload')} icon={RefreshCw} busy={loading} disabled={loading} onClick={() => void refresh()} testId="caps-skills-reload" />
            <MainAction icon={Plus} onClick={() => setCreating(true)} testId="caps-skill-create">{text('createNew')}</MainAction>
          </>
        }
      >
        {problem ? <div className="px-4 py-2.5"><Warn testId="caps-skill-problem">{problem}</Warn></div> : null}
        {notice ? (
          <div className="px-4 py-2.5">
            <Done testId="caps-skill-notice">{notice}</Done>
          </div>
        ) : null}
        {loading && !snapshot ? (
          <ListSkeleton />
        ) : groups.length === 0 ? (
          <Empty>{t('cap.emptySkills')}</Empty>
        ) : (
          groups.map((group) => (
            <SubGroup key={group.origin} title={t(`cap.skillOrigin.${group.origin}` as 'cap.skillOrigin.other')} testId={`caps-skills-${group.origin}`}>
              {group.skills.map((skill) => {
                const busy = busySkill === skill.id
                const metaParts = [
                  skill.acquired && group.origin === 'user' ? t('cap.skillAcquired') : null,
                  skill.enabled === false ? text('skillDisabled') : null,
                  skill.description,
                  skill.sourceUrl ? skill.sourceUrl.replace(/^https?:\/\//, '') : null
                ]
                return (
                  <Entry
                    key={skill.id}
                    testId="caps-skill"
                    name={skill.title}
                    nameTitle={skill.title}
                    control={
                      skill.manage && group.origin !== 'session' ? (
                        <SettingsSwitch
                          label={fillCapsText(text('skillToggleLabel'), { name: skill.title })}
                          checked={skill.enabled !== false}
                          disabled={busy}
                          onChange={(next) => void manage(next ? 'enable' : 'disable', skill)}
                          testId="caps-skill-toggle"
                        />
                      ) : null
                    }
                    meta={metaParts}
                    metaTitle={[skill.description, skill.sourceUrl].filter(Boolean).join('\n') || undefined}
                    actions={
                      group.origin === 'session' ? (
                        <>
                          <IconAction label={t('cap.skillPromote')} icon={Pin} disabled={busy} onClick={() => void act('promote', skill)} testId="caps-skill-promote" />
                          <IconAction label={t('cap.skillRemove')} icon={Trash2} danger disabled={busy} onClick={() => void act('remove', skill)} testId="caps-skill-remove" />
                        </>
                      ) : (
                        <>
                          {skill.location ? (
                            <IconAction label={text('skillReveal')} icon={FolderOpen} onClick={() => void reveal(skill)} testId="caps-skill-reveal" />
                          ) : null}
                          {skill.manage ? (
                            <IconAction label={text('skillTrash')} icon={Trash2} danger disabled={busy} onClick={() => void manage('trash', skill)} testId="caps-skill-trash" />
                          ) : null}
                        </>
                      )
                    }
                  />
                )
              })}
            </SubGroup>
          ))
        )}
      </Group>
      {creating ? <CreateAssetDialog kind="skill" cwd={cwd} run={run} onClose={() => setCreating(false)} onCreated={() => void refresh()} /> : null}
    </Panel>
  )
}
