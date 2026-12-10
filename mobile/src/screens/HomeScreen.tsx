import { pick } from '../../../src/shared/ui-lang'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { idempotencyKey, RemoteHttpError, type SessionListItem } from '../api/client'
import { approvalInfo, QuestionCard } from '../components/QuestionCard'
import { Icon, BrandMark } from '../icons'
import { GlyphSpinner } from '../motion'
import { useRemote } from '../state'
import { useBottomInset } from '../insets'
import { icon, radius, space, type, usePalette, useProjectLook } from '../theme'
import { ActivityLine, Card, Chip, Divider, Fab, IconButton, Meta, ripple, SectionTitle, Sheet, STATUS_TEXT, StatusDot, Switch } from '../ui'

const UNGROUPED = 'folder:未分类'
const ARCHIVED = 'archived'
const SESSIONS_SHOWN = 5
const folderKey = (s: SessionListItem) => s.projectId || `folder:${s.cwdName?.trim() || '未分类'}`
const activityAt = (s: SessionListItem) => s.lastActivityAt ?? s.updatedAt

function timeAgo(at: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000))
  return minutes < 1 ? '<1m' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}

type Group = { id: string; name: string; cwd?: string; sessions: SessionListItem[]; latest: number }
type Row =
  | { kind: 'section'; key: string; title: string; count?: number }
  | { kind: 'ask'; key: string; questionId: string }
  | { kind: 'run'; key: string; session: SessionListItem }
  | { kind: 'group'; key: string; group: Group; open: boolean }
  | { kind: 'session'; key: string; session: SessionListItem; meta?: string }
  | { kind: 'more'; key: string; groupId: string; hidden: number }

export function HomeScreen({ onOpen, onSettings, alertsEnabled, onEnableAlerts, selectedSessionId }: {
  onOpen: (sessionId: string, title: string) => void
  onSettings: () => void
  alertsEnabled: boolean
  onEnableAlerts: () => void
  selectedSessionId?: string
}) {
  const p = usePalette()
  const bottomInset = useBottomInset()
  const { sessions, projects, questions, runners, stream, error, refresh, client, info, unread } = useRemote()
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [picker, setPicker] = useState(false)
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [showAll, setShowAll] = useState<Record<string, boolean>>({})
  const [contentHits, setContentHits] = useState<Array<{ sessionId: string; snippet: string }>>([])
  const newAttempt = useRef<{ key: string; projectId: string | null; worktree: boolean } | null>(null)
  const [inWorktree, setInWorktree] = useState(false)

  useEffect(() => {
    const needle = query.trim()
    if (needle.length < 2) { setContentHits([]); return }
    let alive = true
    const timer = setTimeout(() => {
      void client.search(needle).then((hits) => { if (alive) setContentHits(hits) }).catch(() => { if (alive) setContentHits([]) })
    }, 400)
    return () => { alive = false; clearTimeout(timer) }
  }, [client, query])

  const asking = useMemo(() => new Set(questions.map((q) => q.sessionId).filter(Boolean)), [questions])
  const running = useMemo(() => new Set(runners.filter((r) => r.running || r.waiting).map((r) => r.sessionId)), [runners])
  const groups = useMemo(() => {
    const known = new Set(projects.map((item) => item.id))
    const map = new Map<string, Group>()
    for (const item of projects) map.set(item.id, { id: item.id, name: item.name, cwd: item.cwd, sessions: [], latest: 0 })
    const archived: SessionListItem[] = []
    for (const session of [...sessions].sort((a, b) => activityAt(b) - activityAt(a))) {
      if (session.archivedAt) { archived.push(session); continue }
      const id = session.projectId && known.has(session.projectId) ? session.projectId : folderKey(session)
      const group = map.get(id) ?? { id, name: session.cwdName || pick('未分类', 'Ungrouped'), sessions: [], latest: 0 }
      group.sessions.push(session)
      group.latest = Math.max(group.latest, activityAt(session))
      map.set(id, group)
    }
    const ordered = [...map.values()].sort((a, b) => (a.id === UNGROUPED ? 1 : b.id === UNGROUPED ? -1 : b.latest - a.latest))
    if (archived.length) ordered.push({ id: ARCHIVED, name: pick('已归档', 'Archived'), sessions: archived, latest: 0 })
    return ordered
  }, [projects, sessions])
  const lookOf = useProjectLook(useMemo(() => projects.map((item) => item.id), [projects]))
  const projectName = (session: SessionListItem) => groups.find((group) => group.sessions.includes(session))?.name ?? session.cwdName ?? ''
  const titleOf = (id: string | null | undefined) => sessions.find((s) => s.id === id)?.title ?? pick('会话', 'Session')

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    const needle = query.trim().toLowerCase()
    if (needle) {
      const hits = [...sessions].filter((s) => `${s.title} ${s.cwdName ?? ''}`.toLowerCase().includes(needle)).sort((a, b) => activityAt(b) - activityAt(a))
      out.push({ kind: 'section', key: 'search', title: pick('搜索结果', 'Results'), count: hits.length })
      for (const s of hits) out.push({ kind: 'session', key: `hit-${s.id}`, session: s, meta: s.cwdName })
      const titled = new Set(hits.map((s) => s.id))
      const inside = contentHits.filter((hit) => !titled.has(hit.sessionId)).flatMap((hit) => { const found = sessions.find((s) => s.id === hit.sessionId); return found ? [{ session: found, snippet: hit.snippet }] : [] })
      if (inside.length) {
        out.push({ kind: 'section', key: 'content', title: pick('内容匹配', 'Content matches'), count: inside.length })
        for (const entry of inside) out.push({ kind: 'session', key: `content-${entry.session.id}`, session: entry.session, meta: entry.snippet })
      }
      return out
    }
    if (questions.length) {
      out.push({ kind: 'section', key: 'ask', title: STATUS_TEXT.wait, count: questions.length })
      for (const q of questions) out.push({ kind: 'ask', key: `ask-${q.id}`, questionId: q.id })
    }
    const pinned = sessions.filter((s) => s.pinned && !s.archivedAt).sort((a, b) => activityAt(b) - activityAt(a))
    if (pinned.length) {
      out.push({ kind: 'section', key: 'pinned', title: pick('置顶', 'Pinned'), count: pinned.length })
      for (const s of pinned) out.push({ kind: 'session', key: `pin-${s.id}`, session: s, meta: s.cwdName })
    }
    const live = sessions.filter((s) => running.has(s.id) && !asking.has(s.id) && !s.archivedAt)
    if (live.length) {
      out.push({ kind: 'section', key: 'run', title: STATUS_TEXT.run, count: live.length })
      for (const s of live) out.push({ kind: 'run', key: `run-${s.id}`, session: s })
    }
    out.push({ kind: 'section', key: 'projects', title: pick('项目', 'Projects') })
    groups.forEach((group, index) => {
      const holdsCurrent = group.sessions.some((s) => s.id === selectedSessionId)
      const open = toggled[group.id] ?? (holdsCurrent || (index === 0 && group.id !== ARCHIVED))
      out.push({ kind: 'group', key: `group-${group.id}`, group, open })
      if (!open) return
      const all = showAll[group.id]
      const shown = all ? group.sessions : group.sessions.slice(0, SESSIONS_SHOWN)
      for (const s of shown) out.push({ kind: 'session', key: `s-${s.id}`, session: s })
      if (!all && group.sessions.length > SESSIONS_SHOWN) out.push({ kind: 'more', key: `more-${group.id}`, groupId: group.id, hidden: group.sessions.length - SESSIONS_SHOWN })
    })
    return out
  }, [query, sessions, contentHits, questions, running, asking, groups, toggled, showAll, selectedSessionId])

  const create = async (projectId?: string) => {
    setPicker(false)
    setCreating(true)
    const target = projectId ?? null
    const worktree = inWorktree
    const attempt = newAttempt.current?.projectId === target && newAttempt.current.worktree === worktree ? newAttempt.current : { key: idempotencyKey(), projectId: target, worktree }
    newAttempt.current = attempt
    try {
      const result = await client.newSession(projectId, attempt.key, worktree)
      newAttempt.current = null
      await refresh()
      if (result.sessionId) onOpen(result.sessionId, pick('新会话', 'New session'))
      else Alert.alert(pick('电脑已接收', 'Desktop received'), pick('新会话尚未返回，请在会话列表中查看。', 'The new session has not returned yet. Check the session list.'))
    } catch (err) {
      if (!(err instanceof RemoteHttpError) || err.status !== 0) newAttempt.current = null
      Alert.alert(pick('创建失败', 'Create failed'), err instanceof Error ? err.message : pick('请稍后重试', 'Try again later'))
    } finally { setCreating(false) }
  }

  const sessionStatus = (session: SessionListItem) => {
    const runner = runners.find((r) => r.sessionId === session.id)
    if (runner?.waiting || asking.has(session.id)) return { text: STATUS_TEXT.wait, color: p.warn }
    if (runner?.running) return { text: STATUS_TEXT.run, color: p.primary }
    return null
  }

  const renderRow = ({ item }: { item: Row }) => {
    if (item.kind === 'section') return <SectionTitle count={item.count}>{item.title}</SectionTitle>
    if (item.kind === 'ask') {
      const q = questions.find((entry) => entry.id === item.questionId)
      if (!q) return null
      if (!q.sessionId) return <View style={styles.cardWrap}><QuestionCard question={q} onAnswer={(answer, key) => client.answer(q.id, answer, key).finally(() => refresh())} /></View>
      const session = sessions.find((s) => s.id === q.sessionId)
      const headline = (approvalInfo(q) ? q.title : q.message || q.title) || pick('砚需要你回答', 'Inkstone needs your answer')
      return <Card accessibilityLabel={`${STATUS_TEXT.wait}${pick('：', ': ')}${headline}${pick('，', ', ')}${titleOf(q.sessionId)}`} onPress={() => onOpen(q.sessionId!, titleOf(q.sessionId))} style={[styles.card, { backgroundColor: p.tertiaryContainer }]}>
        <View style={styles.cardTop}>
          <Icon name={approvalInfo(q) ? 'alert-circle' : 'bell'} size={icon.sm} color={p.onTertiaryContainer} />
          <Text style={[type.labelMedium, { color: p.onTertiaryContainer }]}>{approvalInfo(q) ? pick('等待批准', 'Awaiting approval') : q.sensitive ? pick('需在电脑确认', 'Confirm on desktop') : STATUS_TEXT.wait}</Text>
          <Text numberOfLines={1} style={[type.labelMedium, styles.cardProject, { color: p.onTertiaryContainer }]}>{session ? projectName(session) : ''}</Text>
        </View>
        <Text numberOfLines={3} style={[type.titleMedium, { color: p.onTertiaryContainer }]}>{headline}</Text>
        <Text numberOfLines={1} style={[type.bodyMedium, { color: p.onTertiaryContainer, opacity: 0.8 }]}>{titleOf(q.sessionId)}</Text>
      </Card>
    }
    if (item.kind === 'run') {
      const selected = item.session.id === selectedSessionId
      return <Card selected={selected} accessibilityLabel={`${item.session.title}${pick('，', ', ')}${STATUS_TEXT.run}`} onPress={() => onOpen(item.session.id, item.session.title)} style={[styles.card, { backgroundColor: selected ? p.secondaryContainer : p.surfaceContainerHigh }]}>
        <View style={styles.cardTop}>
          <GlyphSpinner size={14} />
          <Text style={[type.labelMedium, { color: p.primary }]}>{STATUS_TEXT.run}</Text>
          <Text numberOfLines={1} style={[type.labelMedium, styles.cardProject, { color: p.onSurfaceVariant }]}>{projectName(item.session)}</Text>
        </View>
        <Text numberOfLines={1} style={[type.titleMedium, { color: selected ? p.onSecondaryContainer : p.onSurface }]}>{item.session.title || pick('未命名会话', 'Untitled session')}</Text>
      </Card>
    }
    if (item.kind === 'group') {
      const { color, text } = lookOf(item.group.id, item.group.name)
      return <Pressable accessibilityRole="button" accessibilityState={{ expanded: item.open }} accessibilityLabel={pick(`${item.group.name}，${item.group.sessions.length} 个会话${item.group.cwd ? `，${item.group.cwd}` : ''}`, `${item.group.name}, ${item.group.sessions.length} sessions${item.group.cwd ? `, ${item.group.cwd}` : ''}`)} onPress={() => setToggled((current) => ({ ...current, [item.group.id]: !item.open }))} android_ripple={ripple(p.onSurface)} style={styles.group}>
        <View style={[styles.badge, { backgroundColor: `${color}33` }]}><Text style={[styles.badgeText, { color }]}>{text}</Text></View>
        <Text numberOfLines={1} style={[type.titleSmall, styles.groupName, { color: p.onSurface }]}>{item.group.name}</Text>
        <Text style={[type.labelMedium, { color: p.onSurfaceVariant }]}>{item.group.sessions.length}</Text>
        <View style={{ transform: [{ rotate: item.open ? '-90deg' : '90deg' }] }}><Icon name="chevron-right" color={p.onSurfaceVariant} size={icon.sm} /></View>
      </Pressable>
    }
    if (item.kind === 'more') return <Pressable accessibilityRole="button" onPress={() => setShowAll((current) => ({ ...current, [item.groupId]: true }))} android_ripple={ripple(p.primary)} style={[styles.session, styles.indent]}><Text style={[type.labelLarge, { color: p.primary }]}>{pick(`更多（${item.hidden}）`, `More (${item.hidden})`)}</Text></Pressable>
    const session = item.session
    const selected = session.id === selectedSessionId
    const status = sessionStatus(session)
    const isUnread = unread.has(session.id)
    const fg = selected ? p.onSecondaryContainer : p.onSurface
    return <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`${session.title}${status ? `${pick('，', ', ')}${status.text}` : isUnread ? pick('，未读回复', ', unread reply') : ''}`} onPress={() => onOpen(session.id, session.title)} android_ripple={ripple(fg)} style={[styles.session, item.meta === undefined && styles.indent, item.meta ? styles.sessionTwoLine : null, { backgroundColor: selected ? p.secondaryContainer : 'transparent' }]}>
      <View style={styles.rowMain}>
        <View style={styles.titleLine}>
          {isUnread && !status ? <View style={[styles.unread, { backgroundColor: p.primary }]} /> : null}
          <Text numberOfLines={1} style={[selected || isUnread ? type.labelLarge : type.bodyMedium, { flexShrink: 1, color: fg }]}>{session.title || pick('未命名会话', 'Untitled session')}</Text>
        </View>
        {item.meta ? <Text numberOfLines={1} style={[type.bodySmall, { color: selected ? p.onSecondaryContainer : p.onSurfaceVariant }]}>{item.meta}</Text> : null}
      </View>
      {status ? <Text style={[type.labelMedium, { color: status.color }]}>{status.text}</Text> : <Text style={[type.labelMedium, styles.time, { color: selected ? p.onSecondaryContainer : p.fgMute }]}>{timeAgo(activityAt(session))}</Text>}
    </Pressable>
  }

  const computer = info?.computer?.name || client.connection.computerName || client.connection.baseUrl.replace(/^https?:\/\//, '').replace(/:\d+$/, '')
  const pullRefresh = () => { setRefreshing(true); void refresh().finally(() => setRefreshing(false)) }
  return <View style={[styles.root, { backgroundColor: p.surface }]}>
    <View style={styles.head}>
      <BrandMark size={24} />
      <View style={styles.brand}>
        <View accessible accessibilityLabel={`${computer}${pick('，', ', ')}${STATUS_TEXT[stream]}`}><StatusDot color={stream === 'open' ? p.online : p.warn} /></View>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[type.titleLarge, styles.brandName, { color: p.onSurface }]}>Inkstone</Text>
      </View>
      <IconButton name="refresh" label={pick('刷新会话', 'Refresh sessions')} busy={refreshing} onPress={pullRefresh} />
      <IconButton name="settings" label={pick('打开手机设置', 'Open phone settings')} onPress={onSettings} />
    </View>
    <View style={[styles.searchBar, { backgroundColor: p.surfaceContainerHigh }]}>
      <Icon name="search" size={icon.md} color={p.onSurfaceVariant} />
      <TextInput disableFullscreenUI value={query} onChangeText={setQuery} placeholder={pick('搜索会话', 'Search sessions')} placeholderTextColor={p.onSurfaceVariant} cursorColor={p.primary} accessibilityLabel={pick('搜索会话', 'Search sessions')} style={[type.bodyLarge, styles.search, { color: p.onSurface }]} />
      {query ? <IconButton name="close" label={pick('清除搜索', 'Clear search')} onPress={() => setQuery('')} /> : null}
    </View>
    {questions.length || !alertsEnabled ? <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.chipScroll} contentContainerStyle={styles.chips}>
      {questions.length ? <View accessible accessibilityLabel={pick(`${questions.length} 个待回答`, `${questions.length} awaiting answer`)} style={[styles.statusChip, { borderColor: 'transparent', backgroundColor: p.tertiaryContainer }]}><Icon name="bell" size={icon.sm} color={p.onTertiaryContainer} /><Text style={[type.labelLarge, { color: p.onTertiaryContainer }]}>{questions.length}</Text></View> : null}
      {!alertsEnabled ? <Chip icon="bell" tone={p.primary} label={pick('开启待回答提醒', 'Enable question alerts')} onPress={onEnableAlerts} /> : null}
    </ScrollView> : <View style={styles.chipGap} />}
    {(creating || stream === 'connecting' || stream === 'reconnecting') ? <View style={styles.activity}><ActivityLine state="run" text={creating ? pick('正在新建会话', 'Creating session') : STATUS_TEXT[stream]} /></View> : null}
    {error ? <Text accessibilityRole="alert" style={[type.bodyMedium, styles.error, { color: p.onErrorContainer, backgroundColor: p.errorContainer }]}>{/连接超时|Timed out/.test(error) ? pick('连接超时，请检查电脑和 Tailscale。', 'Timed out. Check the desktop and Tailscale.') : error}</Text> : null}
    <FlatList data={rows} keyExtractor={(row) => row.key} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.list, { paddingBottom: 96 + bottomInset }]} renderItem={renderRow}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pullRefresh} colors={[p.primary]} progressBackgroundColor={p.surfaceContainerHigh} />}
      ListFooterComponent={rows.length && !query && !sessions.length ? <Meta style={styles.empty}>{stream === 'open' ? pick('还没有会话', 'No sessions yet') : pick('正在等待电脑的会话…', 'Waiting for desktop sessions…')}</Meta> : query.trim() && !rows.some((row) => row.kind === 'session') ? <Meta style={styles.empty}>{pick('没有匹配的会话', 'No matching sessions')}</Meta> : null} />
    <Fab icon="pencil" label={pick('新建会话', 'New session')} busy={creating} disabled={stream !== 'open'} onPress={() => setPicker(true)} style={[styles.fab, { bottom: space[4] + bottomInset }]} />
    <Sheet visible={picker} onClose={() => setPicker(false)} title={pick('在哪个项目新建会话？', 'New session in which project?')} maxHeight={560}>
      <Pressable accessibilityRole="switch" accessibilityState={{ checked: inWorktree }} accessibilityLabel={pick('在新的 Git 工作树里开始', 'Start in a new Git worktree')} onPress={() => setInWorktree((value) => !value)} android_ripple={ripple(p.onSurface)} style={styles.sheetItem}>
        <Icon name="branch" color={p.onSurfaceVariant} size={icon.md} />
        <View style={styles.rowMain}><Text style={[type.bodyLarge, { color: p.onSurface }]}>{pick('在新工作树里', 'In a new worktree')}</Text><Text numberOfLines={2} style={[type.bodyMedium, { color: p.onSurfaceVariant }]}>{pick('电脑为这个会话新建一个 Git 工作树，改动不影响主目录', 'The desktop creates a Git worktree so changes stay out of the main folder')}</Text></View>
        <View importantForAccessibility="no-hide-descendants"><Switch value={inWorktree} onValueChange={setInWorktree} /></View>
      </Pressable>
      <Divider inset={space[4]} />
      <FlatList
        data={projects}
        keyExtractor={(entry) => entry.id}
        style={{ flexGrow: 0 }}
        renderItem={({ item }) => {
          const { color, text } = lookOf(item.id, item.name)
          return <Pressable accessibilityRole="button" onPress={() => void create(item.id)} android_ripple={ripple(p.onSurface)} style={styles.sheetItem}>
            <View style={[styles.badge, { backgroundColor: `${color}33` }]}><Text style={[styles.badgeText, { color }]}>{text}</Text></View>
            <View style={styles.rowMain}><Text numberOfLines={1} style={[type.bodyLarge, { color: p.onSurface }]}>{item.name}</Text><Text numberOfLines={1} style={[type.bodyMedium, { color: p.onSurfaceVariant }]}>{item.cwd}</Text></View>
          </Pressable>
        }}
        ListFooterComponent={<Pressable accessibilityRole="button" onPress={() => void create()} android_ripple={ripple(p.onSurface)} style={styles.sheetItem}>
          <Icon name="folder" color={p.onSurfaceVariant} size={icon.md} />
          <View style={styles.rowMain}><Text style={[type.bodyLarge, { color: p.onSurface }]}>{pick('电脑当前目录', 'Desktop current folder')}</Text><Text style={[type.bodyMedium, { color: p.onSurfaceVariant }]}>{pick('不选项目，用电脑上正在用的目录', 'No project; use the folder the desktop is using')}</Text></View>
        </Pressable>}
      />
    </Sheet>
  </View>
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  head: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: space[2], paddingLeft: space[4], paddingRight: 0 },
  brand: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  brandName: { flexShrink: 1 },
  searchBar: { minHeight: 56, marginHorizontal: space[4], borderRadius: radius.xl, flexDirection: 'row', alignItems: 'center', gap: space[3], paddingLeft: space[4], paddingRight: space[1] },
  search: { flex: 1, minWidth: 0, minHeight: 48, paddingVertical: 0 },
  chipScroll: { flexGrow: 0, marginTop: space[1] },
  chipGap: { height: space[2] },
  chips: { flexDirection: 'row', alignItems: 'center', gap: space[2], paddingHorizontal: space[4] },
  statusChip: { height: 32, flexDirection: 'row', alignItems: 'center', gap: space[2], paddingHorizontal: space[3], borderRadius: radius.sm, borderWidth: 1 },
  list: { paddingHorizontal: space[3] },
  rowMain: { flex: 1, gap: 2, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: space[2], minWidth: 0 },
  card: { marginHorizontal: space[1], marginBottom: space[2], paddingHorizontal: space[4], paddingVertical: space[3], gap: space[1] },
  cardWrap: { marginHorizontal: space[1], marginBottom: space[2] },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  cardProject: { flex: 1, minWidth: 0, textAlign: 'right' },
  group: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space[3], paddingLeft: space[3], paddingRight: space[4], borderRadius: radius.full, overflow: 'hidden' },
  groupName: { flex: 1, minWidth: 0 },
  badge: { width: 32, height: 32, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, fontWeight: '700' },
  session: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space[3], paddingLeft: space[4], paddingRight: space[4], borderRadius: radius.full, overflow: 'hidden' },
  sessionTwoLine: { minHeight: 56, paddingVertical: space[1] },
  indent: { marginLeft: 44 - space[3] },
  unread: { width: 8, height: 8, borderRadius: 4 },
  time: { fontVariant: ['tabular-nums'] },
  error: { marginHorizontal: space[4], marginTop: space[2], paddingHorizontal: space[4], paddingVertical: space[3], borderRadius: radius.md, overflow: 'hidden' },
  activity: { paddingHorizontal: space[4] },
  empty: { textAlign: 'center', paddingVertical: space[4] },
  fab: { position: 'absolute', right: space[4] },
  sheetItem: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space[4], paddingHorizontal: space[5], paddingVertical: space[2] }
})
