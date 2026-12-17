import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/hooks/useAuth'
import { publicApi } from '@/api/public'
import { DashboardShowcase } from './DashboardShowcase'
import { ChatDemo } from './ChatDemo'
import { commands } from './demoCommands'
import { StreamerMarquee } from './StreamerMarquee'
import styles from './Landing.module.css'

function formatStat(n: number): string {
  if (n >= 10_000) {
    return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
  }
  return new Intl.NumberFormat('en').format(n)
}

export function Landing() {
  const { isAuthenticated } = useAuth()

  const { data: stats } = useQuery({
    queryKey: ['public-stats'],
    queryFn: publicApi.getStats,
    staleTime: 5 * 60_000,
    retry: 1,
  })

  const primaryHref = isAuthenticated ? '/dashboard' : '/login'

  // Only real platform totals; below the threshold the row is left out.
  const metrics =
    stats && stats.userCount >= 500 && stats.commandsProcessed >= 100_000
      ? [
          { value: formatStat(stats.userCount), label: 'Channels' },
          { value: formatStat(stats.commandsProcessed), label: 'Commands answered' },
        ]
      : null

  return (
    <div className={styles.root}>
      <section className={styles.hero} aria-labelledby="landing-h1">
        <div className={styles.atmosphere} aria-hidden="true" />
        <div className={styles.heroInner}>
          <div className={styles.intro}>
            <h1 id="landing-h1" className={styles.headline}>
              Your rank in<br />THE FINALS,<br />live in chat.
            </h1>
            <p className={styles.sub}>
              FinalsRS shows your Twitch viewers your rank, session stats and the Top 500 cutoff while you play.
            </p>
            <div className={styles.actions}>
              <a href={primaryHref} className={styles.cta}>
                <i className="fa-brands fa-twitch" aria-hidden="true" />
                {isAuthenticated ? 'Open dashboard' : 'Add to Twitch free'}
              </a>
              <a href="#commands" className={styles.secondary}>View commands</a>
            </div>
          </div>
          <ChatDemo />
        </div>

        <StreamerMarquee />
      </section>

      <div className={styles.below}>
        {metrics && (
          <section className={styles.metrics} aria-label="Platform totals">
            {metrics.map((m) => (
              <div key={m.label} className={styles.metric}>
                <span className={styles.metricValue}>{m.value}</span>
                <span className={styles.metricLabel}>{m.label}</span>
              </div>
            ))}
          </section>
        )}

        <section className={styles.section} id="commands">
          <h2 className={styles.sectionTitle}>Commands your viewers can use</h2>
          <ul className={styles.cmdList}>
            {commands.map((c) => (
              <li key={c.name}>
                <a href={`/docs#cmd-${c.name.slice(1)}`}>{c.name}</a>
                <span>{c.description}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className={styles.section} id="more">
          <h2 className={styles.sectionTitle}>Track your session from the dashboard</h2>
          <DashboardShowcase />
          <div className={styles.featureRow}>
            {FEATURES.map((f) => (
              <div key={f.title} className={styles.feature}>
                <i className={`fa-solid ${f.icon}`} aria-hidden="true" />
                <h3>
                  {f.title}
                  {f.premium && <span className={styles.premiumTag}>Premium</span>}
                </h3>
                <p>{f.desc}</p>
              </div>
            ))}
          </div>
        </section>

        <section className={styles.section} id="setup">
          <h2 className={styles.sectionTitle}>Set up FinalsRS in three steps</h2>
          <ol className={styles.steps}>
            <li>
              <span>01</span>
              <div>
                <strong>Connect Twitch</strong>
                <p>The bot joins your channel</p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Link your player name</strong>
                <p>
                  <code>!link Name#1234</code>
                </p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Check your rank</strong>
                <p>Type <code>!rank</code> in chat</p>
              </div>
            </li>
          </ol>
        </section>

        <section className={styles.endCta}>
          <h2 className={styles.endTitle}>Add FinalsRS to your channel</h2>
          <p className={styles.endSub}>Free for streamers. Connect your Twitch account to get started.</p>
          <div className={styles.endActions}>
            <a href={primaryHref} className={styles.cta}>
              {isAuthenticated ? 'Open dashboard' : 'Get started free'}
            </a>
            <a href="/docs" className={styles.ghostLink}>
              All commands
            </a>
          </div>
        </section>
      </div>
    </div>
  )
}

const FEATURES = [
  { icon: 'fa-display', title: 'OBS overlays', desc: 'Show your rank and session gains on stream' },
  { icon: 'fa-comment-dots', title: 'Custom responses', desc: 'Write replies in your channel’s voice' },
  { icon: 'fa-chart-simple', title: 'Predictions', desc: 'Free presets, plus automated ranked runs', premium: true },
  { icon: 'fa-robot', title: 'Custom bot', desc: 'Reply from your own bot account', premium: true },
]
