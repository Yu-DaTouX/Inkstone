import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { PiPackageComponentItem, PiPackageComponentsView } from '../../../../../shared/pi-custom'
import type { PiAdaptFilter } from '../../../../../shared/pi-package-compat'
import { useI18n } from '../../../i18n'
import { Button } from '../coss/kit'
import { Done, Warn } from './rows'
import './pi-custom.css'

const CATEGORIES: ReadonlyArray<PiPackageComponentItem['category']> = ['extensions', 'skills', 'prompts', 'themes']

function categoryLabel(cat: PiPackageComponentItem['category'], en: boolean): string {
  switch (cat) {
    case 'extensions': return en ? 'Extensions' : '扩展 (extensions)'
    case 'skills': return en ? 'Skills' : 'Skill (skills)'
    case 'prompts': return en ? 'Prompt Templates' : '提示词模板 (prompts)'
    case 'themes': return en ? 'Themes' : '主题 (themes)'
  }
}

export function PiPackageTrimmer({
  source,
  scope,
  cwd,
  onSaved
}: {
  source: string
  scope: 'user' | 'project'
  cwd: string
  onSaved?: () => Promise<void> | void
}): ReactElement {
  const { lang } = useI18n()
  const en = lang === 'en-US'
  const [view, setView] = useState<PiPackageComponentsView | null>(null)
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const next = await window.yan.piCustom.packageComponents(source, scope, cwd)
      setView(next)
      if (!next.ok) {
        setError(next.error ?? (en ? 'Failed to inspect package components' : '读取包内组件失败'))
      } else {
        const init: Record<string, boolean> = {}
        for (const item of next.items) init[`${item.category}:${item.path}`] = item.enabled
        setSelected(init)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [source, scope, cwd, en])

  useEffect(() => {
    void load()
  }, [load])

  const grouped = useMemo(() => {
    const map = new Map<PiPackageComponentItem['category'], PiPackageComponentItem[]>()
    for (const item of view?.items ?? []) {
      const list = map.get(item.category) ?? []
      list.push(item)
      map.set(item.category, list)
    }
    return CATEGORIES.map((cat) => ({ cat, items: map.get(cat) ?? [] })).filter((g) => g.items.length > 0)
  }, [view])

  const toggleAllIn = (items: readonly PiPackageComponentItem[], value: boolean): void => {
    setSelected((prev) => {
      const next = { ...prev }
      for (const it of items) next[`${it.category}:${it.path}`] = value
      return next
    })
  }

  const save = async (): Promise<void> => {
    if (!view || !view.ok) return
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const allEnabled = view.items.every((it) => selected[`${it.category}:${it.path}`] !== false)
      const filter: PiAdaptFilter = { source }
      if (!allEnabled) {
        for (const g of grouped) {
          const picked = g.items
            .filter((it) => selected[`${it.category}:${it.path}`] !== false)
            .map((it) => it.path)
          if (picked.length < g.items.length) {
            filter[g.cat] = picked
          }
        }
      }
      const res = await window.yan.piCustom.savePackageComponents({
        source,
        scope,
        cwd,
        filter,
        collapseToString: allEnabled
      })
      if (!res.ok) {
        setError(res.error ?? (en ? 'Failed to save filter' : '保存失败'))
      } else {
        setNotice(res.message ?? (en ? 'Saved.' : '已保存。'))
        await load()
        await onSaved?.()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="pi-trimmer"><span className="pi-custom-row-sub">{en ? 'Scanning package components...' : '正在扫描包内组件…'}</span></div>
  }
  if (!view || !view.ok) {
    return <div className="pi-trimmer"><Warn>{error || (en ? 'Could not inspect package.' : '无法读取该包目录。')}</Warn></div>
  }
  if (grouped.length === 0) {
    return <div className="pi-trimmer"><span className="pi-custom-row-sub">{en ? 'No filterable extensions, skills, prompts, or themes discovered in this package.' : '该包内未扫描到可单独裁剪的扩展、Skill、模板或主题文件。'}</span></div>
  }

  return (
    <div className="pi-trimmer" data-testid="pi-package-trimmer">
      {grouped.map(({ cat, items }) => {
        const enabledCount = items.filter((it) => selected[`${it.category}:${it.path}`] !== false).length
        return (
          <div key={cat} className="pi-trimmer-group">
            <div className="pi-trimmer-group-head">
              <span>{categoryLabel(cat, en)} ({enabledCount}/{items.length})</span>
              <span className="pi-custom-row-actions">
                <Button type="button" variant="ghost" size="xs" onClick={() => toggleAllIn(items, true)}>
                  {en ? 'All' : '全选'}
                </Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => toggleAllIn(items, false)}>
                  {en ? 'None' : '清空'}
                </Button>
              </span>
            </div>
            <div className="pi-trimmer-checks">
              {items.map((it) => {
                const key = `${it.category}:${it.path}`
                const checked = selected[key] !== false
                return (
                  <label key={key} className="pi-trimmer-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => setSelected((prev) => ({ ...prev, [key]: e.target.checked }))}
                    />
                    <span>{it.name}</span>
                    <span className="pi-trimmer-path">{it.path}</span>
                  </label>
                )
              })}
            </div>
          </div>
        )
      })}

      {notice ? <Done>{notice}</Done> : null}
      {error ? <Warn>{error}</Warn> : null}

      <div className="pi-trimmer-foot">
        <span className="pi-custom-row-sub font-mono" title={view.settingsPath}>
          {en ? 'Writes pi native packages filter to settings.json' : '写入 pi 原生 settings.json 的 packages 过滤数组'}
        </span>
        <Button type="button" size="sm" loading={saving} disabled={saving} onClick={() => void save()} data-testid="pi-trimmer-save">
          {en ? 'Save Component Filter' : '保存组件裁剪'}
        </Button>
      </div>
    </div>
  )
}
