import { useState } from 'react'
import styles from './ChatDemo.module.css'

const emotes: Record<string, string> = {
  Kappa: '25',
  PogChamp: '305954156',
  LUL: '425618',
  NotLikeThis: '58765',
  HeyGuys: '30259',
  SeemsGood: '64138',
  Kreygasm: '41',
  CoolStoryBob: '123171',
}

export function TwitchEmote({ name }: { name: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span>{name}</span>
  return (
    <img className={styles.emote} width={26} height={26} title={name} alt={name}
      src={`https://static-cdn.jtvnw.net/emoticons/v2/${emotes[name]}/default/dark/2.0`}
      onError={() => setFailed(true)} />
  )
}

export function ChatText({ text }: { text: string }) {
  return text.split(/(\s+)/).map((token, i) => Object.hasOwn(emotes, token)
    ? <TwitchEmote key={i + token} name={token} />
    : token)
}

export function EmotePicker({ onPick }: { onPick: (name: string) => void }) {
  return (
    <div className={`${styles.popup} ${styles.picker}`}>
      {Object.keys(emotes).map(name => (
        <button key={name} type="button" onClick={() => onPick(name)}>
          <TwitchEmote name={name} />
        </button>
      ))}
    </div>
  )
}
