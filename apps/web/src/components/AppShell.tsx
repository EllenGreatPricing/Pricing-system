import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
import { LogOut, Menu, X } from 'lucide-react';
import { BrandLink } from './Brand';
import { Button } from './ui';

export type NavItem = { to: string; label: string; icon: ComponentType<{ 'aria-hidden'?: boolean }>; end?: boolean };
export type NavSection = { heading?: string; items: NavItem[] };

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Forest top bar with the EG mark, a light sidebar, and a drawer on phones. */
export function AppShell({
  home,
  product,
  context,
  account,
  sections,
  onSignOut,
  children,
}: {
  home: string;
  product: string;
  context?: string;
  account: { name: string; detail: string };
  sections: NavSection[];
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="app">
      <header className="topbar">
        <Button variant="ghost" className="menu-toggle" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="app-nav" onClick={() => setOpen(!open)}>
          {open ? <X aria-hidden /> : <Menu aria-hidden />}
        </Button>
        <BrandLink to={home} product={product} />
        {context && <span className="topbar-context" title={context}>{context}</span>}
        <span className="spacer" />
        <div className="account">
          <span className="account-text"><span>{account.name}</span><span>{account.detail}</span></span>
          <span className="avatar" aria-hidden="true">{initials(account.name)}</span>
          <Button variant="ghost" size="small" onClick={onSignOut} aria-label="Sign out" title="Sign out">
            <LogOut aria-hidden />
          </Button>
        </div>
      </header>
      <div className={open ? 'shell nav-open' : 'shell'}>
        <aside className="sidebar" id="app-nav">
          {sections.map((s, i) => (
            <nav key={i} className="nav" aria-label={s.heading ?? 'Main'}>
              {s.heading && <span className="nav-heading">{s.heading}</span>}
              {s.items.map(({ to, label, icon: Icon, end }) => (
                <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? 'active' : undefined)}>
                  <Icon aria-hidden />
                  <span className="label">{label}</span>
                </NavLink>
              ))}
            </nav>
          ))}
        </aside>
        {open && <div className="scrim" onClick={() => setOpen(false)} aria-hidden="true" />}
        <main className="main" id="main">{children}</main>
      </div>
    </div>
  );
}
