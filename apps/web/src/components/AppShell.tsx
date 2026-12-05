import { type ComponentType, type ReactNode } from 'react';
import { NavLink } from 'react-router';
import { LogOut } from 'lucide-react';
import { BrandLink } from './Brand';

export type NavItem = { to: string; label: string; short?: string; icon?: ComponentType<{ 'aria-hidden'?: boolean }>; end?: boolean };
export type NavSection = { heading?: string; items: NavItem[] };

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : undefined);

/**
 * Desktop (1024px and wider): a floating sage rail with the EG mark pinned at the top,
 * the account pinned at the bottom and the navigation scrolling between them.
 * Phones and tablets: a slim sage top bar and a floating dock holding the first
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
  onSignOut: () => void;
  children: ReactNode;
}) {
  const primary = sections[0]?.items ?? [];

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
        <div className="rail-foot">
          <span className="avatar" aria-hidden="true">{initials(account.name)}</span>
          <span className="account-text"><span>{account.name}</span><span>{account.detail}</span></span>
          <button type="button" className="icon-btn" onClick={onSignOut} aria-label="Sign out" title="Sign out"><LogOut aria-hidden /></button>
        </div>
      </aside>

      <div className="main-col">
        <header className="mobile-top">
          <BrandLink to={home} />
          <span className="spacer" />
          {context && <span className="mobile-context" title={context}>{context}</span>}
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
