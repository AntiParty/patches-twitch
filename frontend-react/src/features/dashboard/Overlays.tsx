/*
 * Stream Overlays tab. Configure the OBS overlay (theme, accent color, layout,
 * field visibility), copy the token URL, regenerate the token. Ported from the
 * legacy overlays view + its inline JS. Config auto-saves on change.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card } from '@/components/cards/Card'
import { Button } from '@/components/buttons/Button'
import { Input } from '@/components/forms/Input'
import { Select } from '@/components/forms/Select'
import { useToast } from '@/hooks/useToast'
import { useConfirm } from '@/hooks/useConfirm'
import { ApiError } from '@/api/errors'
import { overlayApi, OVERLAY_THEMES, OVERLAY_LAYOUTS } from '@/api/overlay'
import type { OverlayConfigInput } from '@/types/overlay'
import styles from './Overlays.module.css'

const DEFAULT_CONFIG: OverlayConfigInput = {
  theme: 'minimal',
  primaryColor: '#e62038',
  layoutMode: 'compact',
  visibility: { hideName: false, hideRank: false, hideScore: false, hideSession: false },
}

const PRESETS = [
  { label: 'Full', visibility: { hideName: false, hideRank: false, hideScore: false, hideSession: false } },
  { label: 'Rank + RS', visibility: { hideName: true, hideRank: false, hideScore: false, hideSession: true } },
  { label: 'Rank only', visibility: { hideName: true, hideRank: false, hideScore: true, hideSession: true } },
] as const

export function Overlays() {
  const toast = useToast()
  const confirm = useConfirm()

  const [token, setToken] = useState('')
  const [config, setConfig] = useState<OverlayConfigInput>(DEFAULT_CONFIG)
  const [initialized, setInitialized] = useState(false)
  const [saveStatus, setSaveStatus] = useState('')

  const tokenQuery = useQuery({ queryKey: ['overlay', 'token'], queryFn: overlayApi.getToken })
  useEffect(() => {
    if (tokenQuery.data?.token) setToken(tokenQuery.data.token)
  }, [tokenQuery.data])

  const configQuery = useQuery({
    queryKey: ['overlay', 'config', token],
    queryFn: () => overlayApi.getConfig(token),
    enabled: !!token,
  })

  // Hydrate the form once config loads.
  useEffect(() => {
    if (initialized || !configQuery.data) return
    const c = configQuery.data
    setConfig({
      theme: c.theme || 'minimal',
      primaryColor: c.primaryColor || '#e62038',
      layoutMode: c.layout?.mode || 'compact',
      visibility: {
        hideName: !!c.layout?.visibility?.hideName,
        hideRank: !!c.layout?.visibility?.hideRank,
        hideScore: !!c.layout?.visibility?.hideScore,
        hideSession: !!c.layout?.visibility?.hideSession,
        hideLastGame: !!c.layout?.visibility?.hideLastGame,
      },
    })
    setInitialized(true)
  }, [initialized, configQuery.data])

  const save = useMutation({ mutationFn: overlayApi.saveConfig, scope: { id: 'overlay-config' } })
  const saveVersion = useRef(0)
  const colorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(colorTimer.current), [])
  useEffect(() => {
    if (saveStatus !== 'saved') return
    const timer = setTimeout(() => setSaveStatus(''), 2000)
    return () => clearTimeout(timer)
  }, [saveStatus])

  // Serialize saves so quick changes reach OBS in the same order.
  const persist = async (next: OverlayConfigInput) => {
    clearTimeout(colorTimer.current)
    const version = ++saveVersion.current
    setConfig(next)
    setSaveStatus('Saving…')
    try {
      await save.mutateAsync(next)
      if (version === saveVersion.current) setSaveStatus('saved')
    } catch (err) {
      if (version !== saveVersion.current) return
      setSaveStatus('Not saved')
      toast.error(err instanceof ApiError ? err.message : 'Failed to save overlay config')
    }
  }

  const regenerate = useMutation({ mutationFn: overlayApi.regenerateToken })
  const handleRegenerate = async () => {
    const ok = await confirm({
      title: 'Regenerate Token',
      body: 'Regenerating a new token will break your existing overlay links. Continue?',
      confirmLabel: 'Regenerate',
      danger: true,
    })
    if (!ok) return
    try {
      const res = await regenerate.mutateAsync()
      setToken(res.token)
      toast.success('New overlay token generated!')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to regenerate token')
    }
  }

  const overlayUrl = useMemo(() => {
    if (!token) return ''
    return `${window.location.origin}/overlays/${config.theme}.html?token=${token}`
  }, [token, config.theme])

  const cleanRank = config.theme === 'clean-rank'
  const { hideName, hideRank, hideScore, hideSession } = config.visibility
  const emptyPreview = cleanRank && hideName && hideRank && hideScore && hideSession
  const preview = useRef<HTMLIFrameElement>(null)
  const previewUrl = cleanRank
    ? '/overlays/clean-rank.html?preview=true'
    : overlayUrl ? `${overlayUrl}&preview=true` : 'about:blank'
  const updatePreview = useCallback(() => {
    if (!cleanRank) return
    preview.current?.contentWindow?.postMessage({
      type: 'clean-rank-preview',
      config: {
        primaryColor: config.primaryColor,
        layout: { mode: config.layoutMode, visibility: config.visibility },
      },
    }, window.location.origin)
  }, [cleanRank, config])
  useEffect(updatePreview, [updatePreview])

  const copyUrl = async () => {
    if (!overlayUrl) return
    await navigator.clipboard.writeText(overlayUrl)
    toast.success('Overlay URL copied')
  }

  const setVisibility = (key: keyof OverlayConfigInput['visibility'], value: boolean) =>
    persist({ ...config, visibility: { ...config.visibility, [key]: value } })

  return (
    <>
      <PageHeader
        title="Stream Overlays"
        actions={
          <Button variant="ghost" icon="fas fa-sync" onClick={handleRegenerate} loading={regenerate.isPending}>
            Regenerate Token
          </Button>
        }
      />

      <Card title="Overlay Setup">
        {/* URL */}
        <div style={{ marginTop: 12 }}>
          <label htmlFor="overlay-url" className={styles.label}>Private OBS URL</label>
          <div className={styles.urlRow}>
            <Input id="overlay-url" type="password" readOnly value={overlayUrl} placeholder={token ? '' : 'Loading token…'} style={{ flex: 1 }} />
            <Button icon="fas fa-copy" onClick={copyUrl} aria-label="Copy URL" />
            <Button
              variant="ghost"
              icon="fas fa-external-link-alt"
              onClick={() => overlayUrl && window.open(overlayUrl, '_blank')}
              aria-label="Open overlay"
            />
          </div>
        </div>

        {/* Preview */}
        <div style={{ marginTop: 16 }}>
          <div className={styles.previewHead}>
            <label className={styles.label} style={{ margin: 0 }}>
              {cleanRank ? 'Sample preview' : 'Live Preview'}
            </label>
            {cleanRank && (
              <div className={styles.presets} role="group" aria-label="Field presets">
                {PRESETS.map(({ label, visibility }) => (
                  <button key={label} type="button"
                    aria-pressed={Object.entries(visibility).every(([key, hidden]) =>
                      !!config.visibility[key as keyof typeof visibility] === hidden)}
                    onClick={() => persist({ ...config, visibility: { ...config.visibility, ...visibility } })}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={`${styles.previewBox} ${cleanRank ? styles.cleanPreview : ''}`}>
            {emptyPreview && <span role="status">Select a field below to show the overlay.</span>}
            <iframe hidden={!!emptyPreview} ref={preview} onLoad={updatePreview} title="Overlay preview" src={previewUrl} />
          </div>
          <p className={styles.previewNote}>
            {cleanRank ? 'OBS browser source · 480 × 112 px · Transparent background' : 'Use 400x300 in OBS for best results'}
          </p>
        </div>

        <div className={styles.divider} />

        {/* Appearance */}
        <div className="card-title" style={{ marginBottom: 12, fontWeight: 800 }}>
          Appearance
        </div>
        <div className={styles.settingsGrid}>
          <div>
            <label className={styles.label}>Theme</label>
            <Select aria-label="Theme" value={config.theme} onChange={(e) => persist({ ...config, theme: e.target.value })}>
              {OVERLAY_THEMES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label className={styles.label}>Accent color</label>
            <div className={styles.colorWrap}>
              <input
                aria-label="Accent color"
                type="color"
                className={styles.colorInput}
                value={config.primaryColor}
                onChange={(e) => {
                  const next = { ...config, primaryColor: e.target.value }
                  setConfig(next)
                  clearTimeout(colorTimer.current)
                  colorTimer.current = setTimeout(() => persist(next), 250)
                }}
              />
              <span className={styles.colorValue}>{config.primaryColor.toUpperCase()}</span>
              {cleanRank && <div className={styles.swatches}>
                {['#e62038', '#7445db', '#0075ba', '#008356', '#111217'].map(color => (
                  <button type="button" key={color} aria-label={`Use ${color}`}
                    aria-pressed={config.primaryColor.toLowerCase() === color}
                    style={{ background: color }} onClick={() => persist({ ...config, primaryColor: color })} />
                ))}
              </div>}
            </div>
          </div>

          <div>
            <label className={styles.label}>Layout</label>
            <Select aria-label="Layout mode" value={config.layoutMode} onChange={(e) => persist({ ...config, layoutMode: e.target.value })}>
              {OVERLAY_LAYOUTS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {/* Visibility */}
        <div style={{ marginTop: 16 }}>
          <div className={styles.previewHead}>
            <span className={styles.label}>{cleanRank ? 'Show on stream' : 'Visibility Options'}</span>
          </div>
          <div className={styles.toggles}>
            {([
              ['hideName', 'Name'],
              ['hideRank', 'Rank'],
              ['hideScore', 'Score'],
              ['hideSession', 'Session'],
              ...(config.theme === 'goal' ? ([['hideLastGame', 'Last Game']] as const) : []),
            ] as const).map(([key, label]) => (
              <label key={key} className={styles.toggle}>
                <input
                  type="checkbox"
                  checked={cleanRank ? !config.visibility[key] : !!config.visibility[key]}
                  onChange={(e) => setVisibility(key, cleanRank ? !e.target.checked : e.target.checked)}
                />
                <span>{cleanRank ? label : `Hide ${label}`}</span>
              </label>
            ))}
          </div>
        </div>

        <div className={styles.saveStatus} role="status">
          {saveStatus === 'saved' ? (
            <span className={styles.ok}>
              <i className="fas fa-check" /> Saved
            </span>
          ) : (
            saveStatus
          )}
        </div>

        <div className={styles.tip}>
          <h3>Using this theme in OBS</h3>
          <p>Copy the overlay URL into a browser source. When switching themes, replace the URL.
            {cleanRank && ' Color, layout and field changes update within about 10 seconds.'}</p>
        </div>
      </Card>
    </>
  )
}
