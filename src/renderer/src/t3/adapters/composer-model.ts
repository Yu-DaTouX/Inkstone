import { useCallback, useMemo, useRef, useState } from 'react'
import { expandProviderOrder, resolveLegacyChoice } from '../../../../shared/codex-provider'
import { ANTIGRAVITY_PROVIDER } from '../../../../shared/antigravity'
import type { AuthProviderInfo, ModelInfo } from '../../../../shared/ipc'
import { modelKey, type ModelChoice } from '../../../../shared/model-selection'
import {
  resolveLegacyChoices,
  withHidden,
  sortByProviderThenNewest,
  toggleFavorite as toggleFavoriteChoice
} from '../../features/settings/models/models-model'
import { useI18n, useT } from '../../i18n'
import { useStore } from '../../state/store'
import { useAntigravityDiscovery } from '../../state/antigravity-discovery'
import { brandedName } from '../../features/settings/models/provider-brands'
import type { ProviderInstanceEntry, ProviderInstanceId } from './contracts'
import { providerInstanceEntries } from './providers'
import type { ModelEsque } from '../components/chat/providerIconUtils'
import { mergeVisibleProviderOrder, sortByProviderOrder } from '../components/chat/providerSidebarOrder'
import { previewModelRef } from './composer-speed'

export function providerModelKey(provider: string, model: string): string {
  return modelKey({ provider, id: model })
}

export function modelOptionsForProvider(
  models: ReadonlyArray<ModelInfo>,
  provider: string,
  order: ReadonlyArray<string> = [],
  hidden: ReadonlyArray<ModelChoice> = [],
): ModelEsque[] {
  const hiddenKeys = new Set(resolveLegacyChoices(hidden, models).map(modelKey))
  return sortByProviderThenNewest(
    models.filter((model) => model.provider === provider && !hiddenKeys.has(modelKey(model))),
    order,
  ).map((model) => ({
    slug: model.id,
    name: model.name || model.id,
    ...(model.reasoning ? { reasoning: true } : {}),
    ...(model.contextWindow > 0 && model.contextWindowAssumed !== true ? { contextWindow: model.contextWindow } : {}),
  }))
}

export function nextProviderOrder(input: {
  savedOrder: ReadonlyArray<string>
  instanceIds: ReadonlyArray<string>
  visibleNext: ReadonlyArray<string>
  models: ReadonlyArray<Pick<ModelInfo, 'provider'>>
}): string[] {
  const expanded = expandProviderOrder(input.savedOrder, input.models)
  const seen = new Set(expanded)
  const base = [...expanded]
  for (const id of input.instanceIds) {
    if (seen.has(id)) continue
    seen.add(id)
    base.push(id)
  }
  return mergeVisibleProviderOrder(base, input.visibleNext)
}

export function instanceEntriesFromModels(
  models: ReadonlyArray<ModelInfo>,
  order: ReadonlyArray<string> = [],
  providers: ReadonlyArray<AuthProviderInfo> = [],
  setupMessage: (kind: 'signIn' | 'apiKey') => string,
): ReadonlyArray<ProviderInstanceEntry> {
  return providerInstanceEntries({ models, providers, order, setupMessage })
}

export function sortProviderModelItems<T extends { instanceId: ProviderInstanceId; slug: string }>(
  items: ReadonlyArray<T>,
  input: {
    favoriteModelKeys: ReadonlySet<string>
    groupFavorites: boolean
    instanceOrder: ReadonlyArray<ProviderInstanceId>
  },
): T[] {
  if (!input.groupFavorites && input.instanceOrder.length === 0) return [...items]
  const instanceRank = (item: T): number => {
    const index = input.instanceOrder.indexOf(item.instanceId)
    return index < 0 ? input.instanceOrder.length : index
  }
  const favoriteRank = (item: T): number =>
    input.favoriteModelKeys.has(providerModelKey(item.instanceId, item.slug)) ? 0 : 1
  return [...items].sort(
    (a, b) => favoriteRank(a) - favoriteRank(b) || instanceRank(a) - instanceRank(b),
  )
}

export interface ComposerModelAdapter {
  activeInstanceId: ProviderInstanceId
  model: string
  activeModelName?: string
  switching: string | null
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>
  favorites: ReadonlyArray<ModelChoice>
  favoriteKeys: ReadonlySet<string>
  select: (provider: ProviderInstanceId, model: string) => void
  toggleFavorite: (provider: ProviderInstanceId, model: string) => void
  reorderInstances: (next: ProviderInstanceId[]) => void
  openProviderSetup: (provider?: ProviderInstanceId) => void
  discoverAntigravity: () => void
}

const EMPTY_MODELS: ReadonlyArray<ModelInfo> = []
const EMPTY_PROVIDERS: ReadonlyArray<AuthProviderInfo> = []
const EMPTY_CHOICES: ReadonlyArray<ModelChoice> = []
const EMPTY_ORDER: ReadonlyArray<string> = []

export function useComposerModelAdapter(): ComposerModelAdapter {
  const t = useT()
  const { lang } = useI18n()
  const cwd = useStore((s) => s.session?.cwd ?? s.settings?.cwd)
  const { discovery: external, discover: discoverAntigravity } = useAntigravityDiscovery(cwd)
  const models = useStore((s) => s.models) ?? EMPTY_MODELS
  const providers = useStore((s) => s.authProviders) ?? EMPTY_PROVIDERS
  const remembered = useStore(previewModelRef)
  const split = remembered.indexOf('/')
  const provider = useStore((s) => s.session?.model?.provider ?? '') || (split > 0 ? remembered.slice(0, split) : '')
  const id = useStore((s) => s.session?.model?.id ?? '') || (split > 0 ? remembered.slice(split + 1) : '')
  const activeModelName = useStore((s) => s.session?.model?.provider === ANTIGRAVITY_PROVIDER ? s.session.model.name : undefined)
  const storedFavorites = useStore((s) => s.settings?.modelFavorites) ?? EMPTY_CHOICES
  const favorites = useMemo(() => resolveLegacyChoices(storedFavorites, models), [storedFavorites, models])
  const storedHidden = useStore((s) => s.settings?.modelHidden) ?? EMPTY_CHOICES
  const hidden = useMemo(() => withHidden(resolveLegacyChoices(storedHidden, models), favorites, false), [storedHidden, models, favorites])
  const savedOrder = useStore((s) => s.settings?.modelProviderOrder) ?? EMPTY_ORDER
  // 设置写回要走一趟主进程；松手后先按新顺序显示，免得图标先跳回原位再跳过去。
  const [pendingOrder, setPendingOrder] = useState<ReadonlyArray<string> | null>(null)
  const order = pendingOrder ?? savedOrder
  const expandedOrder = useMemo(() => expandProviderOrder(order, models), [order, models])

  // 同一家几项各自显示品牌名加区域，不再带「订阅」「API key」这类括号
  const namedProviders = useMemo(
    () => providers.map((info) => {
      const name = brandedName(info.id, lang)
      return name ? { ...info, name } : info
    }),
    [providers, lang],
  )
  const instanceEntries = useMemo(
    () => {
      const ready = !!external?.models?.length
      return sortByProviderOrder([
        ...instanceEntriesFromModels(models, expandedOrder, namedProviders, (kind) =>
          t(kind === 'signIn' ? 'composer.t3.picker.needsSignIn' : 'composer.t3.picker.needsApiKey'),
        ).filter((entry) => entry.instanceId !== ANTIGRAVITY_PROVIDER),
        {
          instanceId: ANTIGRAVITY_PROVIDER, driverKind: ANTIGRAVITY_PROVIDER, displayName: 'Antigravity',
          // 和其他服务商一样：没装 CLI、没探到模型时不常驻选择器，到 设置 → 模型 里接入
          enabled: ready || provider === ANTIGRAVITY_PROVIDER, installed: ready, isAvailable: ready, status: ready ? 'ready' as const : 'disabled' as const,
          needsSetup: !ready,
          snapshot: { message: external?.error ?? (external?.models?.length === 0
            ? lang === 'en-US' ? 'No models returned by the CLI.' : 'CLI 没有返回可用模型。'
            : lang === 'en-US' ? 'Checking Antigravity CLI…' : '正在查找 Antigravity CLI 模型…') },
        },
      ], expandedOrder)
    },
    [models, expandedOrder, namedProviders, external, lang, t, provider],
  )
  const modelOptionsByInstance = useMemo(() => {
    const hiddenKeys = new Set(hidden.map(modelKey))
    const map = new Map<ProviderInstanceId, ReadonlyArray<ModelEsque>>()
    for (const entry of instanceEntries) {
      map.set(entry.instanceId, entry.instanceId === ANTIGRAVITY_PROVIDER
        ? (external?.models ?? [])
            .filter(({ id }) => !hiddenKeys.has(providerModelKey(ANTIGRAVITY_PROVIDER, id)))
            .map(({ id, name }) => ({ slug: id, name }))
        : modelOptionsForProvider(models, entry.instanceId, expandedOrder, hidden))
    }
    return map
  }, [models, external, hidden, instanceEntries, expandedOrder])
  const favoriteKeys = useMemo(
    () => new Set(favorites.map((choice) => providerModelKey(choice.provider, choice.id))),
    [favorites],
  )

  const activeRunnerId = useStore((s) => s.activeRunnerId)
  const [pending, setPending] = useState<{ runId: string | null; name: string } | null>(null)
  const optionsRef = useRef(modelOptionsByInstance)
  optionsRef.current = modelOptionsByInstance
  const select = useCallback((nextProvider: ProviderInstanceId, nextModel: string) => {
    const name = optionsRef.current.get(nextProvider)?.find((option) => option.slug === nextModel)?.name || nextModel
    const entry = { runId: useStore.getState().activeRunnerId, name }
    setPending(entry)
    void useStore.getState().setModel(nextProvider, nextModel).finally(() => {
      setPending((current) => (current === entry ? null : current))
    })
  }, [])

  const toggleFavorite = useCallback((nextProvider: ProviderInstanceId, nextModel: string) => {
    const state = useStore.getState()
    const current = resolveLegacyChoices(state.settings?.modelFavorites ?? [], state.models)
    const name = optionsRef.current.get(nextProvider)?.find((option) => option.slug === nextModel)?.name
      ?? state.models.find((model) => model.provider === nextProvider && model.id === nextModel)?.name
    const next = toggleFavoriteChoice(current, {
      provider: nextProvider,
      id: nextModel,
      ...(name ? { name } : {}),
    })
    void state.patchSettings({ modelFavorites: next })
  }, [])

  const instanceIdsRef = useRef<ReadonlyArray<string>>([])
  instanceIdsRef.current = instanceEntries.map((entry) => entry.instanceId)
  const orderRef = useRef<ReadonlyArray<string>>(EMPTY_ORDER)
  orderRef.current = order
  const reorderInstances = useCallback((visibleNext: ProviderInstanceId[]) => {
    const state = useStore.getState()
    const next = nextProviderOrder({
      savedOrder: orderRef.current,
      instanceIds: instanceIdsRef.current,
      visibleNext,
      models: state.models,
    })
    setPendingOrder(next)
    void state.patchSettings({ modelProviderOrder: next }).catch(() => undefined).finally(() => {
      setPendingOrder((current) => (current === next ? null : current))
    })
  }, [])

  const openProviderSetup = useCallback(() => {
    useStore.getState().openSettings('models')
  }, [])

  return {
    activeInstanceId: resolveLegacyChoice({ provider }, models).provider,
    model: id,
    activeModelName,
    switching: pending && pending.runId === activeRunnerId ? pending.name : null,
    instanceEntries,
    modelOptionsByInstance,
    favorites,
    favoriteKeys,
    select,
    toggleFavorite,
    reorderInstances,
    openProviderSetup,
    discoverAntigravity,
  }
}
