import { useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Badge } from '@/components/data-display/Badge'
import { Card } from '@/components/cards/Card'
import { Button } from '@/components/buttons/Button'
import { Field } from '@/components/forms/Field'
import { Input } from '@/components/forms/Input'
import { useToast } from '@/hooks/useToast'
import { useConfirm } from '@/hooks/useConfirm'
import { ApiError } from '@/api/errors'
import { predictionsApi } from '@/api/predictions'
import type { PredictionAuthStatus } from '@/types/prediction'
import { PredictionAutomation } from './PredictionAutomation'
import styles from './predictions.module.css'

const STATUS_KEY = ['predictions', 'status'] as const
const PRESETS_KEY = ['predictions', 'presets'] as const
const CURRENT_KEY = ['predictions', 'current'] as const

export function Predictions() {
  const qc = useQueryClient()
  const toast = useToast()
  const confirm = useConfirm()

  const statusQuery = useQuery({ queryKey: STATUS_KEY, queryFn: predictionsApi.getStatus, retry: false })
  const presetsQuery = useQuery({ queryKey: PRESETS_KEY, queryFn: predictionsApi.listPresets })
  const currentQuery = useQuery({ queryKey: CURRENT_KEY, queryFn: predictionsApi.getCurrent, retry: false })

  const presets = presetsQuery.data?.presets ?? []
  const active = currentQuery.data?.prediction ?? null

  // Derive auth status, including the reauth_required error shape.
  const authStatus: PredictionAuthStatus = useMemo(() => {
    if (statusQuery.data) return statusQuery.data
    if (statusQuery.error instanceof ApiError) {
      const data = statusQuery.error.data as { state?: string; reauthUrl?: string } | undefined
      if (data?.state === 'reauth_required') return { state: 'reauth_required', reauthUrl: data.reauthUrl }
    }
    return { state: 'temporarily_unavailable' }
  }, [statusQuery.data, statusQuery.error])

  // Preset form state.
  const [showEditor, setShowEditor] = useState(false)
  const [editingAlias, setEditingAlias] = useState<string | null>(null)
  const [alias, setAlias] = useState('')
  const [title, setTitle] = useState('')
  const [duration, setDuration] = useState(120)
  const [outcomes, setOutcomes] = useState<string[]>(['', ''])

  const resetForm = () => {
    setShowEditor(false)
    setEditingAlias(null)
    setAlias('')
    setTitle('')
    setDuration(120)
    setOutcomes(['', ''])
  }

  const editPreset = (a: string) => {
    const p = presets.find((x) => x.alias === a)
    if (!p) return
    setShowEditor(true)
    setEditingAlias(p.alias)
    setAlias(p.alias)
    setTitle(p.title)
    setDuration(p.durationSeconds)
    setOutcomes(p.outcomes.length ? p.outcomes : ['', ''])
  }

  const savePreset = useMutation({
    mutationFn: (payload: { alias: string; title: string; outcomes: string[]; durationSeconds: number }) =>
      editingAlias ? predictionsApi.updatePreset(editingAlias, payload) : predictionsApi.createPreset(payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: PRESETS_KEY }),
  })

  const handleSavePreset = async (e: FormEvent) => {
    e.preventDefault()
    const cleaned = outcomes.map((o) => o.trim()).filter(Boolean)
    if (cleaned.length < 2 || cleaned.length > 5) {
      toast.warning('Use between two and five outcomes.')
      return
    }
    const aliasValue = alias.trim().toLowerCase()
    if (!editingAlias && presets.some((p) => p.alias === aliasValue)) {
      const ok = await confirm({
        title: 'Overwrite preset',
        body: `A preset named "${aliasValue}" already exists. Replace it?`,
      })
      if (!ok) return
    }
    try {
      await savePreset.mutateAsync({ alias: aliasValue, title: title.trim(), outcomes: cleaned, durationSeconds: duration })
      toast.success(editingAlias ? 'Preset updated.' : 'Preset saved.')
      resetForm()
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to save preset.')
    }
  }

  const deletePreset = useMutation({
    mutationFn: predictionsApi.deletePreset,
    onSuccess: () => qc.invalidateQueries({ queryKey: PRESETS_KEY }),
  })
  const handleDeletePreset = async (a: string) => {
    const ok = await confirm({ title: 'Delete prediction preset', body: `Delete "${a}"? This cannot be undone.`, confirmLabel: 'Delete', danger: true })
    if (!ok) return
    try {
      await deletePreset.mutateAsync(a)
      if (editingAlias === a) resetForm()
      toast.success('Preset deleted.')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to delete preset.')
    }
  }

  // Live prediction actions.
  const start = useMutation({
    mutationFn: predictionsApi.start,
    onSuccess: () => qc.invalidateQueries({ queryKey: CURRENT_KEY }),
  })
  const handleStart = async (preset: typeof presets[number]) => {
    const ok = await confirm({
      title: 'Start prediction on Twitch?',
      body: `“${preset.title}” will be open for ${preset.durationSeconds} seconds.`,
      confirmLabel: 'Start prediction',
    })
    if (!ok) return
    try {
      await start.mutateAsync(preset.alias)
      toast.success('Prediction started on Twitch.')
    } catch (err) {
      if (err instanceof ApiError && (err.data as { state?: string })?.state === 'reauth_required') {
        qc.invalidateQueries({ queryKey: STATUS_KEY })
      }
      toast.error(err instanceof ApiError ? err.message : 'Failed to start prediction.')
    }
  }

  const resolve = useMutation({
    mutationFn: predictionsApi.resolve,
    onSuccess: () => qc.invalidateQueries({ queryKey: CURRENT_KEY }),
  })
  const handleResolve = async (selection: number, outcomeName: string) => {
    const ok = await confirm({ title: 'Resolve prediction', body: `Declare "${outcomeName}" as the winning outcome?`, confirmLabel: 'Resolve' })
    if (!ok) return
    try {
      await resolve.mutateAsync(selection)
      toast.success(`Prediction resolved with "${outcomeName}".`)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to resolve prediction.')
    }
  }

  const cancel = useMutation({
    mutationFn: predictionsApi.cancel,
    onSuccess: () => qc.invalidateQueries({ queryKey: CURRENT_KEY }),
  })
  const handleCancel = async () => {
    const ok = await confirm({ title: 'Cancel prediction', body: 'Cancel this prediction and refund all Channel Points?', confirmLabel: 'Cancel & Refund', danger: true })
    if (!ok) return
    try {
      await cancel.mutateAsync()
      toast.success('Prediction canceled and Channel Points refunded.')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to cancel prediction.')
    }
  }

  const ready = authStatus.state === 'ready'
  const settling = resolve.isPending || cancel.isPending

  return (
    <>
      <header className={styles.pageHeader}>
        <h2>Predictions</h2>
        <div className={styles.headerActions}>
          <Button variant="ghost" className={styles.refresh} aria-label="Refresh" title="Refresh predictions"
            onClick={() => qc.invalidateQueries({ queryKey: ['predictions'] })}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 10a8 8 0 1 0-2 7M20 4v6h-6" />
            </svg>
          </Button>
          {!showEditor && (
            <Button className={styles.newPreset} onClick={() => setShowEditor(true)}>
              <span aria-hidden="true">+</span> New preset
            </Button>
          )}
        </div>
      </header>

      {!statusQuery.isLoading && !ready && <AuthStatusBanner status={authStatus} />}

      <div className={styles.stack}>
        {active ? (
          <Card
            title={active.title}
            subtitle="Choose the winning outcome."
            headerActions={<Badge variant="default" dot>{active.status || 'Active'}</Badge>}
          >
            <div className={styles.liveOutcomes}>
              {active.outcomes.map((o, i) => (
                <Button key={o.id} variant="ghost" className={styles.resolveBtn} disabled={settling} onClick={() => handleResolve(i + 1, o.title)}>
                  <span className={styles.outcomeNumber}>{i + 1}</span>
                  {o.title}
                </Button>
              ))}
              <Button variant="ghost" className={styles.refund} disabled={settling} loading={cancel.isPending} onClick={handleCancel}>Cancel and refund</Button>
            </div>
          </Card>
        ) : currentQuery.isError && ready ? (
          <div role="alert" className={styles.copy}>Couldn't check the live prediction. Refresh to try again.</div>
        ) : null}

        {showEditor ? (
          <Card title={editingAlias ? 'Edit preset' : 'New preset'}>
            <form className={styles.form} onSubmit={handleSavePreset}>
              <Field label="Question" htmlFor="prediction-question">
                <Input id="prediction-question" autoFocus value={title} maxLength={45} placeholder="Will we win the next match?" required onChange={(e) => setTitle(e.target.value)} />
              </Field>
              <div className={styles.formGrid}>
                <Field label="Chat alias" htmlFor="prediction-alias" hint={`!p start ${alias || 'ranked'}`}>
                  <Input id="prediction-alias" value={alias} maxLength={24} pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,23}" placeholder="ranked" disabled={!!editingAlias} required onChange={(e) => setAlias(e.target.value)} />
                </Field>
                <Field label="Voting time (seconds)" htmlFor="prediction-duration" hint="30–1,800 seconds">
                  <Input id="prediction-duration" type="number" min={30} max={1800} value={duration || ''} required onChange={(e) => setDuration(Number(e.target.value))} />
                </Field>
              </div>

              <div style={{ marginTop: 12 }}>
                <Field label="Outcomes (2–5)">
                  <div className={styles.outcomes}>
                    {outcomes.map((o, i) => (
                      <div key={i} className={styles.outcomeRow}>
                        <div className={styles.outcomeNumber}>{i + 1}</div>
                        <Input aria-label={`Outcome ${i + 1}`} value={o} maxLength={25} placeholder={`Outcome ${i + 1}`} required onChange={(e) => setOutcomes((arr) => arr.map((v, idx) => (idx === i ? e.target.value : v)))} />
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={outcomes.length <= 2}
                          onClick={() => setOutcomes((arr) => arr.filter((_, idx) => idx !== i))}
                          aria-label={`Remove outcome ${i + 1}`}
                        >×</Button>
                      </div>
                    ))}
                  </div>
                  {outcomes.length < 5 && (
                    <Button type="button" variant="ghost" size="sm" icon="fas fa-plus" onClick={() => setOutcomes((arr) => [...arr, ''])}>
                      Add outcome
                    </Button>
                  )}
                </Field>
              </div>

              <div className={styles.formActions}>
                {editingAlias && (
                  <Button type="button" variant="ghost" className={styles.delete} disabled={savePreset.isPending} loading={deletePreset.isPending} onClick={() => handleDeletePreset(editingAlias)}>
                    Delete
                  </Button>
                )}
                <Button type="button" variant="ghost" disabled={savePreset.isPending || deletePreset.isPending} onClick={resetForm}>Cancel</Button>
                <Button type="submit" icon="fas fa-save" disabled={deletePreset.isPending} loading={savePreset.isPending}>Save preset</Button>
              </div>
            </form>
          </Card>
        ) : presetsQuery.isLoading ? (
          <div className={styles.copy}>Loading presets…</div>
        ) : presetsQuery.isError ? (
          <div role="alert" className={styles.copy}>Couldn't load presets. Refresh to try again.</div>
        ) : presets.length === 0 ? (
          <div className={styles.empty}>
            <h3>No saved presets</h3>
            <p>Use New preset to save a question, outcomes and voting time.</p>
          </div>
        ) : (
          <table className={styles.presets} aria-label="Prediction presets">
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col">Chat command</th>
                <th scope="col">Voting time</th>
                <th scope="col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {presets.map((p) => (
                <tr key={p.alias}>
                  <th scope="row">
                    {p.title}
                    <span className={styles.answers}>{p.outcomes.join(' · ')}</span>
                  </th>
                  <td><code>!p start {p.alias}</code></td>
                  <td className={styles.duration}>
                    {Math.floor(p.durationSeconds / 60)}:{String(p.durationSeconds % 60).padStart(2, '0')}
                  </td>
                  <td>
                    <div className={styles.presetActions}>
                      <Button variant="ghost" className={styles.edit} aria-label={`Edit ${p.alias}`} onClick={() => editPreset(p.alias)}>Edit</Button>
                      {!active && (
                        <Button
                          variant="ghost"
                          className={styles.start}
                          disabled={!ready || !currentQuery.isSuccess || start.isPending}
                          loading={start.isPending && start.variables === p.alias}
                          onClick={() => handleStart(p)}
                        >
                          Start
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <PredictionAutomation />
      </div>
    </>
  )
}

function AuthStatusBanner({ status }: { status: PredictionAuthStatus }) {
  if (status.state === 'ready') return null
  const map = {
    reauth_required: { cls: styles.statusWarning, icon: 'fas fa-key', title: 'Twitch reauthorization required', detail: 'Approve prediction access before starting or managing predictions.' },
    unavailable: { cls: styles.statusWarning, icon: 'fas fa-circle-exclamation', title: 'Predictions are unavailable', detail: status.message || 'Channel Points Predictions require Twitch Affiliate or Partner status.' },
    temporarily_unavailable: { cls: styles.statusWarning, icon: 'fas fa-triangle-exclamation', title: 'Twitch is temporarily unavailable', detail: 'Your presets are safe. Refresh this page and try again shortly.' },
  } as const
  const m = map[status.state]
  return (
    <div className={`${styles.status} ${m.cls}`}>
      <div className={styles.statusCopy}>
        <div className={styles.statusIcon}>
          <i className={m.icon} />
        </div>
        <div>
          <div className={styles.statusTitle}>{m.title}</div>
          <div className={styles.statusDetail}>{m.detail}</div>
        </div>
      </div>
      {status.state === 'reauth_required' && (
        <a className="btn btn-primary" href={status.reauthUrl || '/reauth'}>
          Reauthorize with Twitch
        </a>
      )}
    </div>
  )
}
