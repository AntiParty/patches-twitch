/* Winner list with per-winner actions, shared by the live card and past giveaways. */
import { Button } from '@/components/buttons/Button'
import { Badge } from '@/components/data-display/Badge'
import type { GiveawayRerollRecord, GiveawayWinnerRecord } from '@/types/giveaway'
import styles from './GiveawayWinners.module.css'

export interface WinnerActions {
  /** A draw or reroll is in progress. */
  busy: boolean
  announcing: boolean
  claiming: boolean
}

interface GiveawayWinnersProps extends WinnerActions {
  winners: GiveawayWinnerRecord[]
  rerolls: GiveawayRerollRecord[]
  /** Nobody is left who could replace a winner. */
  noEligible: boolean
  onReroll: (winner: GiveawayWinnerRecord) => void
  onAnnounce: (winner: GiveawayWinnerRecord) => void
  onClaim: (winner: GiveawayWinnerRecord) => void
}

export function GiveawayWinners({
  winners,
  rerolls,
  noEligible,
  busy,
  announcing,
  claiming,
  onReroll,
  onAnnounce,
  onClaim,
}: GiveawayWinnersProps) {
  return (
    <div>
      <ol className={styles.list}>
        {winners.map((winner, index) => {
          const claimed = Boolean(winner.claimedAt)
          return (
            <li key={winner.userId} className={styles.row}>
              <span className={styles.identity}>
                <span className={styles.number}>{index + 1}</span>
                <strong className={styles.name}>@{winner.username}</strong>
                {claimed && <Badge variant="success">Claimed</Badge>}
                {winner.announcement?.status === 'failed' && <span className={styles.unsent}>Not announced</span>}
                {winner.announcement?.status === 'unknown' && (
                  <span className={styles.unsent}>Announcement not confirmed</span>
                )}
              </span>
              <span className={styles.actions}>
                {!claimed && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="fas fa-rotate"
                    className={styles.action}
                    disabled={busy || noEligible}
                    onClick={() => onReroll(winner)}
                  >
                    Reroll
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  icon="fas fa-bullhorn"
                  className={styles.action}
                  disabled={announcing}
                  onClick={() => onAnnounce(winner)}
                  aria-label={`Announce @${winner.username} in chat`}
                  title="Announce in chat"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon="fas fa-check"
                  className={`${styles.action} ${claimed ? styles.pressed : ''}`}
                  disabled={claiming || busy}
                  onClick={() => onClaim(winner)}
                  aria-label={`Claimed by @${winner.username}`}
                  aria-pressed={claimed}
                  title={claimed ? 'Unmark as claimed' : 'Mark as claimed'}
                />
              </span>
            </li>
          )
        })}
      </ol>
      {noEligible && winners.length > 0 && (
        <p className={styles.note}>Everyone else who entered has already been drawn.</p>
      )}
      {rerolls.length > 0 && (
        <ul className={styles.rerolls}>
          {rerolls.map((reroll) => (
            <li key={reroll.userId}>
              @{reroll.username} replaced by @{reroll.replacedByUsername}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
