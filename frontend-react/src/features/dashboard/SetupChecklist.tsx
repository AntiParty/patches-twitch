/*
 * Setup checklist: confirms FinalsRS actually works in chat. Hidden once every
 * step is done so it never nags an activated channel.
 */
import { useSetupChecklist } from './hooks'
import styles from './SetupChecklist.module.css'

export function SetupChecklist() {
  const { data } = useSetupChecklist()
  if (!data || data.complete) return null

  return (
    <section className={styles.card} aria-label="Setup checklist">
      <h3 className={styles.title}>Finish setting up</h3>
      <ul className={styles.list}>
        {data.steps.map((step) => (
          <li key={step.id} className={step.done ? styles.done : styles.todo}>
            <span className={styles.mark} aria-hidden="true">{step.done ? '✓' : '○'}</span>
            <span>
              {step.label}
              {!step.done && step.hint && <span className={styles.hint}>{step.hint}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
