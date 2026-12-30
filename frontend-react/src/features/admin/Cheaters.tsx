/*
 * Admin → Cheaters. Edits the public /cheaters list: every save is visible to
 * everyone straight away, so the add form shows what the name matches first.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card } from '@/components/cards/Card'
import { Button } from '@/components/buttons/Button'
import { Badge } from '@/components/data-display/Badge'
import { Field } from '@/components/forms/Field'
import { Input } from '@/components/forms/Input'
import { Select } from '@/components/forms/Select'
import { Textarea } from '@/components/forms/Textarea'
import { SearchBar } from '@/components/forms/SearchBar'
import { Spinner } from '@/components/feedback/Spinner'
import { ErrorState } from '@/components/feedback/ErrorState'
import { EmptyState } from '@/components/feedback/EmptyState'
import { useToast } from '@/hooks/useToast'
import { useConfirm } from '@/hooks/useConfirm'
import { ApiError } from '@/api/errors'
import { adminApi } from '@/api/admin'
import {
  STATUS_LABEL,
  STATUS_VARIANT,
  activityText,
  boardText,
  clipCountText,
} from '@/features/cheaters/cheaterFormat'
import type { AdminCheater, CheaterFields, CheaterStatus, NewCheaterClip } from '@/types/cheaters'
import { fmt } from './adminFormat'
import styles from './admin.module.css'

const CHEATERS_KEY = ['admin', 'cheaters'] as const
const NAME_PATTERN = /^[^\s#]{1,32}#\d{4}$/
const LOOKUP_DELAY_MS = 400
const EMPTY_FORM: CheaterFields = { name: '', status: 'suspected', note: '', adminNote: '', steamUrl: '' }
const EMPTY_CLIP: NewCheaterClip = { url: '', title: '' }
const STATUS_OPTIONS = [
  { value: 'suspected', label: STATUS_LABEL.suspected },
  { value: 'banned', label: STATUS_LABEL.banned },
]

/** Refreshes this page and the public list, and reports failures. */
function useCheaterActions() {
  const qc = useQueryClient()
  const toast = useToast()
  return {
    toast,
    invalidate: () => {
      qc.invalidateQueries({ queryKey: CHEATERS_KEY })
      qc.invalidateQueries({ queryKey: ['cheaters'] })
    },
    onError: (err: unknown) => toast.error(err instanceof ApiError ? err.message : 'Action failed'),
  }
}

export function Cheaters() {
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const formRef = useRef<HTMLDivElement>(null)
  const { data, dataUpdatedAt, isLoading, refetch } = useQuery({
    queryKey: CHEATERS_KEY,
    queryFn: adminApi.getCheaters,
    refetchInterval: 60_000,
  })

  if (isLoading) {
    return <div className={styles.centered}><Spinner /></div>
  }
  if (!data) {
    return <ErrorState message="Failed to load the cheater list." onRetry={() => refetch()} />
  }

  const editing = data.cheaters.find((c) => c.id === editingId && !c.removedAt) ?? null
  const q = search.trim().toLowerCase()
  const cheaters = data.cheaters.filter((c) => !q || c.name.toLowerCase().includes(q))
  const now = new Date(dataUpdatedAt)

  const startEdit = (id: number) => {
    setEditingId(id)
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <>
      <PageHeader title="Cheaters" subtitle="Saving here publishes to the public /cheaters page straight away." />

      <div ref={formRef}>
        <CheaterForm key={editing?.id ?? 'new'} editing={editing} onDone={() => setEditingId(null)} />
      </div>

      <Card title="Listed names" className={styles.sectionGap}>
        {data.cheaters.length === 0 ? (
          <EmptyState icon="fas fa-user-slash" title="No names listed yet" description="Add one above." />
        ) : (
          <>
            <div className={styles.toolbar}>
              <div className={styles.search}>
                <SearchBar value={search} onChange={setSearch} placeholder="Search player…" aria-label="Search player" />
              </div>
            </div>
            {cheaters.length === 0 ? (
              <EmptyState icon="fas fa-magnifying-glass" title="No matching names" />
            ) : (
              <ul className={styles.cheaterList}>
                {cheaters.map((c) => <Entry key={c.id} cheater={c} now={now} onEdit={() => startEdit(c.id)} />)}
              </ul>
            )}
          </>
        )}
      </Card>
    </>
  )
}

function CheaterForm({ editing, onDone }: { editing: AdminCheater | null; onDone: () => void }) {
  const { toast, invalidate, onError } = useCheaterActions()
  const id = useId()
  // The values as they were when editing started; refetches don't move this.
  const [initial] = useState<CheaterFields>(() =>
    editing
      ? { name: editing.name, status: editing.status, note: editing.note, adminNote: editing.adminNote, steamUrl: editing.steamUrl ?? '' }
      : EMPTY_FORM,
  )
  const [form, setForm] = useState<CheaterFields>(initial)
  const [clip, setClip] = useState<NewCheaterClip>(EMPTY_CLIP)

  const create = useMutation({
    mutationFn: adminApi.createCheater,
    onSuccess: () => {
      toast.success('Added to the public list.')
      setForm(EMPTY_FORM)
      setClip(EMPTY_CLIP)
      invalidate()
    },
    onError,
  })
  const update = useMutation({
    mutationFn: (patch: Partial<CheaterFields>) => adminApi.updateCheater(editing!.id, patch),
    onSuccess: () => {
      toast.success('Saved.')
      invalidate()
      onDone()
    },
    onError,
  })

  // The server drops the link when the entry becomes another player.
  const clearsSteam =
    initial.steamUrl !== '' &&
    form.steamUrl.trim() === initial.steamUrl &&
    form.name.trim().toLowerCase() !== initial.name.toLowerCase()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const fields = { ...form, name: form.name.trim(), steamUrl: form.steamUrl.trim() }
    if (!fields.name) return toast.warning('Enter a name first.')

    if (editing) {
      // Only what changed, so a save doesn't undo another admin's edit to a different field.
      const patch = Object.fromEntries(
        Object.entries(fields).filter(([key, value]) => value !== initial[key as keyof CheaterFields]),
      ) as Partial<CheaterFields>
      if (Object.keys(patch).length === 0) return onDone()
      return update.mutate(patch)
    }

    const newClip = { url: clip.url.trim(), title: clip.title.trim() }
    if (!newClip.url !== !newClip.title) return toast.warning('A clip needs both a link and a title.')
    create.mutate({ ...fields, clips: newClip.url ? [newClip] : undefined })
  }

  return (
    <Card title={editing ? `Edit ${editing.name}` : 'Add a cheater'}>
      <form className={styles.cheaterForm} onSubmit={submit}>
        <div className={styles.cheaterFormRow}>
          <Field label="Embark name" htmlFor={`${id}-name`} hint={<NameLookup name={form.name} />}>
            <Input
              id={`${id}-name`}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="name#1234"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="Status" htmlFor={`${id}-status`}>
            <Select
              id={`${id}-status`}
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as CheaterStatus })}
              options={STATUS_OPTIONS}
            />
          </Field>
        </div>
        <Field label="Public note" htmlFor={`${id}-note`} hint={`Everyone can read this. ${form.note.length}/500`}>
          <Textarea
            id={`${id}-note`}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            rows={3}
            maxLength={500}
          />
        </Field>
        <Field label="Private note" htmlFor={`${id}-admin-note`} hint={`Admins only. ${form.adminNote.length}/2000`}>
          <Textarea
            id={`${id}-admin-note`}
            value={form.adminNote}
            onChange={(e) => setForm({ ...form, adminNote: e.target.value })}
            rows={2}
            maxLength={2000}
          />
        </Field>
        <Field
          label="Steam profile (optional)"
          htmlFor={`${id}-steam`}
          hint={
            clearsSteam
              ? 'Saving the new name removes this link. Add it again afterwards if it is still right.'
              : 'Everyone can open this. Names are not unique, so check it is the right person. Needs the steamcommunity.com/profiles/ link; for an /id/ link, add ?xml=1 to it and use the steamID64 shown.'
          }
        >
          <Input
            id={`${id}-steam`}
            type="url"
            value={form.steamUrl}
            onChange={(e) => setForm({ ...form, steamUrl: e.target.value })}
            placeholder="https://steamcommunity.com/profiles/7656119…"
          />
        </Field>
        {!editing && <ClipFields clip={clip} onChange={setClip} label="First clip (optional)" />}
        <div className={`${styles.actions} ${styles.formActions}`}>
          {editing ? (
            <>
              <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
              <Button type="submit" icon="fas fa-check" loading={update.isPending}>Save changes</Button>
            </>
          ) : (
            <Button type="submit" icon="fas fa-plus" loading={create.isPending}>Add to public list</Button>
          )}
        </div>
      </form>
    </Card>
  )
}

/** What the typed name matches on the current board. Informs only; never blocks saving. */
function NameLookup({ name }: { name: string }) {
  const trimmed = name.trim()
  const [debounced, setDebounced] = useState(trimmed)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(trimmed), LOOKUP_DELAY_MS)
    return () => clearTimeout(timer)
  }, [trimmed])

  const valid = NAME_PATTERN.test(trimmed)
  const lookup = useQuery({
    queryKey: ['admin', 'cheater-lookup', debounced],
    queryFn: () => adminApi.lookupCheater(debounced),
    enabled: NAME_PATTERN.test(debounced),
  })

  let text = 'Use the full Embark name, name#1234.'
  if (valid) {
    if (debounced !== trimmed || lookup.isLoading) text = 'Checking the board…'
    else if (!lookup.data) text = 'Could not check the board.'
    else {
      const { onBoard, rank, league, onBanList } = lookup.data
      const match = onBoard
        ? [rank === null ? 'On the board' : `#${fmt(rank)}`, league].filter(Boolean).join(' · ')
        : 'Not on the board, check the spelling'
      text = onBanList ? `${match} · On the ban list` : match
    }
  }
  return <span aria-live="polite">{text}</span>
}

function ClipFields({ clip, onChange, label }: {
  clip: NewCheaterClip
  onChange: (clip: NewCheaterClip) => void
  label: string
}) {
  const id = useId()
  return (
    <div className={styles.clipFields}>
      <Field label={label} htmlFor={`${id}-url`} hint="Twitch, YouTube or Medal link">
        <Input
          id={`${id}-url`}
          type="url"
          value={clip.url}
          onChange={(e) => onChange({ ...clip, url: e.target.value })}
          placeholder="https://"
        />
      </Field>
      <Field label="Clip title" htmlFor={`${id}-title`}>
        <Input
          id={`${id}-title`}
          value={clip.title}
          onChange={(e) => onChange({ ...clip, title: e.target.value })}
          maxLength={120}
        />
      </Field>
    </div>
  )
}

function Entry({ cheater, now, onEdit }: { cheater: AdminCheater; now: Date; onEdit: () => void }) {
  const { toast, invalidate, onError } = useCheaterActions()
  const confirm = useConfirm()
  const [clip, setClip] = useState<NewCheaterClip>(EMPTY_CLIP)
  const removed = cheater.removedAt !== null

  const done = (message: string) => () => {
    toast.success(message)
    invalidate()
  }
  const remove = useMutation({
    mutationFn: () => adminApi.removeCheater(cheater.id),
    onSuccess: done('Removed from the public list.'),
    onError,
  })
  const restore = useMutation({
    mutationFn: () => adminApi.restoreCheater(cheater.id),
    onSuccess: done('Restored to the public list.'),
    onError,
  })
  const markBanned = useMutation({
    mutationFn: () => adminApi.updateCheater(cheater.id, { status: 'banned' }),
    onSuccess: done('Marked as banned.'),
    onError,
  })
  const addClip = useMutation({
    mutationFn: (next: NewCheaterClip) => adminApi.addCheaterClip(cheater.id, next),
    onSuccess: () => {
      setClip(EMPTY_CLIP)
      done('Clip added.')()
    },
    onError,
  })
  const deleteClip = useMutation({
    mutationFn: (clipId: number) => adminApi.deleteCheaterClip(cheater.id, clipId),
    onSuccess: done('Clip deleted.'),
    onError,
  })

  const handleRemove = async () => {
    const ok = await confirm({
      title: `Remove ${cheater.name}`,
      body: 'The name leaves the public page at once. Clips and history are kept, and you can restore it.',
      confirmLabel: 'Remove',
      danger: true,
    })
    if (ok) remove.mutate()
  }

  const handleDeleteClip = async (clipId: number, title: string) => {
    const ok = await confirm({ title: 'Delete clip', body: `"${title}"`, confirmLabel: 'Delete', danger: true })
    if (ok) deleteClip.mutate(clipId)
  }

  const submitClip = (e: FormEvent) => {
    e.preventDefault()
    const next = { url: clip.url.trim(), title: clip.title.trim() }
    if (!next.url || !next.title) return toast.warning('A clip needs both a link and a title.')
    addClip.mutate(next)
  }

  return (
    <li className={styles.cheaterEntry}>
      <div className={styles.cheaterHead}>
        <span className={styles.cheaterName}>{cheater.name}</span>
        <Badge variant={STATUS_VARIANT[cheater.status]}>{STATUS_LABEL[cheater.status]}</Badge>
        {removed && <Badge>Removed</Badge>}
        <div className={`${styles.actions} ${styles.cheaterActions}`}>
          {removed ? (
            <Button variant="ghost" size="sm" icon="fas fa-rotate-left" loading={restore.isPending} onClick={() => restore.mutate()}>
              Restore
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" icon="fas fa-pen" onClick={onEdit}>Edit</Button>
              <Button variant="ghost" size="sm" icon="fas fa-trash" loading={remove.isPending} onClick={handleRemove}>
                Remove
              </Button>
            </>
          )}
        </div>
      </div>

      <div className={styles.cheaterMeta}>
        <span>{boardText(cheater, now)}</span>
        <span>{activityText(cheater, now)}</span>
        <span>{clipCountText(cheater.clips.length)}</span>
        {cheater.steamUrl && (
          <a href={cheater.steamUrl} target="_blank" rel="noopener noreferrer nofollow">Steam profile</a>
        )}
        {cheater.createdBy && <span>Added by {cheater.createdBy}</span>}
      </div>

      {cheater.note && <p className={styles.cheaterNote}>{cheater.note}</p>}
      {cheater.adminNote && <p className={styles.cheaterNote}><strong>Private: </strong>{cheater.adminNote}</p>}

      {cheater.onBanList && (
        <div className={styles.actions}>
          <span className={styles.cheaterNote}>On the ban list</span>
          {!removed && cheater.status === 'suspected' && (
            <Button variant="ghost" size="sm" loading={markBanned.isPending} onClick={() => markBanned.mutate()}>
              Mark as banned
            </Button>
          )}
        </div>
      )}

      {cheater.clips.length > 0 && (
        <ul className={styles.cheaterClips}>
          {cheater.clips.map((c) => (
            <li key={c.id}>
              <a href={c.url} target="_blank" rel="noopener noreferrer nofollow">{c.title || c.url}</a>
              {c.addedBy && <span className={styles.subtle}>{c.addedBy}</span>}
              {!removed && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon="fas fa-trash"
                  aria-label={`Delete clip ${c.title}`}
                  onClick={() => handleDeleteClip(c.id, c.title)}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {!removed && (
        <details>
          <summary className={styles.addClipToggle}>Add a clip</summary>
          <form className={styles.addClipForm} onSubmit={submitClip}>
            <ClipFields clip={clip} onChange={setClip} label="Clip link" />
            <div className={`${styles.actions} ${styles.formActions}`}>
              <Button type="submit" variant="ghost" size="sm" icon="fas fa-plus" loading={addClip.isPending}>
                Add clip
              </Button>
            </div>
          </form>
        </details>
      )}
    </li>
  )
}
