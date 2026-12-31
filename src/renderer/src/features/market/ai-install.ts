import type { MarketItem } from '../../../../shared/market'
import { buildAiInstallPrompt } from '../../../../shared/market-ai-install'
import { currentProjectOf } from '../../lib/new-session-here'
import { useStore } from '../../state/store'
import { createdSessionVisible } from '../../state/composer-recovery'
import { useUiV3 } from '../../state/ui-v3'

export async function launchAiInstall(input: {
  item: MarketItem
  lang: string
  scope?: 'global' | 'project'
  cwd?: string
  accountAlias?: string
  mcpSettings?: Record<string, string>
}): Promise<void> {
  const store = useStore.getState()
  const project = currentProjectOf(store)
  const useProject = input.scope === 'project' && !!project
  const prompt = buildAiInstallPrompt({
    item: input.item,
    lang: input.lang,
    scope: useProject ? 'project' : 'global',
    cwd: useProject ? project.cwd : input.cwd,
    ...(input.accountAlias ? { accountAlias: input.accountAlias } : {}),
    ...(input.mcpSettings ? { mcpSettings: input.mcpSettings } : {})
  })

  useUiV3.getState().navigate({ name: 'chat' })
  const created = useProject && project
    ? await store.newSession({ cwd: project.cwd, projectId: project.id, scope: 'project' })
    : await store.newSession({ scope: 'global' })

  if (created.ok) {
    if (useProject) await useStore.getState().refreshSessions()
    if (!createdSessionVisible(useStore.getState(), created)) return
    useStore.getState().injectComposerText(prompt)
    useStore.getState().requestComposerFocus({})
  }
}
