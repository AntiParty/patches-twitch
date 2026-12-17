import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useClickOutside } from '@/hooks/useClickOutside'
import { commands, demoReply } from './demoCommands'
import { initial, messageDelay, stream, users, type Line } from './demoConversation'
import { ChatText, EmotePicker } from './TwitchEmote'
import styles from './ChatDemo.module.css'

function append(lines: Line[], line: Line) {
  return [...lines.slice(-79), line]
}

function Badge({ kind }: { kind: string }) {
  if (!kind) return null
  const mod = kind === 'mod'
  const prime = kind === 'prime'
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-label={mod ? 'Moderator' : prime ? 'Prime' : 'VIP'} role="img">
      <rect width="18" height="18" rx="2" fill={mod ? '#00ad48' : prime ? '#1685ef' : '#e005b9'} />
      <path fill="white" d={mod ? 'M15 3v4l-6 5 1 1-1 1-2-2-3 3-1-1 3-3-2-2 1-1 1 1 5-6z'
        : prime ? 'M2 5l4 3 3-5 3 5 4-3-2 8H4z'
        : 'M2 8l3-4h8l3 4-7 7z'} />
    </svg>
  )
}

export function ChatDemo() {
  const [lines, setLines] = useState(initial)
  const [draft, setDraft] = useState('')
  const [panel, setPanel] = useState<'users' | 'emotes' | 'settings' | null>(null)
  const [large, setLarge] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLElement>(null)
  useClickOutside(root, () => setPanel(null), !!panel)

  const [paused, setPaused] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [visible, setVisible] = useState(false)
  const [reading, setReading] = useState(false)
  const [pending, setPending] = useState<Line[]>([])
  const cursor = useRef(0)

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    if (root.current) observer.observe(root.current)
    return () => observer.disconnect()
  }, [])

  // Give manual commands priority, even when the simulated audience is paused.
  const reply = pending[0]
  useEffect(() => {
    if (!reply) return
    const timer = window.setTimeout(() => {
      setLines(previous => append(previous, reply))
      setPending(queue => queue.slice(1))
    }, messageDelay(reply))
    return () => window.clearTimeout(timer)
  }, [reply])

  useEffect(() => {
    if (paused || reading || !visible || panel || pending.length) return
    const next = stream[cursor.current]
    const timer = window.setTimeout(() => {
      cursor.current = (cursor.current + 1) % stream.length
      setLines(previous => append(previous, next))
    }, messageDelay(next))
    return () => window.clearTimeout(timer)
  }, [lines, paused, reading, visible, panel, pending])

  useLayoutEffect(() => {
    const node = log.current
    if (reading || !node) return
    node.scrollTop = node.scrollHeight
    if (lines !== initial && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const distance = Math.min(60, node.lastElementChild?.clientHeight ?? 0)
      node.animate([{ transform: `translateY(${distance}px)` }, { transform: 'none' }],
        { duration: 170, easing: 'ease-out' })
    }
  }, [lines, large, reading])

  function send(message: string) {
    const text = message.trim()
    if (!text) return
    setReading(false)
    setLines(previous => append(previous, { user: 'You', text }))
    const reply = demoReply(text)
    if (reply) setPending(queue => [...queue, { user: 'FinalsRS', text: reply }])
    setPanel(null)
  }

  return (
    <aside ref={root} className={styles.demo} aria-label="Twitch chat demo">
      <div className={styles.chat}>
        <div className={styles.bar}>
          <button type="button" aria-label="Reset demo" title="Reset demo" onClick={() => {
            cursor.current = 0
            setPending([])
            setReading(false)
            setLines(initial)
            setLarge(false)
            setDraft('')
            setPanel(null)
            if (log.current) log.current.scrollTop = log.current.scrollHeight
          }}><i className="fa-solid fa-rotate-left" /></button>
          Stream Chat
          <button type="button" aria-label="Users in chat" aria-expanded={panel === 'users'}
            onClick={() => setPanel(panel === 'users' ? null : 'users')}>
            <i className="fa-solid fa-user-group" />
          </button>
        </div>
        {panel === 'users' && <div className={styles.people}>
          <strong>Users in chat</strong>
          {Object.entries(users).map(([name, [color]]) => <div key={name} style={{ color }}>{name}</div>)}
        </div>}
        <div className={styles.viewport}>
          <div className={styles.log} role="log" aria-live="off" aria-label="Demo messages" ref={log}
            onScroll={event => {
              const node = event.currentTarget
              setReading(node.scrollHeight - node.scrollTop - node.clientHeight > 8)
            }}
            style={{ fontSize: large ? 16 : 14 }} onClick={() => setPanel(null)}>
            {lines.map(({ user, text }, i) => (
              <p key={i}>
                <Badge kind={users[user][1]} />
                <b style={{ color: users[user][0] }}>{user}</b>: <ChatText text={text} />
              </p>
            ))}
          </div>
        </div>
        <form onSubmit={event => {
          event.preventDefault()
          send(draft)
          setDraft('')
          input.current?.focus()
        }}>
          {panel === 'settings' && <label className={styles.popup}>
            <input type="checkbox" checked={large} onChange={() => setLarge(!large)} /> Larger chat text
          </label>}
          {panel === 'emotes' && <EmotePicker onPick={name => {
            const message = [draft.trimEnd(), name].filter(Boolean).join(' ')
            if (message.length <= 500) setDraft(message.length < 500 ? message + ' ' : message)
            setPanel(null)
            input.current?.focus()
          }} />}
          <div className={styles.field}>
            <input ref={input} value={draft} maxLength={500} placeholder="Send a message"
              aria-label="Send a demo message" autoComplete="off" onFocus={() => setPanel(null)}
              onChange={event => setDraft(event.target.value)} />
            <button type="button" aria-label="Choose Twitch emote" aria-expanded={panel === 'emotes'}
              onClick={() => setPanel(panel === 'emotes' ? null : 'emotes')}>
              <i className="fa-regular fa-face-smile" />
            </button>
          </div>
          <div className={styles.tools}>
            <span>{reading || paused ? 'Demo paused' : 'Chat demo'}</span>
            <button type="button" aria-label={paused || reading ? 'Resume demo' : 'Pause demo'}
              onClick={() => {
                setPaused(!(paused || reading))
                setReading(false)
              }}>
              <i className={paused || reading ? 'fa-solid fa-play' : 'fa-solid fa-pause'} />
            </button>
            <button type="button" aria-label="Chat settings" aria-expanded={panel === 'settings'}
              onClick={() => setPanel(panel === 'settings' ? null : 'settings')}>
              <i className="fa-solid fa-gear" />
            </button>
            <button className={styles.submit}>Chat</button>
          </div>
        </form>
      </div>
      <div className={styles.tryRow}>
        Try
        {commands.map(({ name }) => (
          <button type="button" key={name} onClick={() => send(name)}>{name}</button>
        ))}
      </div>
    </aside>
  )
}
