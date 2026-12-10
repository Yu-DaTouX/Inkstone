import { pick } from '../../../src/shared/ui-lang'
import { useEffect, useState } from 'react'
import { FlatList, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { useRemote } from '../state'
import { Icon } from '../icons'
import { IconButton, Meta, ripple, Sheet } from '../ui'
import { RunDot } from '../motion'
import { font, icon, mono, radius, space, usePalette } from '../theme'

type Branch = { name: string; current: boolean; busy?: boolean }

export function BranchSheet({ sessionId, visible, running, onClose, onSwitched }: { sessionId: string; visible: boolean; running: boolean; onClose(): void; onSwitched(): void }) {
  const p = usePalette()
  const { height } = useWindowDimensions()
  const { client } = useRemote()
  const [branches, setBranches] = useState<Branch[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!visible) return
    let alive = true
    setLoading(true); setError(null)
    void client.branches(sessionId).then((result) => { if (alive) setBranches(result.branches) })
      .catch((err: Error) => { if (alive) setError(err.message) }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [client, sessionId, visible])
  const choose = async (branch: Branch) => {
    if (busy || branch.current) return
    setBusy(branch.name); setError(null)
    try {
      await client.switchBranch(sessionId, branch.name)
      onSwitched()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : pick('切换失败', 'Switch failed'))
    } finally { setBusy(null) }
  }
  return <Sheet visible={visible} onClose={onClose} busy={!!busy} title={pick('分支', 'Branch')} maxHeight={height * 0.7} closeLabel={pick('关闭分支选择', 'Close branch picker')} right={<IconButton name="close" label={pick('关闭分支选择', 'Close branch picker')} onPress={onClose} />}>
    {running ? <Text style={{ paddingHorizontal: space[5], paddingBottom: space[2], color: p.onSurfaceVariant, fontSize: font.sm }}>{pick('运行中不能切换', 'Cannot switch while running')}</Text> : null}
    {error ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: space[5], paddingBottom: space[2], color: p.error, fontSize: font.sm }}>{error}</Text> : null}
    <FlatList
      data={branches}
      keyExtractor={(branch) => branch.name}
      contentContainerStyle={{ paddingHorizontal: space[3], paddingBottom: space[3] }}
      ListEmptyComponent={loading ? <View style={{ alignItems: 'center', paddingVertical: space[4] }}><RunDot label={pick('读取分支', 'Loading branches')} /></View> : <Meta style={{ fontSize: font.sm, paddingHorizontal: space[2] }}>{error ? '' : pick('没有本地分支', 'No local branches')}</Meta>}
      renderItem={({ item }) => <Pressable disabled={!!busy || running || item.current} accessibilityRole="button" accessibilityState={{ selected: item.current, disabled: !!busy || running }} accessibilityLabel={item.current ? pick(`当前分支 ${item.name}`, `Current branch ${item.name}`) : pick(`切换到 ${item.name}`, `Switch to ${item.name}`)} onPress={() => void choose(item)} android_ripple={ripple(p.onSurface)} style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 56, paddingHorizontal: space[4], borderRadius: radius.full, overflow: 'hidden', backgroundColor: item.current ? p.secondaryContainer : 'transparent', opacity: running && !item.current ? 0.5 : 1 }}>
        <Icon name={item.current ? 'check' : 'branch'} size={icon.md} color={item.current ? p.onSecondaryContainer : p.onSurfaceVariant} />
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: item.current ? p.onSecondaryContainer : p.onSurface, fontFamily: mono, fontSize: font.sm }}>{item.name}</Text>
        {item.busy ? <Meta>{pick('其他工作区', 'Other worktree')}</Meta> : null}
      </Pressable>}
    />
  </Sheet>
}
