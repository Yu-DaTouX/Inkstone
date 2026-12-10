import { useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Icon } from '../icons'
import { font, mono, radius, space, type, usePalette } from '../theme'

export function Section({ title, value, children, initiallyOpen = true }: { title: string; value?: ReactNode; children: ReactNode; initiallyOpen?: boolean }) {
  const p = usePalette()
  const [open, setOpen] = useState(initiallyOpen)
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={title} onPress={() => setOpen(!open)} android_ripple={{ color: `${p.onSurface}1A` }} style={styles.head}>
      <Text style={[type.titleSmall, styles.title, { color: p.primary }]}>{title}</Text>
      {typeof value === 'string' ? <Text style={[styles.value, { color: p.onSurfaceVariant }]}>{value}</Text> : value}
      <View style={{ transform: [{ rotate: open ? '-90deg' : '90deg' }] }}><Icon name="chevron-right" size={18} color={p.onSurfaceVariant} /></View>
    </Pressable>
    {open ? <View style={styles.body}>{children}</View> : null}
  </View>
}

const styles = StyleSheet.create({
  head: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space[2], marginTop: space[2], marginHorizontal: -space[3], paddingHorizontal: space[3], borderRadius: radius.full, overflow: 'hidden' },
  title: { flex: 1, minWidth: 0 },
  value: { fontSize: font.xs, fontFamily: mono, fontVariant: ['tabular-nums'] },
  body: { gap: 2 }
})
