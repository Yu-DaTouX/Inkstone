import { useState, type ReactElement } from 'react'
import type { MarketSourcesConfig } from '../../../../shared/market'
import { DEFAULT_GITHUB_SKILL_REPOS } from '../../../../shared/market-curated'
import { Button } from '../../ui-coss/button'
import { Input } from '../../ui-coss/input'
import { Switch } from '../../ui-coss/switch'
import { marketText } from './market-text'

export interface MarketSourcesPanelProps {
  lang: string
  config: MarketSourcesConfig
  onSave: (next: MarketSourcesConfig) => Promise<void>
}

export function MarketSourcesPanel({ lang, config, onSave }: MarketSourcesPanelProps): ReactElement {
  const txt = marketText(lang)
  const [repoInput, setRepoInput] = useState('')
  const [catalogUrl, setCatalogUrl] = useState('')
  const [catalogLabel, setCatalogLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const save = async (next: MarketSourcesConfig): Promise<void> => {
    setBusy(true)
    setNote('')
    try {
      await onSave(next)
      setNote(txt.savedSources)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const addRepo = (): void => {
    const clean = repoInput.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(clean)) return
    if (config.githubSkillRepos.includes(clean)) return
    setRepoInput('')
    void save({ ...config, githubSkillRepos: [...config.githubSkillRepos, clean] })
  }

  const addCatalog = (): void => {
    const url = catalogUrl.trim()
    if (!/^https:\/\/[^\s]{4,400}$/.test(url)) return
    let host = 'custom'
    try { host = new URL(url).hostname } catch {}
    const id = `${host.replace(/[^a-z0-9.-]/gi, '-')}-${Date.now().toString(36)}`
    const label = catalogLabel.trim() || host
    setCatalogUrl('')
    setCatalogLabel('')
    void save({
      ...config,
      customCatalogs: [...config.customCatalogs, { id, url, label, enabled: true }]
    })
  }

  return (
    <div className="market-sources-card" data-testid="market-sources-panel">
      <p className="market-detail-text">{txt.sourcesIntro}</p>

      <div className="market-source-row">
        <div>
          <div className="market-card-title">{lang === 'en-US' ? 'Inkstone Official Catalog' : '砚官方插件目录'}</div>
          <div className="market-card-sub">{lang === 'en-US' ? 'Bundled plugins, Minecraft mod kit, Hermes & CodeGraph' : '随包插件、Minecraft 模组开发、Hermes 配套与 CodeGraph'}</div>
        </div>
        <Switch checked={config.enableOfficial} disabled={busy} onCheckedChange={(v) => void save({ ...config, enableOfficial: v })} />
      </div>

      <div className="market-source-row">
        <div>
          <div className="market-card-title">MCP Registry</div>
          <div className="market-card-sub">registry.modelcontextprotocol.io</div>
        </div>
        <Switch checked={config.enableMcpRegistry} disabled={busy} onCheckedChange={(v) => void save({ ...config, enableMcpRegistry: v })} />
      </div>

      <div className="market-source-row">
        <div>
          <div className="market-card-title">npm · pi-package</div>
          <div className="market-card-sub">{lang === 'en-US' ? 'Community pi packages with automatic Inkstone compatibility grading' : '社区 pi 扩展包，自动执行砚兼容性分级与过滤适配'}</div>
        </div>
        <Switch checked={config.enableNpmPi} disabled={busy} onCheckedChange={(v) => void save({ ...config, enableNpmPi: v })} />
      </div>

      <div className="market-source-row">
        <div>
          <div className="market-card-title">GitHub Skill</div>
          <div className="market-card-sub">{lang === 'en-US' ? 'Search SKILL.md repositories pinned by commit & blob SHA' : '检索含 SKILL.md 的 GitHub Skill 仓库（锁定提交与逐文件哈希校验）'}</div>
        </div>
        <Switch checked={config.enableGithubSkills} disabled={busy} onCheckedChange={(v) => void save({ ...config, enableGithubSkills: v })} />
      </div>

      <div className="market-detail-section">
        <div className="market-card-top">
          <div className="market-detail-label">{lang === 'en-US' ? 'GitHub Skill Repositories' : '已订阅 GitHub Skill 仓库'}</div>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void save({
              ...config,
              enableGithubSkills: true,
              githubSkillRepos: [...new Set([...DEFAULT_GITHUB_SKILL_REPOS.map((r) => r.repo), ...config.githubSkillRepos])]
            })}
          >
            {lang === 'en-US' ? 'Restore Recommended' : '一键恢复推荐仓库'}
          </Button>
        </div>
        <div className="market-tag-list">
          {config.githubSkillRepos.map((repo) => {
            const info = DEFAULT_GITHUB_SKILL_REPOS.find((item) => item.repo.toLowerCase() === repo.toLowerCase())
            return (
              <span key={repo} className="market-source-chip" title={info ? (lang === 'en-US' ? info.descEn : info.desc) : repo}>
                {repo}
                <button
                  type="button"
                  className="market-pill"
                  style={{ padding: '0 5px', fontSize: 10 }}
                  disabled={busy}
                  onClick={() => void save({ ...config, githubSkillRepos: config.githubSkillRepos.filter((item) => item !== repo) })}
                >
                  ×
                </button>
              </span>
            )
          })}
        </div>
        <form className="market-inline-form" onSubmit={(e) => { e.preventDefault(); addRepo() }}>
          <Input size="sm" value={repoInput} onValueChange={setRepoInput} placeholder={txt.addRepoPlaceholder} className="market-search-input" />
          <Button type="submit" size="sm" variant="outline" disabled={busy || !repoInput.trim()}>{txt.addBtn}</Button>
        </form>
      </div>

      <div className="market-detail-section">
        <div className="market-detail-label">{lang === 'en-US' ? 'Custom HTTPS Catalog JSON' : '自定义远程目录源（HTTPS JSON）'}</div>
        {config.customCatalogs.map((entry) => (
          <div key={entry.id} className="market-source-row">
            <div>
              <div className="market-card-title">{entry.label}</div>
              <div className="market-card-sub">{entry.url}</div>
            </div>
            <div className="market-actions-row">
              <Switch
                checked={entry.enabled}
                disabled={busy}
                onCheckedChange={(v) => void save({
                  ...config,
                  customCatalogs: config.customCatalogs.map((item) => item.id === entry.id ? { ...item, enabled: v } : item)
                })}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void save({ ...config, customCatalogs: config.customCatalogs.filter((item) => item.id !== entry.id) })}
              >
                {txt.deleteBtn}
              </Button>
            </div>
          </div>
        ))}
        <form className="market-inline-form" onSubmit={(e) => { e.preventDefault(); addCatalog() }}>
          <Input size="sm" value={catalogLabel} onValueChange={setCatalogLabel} placeholder={lang === 'en-US' ? 'Label' : '名称'} style={{ width: 120 }} />
          <Input size="sm" value={catalogUrl} onValueChange={setCatalogUrl} placeholder={txt.addCatalogPlaceholder} className="market-search-input" />
          <Button type="submit" size="sm" variant="outline" disabled={busy || !catalogUrl.trim()}>{txt.addBtn}</Button>
        </form>
      </div>

      {note ? <div className="market-notice" data-tone="ok">{note}</div> : null}
    </div>
  )
}
