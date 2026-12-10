/*
 * Admin → Drops. Edit the public drops config (featured image + drop entries)
 * and upload images. Drops found in the reachthefinals.com patch notes show up
 * as a draft above the form: admins load it into the form, check it, and Save.
 */
import { useEffect, useState, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PageHeader } from '@/components/layout/PageHeader'
import { Card } from '@/components/cards/Card'
import { Button } from '@/components/buttons/Button'
import { Field } from '@/components/forms/Field'
import { Input } from '@/components/forms/Input'
import { Spinner } from '@/components/feedback/Spinner'
import { ErrorState } from '@/components/feedback/ErrorState'
import { useToast } from '@/hooks/useToast'
import { useConfirm } from '@/hooks/useConfirm'
import { ApiError } from '@/api/errors'
import { adminApi } from '@/api/admin'
import type { DropItem, DropsDraft, DropsDraftCheck } from '@/types/admin'
import styles from './admin.module.css'

const DRAFT_KEY = ['admin', 'drops', 'draft'] as const

function formatUtc(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC',
  }).format(new Date(iso)) + ' UTC'
}

function checkMessage({ result }: DropsDraftCheck): string {
  const post = result.title ?? 'the latest post'
  switch (result.status) {
    case 'created': return `Found new drops in ${post}.`
    case 'pending': return `The draft from ${post} is still waiting for review.`
    case 'handled': return `No new drops. ${post} was already handled.`
    case 'published': return `No new drops. ${post} is already live.`
    case 'ended': return `No new drops. The latest campaign (${post}) has ended.`
    default: return 'No drops found in recent patch notes.'
  }
}

export function Drops() {
  const toast = useToast()
  const confirm = useConfirm()
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['admin', 'drops'], queryFn: adminApi.getDrops })
  const draftQuery = useQuery({ queryKey: DRAFT_KEY, queryFn: adminApi.getDropsDraft })
  const draft = draftQuery.data?.draft ?? null

  const [featuredImage, setFeaturedImage] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [drops, setDrops] = useState<DropItem[]>([])
  /** The patch notes draft the form was loaded from; saving closes it. */
  const [loadedDraftId, setLoadedDraftId] = useState('')

  useEffect(() => {
    if (!data) return
    setFeaturedImage(data.featuredImage)
    setEndsAt(data.endsAt ? data.endsAt.slice(0, 16) : '')
    setDrops(data.drops)
  }, [data])

  const save = useMutation({
    mutationFn: () =>
      adminApi.saveDrops({
        lastUpdated: new Date().toISOString(),
        featuredImage: featuredImage.trim(),
        endsAt: endsAt ? `${endsAt}:00.000Z` : '',
        drops,
      }, loadedDraftId || undefined),
  })
  const upload = useMutation({ mutationFn: (file: File) => adminApi.uploadDropImage(file) })
  const check = useMutation({ mutationFn: adminApi.checkDropsDraft })
  const dismiss = useMutation({ mutationFn: (id: string) => adminApi.dismissDropsDraft(id) })

  const handleSave = async () => {
    try {
      await save.mutateAsync()
      toast.success(loadedDraftId ? 'Drops from the patch notes published.' : 'Drops configuration saved.')
      setLoadedDraftId('')
      await qc.invalidateQueries({ queryKey: DRAFT_KEY })
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to save drops')
    }
  }

  const handleUpload = async (file?: File) => {
    if (!file) return
    try {
      const { url } = await upload.mutateAsync(file)
      setFeaturedImage(url)
      toast.success('Image uploaded.')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to upload image')
    }
  }

  const handleCheck = async () => {
    try {
      const outcome = await check.mutateAsync()
      qc.setQueryData(DRAFT_KEY, { draft: outcome.draft })
      if (outcome.result.status === 'created') toast.success(checkMessage(outcome))
      else toast.info(checkMessage(outcome))
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not check the patch notes for drops')
    }
  }

  const loadDraft = (d: DropsDraft) => {
    setDrops(d.drops)
    setEndsAt(d.endsAt ? d.endsAt.slice(0, 16) : '')
    setFeaturedImage(d.featuredImage)
    setLoadedDraftId(d.id)
    toast.info('Draft loaded into the form. Check it, then Save to publish.')
  }

  const handleDismiss = async (d: DropsDraft) => {
    const ok = await confirm({
      title: 'Dismiss drops draft',
      body: `The drops from "${d.title}" won't be offered again. The live drops page doesn't change.`,
      confirmLabel: 'Dismiss',
    })
    if (!ok) return
    try {
      await dismiss.mutateAsync(d.id)
      if (loadedDraftId === d.id) setLoadedDraftId('')
      toast.success('Draft dismissed.')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to dismiss the draft')
    }
    await qc.invalidateQueries({ queryKey: DRAFT_KEY })
  }

  const updateDrop = (i: number, patch: Partial<DropItem>) =>
    setDrops((arr) => arr.map((d, idx) => (idx === i ? { ...d, ...patch } : d)))

  if (isLoading) return <div style={{ display: 'grid', placeItems: 'center', padding: 60 }}><Spinner /></div>
  if (isError) return <><PageHeader title="Drops" /><ErrorState message="Failed to load drops config." onRetry={() => refetch()} /></>

  return (
    <>
      <PageHeader
        title="Drops"
        subtitle="Manage the public Twitch drops page."
        actions={
          <>
            <Button variant="ghost" icon="fas fa-rotate" loading={check.isPending} onClick={handleCheck}>Check patch notes</Button>
            <Button icon="fas fa-save" loading={save.isPending} onClick={handleSave}>Save</Button>
          </>
        }
      />

      {draft && (
        <Card
          title={`New drops in ${draft.title}`}
          subtitle={draft.heading || 'Found in the patch notes'}
          style={{ marginBottom: 18 }}
          headerActions={
            <div className={styles.draftActions}>
              <a className={styles.draftLink} href={draft.url} target="_blank" rel="noreferrer">Open post</a>
              <Button variant="ghost" size="sm" loading={dismiss.isPending} onClick={() => handleDismiss(draft)}>Dismiss</Button>
              <Button size="sm" icon="fas fa-arrow-down" disabled={loadedDraftId === draft.id} onClick={() => loadDraft(draft)}>
                {loadedDraftId === draft.id ? 'Loaded' : 'Use draft'}
              </Button>
            </div>
          }
        >
          {loadedDraftId === draft.id && (
            <p className={styles.draftLoaded}>Loaded into the form below. Check it, then Save to publish.</p>
          )}
          <div className={styles.draftBody}>
            {draft.featuredImage ? (
              <img className={styles.draftImage} src={draft.featuredImage} alt={`Banner from ${draft.title}`} />
            ) : (
              <p className={styles.draftNote}>
                No banner was copied.{' '}
                {draft.imageSourceUrl
                  ? <a href={draft.imageSourceUrl} target="_blank" rel="noreferrer">View the original</a>
                  : 'The post had none.'}{' '}
                Upload one after loading the draft.
              </p>
            )}
            <div>
              <ul className={styles.draftRewards}>
                {draft.drops.map((d) => (
                  <li key={d.name}>
                    <span>{d.duration}</span>
                    <div>
                      {d.name}
                      {d.category && <small className={styles.draftCategory}>{d.category}</small>}
                    </div>
                  </li>
                ))}
              </ul>
              <dl className={styles.draftEnd}>
                <dt>Ends</dt>
                <dd>{draft.endsAt ? formatUtc(draft.endsAt) : 'No end date found. Set it in the form.'}</dd>
                {draft.endsAtText && (
                  <>
                    <dt>Post says</dt>
                    <dd>“{draft.endsAtText}”</dd>
                  </>
                )}
              </dl>
              {draft.endsAt && (
                <p className={styles.draftNote}>The post gives no time or timezone, so the end is set to 23:59 UTC on that day.</p>
              )}
              {draft.campaignCount > 1 && (
                <p className={styles.draftNote}>
                  This post has {draft.campaignCount} drops campaigns, merged into one. Each reward's category names its
                  campaign, and the end date is the latest one.
                </p>
              )}
            </div>
          </div>
        </Card>
      )}

      <Card title="Global Settings" style={{ marginBottom: 18 }}>
        <div className={styles.dropSettings}>
          <Field
            label="Drops end (UTC)"
            htmlFor="drops-end"
            hint="At this time, the public image and drop list are hidden automatically."
          >
            <Input
              id="drops-end"
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </Field>
          <Field label="Featured image URL">
            <div style={{ display: 'flex', gap: 10 }}>
              <Input value={featuredImage} onChange={(e) => setFeaturedImage(e.target.value)} placeholder="/uploads/…" />
              <Button variant="ghost" icon="fas fa-upload" loading={upload.isPending} onClick={() => fileRef.current?.click()}>
                Upload
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                style={{ display: 'none' }}
                onChange={(e) => handleUpload(e.target.files?.[0])}
              />
            </div>
          </Field>
        </div>
        {featuredImage && (
          <img src={featuredImage} alt="Featured" style={{ marginTop: 12, maxHeight: 120, borderRadius: 8, border: '1px solid var(--border)' }} />
        )}
      </Card>

      <Card
        title="Active Drops"
        subtitle={`${drops.length} / 50`}
        headerActions={
          <Button variant="ghost" size="sm" icon="fas fa-plus" disabled={drops.length >= 50} onClick={() => setDrops((d) => [...d, { name: '', category: '', duration: '' }])}>
            Add drop
          </Button>
        }
      >
        {drops.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>No drops configured.</p>
        ) : (
          drops.map((d, i) => (
            <div key={i} className={styles.dropRow}>
              <Input value={d.name} placeholder="Name" onChange={(e) => updateDrop(i, { name: e.target.value })} />
              <Input value={d.category} placeholder="Category" onChange={(e) => updateDrop(i, { category: e.target.value })} />
              <Input value={d.duration} placeholder="Duration" onChange={(e) => updateDrop(i, { duration: e.target.value })} />
              <Button variant="ghost" icon="fas fa-xmark" aria-label="Remove" onClick={() => setDrops((arr) => arr.filter((_, idx) => idx !== i))} />
            </div>
          ))
        )}
      </Card>
    </>
  )
}
