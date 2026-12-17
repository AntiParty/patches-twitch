/*
 * Generic vertical sidebar used by the dashboard and admin layouts.
 * Driven by an item config so it stays reusable. Items can be:
 *  - internal route links (NavLink, auto active state)
 *  - external links (open in a new tab)
 *  - actions (onClick)
 * Markup/classes mirror the legacy dashboard sidebar.
 */
import { Fragment, useState, type ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import styles from './Sidebar.module.css'

export interface SidebarItem {
  label: string
  /** Font Awesome class, e.g. "fas fa-home". */
  icon: string
  /** Internal route (NavLink). */
  to?: string
  /** External URL (new tab). */
  href?: string
  /** Action handler. */
  onClick?: () => void
  /** Render with a warning accent + top divider (e.g. Admin link). */
  variant?: 'default' | 'accent'
  /** Only match the route exactly (for index routes like the overview). */
  end?: boolean
  /** Optional group label; consecutive items sharing a section render under one heading. */
  section?: string
}

interface SidebarProps {
  collapsible?: boolean
  items: SidebarItem[]
  logo?: ReactNode
  footer?: ReactNode
}

export function Sidebar({ items, logo, footer, collapsible }: SidebarProps) {
  const [open, setOpen] = useState(false)
  return (
    <aside className={`${styles.sidebar} ${collapsible ? styles.collapsible : ''}`} data-open={open}>
      {collapsible ? (
        <div className={styles.brandRow}>
          {logo}
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            <i className={open ? 'fas fa-xmark' : 'fas fa-bars'} aria-hidden="true" />
            Admin menu
          </button>
        </div>
      ) : logo}

      <ul className={styles.navMenu}>
        {items.map((item, i) => (
          <Fragment key={item.label}>
            {item.section && item.section !== items[i - 1]?.section && (
              <li className={styles.sectionLabel}>{item.section}</li>
            )}
            <li>{renderItem(item)}</li>
          </Fragment>
        ))}
      </ul>

      {footer && <div className={styles.footer}>{footer}</div>}
    </aside>
  )
}

function renderItem(item: SidebarItem) {
  const className = item.variant === 'accent' ? `${styles.navItem} ${styles.accent}` : styles.navItem
  const inner = (
    <>
      <i className={item.icon} />
      <span>{item.label}</span>
    </>
  )

  if (item.to) {
    return (
      <NavLink
        to={item.to}
        end={item.end}
        className={({ isActive }) => (isActive ? `${className} ${styles.active}` : className)}
      >
        {inner}
      </NavLink>
    )
  }
  if (item.href) {
    return (
      <a className={className} href={item.href} target="_blank" rel="noreferrer">
        {inner}
      </a>
    )
  }
  return (
    <button type="button" className={className} onClick={item.onClick}>
      {inner}
    </button>
  )
}
