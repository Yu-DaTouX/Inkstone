import { pick } from '../../src/shared/ui-lang'
import { forwardRef, useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Modal, Pressable, StyleSheet, Text, TextInput, View, type DimensionValue, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { icon, lineHeight, mono, radius, space, touch, type, usePalette } from './theme'
import { Icon } from './icons'
import { GlyphSpinner, RunDot, useReducedMotion } from './motion'
import type { IconName } from '../../src/renderer/src/icons/sprite'

export const STATUS_TEXT = {
  get run() { return pick('运行中', 'Running') },
  get wait() { return pick('等你回答', 'Needs you') },
  get connecting() { return pick('连接中', 'Connecting') },
  get open() { return pick('已连接', 'Connected') },
  get reconnecting() { return pick('重新连接中', 'Reconnecting') }
}

/** M3 state layer: pressed = 10% of the content color. */
export function ripple(color: string, borderless = false, size?: number) {
  return { color: `${color.slice(0, 7)}1A`, borderless, radius: size }
}

export function IconButton({ name, label, onPress, disabled, busy, primary = false, danger = false, tonal = false, back = false, selected = false }: { name: IconName; label: string; onPress: () => void; disabled?: boolean; busy?: boolean; primary?: boolean; danger?: boolean; tonal?: boolean; back?: boolean; selected?: boolean }) {
  const p = usePalette()
  const filled = primary || danger
  const container = disabled && (filled || tonal) ? `${p.onSurface}1F` : danger ? p.error : primary ? p.primary : tonal || selected ? p.secondaryContainer : 'transparent'
  const fg = disabled ? `${p.onSurface}61` : danger ? p.onError : primary ? p.onPrimary : tonal || selected ? p.onSecondaryContainer : p.onSurfaceVariant
  const glyph = busy ? <GlyphSpinner color={fg} /> : <View style={back ? { transform: [{ rotate: '180deg' }] } : undefined}><Icon name={name} size={icon.md} color={fg} /></View>
  return <View style={styles.iconTarget}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy, selected }} onPress={onPress} disabled={disabled || busy} hitSlop={4} android_ripple={ripple(fg)} style={[styles.iconContainer, { backgroundColor: container }]}>{glyph}</Pressable>
  </View>
}

type Variant = 'secondary' | 'primary' | 'outlined' | 'ghost' | 'danger'

export function Button({
  label,
  onPress,
  variant = 'secondary',
  compact = false,
  disabled,
  busy,
  icon: iconName,
  style,
  accessibilityHint,
  accessibilityLabel
}: {
  label: string
  onPress: () => void
  variant?: Variant
  compact?: boolean
  disabled?: boolean
  busy?: boolean
  icon?: IconName
  style?: StyleProp<ViewStyle>
  accessibilityHint?: string
  accessibilityLabel?: string
}) {
  const p = usePalette()
  const colors = {
    primary: { bg: p.primary, border: 'transparent', fg: p.onPrimary },
    secondary: { bg: p.secondaryContainer, border: 'transparent', fg: p.onSecondaryContainer },
    outlined: { bg: 'transparent', border: p.outline, fg: p.primary },
    ghost: { bg: 'transparent', border: 'transparent', fg: p.primary },
    danger: { bg: 'transparent', border: p.outline, fg: p.error }
  }[variant]
  const off = !!disabled && !busy
  const fg = off ? `${p.onSurface}61` : colors.fg
  const bg = off && colors.bg !== 'transparent' ? `${p.onSurface}1F` : colors.bg
  const border = off && colors.border !== 'transparent' ? `${p.onSurface}1F` : colors.border
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
      accessibilityHint={accessibilityHint}
      disabled={disabled || busy}
      onPress={onPress}
      android_ripple={ripple(colors.fg)}
      style={[styles.button, compact && styles.buttonCompact, variant === 'ghost' && styles.buttonText, { backgroundColor: bg, borderColor: border }, style]}
    >
      <View style={styles.buttonInner}>
        {busy ? <GlyphSpinner color={fg} /> : null}
        <Text numberOfLines={1} style={[type.labelLarge, { color: fg, flexShrink: 1 }]}>{label}</Text>
        {iconName && !busy ? <Icon name={iconName} size={icon.sm} color={fg} /> : null}
      </View>
    </Pressable>
  )
}

export function EmptyState({ children }: { children: ReactNode }) {
  const p = usePalette()
  return <Text style={[type.bodyMedium, styles.empty, { color: p.onSurfaceVariant }]}>{children}</Text>
}

/** M3 small top app bar; the crumb becomes a supporting line under the title. */
export function Header({ title, crumb, subtitle, left, right, background, onTitleLongPress }: { title: string; crumb?: string; subtitle?: ReactNode; left?: ReactNode; right?: ReactNode; background?: string; onTitleLongPress?: () => void }) {
  const p = usePalette()
  const support = crumb ?? subtitle
  return (
    <View style={[styles.header, { backgroundColor: background ?? p.surface }, !left && styles.headerBare]}>
      {left}
      <Pressable disabled={!onTitleLongPress} onLongPress={onTitleLongPress} accessibilityActions={onTitleLongPress ? [{ name: 'longpress', label: pick('重命名会话', 'Rename session') }] : undefined} onAccessibilityAction={onTitleLongPress ? () => onTitleLongPress() : undefined} style={styles.headerMain}>
        <Text numberOfLines={1} style={[support ? type.titleMedium : type.titleLarge, { color: p.onSurface }]} accessibilityRole="header">{title}</Text>
        {support ? <View style={styles.headerSub}>{typeof support === 'string' ? <Text numberOfLines={1} style={[type.bodySmall, { color: p.onSurfaceVariant }]}>{support}</Text> : support}</View> : null}
      </Pressable>
      {right}
    </View>
  )
}

export function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  const p = usePalette()
  return <View style={styles.sectionRow}>
    <Text accessibilityRole="header" style={[type.titleSmall, { color: p.primary }]}>{children}</Text>
    {count !== undefined ? <Text style={[type.labelMedium, { color: p.onSurfaceVariant, fontVariant: ['tabular-nums'] }]}>{count}</Text> : null}
  </View>
}

export function Meta({ children, color, numberOfLines, style }: { children: ReactNode; color?: string; numberOfLines?: number; style?: StyleProp<TextStyle> }) {
  const p = usePalette()
  return <Text numberOfLines={numberOfLines} style={[styles.meta, { color: color ?? p.fgMute }, style]}>{children}</Text>
}

/** M3 filled text field: container + bottom active indicator that thickens and turns primary on focus. */
export const Input = forwardRef<TextInput, TextInputProps & { code?: boolean; inset?: boolean }>(function Input({ code = false, inset: _inset, style, onFocus, onBlur, ...props }, ref) {
  const p = usePalette()
  const [focused, setFocused] = useState(false)
  return <TextInput
    ref={ref}
    disableFullscreenUI
    placeholderTextColor={p.onSurfaceVariant}
    cursorColor={p.primary}
    selectionColor={`${p.primary}55`}
    {...props}
    onFocus={(event) => { setFocused(true); onFocus?.(event) }}
    onBlur={(event) => { setFocused(false); onBlur?.(event) }}
    style={[styles.input, { backgroundColor: p.surfaceContainerHighest, borderBottomColor: focused ? p.primary : p.onSurfaceVariant, borderBottomWidth: focused ? 2 : 1, color: p.onSurface }, code && styles.inputCode, style]}
  />
})

export type ActivityState = 'run' | 'wait' | 'done' | 'fail' | 'stop' | 'offline'

export function ActivityLine({ state, text, meta }: { state: ActivityState; text: string; meta?: string }) {
  const p = usePalette()
  const color = { run: p.primary, wait: p.warn, done: p.ok, fail: p.error, stop: p.fgMute, offline: p.warn }[state]
  const glyph: Record<Exclude<ActivityState, 'run'>, IconName> = { wait: 'bell', done: 'check', fail: 'alert-circle', stop: 'stop', offline: 'alert-circle' }
  return <View style={styles.activityLine}>
    {state === 'run' ? <GlyphSpinner color={color} /> : <View accessibilityElementsHidden importantForAccessibility="no"><Icon name={glyph[state]} size={16} color={color} /></View>}
    <Text accessibilityLiveRegion={state === 'run' || state === 'wait' ? 'polite' : 'none'} numberOfLines={1} style={[type.bodyMedium, styles.activityText, { color: state === 'run' || state === 'done' ? p.onSurfaceVariant : color }]}>{text}</Text>
    {meta ? <Text numberOfLines={1} style={[styles.meta, { color: p.fgMute }]}>{meta}</Text> : null}
  </View>
}

export function StatusDot({ color, label }: { color: string; label?: string }) {
  return <View accessibilityLabel={label} style={[styles.dot, { backgroundColor: color }]} />
}

type CardVariant = 'filled' | 'elevated' | 'outlined'

export function Card({ variant = 'filled', children, style, onPress, onLongPress, accessibilityLabel, accessibilityHint, selected }: { variant?: CardVariant; children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; onLongPress?: () => void; accessibilityLabel?: string; accessibilityHint?: string; selected?: boolean }) {
  const p = usePalette()
  const look = {
    filled: { backgroundColor: p.surfaceContainerHighest },
    elevated: { backgroundColor: p.surfaceContainerLow, elevation: 1, shadowColor: '#000' },
    outlined: { backgroundColor: p.surface, borderWidth: 1, borderColor: p.outlineVariant }
  }[variant]
  if (!onPress && !onLongPress) return <View style={[styles.card, look, style]}>{children}</View>
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityHint={accessibilityHint} accessibilityState={selected === undefined ? undefined : { selected }} onPress={onPress} onLongPress={onLongPress} android_ripple={ripple(p.onSurface)} style={[styles.card, look, style]}>{children}</Pressable>
}

/** M3 assist / filter chip (8dp corners, 32dp tall inside a 48dp touch target). */
export function Chip({ label, selected = false, icon: iconName, bare = false, onPress, disabled, accessibilityLabel, accessibilityRole = 'button', tone, maxWidth }: { label: string; selected?: boolean; icon?: IconName; bare?: boolean; onPress?: () => void; disabled?: boolean; accessibilityLabel?: string; accessibilityRole?: 'button' | 'switch' | 'radio'; tone?: string; maxWidth?: DimensionValue }) {
  const p = usePalette()
  const fg = disabled ? `${p.onSurface}61` : selected ? p.onSecondaryContainer : tone ?? p.onSurfaceVariant
  const state = accessibilityRole === 'button' ? { selected, disabled: !!disabled } : { checked: selected, disabled: !!disabled }
  return <View style={[styles.chipTarget, maxWidth !== undefined ? { maxWidth } : null]}>
    <Pressable accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel ?? label} accessibilityState={state} disabled={disabled || !onPress} onPress={onPress} hitSlop={8} android_ripple={ripple(fg)} style={[styles.chip, { backgroundColor: selected ? p.secondaryContainer : 'transparent', borderColor: selected ? 'transparent' : p.outlineVariant }]}>
      {bare ? null : selected && !iconName ? <Icon name="check" size={icon.sm} color={fg} /> : iconName ? <Icon name={iconName} size={icon.sm} color={tone && !selected ? tone : fg} /> : null}
      <Text numberOfLines={1} style={[type.labelLarge, { color: fg, flexShrink: 1 }]}>{label}</Text>
    </Pressable>
  </View>
}

export function SegmentedButtons<T extends string>({ options, value, onChange, disabled }: { options: Array<{ value: T; label: string }>; value: T; onChange: (value: T) => void; disabled?: boolean }) {
  const p = usePalette()
  return <View accessibilityRole="radiogroup" style={[styles.segments, { borderColor: p.outline }]}>
    {options.map((option, index) => {
      const on = option.value === value
      const fg = disabled ? `${p.onSurface}61` : on ? p.onSecondaryContainer : p.onSurface
      return <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: !!disabled }} accessibilityLabel={option.label} disabled={disabled} onPress={() => onChange(option.value)} android_ripple={ripple(fg)} style={[styles.segment, index > 0 && { borderLeftWidth: 1, borderLeftColor: p.outline }, { backgroundColor: on ? p.secondaryContainer : 'transparent' }]}>
        {on ? <Icon name="check" size={icon.sm} color={fg} /> : null}
        <Text numberOfLines={1} style={[type.labelLarge, { color: fg, flexShrink: 1 }]}>{option.label}</Text>
      </Pressable>
    })}
  </View>
}

/** M3 switch: 52×32 track, 16dp thumb off → 24dp on. */
export function Switch({ value, onValueChange, disabled, accessibilityLabel }: { value: boolean; onValueChange: (value: boolean) => void; disabled?: boolean; accessibilityLabel?: string }) {
  const p = usePalette()
  const reduced = useReducedMotion()
  const anim = useRef(new Animated.Value(value ? 1 : 0)).current
  useEffect(() => {
    Animated.timing(anim, { toValue: value ? 1 : 0, duration: reduced ? 1 : 150, easing: Easing.bezier(0.2, 0, 0, 1), useNativeDriver: false }).start()
  }, [anim, reduced, value])
  const size = anim.interpolate({ inputRange: [0, 1], outputRange: [16, 24] })
  return <Pressable accessibilityRole="switch" accessibilityLabel={accessibilityLabel} accessibilityState={{ checked: value, disabled: !!disabled }} disabled={disabled} onPress={() => onValueChange(!value)} style={[styles.switchTarget, { opacity: disabled ? 0.38 : 1 }]}>
    <View style={[styles.switchTrack, { backgroundColor: value ? p.primary : p.surfaceContainerHighest, borderColor: value ? p.primary : p.outline }]}>
      <Animated.View style={{ width: size, height: size, borderRadius: 12, backgroundColor: value ? p.onPrimary : p.outline, transform: [{ translateX: anim.interpolate({ inputRange: [0, 1], outputRange: [6, 22] }) }] }} />
    </View>
  </Pressable>
}

/** M3 extended FAB (16dp corners, primary container). */
export function Fab({ icon: iconName, label, onPress, disabled, busy, style }: { icon: IconName; label?: string; onPress: () => void; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle> }) {
  const p = usePalette()
  const fg = disabled ? `${p.onSurface}61` : p.onPrimaryContainer
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }} disabled={disabled || busy} onPress={onPress} android_ripple={ripple(fg)} style={[styles.fab, label ? styles.fabExtended : null, { backgroundColor: disabled ? p.surfaceContainerHigh : p.primaryContainer }, style]}>
    {busy ? <GlyphSpinner color={fg} /> : <Icon name={iconName} size={icon.md} color={fg} />}
    {label ? <Text style={[type.labelLarge, { color: fg }]}>{label}</Text> : null}
  </Pressable>
}

export function Divider({ inset = 0 }: { inset?: number }) {
  const p = usePalette()
  return <View style={{ height: StyleSheet.hairlineWidth * 2, marginLeft: inset, backgroundColor: p.outlineVariant }} />
}

/** M3 modal bottom sheet: scrim, 28dp top corners, drag handle, optional title row. */
export function Sheet({ visible, onClose, title, right, busy = false, height, maxHeight, closeLabel, children }: { visible: boolean; onClose: () => void; title?: string; right?: ReactNode; busy?: boolean; height?: number; maxHeight?: number; closeLabel?: string; children: ReactNode }) {
  const p = usePalette()
  const reduced = useReducedMotion()
  const enter = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!visible) { enter.setValue(0); return }
    Animated.timing(enter, { toValue: 1, duration: reduced ? 1 : 250, easing: Easing.bezier(0.05, 0.7, 0.1, 1), useNativeDriver: true }).start()
  }, [enter, reduced, visible])
  const close = () => { if (!busy) onClose() }
  return <Modal visible={visible} transparent animationType="none" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
    <View style={styles.sheetRoot}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.32)', opacity: enter }]}>
        <Pressable accessibilityLabel={closeLabel ?? pick('关闭', 'Close')} onPress={close} style={StyleSheet.absoluteFill} />
      </Animated.View>
      <Animated.View style={[styles.sheetFrame, height ? { height } : null, maxHeight ? { maxHeight } : null, { transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [80, 0] }) }] }]}>
        <SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.sheet, height ? { flex: 1 } : null, { backgroundColor: p.surfaceContainerLow }]}>
          <View style={styles.handleRow}><View style={[styles.handle, { backgroundColor: p.onSurfaceVariant }]} /></View>
          {title || right ? <View style={styles.sheetHead}>
            {title ? <Text accessibilityRole="header" numberOfLines={1} style={[type.titleLarge, styles.sheetTitle, { color: p.onSurface }]}>{title}</Text> : <View style={{ flex: 1 }} />}
            {busy ? <RunDot label={pick('处理中', 'Working')} /> : right}
          </View> : null}
          {children}
        </SafeAreaView>
      </Animated.View>
    </View>
  </Modal>
}

const styles = StyleSheet.create({
  iconTarget: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
  iconContainer: { width: 40, height: 40, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 40, paddingHorizontal: space[5], borderRadius: radius.full, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', marginVertical: 4 },
  buttonCompact: { minHeight: 32, paddingHorizontal: space[4] },
  buttonText: { paddingHorizontal: space[3] },
  buttonInner: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  empty: { paddingVertical: space[4], paddingHorizontal: space[4], textAlign: 'center' },
  header: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: space[1], paddingHorizontal: space[1] },
  headerBare: { paddingLeft: space[4] },
  headerMain: { flex: 1, minWidth: 0, paddingHorizontal: space[1] },
  headerSub: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  sectionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space[3], paddingHorizontal: space[4], minHeight: 40 },
  meta: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  input: { minHeight: 56, borderTopLeftRadius: radius.xs, borderTopRightRadius: radius.xs, paddingHorizontal: space[4], paddingVertical: space[3], fontSize: 16 },
  inputCode: { fontFamily: mono },
  activityLine: { minHeight: lineHeight.row, flexDirection: 'row', alignItems: 'center', gap: space[2] },
  activityText: { flex: 1, minWidth: 0 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  card: { borderRadius: radius.md, overflow: 'hidden' },
  chipTarget: { minHeight: touch.min, justifyContent: 'center', flexShrink: 1, minWidth: 0 },
  chip: { height: 32, borderRadius: radius.sm, borderWidth: 1, overflow: 'hidden', minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: space[2], paddingHorizontal: space[3] },
  segments: { flexDirection: 'row', borderWidth: 1, borderRadius: radius.full, overflow: 'hidden', minHeight: 40 },
  segment: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[2], paddingHorizontal: space[3], minHeight: 40 },
  switchTarget: { minWidth: touch.min, minHeight: touch.min, alignItems: 'center', justifyContent: 'center' },
  switchTrack: { width: 52, height: 32, borderRadius: 16, borderWidth: 2, justifyContent: 'center' },
  fab: { minWidth: 56, height: 56, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: space[3], overflow: 'hidden', elevation: 3, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 3 } },
  fabExtended: { paddingLeft: space[4], paddingRight: space[5] },
  sheetRoot: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  sheetFrame: { width: '100%', maxWidth: 640 },
  sheet: { borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingBottom: space[3], overflow: 'hidden' },
  handleRow: { alignItems: 'center', paddingTop: 22, paddingBottom: space[2] },
  handle: { width: 32, height: 4, borderRadius: 2, opacity: 0.4 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingLeft: space[5], paddingRight: space[2] },
  sheetTitle: { flex: 1 }
})
