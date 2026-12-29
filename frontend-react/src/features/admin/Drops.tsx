/*
 * Admin → Drops. Edit the public drops config (featured image + drop entries)
 * and upload images. Drops found in the reachthefinals.com patch notes are
 * published automatically; this page is for correcting or replacing them.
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
import { ApiError } from '@/api/errors'
import { adminApi } from '@/api/admin'
import type { DropItem, DropsCheck } from '@/types/admin'
import styles from './admin.module.css'

function checkMessage({ result }: DropsCheck): string {
  const post = result.title ?? 'the latest post'
  switch (result.status) {
    case 'published': return `Published new drops from ${post}.`
    case 'handled': return `No new drops. ${post} was already handled.`
    case 'current': return `No new drops. ${post} is already live.`
    case 'ended': return `No new drops. The latest campaign (${post}) has ended.`
    default: return 'No drops found in recent patch notes.'
  }
}

export function Drops() {
  const toast = useToast()
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['admin', 'drops'], queryFn: adminApi.getDrops })

  const [featuredImage, setFeaturedImage] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [drops, setDrops] = useState<DropItem[]>([])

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
      }),
  })
  const upload = useMutation({ mutationFn: (file: File) => adminApi.uploadDropImage(file) })
  const check = useMutation({ mutationFn: adminApi.checkDrops })

  const handleSave = async () => {
    try {
      await save.mutateAsync()
      toast.success('Drops configuration saved.')
      await qc.invalidateQueries({ queryKey: ['admin', 'drops'] })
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
      if (outcome.result.status === 'published') toast.success(checkMessage(outcome))
      else toast.info(checkMessage(outcome))
      await qc.invalidateQueries({ queryKey: ['admin', 'drops'] })
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not check the patch notes for drops')
    }
  }

  const updateDrop = (i: number, patch: Partial<DropItem>) =>
    setDrops((arr) => arr.map((d, idx) => (idx === i ? { ...d, ...patch } : d)))

  if (isLoading) return <div style={{ display: 'grid', placeItems: 'center', padding: 60 }}><Spinner /></div>
  if (isError) return <><PageHeader title="Drops" /><ErrorState message="Failed to load drops config." onRetry={() => refetch()} /></>

  return (
    <>
      <PageHeader
        title="Drops"
        subtitle="New drops in the patch notes go live automatically. Use this page to correct or replace them."
        actions={
          <>
            <Button variant="ghost" icon="fas fa-rotate" loading={check.isPending} onClick={handleCheck}>Check patch notes</Button>
            <Button icon="fas fa-save" loading={save.isPending} onClick={handleSave}>Save</Button>
          </>
        }
      />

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
