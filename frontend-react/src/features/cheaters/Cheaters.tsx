/*
 * Public cheater list. Read-only; admins edit it at /admin/cheaters. Each row
 * opens to show the note, clips and the player's ranked timeline.
 */
import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { PageHeader } from '@/components/layout/PageHeader'
import { SearchBar } from '@/components/forms/SearchBar'
import { Badge } from '@/components/data-display/Badge'
import { Spinner } from '@/components/feedback/Spinner'
import { ErrorState } from '@/components/feedback/ErrorState'
import { EmptyState } from '@/components/feedback/EmptyState'
import { cheatersApi } from '@/api/cheaters'
import { fmt } from '@/features/admin/adminFormat'
import type { CheaterTimelineItem, PublicCheater } from '@/types/cheaters'
import { STATUS_LABEL, STATUS_VARIANT, activityText, boardText, clipCountText } from './cheaterFormat'
import styles from './Cheaters.module.css'

const REFETCH_MS = 60_000

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function Cheaters() {
  const [search, setSearch] = useState('')
  const { data, dataUpdatedAt, isLoading, refetch } = useQuery({
    queryKey: ['cheaters'],
    queryFn: cheatersApi.list,
    refetchInterval: REFETCH_MS,
  })
  // Tied to the last fetch so relative times move even when the data is unchanged.
  const now = new Date(dataUpdatedAt)
  const q = search.trim().toLowerCase()
  const cheaters = (data?.cheaters ?? []).filter((c) => !q || c.name.toLowerCase().includes(q))

  return (
    <div className={styles.page}>
      <PageHeader
        title="Cheaters"
        subtitle={
          <>
            <p className={styles.intro}>
              Players our admins suspect of cheating, or who have been banned. Suspected is our admins' opinion, not a
              ruling by Embark. Activity comes from the ranked leaderboard and runs about 15 minutes behind.
            </p>
            {data?.updatedAt && <span className={styles.updated}>Board last updated: {dateTime(data.updatedAt)}</span>}
          </>
        }
      />

      {isLoading ? (
        <div className={styles.loading}><Spinner /></div>
      ) : !data ? (
        <ErrorState message="Failed to load the list." onRetry={() => refetch()} />
      ) : data.cheaters.length === 0 ? (
        <EmptyState icon="fas fa-user-slash" title="No names listed yet" />
      ) : (
        <>
          <div className={styles.search}>
            <SearchBar value={search} onChange={setSearch} placeholder="Search player…" aria-label="Search player" />
          </div>
          {cheaters.length === 0 ? (
            <EmptyState icon="fas fa-magnifying-glass" title="No matching names" />
          ) : (
            <div className={styles.list}>
              <div className={styles.columns} aria-hidden="true">
                <span>Name</span>
                <span>Status</span>
                <span>Board</span>
                <span>Activity</span>
                <span>Clips</span>
              </div>
              <ul>
                {cheaters.map((c) => <Row key={c.id} cheater={c} now={now} />)}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Row({ cheater, now }: { cheater: PublicCheater; now: Date }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()

  return (
    <li className={styles.item}>
      <button
        type="button"
        className={styles.row}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={styles.name}>
          <i className={`fas ${open ? 'fa-chevron-down' : 'fa-chevron-right'} ${styles.chevron}`} aria-hidden="true" />
          <span>{cheater.name}</span>
        </span>
        <span><Badge variant={STATUS_VARIANT[cheater.status]}>{STATUS_LABEL[cheater.status]}</Badge></span>
        <span className={styles.board}>{boardText(cheater, now)}</span>
        <span className={cheater.activity.playing ? styles.playing : styles.activity}>{activityText(cheater, now)}</span>
        <span className={styles.clips}>{clipCountText(cheater.clips.length)}</span>
      </button>
      {open && <Details id={panelId} cheater={cheater} />}
    </li>
  )
}

function Details({ id, cheater }: { id: string; cheater: PublicCheater }) {
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['cheaters', cheater.id, 'timeline'],
    queryFn: () => cheatersApi.timeline(cheater.id),
    refetchInterval: REFETCH_MS,
  })

  return (
    <div id={id} className={styles.details}>
      {cheater.note && <p className={styles.note}>{cheater.note}</p>}

      {cheater.steamUrl && (
        <p className={styles.steam}>
          <a href={cheater.steamUrl} target="_blank" rel="noopener noreferrer nofollow">
            <i className="fab fa-steam" aria-hidden="true" /> Steam profile
          </a>
          <span className={styles.quiet}>Added by our admins</span>
        </p>
      )}

      <section>
        <h3 className={styles.heading}>Clips</h3>
        {cheater.clips.length === 0 ? (
          <p className={styles.quiet}>No clips yet.</p>
        ) : (
          <ul className={styles.clipList}>
            {cheater.clips.map((clip) => (
              <li key={clip.id}>
                <a href={clip.url} target="_blank" rel="noopener noreferrer nofollow">
                  {clip.title || clip.url}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className={styles.heading}>Timeline this season</h3>
        {isLoading ? (
          <Spinner size={20} />
        ) : !data ? (
          <ErrorState message="Failed to load the timeline." onRetry={() => refetch()} />
        ) : data.items.length === 0 ? (
          <p className={styles.quiet}>No activity recorded this season.</p>
        ) : (
          <ul className={styles.timeline}>
            {data.items.map((item) => (
              <li key={`${item.type}-${item.at}`}>
                <span>{timelineText(item)}</span>
                <time className={styles.time} dateTime={item.at}>{dateTime(item.at)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function timelineText(item: CheaterTimelineItem): string {
  if (item.type === 'played') {
    const sign = item.delta > 0 ? '+' : item.delta < 0 ? '−' : '±'
    return `Played · ${fmt(item.rankScore)} RS (${sign}${fmt(Math.abs(item.delta))}) · #${fmt(item.rank)}`
  }
  if (item.type === 'appeared') {
    return item.rank === null ? 'Appeared on the board' : `Appeared on the board at #${fmt(item.rank)}`
  }
  return item.rank === null ? 'Left the board' : `Left the board (was #${fmt(item.rank)})`
}
