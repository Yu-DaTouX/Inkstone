import { pick } from '../../../src/shared/ui-lang'
import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Connection } from '../api/client'
import { openAlertSettings } from '../questionAlerts'
import { useRemote } from '../state'
import { icon, mono, radius, space, type, usePalette } from '../theme'
import { Button, Divider, Header, IconButton, Input, ripple, SectionTitle, SegmentedButtons, STATUS_TEXT, StatusDot, Switch } from '../ui'
import { Icon } from '../icons'
import type { IconName } from '../../../src/renderer/src/icons/sprite'
import { deviceInfo } from '../device'
import { useBottomInset } from '../insets'
import { useLang, type LangChoice } from '../lang'
import { UpdateCard } from '../components/UpdateCard'
import { QuotaSection } from '../components/QuotaSection'
import type { AppUpdate } from '../appUpdate'

const GUIDE = 'https://github.com/Yu-DaTouX/Inkstone'
const LANG_TITLE = 'Language / 语言'
const LANG_OPTIONS: Array<{ value: LangChoice; label: () => string }> = [
  { value: 'system', label: () => pick('跟随系统', 'Follow system') },
  { value: 'zh-CN', label: () => '中文' },
  { value: 'en-US', label: () => 'English' }
]

/** A switch row is one accessible switch (label + state); the visual Switch inside is hidden from TalkBack. */
function Row({ title, body, iconName, right, onPress, danger, checked }: { title: string; body?: string; iconName?: IconName; right?: ReactNode; onPress?: () => void; danger?: boolean; checked?: boolean }) {
  const p = usePalette()
  const toggle = checked !== undefined
  return <Pressable accessibilityRole={toggle ? 'switch' : onPress ? 'button' : undefined} accessibilityLabel={toggle ? title : undefined} accessibilityHint={toggle ? body : undefined} accessibilityState={toggle ? { checked } : undefined} disabled={!onPress} onPress={onPress} android_ripple={onPress ? ripple(p.onSurface) : undefined} style={styles.item}>
    {iconName ? <Icon name={iconName} size={icon.md} color={danger ? p.error : p.onSurfaceVariant} /> : null}
    <View style={styles.itemMain}>
      <Text style={[type.bodyLarge, { color: danger ? p.error : p.onSurface }]}>{title}</Text>
      {body ? <Text style={[type.bodyMedium, { color: p.onSurfaceVariant }]}>{body}</Text> : null}
    </View>
    {toggle ? <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden><Switch value={checked} onValueChange={() => onPress?.()} /></View> : right}
  </Pressable>
}

export function SettingsScreen({ connection, alertsEnabled, onEnableAlerts, onDisableAlerts, onUnpair, onBack, onToggleSidebar, sidebarVisible, leftHanded, onLeftHandedChange, update }: {
  connection: Connection
  update?: AppUpdate | null
  leftHanded: boolean
  onLeftHandedChange: (value: boolean) => void
  alertsEnabled: boolean
  onEnableAlerts: () => void
  onDisableAlerts: () => void
  onUnpair: () => void
  onBack: () => void
  onToggleSidebar?: () => void
  sidebarVisible?: boolean
}) {
  const p = usePalette()
  const bottomInset = useBottomInset()
  const lang = useLang()
  const { stream, info, client, refresh } = useRemote()
  const [name, setName] = useState(info?.device?.name ?? connection.deviceName ?? '')
  const [renaming, setRenaming] = useState(false)
  useEffect(() => {
    if (info?.device?.name && !['我的手机', '未命名设备'].includes(info.device.name)) setName(info.device.name)
    else void deviceInfo().then((device) => setName(device.name)).catch(() => undefined)
  }, [info?.device?.name])
  const rename = async () => {
    setRenaming(true)
    try { await client.renameDevice(name.trim()); await refresh() }
    catch (err) { Alert.alert(pick('保存失败', 'Save failed'), err instanceof Error ? err.message : pick('请重试', 'Try again')) }
    finally { setRenaming(false) }
  }
  const open = (url: string) => void Linking.openURL(url).catch(() => Alert.alert(pick('无法打开链接', 'Cannot open link'), pick('请稍后重试', 'Try again later')))
  return (
    <View style={{ flex: 1, backgroundColor: p.surface }}>
      <Header title={pick('设置', 'Settings')} left={<View style={{ flexDirection: 'row' }}>{onToggleSidebar ? <IconButton name="sidebar-left" selected={sidebarVisible} label={sidebarVisible ? pick('收起项目和会话列表', 'Hide project and session list') : pick('展开项目和会话列表', 'Show project and session list')} onPress={onToggleSidebar} /> : null}<IconButton name="back" label={pick('返回工作台', 'Back to workspace')} onPress={onBack} /></View>} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: space[6] + bottomInset }]}>
        <SectionTitle>{pick('电脑', 'Desktop')}</SectionTitle>
        <View style={[styles.group, { backgroundColor: p.surfaceContainer }]}>
          <View style={styles.item}>
            <Icon name="terminal" size={icon.md} color={p.onSurfaceVariant} />
            <View style={styles.itemMain}>
              <Text style={[type.bodyLarge, { color: p.onSurface }]}>{info?.computer?.name || connection.computerName || pick('已配对电脑', 'Paired desktop')}</Text>
              <Text style={[type.bodyMedium, { color: p.onSurfaceVariant, fontFamily: mono }]} selectable>{connection.baseUrl.replace(/^https?:\/\//, '')}</Text>
            </View>
            <View style={[styles.badge, { backgroundColor: stream === 'open' ? p.secondaryContainer : p.tertiaryContainer }]}><StatusDot color={stream === 'open' ? p.online : p.warn} /><Text style={[type.labelMedium, { color: stream === 'open' ? p.onSecondaryContainer : p.onTertiaryContainer }]}>{STATUS_TEXT[stream]}</Text></View>
          </View>
        </View>
        <QuotaSection />
        <SectionTitle>{pick('布局', 'Layout')}</SectionTitle>
        <View style={[styles.group, { backgroundColor: p.surfaceContainer }]}>
          <Row iconName="sidebar-left" title={pick('左手习惯', 'Left-handed')} body={pick('展开分栏时，会话与输入框在左半屏，列表和详情在右半屏。', 'In split view the session and input sit on the left half; the list and details on the right.')} checked={leftHanded} onPress={() => onLeftHandedChange(!leftHanded)} />
        </View>
        <SectionTitle>{pick('待回答提醒', 'Question alerts')}</SectionTitle>
        <View style={[styles.group, { backgroundColor: p.surfaceContainer }]}>
          <Row iconName="bell" title={pick('任务与问题通知', 'Task and question notifications')} body={pick('电脑上的会话等你回答时通知此手机。锁屏只显示数量。', 'Notifies this phone when a desktop session is waiting for your answer. The lock screen shows counts only.')} checked={alertsEnabled} onPress={() => alertsEnabled ? onDisableAlerts() : onEnableAlerts()} />
          <Divider inset={56} />
          <Row iconName="settings" title={pick('系统通知设置', 'System notification settings')} onPress={() => void openAlertSettings()} right={<Icon name="external" size={icon.sm} color={p.onSurfaceVariant} />} />
        </View>
        <SectionTitle>{LANG_TITLE}</SectionTitle>
        <View style={styles.padded}>
          <SegmentedButtons options={LANG_OPTIONS.map((option) => ({ value: option.value, label: option.label() }))} value={lang.choice} onChange={(value) => lang.setChoice(value)} />
        </View>
        <SectionTitle>{pick('版本', 'Version')}</SectionTitle>
        <UpdateCard initial={update} />
        <SectionTitle>{pick('帮助', 'Help')}</SectionTitle>
        <View style={[styles.group, { backgroundColor: p.surfaceContainer }]}>
          <Row iconName="learn" title={pick('使用说明', 'Guide')} onPress={() => open(GUIDE)} right={<Icon name="external" size={icon.sm} color={p.onSurfaceVariant} />} />
          <Divider inset={56} />
          <Row iconName="globe" title={pick('下载 Tailscale', 'Get Tailscale')} onPress={() => open('https://tailscale.com/download/android')} right={<Icon name="external" size={icon.sm} color={p.onSurfaceVariant} />} />
        </View>
        <SectionTitle>{pick('设备管理', 'Devices')}</SectionTitle>
        <View style={[styles.group, styles.groupPadded, { backgroundColor: p.surfaceContainer }]}>
          <Text style={[type.labelLarge, { color: p.onSurfaceVariant }]}>{pick('此手机', 'This phone')}</Text>
          <View style={[styles.row, { gap: space[2] }]}><Input value={name} onChangeText={setName} maxLength={60} accessibilityLabel={pick('此手机设备名', 'This phone name')} style={{ flex: 1 }} /><IconButton name="check" tonal label={pick('保存设备名', 'Save device name')} busy={renaming} disabled={!name.trim() || name.trim() === info?.device?.name} onPress={() => void rename()} /></View>
        </View>
        <View style={styles.padded}>
          <Button label={pick('解除配对', 'Unpair')} variant="danger" onPress={() => Alert.alert(pick('解除配对？', 'Unpair?'), pick('重新连接需要新的配对码。', 'Reconnecting needs a new pairing code.'), [
            { text: pick('取消', 'Cancel'), style: 'cancel' },
            { text: pick('解除配对', 'Unpair'), style: 'destructive', onPress: onUnpair }
          ])} />
        </View>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: space[4], gap: space[2], width: '100%', maxWidth: 640, alignSelf: 'center', paddingBottom: space[6] },
  group: { borderRadius: radius.lg, overflow: 'hidden' },
  groupPadded: { padding: space[4], gap: space[3] },
  padded: { paddingTop: space[1] },
  item: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space[4], paddingHorizontal: space[4], paddingVertical: space[3] },
  itemMain: { flex: 1, minWidth: 0, gap: 2 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: space[2], height: 28, paddingHorizontal: space[3], borderRadius: radius.sm },
  row: { flexDirection: 'row', alignItems: 'center' }
})
