import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Button } from '@/components/buttons/Button'
import type { GiveawayEntrant } from '@/types/giveaway'
import {
  avatarInitial,
  buildReelCards,
  eligibleEntryTotal,
  giveawayWinChance,
  reelLandingOffset,
  shouldLoadReelAvatar,
  twitchAvatarUrl,
} from './giveawayDisplay'
import styles from './GiveawayReveal.module.css'

const REVEAL_SECONDS = 7
const ANNOUNCEMENT_DELAY_MS = 1800
const REEL_LEAD_IN_CARDS = 8
const REEL_TRAILING_CARDS = 10
const REEL_CARD_WIDTH = 132
const REEL_CARD_GAP = 12
const DEFAULT_REEL_VIEWPORT_WIDTH = 660

interface GiveawayRevealProps {
  entrants: GiveawayEntrant[]
  winner: string
  slot: number
  total: number
  onRevealed: () => void
  onClose: () => void
}

export function GiveawayReveal({
  entrants,
  winner,
  slot,
  total,
  onRevealed,
  onClose,
}: GiveawayRevealProps) {
  const reduceMotion = useReducedMotion()
  const [done, setDone] = useState(false)
  const revealedRef = useRef(false)
  const announcementTimeoutRef = useRef<number | null>(null)
  const announcedRef = useRef(false)
  // The parent passes a new function on every poll.
  const onRevealedRef = useRef(onRevealed)
  useEffect(() => {
    onRevealedRef.current = onRevealed
  }, [onRevealed])
  const reelViewportRef = useRef<HTMLDivElement | null>(null)
  const [reelViewportWidth, setReelViewportWidth] = useState(DEFAULT_REEL_VIEWPORT_WIDTH)
  const [winnerAvatarFailed, setWinnerAvatarFailed] = useState(false)
  const reelCards = useMemo(
    () => buildReelCards(entrants, winner, REEL_LEAD_IN_CARDS, REEL_TRAILING_CARDS),
    [entrants, winner],
  )
  const eligibleTotal = useMemo(() => eligibleEntryTotal(entrants), [entrants])
  const winnerIndex = Math.max(0, reelCards.findIndex((card) => card.isWinner))
  const winnerChance = giveawayWinChance(entrants, winner)
  const landingOffset = reelLandingOffset(
    winnerIndex,
    REEL_CARD_WIDTH,
    REEL_CARD_GAP,
    reelViewportWidth,
  )

  useEffect(() => {
    const viewport = reelViewportRef.current
    if (!viewport) return
    const updateWidth = () => setReelViewportWidth(viewport.clientWidth || DEFAULT_REEL_VIEWPORT_WIDTH)
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  const announce = useCallback(() => {
    if (!revealedRef.current || announcedRef.current) return
    announcedRef.current = true
    if (announcementTimeoutRef.current !== null) window.clearTimeout(announcementTimeoutRef.current)
    onRevealedRef.current()
  }, [])

  const completeReveal = useCallback(() => {
    setDone(true)
    if (revealedRef.current) return
    revealedRef.current = true
    announcementTimeoutRef.current = window.setTimeout(announce, ANNOUNCEMENT_DELAY_MS)
  }, [announce])

  useEffect(() => {
    const timeout = window.setTimeout(
      completeReveal,
      reduceMotion ? 50 : REVEAL_SECONDS * 1000 + 250,
    )
    return () => window.clearTimeout(timeout)
  }, [completeReveal, reduceMotion])

  useEffect(() => () => announce(), [announce])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && done) {
        announce()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [announce, done, onClose])

  return (
    <motion.div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="giveaway-reveal-title"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <motion.section
        className={styles.panel}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
      >
        <div className={styles.eyebrow}>Secure draw complete</div>
        <h2 id="giveaway-reveal-title" className={styles.title}>
          {done ? 'Winner selected' : 'Spinning for the winner'}
        </h2>
        <p className={styles.explainer}>
          {done
            ? 'The secure result is locked in. Chat will announce it in a moment.'
            : 'Every eligible entry was included in the secure draw.'}
        </p>

        <div className={styles.reelStage}>
          <div
            className={`${styles.reelMarker} ${done ? styles.reelMarkerLocked : ''}`}
            aria-hidden="true"
          />
          <div className={styles.reelViewport} ref={reelViewportRef}>
            <motion.div
              className={styles.reelTrack}
              initial={{ x: 0 }}
              animate={{ x: -landingOffset }}
              transition={{
                duration: reduceMotion ? 0.01 : REVEAL_SECONDS,
                ease: [0.08, 0.76, 0.14, 1],
              }}
              onAnimationComplete={completeReveal}
            >
              {reelCards.map((card, index) => {
                const loadAvatar = shouldLoadReelAvatar(done, Boolean(card.isWinner))
                const avatarUrl = loadAvatar ? twitchAvatarUrl(card.username) : null
                return (
                  <article
                    className={`${styles.reelCard} ${card.isWinner ? styles.reelCardWinner : ''}`}
                    key={`${card.entryNumber}-${index}`}
                  >
                    <span className={styles.avatar} aria-hidden="true">
                      {avatarUrl && !winnerAvatarFailed && (
                        <img
                          src={avatarUrl}
                          alt=""
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={() => setWinnerAvatarFailed(true)}
                        />
                      )}
                      <span className={styles.avatarFallback}>{avatarInitial(card.username)}</span>
                    </span>
                    <strong>@{card.username}</strong>
                    <span>Entry #{card.entryNumber.toLocaleString()}</span>
                  </article>
                )
              })}
            </motion.div>
          </div>
        </div>

        <AnimatePresence initial={false} mode="wait">
          {done ? (
            <motion.div
              key="winner"
              className={styles.reelWinner}
              initial={{ opacity: 0, scale: 0.25 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
              aria-live="polite"
            >
              <span>Winner</span>
              <strong>@{winner}</strong>
              <span className={styles.reelChance}>{winnerChance.toLocaleString()}% chance to win</span>
            </motion.div>
          ) : (
            <div className={styles.reelCount}>
              <strong>{eligibleTotal.toLocaleString()}</strong>
              <span>eligible entries</span>
            </div>
          )}
        </AnimatePresence>

        <div className={styles.resultLine}>
          {done ? (
            <>
              Entry <b>#{slot.toLocaleString()}</b> of {total.toLocaleString()}
            </>
          ) : eligibleTotal > reelCards.length ? (
            `${reelCards.length} representative cards · all ${eligibleTotal.toLocaleString()} eligible entries were in the draw`
          ) : (
            `${eligibleTotal.toLocaleString()} entries in the reel`
          )}
        </div>

        <div className={styles.actions}>
          {done ? (
            <Button
              icon="fas fa-check"
              onClick={() => {
                announce()
                onClose()
              }}
            >
              Return to giveaway
            </Button>
          ) : (
            <Button variant="ghost" onClick={completeReveal}>
              Reveal now
            </Button>
          )}
        </div>
      </motion.section>
    </motion.div>
  )
}
