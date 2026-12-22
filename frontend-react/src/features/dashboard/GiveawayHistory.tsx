/* Ended giveaways and finished rounds, each still open to rerolls. */
import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { giveawaysApi } from '@/api/giveaways'
import { Button } from '@/components/buttons/Button'
import { Card } from '@/components/cards/Card'
import { EmptyState } from '@/components/feedback/EmptyState'
import { ErrorState } from '@/components/feedback/ErrorState'
import { Skeleton } from '@/components/feedback/Skeleton'
import { Table, type Column } from '@/components/tables/Table'
import type { Giveaway, GiveawayEntrant, GiveawayHistoryItem, GiveawayWinnerRecord } from '@/types/giveaway'
import { describeGiveawaySettings } from './giveawayDisplay'
import { GiveawayWinners, type WinnerActions } from './GiveawayWinners'
import styles from './GiveawayHistory.module.css'

interface GiveawayHistoryProps extends WinnerActions {
  onReroll: (giveaway: Giveaway, winner: GiveawayWinnerRecord) => void
  onAnnounce: (giveaway: Giveaway, winner: GiveawayWinnerRecord) => void
  onClaim: (giveaway: Giveaway, winner: GiveawayWinnerRecord) => void
}

const entrantColumns: Column<GiveawayEntrant>[] = [
  { key: 'username', header: 'Viewer' },
  { key: 'count', header: 'Entries', align: 'right' },
]

const formatDate = (value: string) => {
  const date = new Date(value)
  return date.toLocaleString([], {
    // History has no age limit, so older entries need their year.
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

const plural = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`

export function GiveawayHistory(props: GiveawayHistoryProps) {
  const [openId, setOpenId] = useState<number | null>(null)
  const query = useInfiniteQuery({
    queryKey: ['giveaways', 'history'],
    queryFn: ({ pageParam }) => giveawaysApi.history(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
  const items = query.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <Card title="Past giveaways" subtitle="Ended giveaways and finished rounds. You can still reroll winners here.">
      {query.isLoading ? (
        <Skeleton height={44} lines={3} />
      ) : !query.data ? (
        <ErrorState title="Past giveaways unavailable" message="Nothing has been lost. Try loading them again." onRetry={() => query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="fas fa-clock-rotate-left" title="No past giveaways yet" description="Rounds are saved here when you start the next one or end a giveaway." />
      ) : (
        <ul className={styles.list}>
          {items.map((item) => (
            <HistoryRow
              key={item.id}
              item={item}
              open={openId === item.id}
              onToggle={() => setOpenId(openId === item.id ? null : item.id)}
              {...props}
            />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div className={styles.more}>
          <Button variant="ghost" size="sm" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
            Show more
          </Button>
        </div>
      )}
    </Card>
  )
}

function HistoryRow({
  item,
  open,
  onToggle,
  onReroll,
  onAnnounce,
  onClaim,
  ...actions
}: GiveawayHistoryProps & { item: GiveawayHistoryItem; open: boolean; onToggle: () => void }) {
  return (
    <li className={styles.item}>
      <button type="button" className={styles.summary} aria-expanded={open} onClick={onToggle}>
        <i className={`fas ${open ? 'fa-chevron-down' : 'fa-chevron-right'} ${styles.chevron}`} aria-hidden="true" />
        <span className={styles.text}>
          <span className={styles.title}>
            {item.prize || 'Giveaway'}
            {item.roundNumber > 1 && <span className={styles.round}>Round {item.roundNumber}</span>}
          </span>
          <span className={styles.meta}>
            {formatDate(item.closedAt ?? item.createdAt)}, {plural(item.viewerCount, 'viewer', 'viewers')},{' '}
            {plural(item.entryCount, 'entry', 'entries')}
          </span>
          <span className={styles.meta}>
            {item.winners.length > 0 ? item.winners.map((w) => `@${w.username}`).join(', ') : 'No winners drawn'}
          </span>
        </span>
      </button>
      {open && (
        <div className={styles.details}>
          {item.winners.length > 0 && (
            <GiveawayWinners
              winners={item.winners}
              rerolls={item.rerolls}
              noEligible={item.eligibleViewerCount === 0}
              onReroll={(winner) => onReroll(item, winner)}
              onAnnounce={(winner) => onAnnounce(item, winner)}
              onClaim={(winner) => onClaim(item, winner)}
              {...actions}
            />
          )}
          <p className={styles.meta}>{describeGiveawaySettings(item)}</p>
          {item.entryCount > 0 && <Entrants giveawayId={item.id} />}
        </div>
      )}
    </li>
  )
}

function Entrants({ giveawayId }: { giveawayId: number }) {
  const [shown, setShown] = useState(false)
  const query = useQuery({
    queryKey: ['giveaways', 'entries', giveawayId],
    queryFn: () => giveawaysApi.entries(giveawayId),
    enabled: shown,
    // Only ended giveaways are listed, and their entrants never change.
    staleTime: Infinity,
  })

  if (!shown) {
    return (
      <div>
        <Button variant="ghost" size="sm" icon="fas fa-users" onClick={() => setShown(true)}>
          View entrants
        </Button>
      </div>
    )
  }
  if (query.isError) {
    return <ErrorState title="Entrants unavailable" onRetry={() => query.refetch()} />
  }
  return (
    <div className={styles.entrants}>
      <Table columns={entrantColumns} data={query.data?.perUser ?? []} rowKey={(r) => r.userId} loading={query.isLoading} />
    </div>
  )
}
