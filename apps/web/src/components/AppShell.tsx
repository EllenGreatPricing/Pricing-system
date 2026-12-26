import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { Bell, ChevronDown, LogOut, Search } from 'lucide-react';
import { BrandLink } from './Brand';

export type NavItem = { to: string; label: string; short?: string; icon?: ComponentType<{ 'aria-hidden'?: boolean }>; end?: boolean };
export type NavSection = { heading?: string; items: NavItem[] };
/** Somewhere the top-bar search can take the reader. `hint` says what kind of place it is. */
export type SearchItem = { to: string; label: string; hint?: string };

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : undefined);

/**
 * Desktop (1024px and wider): a full-height forest rail with the EG mark at the top, the
 * navigation scrolling beneath it and Ellen Great's line at the foot; and a white top bar
 * with the search, the alerts bell and the account.
 * Phones and tablets: a slim forest top bar and a floating dock holding the first
 * navigation section, so the main destinations are always one thumb tap away.
 * An item with no icon shows the first letter of its label instead.
 */
export function AppShell({
  home,
  product,
  context,
  account,
  sections,
  notice,
  search,
  searchLabel = 'Search pages',
  alerts,
  onSignOut,
  children,
}: {
  home: string;
  product: string;
  context?: string;
  account: { name: string; detail: string };
  sections: NavSection[];
  /** A full-width strip above the page, for a state that applies to every screen. */
  notice?: ReactNode;
  /** What the top-bar search looks through. */
  search: SearchItem[];
  searchLabel?: string;
  /** The alerts page and how many alerts are unread. Left out, there is no bell. */
  alerts?: { to: string; unread: number };
  onSignOut: () => void;
  children: ReactNode;
}) {
  const primary = sections[0]?.items ?? [];
  const bell = (alerts: { to: string; unread: number }) => (
    <Link to={alerts.to} className="icon-btn" aria-label={alerts.unread ? `Notifications, ${alerts.unread} unread` : 'Notifications'} title="Notifications">
      <Bell aria-hidden />
      {alerts.unread > 0 && <span className="icon-count" aria-hidden="true">{alerts.unread > 99 ? '99+' : alerts.unread}</span>}
    </Link>
  );

  return (
    <div className="app">
      <aside className="rail">
        <BrandLink to={home} product={product} />
        <div className="rail-scroll">
          {sections.map((s, i) => (
            <nav key={i} className="nav" aria-label={s.heading ?? 'Main'}>
              {s.heading && <span className="nav-heading">{s.heading}</span>}
              {s.items.map(({ to, label, icon: Icon, end }) => (
                <NavLink key={to} to={to} end={end} className={active} title={label}>
                  {Icon
                    ? <span className="nav-glyph"><Icon aria-hidden /></span>
                    : <span className="nav-glyph mono" aria-hidden="true">{initials(label).slice(0, 1)}</span>}
                  <span className="label">{label}</span>
                </NavLink>
              ))}
            </nav>
          ))}
        </div>
        <p className="rail-line">Building the Engine Behind Operational Excellence for Food Businesses</p>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <ShellSearch items={search} label={searchLabel} />
          <span className="spacer" />
          {alerts && bell(alerts)}
          <AccountMenu account={account} onSignOut={onSignOut} />
        </header>
        <header className="mobile-top">
          <BrandLink to={home} />
          <span className="spacer" />
          {context && <span className="mobile-context" title={context}>{context}</span>}
          {alerts && bell(alerts)}
          <button type="button" className="icon-btn" onClick={onSignOut} aria-label="Sign out" title="Sign out"><LogOut aria-hidden /></button>
        </header>
        {notice && <div className="shell-notice" role="status">{notice}</div>}
        <main className="main" id="main">{children}</main>
      </div>

      <nav className="tabbar" aria-label="Main">
        {primary.slice(0, 5).map(({ to, label, short, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={active}>
            {Icon && <Icon aria-hidden />}
            <span>{short ?? label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

/**
 * The top-bar search: type part of a name, pick a place, go there. It looks through the list
 * it is given (pages, and for staff the businesses), so nothing is asked of the server.
 * Arrow keys move, Enter opens, Escape closes.
 */
function ShellSearch({ items, label }: { items: SearchItem[]; label: string }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((i) => `${i.label} ${i.hint ?? ''}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const close = () => { setOpen(false); setQuery(''); };
  const go = (i: SearchItem) => { close(); navigate(i.to); };
  useEffect(() => {
    if (open) listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current, open]);

  return (
    <div className="shell-search combo" role="search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <Search aria-hidden />
      <input
        className="input" type="search" role="combobox" aria-label={label} aria-expanded={open && !!q} aria-controls={listId} aria-autocomplete="list"
        autoComplete="off" placeholder={`${label}…`} value={query}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setCurrent(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCurrent((i) => Math.min(shown.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setCurrent((i) => Math.max(0, i - 1)); }
          else if (e.key === 'Enter' && shown[current]) { e.preventDefault(); go(shown[current]); }
          else if (e.key === 'Escape' && (open || query)) { e.preventDefault(); close(); }
        }}
      />
      {open && q && (
        <ul id={listId} role="listbox" ref={listRef} className="combo-list" tabIndex={-1}>
          {shown.length === 0 && <li className="combo-empty">Nothing matches “{query.trim()}”</li>}
          {shown.map((i, n) => (
            <li key={i.to} role="option" aria-selected={n === current} data-active={n === current}
              onMouseEnter={() => setCurrent(n)} onMouseDown={(e) => { e.preventDefault(); go(i); }}>
              {i.label}{i.hint && <span>{i.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Who is signed in, at the right of the top bar. Opens a short menu that holds Sign out. */
function AccountMenu({ account, onSignOut }: { account: { name: string; detail: string }; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div className="account" ref={ref}>
      <button type="button" className="account-btn" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">{initials(account.name)}</span>
        <span>{account.name}</span>
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <div className="account-menu" id={menuId}>
          <div className="account-who"><strong>{account.name}</strong>{account.detail && <span>{account.detail}</span>}</div>
          <button type="button" onClick={onSignOut}><LogOut aria-hidden />Sign out</button>
        </div>
      )}
    </div>
  );
}
