/*
 * Per-route <title>, meta description and canonical URL. The SPA ships one
 * static index.html, so without this every page is titled "FinalsRS" in search.
 * Private pages (dashboard, admin) are marked noindex.
 */
import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

const SITE = 'https://finalsrs.com'
const DEFAULT_TITLE = 'FinalsRS — THE FINALS ranked Twitch bot & OBS overlay'
const DEFAULT_DESCRIPTION =
  'Free Twitch bot for THE FINALS streamers: answers !rank in chat, tracks ranked progress during your stream, and provides OBS overlays.'

interface PageMeta {
  title: string
  description: string
  /** Public, but kept out of search: no indexing and no canonical URL. */
  noindex?: boolean
}

const PAGES: Record<string, PageMeta> = {
  '/': { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
  '/leaderboard': {
    title: 'THE FINALS Ranked Leaderboard — live ranks and RS | FinalsRS',
    description: 'Search the current THE FINALS ranked leaderboard by Embark ID: rank, league and ranked score.',
  },
  '/cheaters': {
    title: 'Cheaters | FinalsRS',
    description: 'Players FinalsRS admins suspect of cheating in THE FINALS, or who have been banned.',
    noindex: true,
  },
  '/twitch-drops': {
    title: 'THE FINALS Twitch Drops — current rewards and schedule | FinalsRS',
    description: 'Current THE FINALS Twitch Drops, how to claim them and when new rewards go live.',
  },
  '/docs': {
    title: 'FinalsRS Docs — Twitch chat commands and setup guide',
    description: 'Every FinalsRS chat command, how to set up the bot in your Twitch channel, and how to add the OBS overlay.',
  },
  '/ttk': {
    title: 'THE FINALS Time-to-Kill Calculator — weapon TTK | FinalsRS',
    description: 'Compare THE FINALS weapon time-to-kill by class health, range and fire mode.',
  },
  '/embark': {
    title: 'FinalsRS for Embark Studios — creator pilot proposal',
    description: 'How FinalsRS helps THE FINALS creators turn ranked progress into an interactive Twitch experience.',
  },
  '/developer': {
    title: 'FinalsRS Developer API — THE FINALS ranked data',
    description: 'Developer API documentation for FinalsRS ranked leaderboard data.',
  },
  '/legal': {
    title: 'Legal — Terms and Privacy | FinalsRS',
    description: 'FinalsRS terms of service and privacy policy.',
  },
}

const PRIVATE_PREFIXES = ['/dashboard', '/admin', '/statistics', '/botmetrics', '/overlay', '/subscribe', '/banned', '/system-message']

export function resolveRouteMeta(pathname: string) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const page = PAGES[path]
  return {
    ...(page ?? { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION }),
    canonical: page && !page.noindex ? `${SITE}${path === '/' ? '' : path}` : null,
    noindex: !page || !!page.noindex || PRIVATE_PREFIXES.some((prefix) => path.startsWith(prefix)),
  }
}

function setHeadTag(selector: string, create: () => HTMLElement, apply: (el: HTMLElement) => void) {
  let el = document.head.querySelector<HTMLElement>(selector)
  if (!el) {
    el = create()
    document.head.appendChild(el)
  }
  apply(el)
  return el
}

export function RouteMeta() {
  const { pathname } = useLocation()

  useEffect(() => {
    const meta = resolveRouteMeta(pathname)
    document.title = meta.title

    setHeadTag('meta[name="description"]', () => Object.assign(document.createElement('meta'), { name: 'description' }),
      (el) => el.setAttribute('content', meta.description))

    setHeadTag('meta[name="robots"]', () => Object.assign(document.createElement('meta'), { name: 'robots' }),
      (el) => el.setAttribute('content', meta.noindex ? 'noindex, nofollow' : 'index, follow'))

    const canonical = document.head.querySelector('link[rel="canonical"]')
    if (meta.canonical) {
      setHeadTag('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }),
        (el) => el.setAttribute('href', meta.canonical!))
    } else {
      canonical?.remove()
    }
  }, [pathname])

  return null
}
