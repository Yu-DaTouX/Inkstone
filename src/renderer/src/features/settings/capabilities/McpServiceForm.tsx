import { useState } from 'react'
import { useI18n } from '../../../i18n'
import type { McpSettingsMutation, McpSettingsScope, McpSettingsSnapshot } from '../../../../../shared/mcp-settings'
import { Button, Input, SettingsSegmented, SettingsSubLine } from '../coss/kit'
import { mcpServicesText } from './mcp-services-text'
import { TextBox, Warn } from './rows'

export function McpServiceForm({ snapshot, initialScope, onSave, onCancel, busy }: { snapshot: McpSettingsSnapshot; initialScope: McpSettingsScope; onSave(input: McpSettingsMutation): Promise<void>; onCancel(): void; busy: boolean }) {
  const { lang } = useI18n()
  const text = mcpServicesText(lang)
  const [name, setName] = useState('')
  const [scope, setScope] = useState<McpSettingsScope>(snapshot.project && snapshot.projectTrusted ? initialScope : 'global')
  const [transport, setTransport] = useState<'local' | 'remote'>('local')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [url, setUrl] = useState('')
  const [env, setEnv] = useState('')
  const [error, setError] = useState('')
  const ready = !busy && !!name.trim() && !!(transport === 'local' ? command.trim() : url.trim())
  const save = async (): Promise<void> => {
    setError('')
    let variables: Record<string, string> | undefined
    if (env.trim()) {
      try {
        const parsed: unknown = JSON.parse(env)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.values(parsed).every((value) => typeof value === 'string')) throw new Error()
        variables = parsed as Record<string, string>
      } catch { setError(text.envInvalid); return }
    }
    await onSave({ action: 'add', scope, context: snapshot.context, revision: snapshot.revision, name: name.trim(), config: {
      ...(transport === 'local' ? { command: command.trim(), args: args.split(/\r?\n/).filter((arg) => arg.length > 0) } : { url: url.trim() }),
      ...(variables ? { env: variables } : {})
    } })
  }
  return <form className="flex flex-col gap-3 border-border border-b bg-muted/30 px-4 py-3" data-friction-private="" data-testid="mcp-service-form" aria-label={text.add}
    onSubmit={(event) => { event.preventDefault(); if (ready) void save() }}>
    <SettingsSubLine label={text.name} fill control={<Input size="sm" aria-label={text.name} value={name} onValueChange={setName} disabled={busy} autoFocus />} />
    {snapshot.project && snapshot.projectTrusted ? <SettingsSubLine label={text.scope} fill control={<SettingsSegmented label={text.scope} value={scope} onChange={setScope} disabled={busy} options={[
      { value: 'global', label: text.allSessions },
      { value: 'project', label: text.projectOnly }
    ]} />} /> : null}
    <SettingsSubLine label={text.transport} fill control={<SettingsSegmented label={text.transport} value={transport} onChange={setTransport} disabled={busy} options={[{ value: 'local', label: text.local }, { value: 'remote', label: text.remote }]} />} />
    {transport === 'local' ? <>
      <SettingsSubLine label={text.command} fill control={<Input size="sm" aria-label={text.command} value={command} onValueChange={setCommand} disabled={busy} className="font-mono" />} />
      <SettingsSubLine label={text.args} fill control={<TextBox label={text.args} value={args} onChange={setArgs} disabled={busy} />} />
    </> : <SettingsSubLine label={text.url} fill control={<Input size="sm" aria-label={text.url} value={url} onValueChange={setUrl} disabled={busy} placeholder="https://" />} />}
    <SettingsSubLine label={text.env} fill control={<TextBox label={text.env} value={env} onChange={setEnv} disabled={busy} rows={2} placeholder='{"KEY": "value"}' />} />
    {error ? <Warn>{error}</Warn> : null}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>{text.cancel}</Button>
      <Button type="submit" size="sm" disabled={!ready} loading={busy}>{text.save}</Button>
    </div>
  </form>
}
