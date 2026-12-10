import { pick } from '../../../src/shared/ui-lang'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { RemoteHttpError } from '../api/client'
import { useRemote } from '../state'
import { Button, Input, Sheet } from '../ui'
import { font, space, usePalette } from '../theme'

export function RenameSheet({ sessionId, initial, visible, onClose }: { sessionId: string; initial: string; visible: boolean; onClose(): void }) {
  const p = usePalette()
  const { client, refresh } = useRemote()
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (visible) { setName(initial); setError(null) }
  }, [initial, visible])
  const save = async () => {
    const next = name.trim()
    if (!next || busy) return
    if (next === initial.trim()) { onClose(); return }
    setBusy(true); setError(null)
    try {
      await client.renameSession(sessionId, next)
      void refresh()
      onClose()
    } catch (err) {
      setError(err instanceof RemoteHttpError ? err.message : pick('改名失败', 'Rename failed'))
    } finally { setBusy(false) }
  }
  return <Sheet visible={visible} onClose={onClose} busy={busy} title={pick('重命名', 'Rename')}>
    <Input autoFocus value={name} onChangeText={setName} maxLength={200} returnKeyType="done" onSubmitEditing={() => void save()} accessibilityLabel={pick('会话名称', 'Session name')} style={{ marginHorizontal: space[5] }} />
    {error ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: space[5], paddingTop: space[2], color: p.error, fontSize: font.sm }}>{error}</Text> : null}
    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space[2], paddingHorizontal: space[5], paddingTop: space[3] }}>
      <Button variant="ghost" label={pick('取消', 'Cancel')} disabled={busy} onPress={onClose} />
      <Button variant="primary" label={pick('保存', 'Save')} accessibilityLabel={pick('保存名称', 'Save name')} busy={busy} disabled={!name.trim()} onPress={() => void save()} />
    </View>
  </Sheet>
}
