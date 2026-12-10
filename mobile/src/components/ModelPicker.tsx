import { pick } from '../../../src/shared/ui-lang'
import { useEffect, useMemo, useState } from 'react'
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native'
import type { RemoteModel } from '../../../src/shared/remote-protocol'
import { useRemote } from '../state'
import { Icon } from '../icons'
import { Chip, IconButton, Meta, ripple, Sheet } from '../ui'
import { RunDot } from '../motion'
import { font, icon, radius, space, type, usePalette } from '../theme'

const THINK_LABEL: Record<string, string> = {
  get off() { return pick('关', 'Off') },
  get minimal() { return pick('最低', 'Minimal') },
  get low() { return pick('低', 'Low') },
  get medium() { return pick('中', 'Medium') },
  get high() { return pick('高', 'High') },
  get xhigh() { return pick('极高', 'Extra high') },
  max: 'Max'
}

const FAVORITES = '\u0000favorites'

export const thinkingLabel = (level: string) => THINK_LABEL[level] ?? level

function Choice({ label, selected, disabled, onPress }: { label: string; selected: boolean; disabled?: boolean; onPress: () => void }) {
  return <View style={{ marginRight: space[2] }}><Chip label={label} selected={selected} disabled={disabled} onPress={onPress} /></View>
}

export function ModelPicker({ sessionId, visible, running = false, onClose, onChanged }: { sessionId: string; visible: boolean; running?: boolean; onClose(): void; onChanged(model: RemoteModel): void }) {
  const p = usePalette()
  const { height } = useWindowDimensions()
  const { client, refresh } = useRemote()
  const [models, setModels] = useState<RemoteModel[]>([])
  const [current, setCurrent] = useState<RemoteModel | null>(null)
  const [thinking, setThinking] = useState<{ level: string; levels: string[] } | null>(null)
  const [favorites, setFavorites] = useState<Array<{ provider: string; id: string }>>([])
  const [provider, setProvider] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!visible) return
    let alive = true
    setLoading(true); setError(null); setQuery(''); setProvider(null); setPending(false)
    void client.models(sessionId).then((result) => { if (alive) { setModels(result.models); setCurrent(result.current); setThinking(result.thinking ?? null); setFavorites(result.favorites ?? []); setPending(!!result.pending) } })
      .catch((err: Error) => { if (alive) setError(err.message) }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [client, sessionId, visible])
  const providers = useMemo(() => [...new Set(models.map((model) => model.provider))], [models])
  const favoriteKeys = useMemo(() => new Set(favorites.map((choice) => `${choice.provider}:${choice.id}`)), [favorites])
  const shown = useMemo(() => {
    const matched = models.filter((model) => (!provider || (provider === FAVORITES ? favoriteKeys.has(`${model.provider}:${model.id}`) : model.provider === provider))
      && `${model.name} ${model.id} ${model.provider}`.toLowerCase().includes(query.trim().toLowerCase()))
    // Favorites lead in the desktop's saved order; the rest keep the host's list order.
    const rank = (model: RemoteModel) => { const index = favorites.findIndex((choice) => choice.provider === model.provider && choice.id === model.id); return index < 0 ? favorites.length : index }
    return [...matched].sort((a, b) => rank(a) - rank(b))
  }, [models, provider, query, favorites, favoriteKeys])
  const choose = async (model: RemoteModel) => {
    if (busy) return
    if (current?.id === model.id && current.provider === model.provider) { onClose(); return }
    setBusy(true); setError(null)
    try { const changed = await client.setModel(sessionId, model); onChanged(changed); void refresh(); if (running) { setCurrent(changed); setPending(true) } else onClose() }
    catch (err) { setError(err instanceof Error ? err.message : pick('切换失败', 'Switch failed')) }
    finally { setBusy(false) }
  }
  const chooseThinking = async (level: string) => {
    if (busy || !thinking || thinking.level === level) return
    setBusy(true); setError(null)
    try { await client.setThinking(sessionId, level); setThinking({ ...thinking, level }); if (running) setPending(true); void refresh() }
    catch (err) { setError(err instanceof Error ? err.message : pick('切换失败', 'Switch failed')) }
    finally { setBusy(false) }
  }
  const canThinking = !!thinking
  return <Sheet visible={visible} onClose={onClose} busy={busy} height={height * 0.78} title={pick('模型', 'Model')} closeLabel={pick('关闭模型选择', 'Close model picker')} right={<IconButton name="close" label={pick('关闭模型选择', 'Close model picker')} onPress={onClose} />}>
    {pending || running ? <Text style={[type.bodySmall, { paddingHorizontal: space[5], color: pending ? p.primary : p.onSurfaceVariant }]}>{pending ? pick('下一次请求生效', 'Applies to next request') : pick('运行中，下一次请求生效', 'Running; applies to next request')}</Text> : null}
    {canThinking ? <View style={styles.filterRow}>
      <Text style={[type.labelLarge, styles.filterLabel, { color: p.onSurfaceVariant }]}>{pick('思考', 'Thinking')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {thinking!.levels.map((level) => <Choice key={level} label={THINK_LABEL[level] ?? level} selected={thinking!.level === level} disabled={busy} onPress={() => void chooseThinking(level)} />)}
      </ScrollView>
    </View> : null}
    {providers.length > 1 || favorites.length ? <View style={styles.filterRow}>
      <Text style={[type.labelLarge, styles.filterLabel, { color: p.onSurfaceVariant }]}>{pick('供应商', 'Provider')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Choice label={pick('全部', 'All')} selected={!provider} onPress={() => setProvider(null)} />
        {favorites.length ? <Choice label={pick('★ 收藏', '★ Favorites')} selected={provider === FAVORITES} onPress={() => setProvider(FAVORITES)} /> : null}
        {providers.map((name) => <Choice key={name} label={name} selected={provider === name} onPress={() => setProvider(name)} />)}
      </ScrollView>
    </View> : null}
    <View style={[styles.search, { backgroundColor: p.surfaceContainerHigh }]}>
      <Icon name="search" size={icon.md} color={p.onSurfaceVariant} />
      <TextInput disableFullscreenUI value={query} onChangeText={setQuery} placeholder={pick('搜索模型', 'Search models')} placeholderTextColor={p.onSurfaceVariant} cursorColor={p.primary} accessibilityLabel={pick('搜索模型', 'Search models')} style={[type.bodyLarge, { flex: 1, minWidth: 0, color: p.onSurface, paddingVertical: 0 }]} />
    </View>
    {error ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: space[5], paddingTop: space[2], color: p.error, fontSize: font.sm }}>{error}</Text> : null}
    <FlatList
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      data={shown}
      keyExtractor={(model) => `${model.provider}:${model.id}`}
      contentContainerStyle={{ paddingHorizontal: space[3], paddingVertical: space[2] }}
      ListEmptyComponent={loading ? <View style={{ alignItems: 'center', paddingVertical: space[4] }}><RunDot label={pick('读取模型列表', 'Loading models')} /></View> : <Meta style={{ fontSize: font.sm, paddingHorizontal: space[2] }}>{error ? '' : pick('暂无可用模型', 'No models available')}</Meta>}
      renderItem={({ item }) => {
        const selected = current?.id === item.id && current.provider === item.provider
        const fg = selected ? p.onSecondaryContainer : p.onSurface
        return <Pressable disabled={busy || loading} accessibilityRole="button" accessibilityState={{ selected, disabled: busy }} onPress={() => void choose(item)} android_ripple={ripple(fg)} style={[styles.item, { backgroundColor: selected ? p.secondaryContainer : 'transparent' }]}>
          <View style={{ width: 24 }}>{selected ? <Icon name="check" size={icon.md} color={fg} /> : null}</View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={[type.bodyLarge, { color: fg }]}>{item.name || item.id}</Text>
            {provider && provider !== FAVORITES ? null : <Text numberOfLines={1} style={[type.bodyMedium, { color: selected ? fg : p.onSurfaceVariant }]}>{item.provider}</Text>}
          </View>
          {favoriteKeys.has(`${item.provider}:${item.id}`) ? <Text accessibilityLabel={pick('已收藏', 'Favorite')} style={[type.bodyLarge, { color: selected ? fg : p.primary }]}>★</Text> : null}
          {item.input?.includes('image') ? <Icon name="image" size={icon.sm} color={selected ? fg : p.onSurfaceVariant} /> : null}
        </Pressable>
      }}
    />
  </Sheet>
}

const styles = StyleSheet.create({
  filterRow: { paddingLeft: space[5], flexDirection: 'row', alignItems: 'center' },
  filterLabel: { marginRight: space[3] },
  search: { minHeight: 56, marginHorizontal: space[4], marginTop: space[2], borderRadius: radius.xl, flexDirection: 'row', alignItems: 'center', gap: space[3], paddingHorizontal: space[4] },
  item: { flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 56, paddingHorizontal: space[4], paddingVertical: space[2], borderRadius: radius.full, overflow: 'hidden' }
})
