/*
 * Platform account names Embark publishes for a player. These are display names,
 * not profile ids, so they are plain text: a name must never link to a profile.
 */
import type { LeaderboardEntry } from '@/types/leaderboard'
import styles from './Leaderboard.module.css'

type PlatformNames = Pick<LeaderboardEntry, 'steamName' | 'psnName' | 'xboxName'>

const PLATFORMS = [
  { platform: 'Steam', key: 'steamName', icon: 'https://cdn.simpleicons.org/steam/a1a1aa' },
  { platform: 'PlayStation', key: 'psnName', icon: 'https://cdn.simpleicons.org/playstation/a1a1aa' },
  { platform: 'Xbox', key: 'xboxName', icon: '/assets/icons/xbox.svg' },
] as const

type Platform = (typeof PLATFORMS)[number]['platform']

const ICONS = Object.fromEntries(PLATFORMS.map((p) => [p.platform, p.icon])) as Record<Platform, string>

export function linkedAccountsOf(player: PlatformNames): { platform: Platform; name: string }[] {
  return PLATFORMS.flatMap(({ platform, key }) => {
    const name = player[key]?.trim()
    return name ? [{ platform, name }] : []
  })
}

export function LinkedAccounts({ player }: { player: PlatformNames }) {
  const accounts = linkedAccountsOf(player)
  if (accounts.length === 0) {
    return (
      <span className={styles.noAccounts}>
        <span aria-hidden="true">—</span>
        <span className="sr-only">No linked accounts</span>
      </span>
    )
  }
  return (
    <ul className={styles.accounts}>
      {accounts.map(({ platform, name }) => (
        <li key={platform} className={styles.account} title={`${platform}: ${name}`}>
          <img className={styles.platformIcon} src={ICONS[platform]} alt={platform} width={14} height={14} />
          <bdi className={styles.accountName}>{name}</bdi>
        </li>
      ))}
    </ul>
  )
}
