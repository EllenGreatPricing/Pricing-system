import { useEffect, useId, useRef, useState } from 'react';

export type Choice = { value: string; label: string };

/**
 * A dropdown the client can type into: the list narrows to what matches. Only a choice from the
 * list can be picked. Arrow keys move, Enter picks, Escape closes. `always` is one more choice
 * that stays at the end whatever is typed (a way out when the list does not have it); picking it
 * passes on what was typed.
 */
export function Combobox({ options, value, onChange, label, placeholder = 'Type to search, or pick from the list', disabled, invalid, always }: {
  options: Choice[]; value: string; onChange: (value: string, typed: string) => void; label: string; placeholder?: string; disabled?: boolean; invalid?: boolean;
  always?: Choice;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const selected = options.find((o) => o.value === value);
  const q = query.trim().toLowerCase();
  const matching = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const shown = always ? [...matching, always] : matching;
  const close = () => { setOpen(false); setQuery(''); };
  const pick = (o: Choice) => { onChange(o.value, query.trim()); close(); };
  const show = () => {
    if (open) return;
    setOpen(true);
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
  };
  useEffect(() => {
    if (open) listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  return (
    <div className="combo" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}>
      <input
        className="input combo-input" role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-invalid={invalid || undefined} disabled={disabled} autoComplete="off"
        placeholder={selected?.label ?? placeholder}
        value={open ? query : selected?.label ?? ''}
        onFocus={show}
        onClick={show}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else setActive((i) => Math.min(shown.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
          else if (e.key === 'Enter' && open) { e.preventDefault(); e.stopPropagation(); if (shown[active]) pick(shown[active]); }
          else if (e.key === 'Escape' && open) { e.preventDefault(); close(); }
        }}
      />
      {open && (
        <ul id={listId} role="listbox" ref={listRef} className="combo-list" tabIndex={-1}>
          {matching.length === 0 && q && <li className="combo-empty">Nothing matches “{query.trim()}”</li>}
          {shown.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value} data-active={i === active} data-always={o === always || undefined}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
              {o.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A dropdown of tick boxes: pick every choice that applies. What is picked is listed beneath it. */
export function MultiSelect({ options, value, onChange, label, placeholder = 'Select all that apply', disabled, invalid }: {
  options: Choice[]; value: string[]; onChange: (value: string[]) => void; label: string; placeholder?: string; disabled?: boolean; invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : options.filter((o) => o.value === v || value.includes(o.value)).map((o) => o.value));
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  return (
    <div onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); } }}>
      <div className="combo">
      <button type="button" className="input multi-trigger" aria-haspopup="true" aria-expanded={open} aria-label={label} aria-invalid={invalid || undefined}
        disabled={disabled} onClick={() => setOpen((o) => !o)}>
        {value.length === 0 ? <span className="muted">{placeholder}</span> : `${value.length} selected`}
      </button>
      {open && (
        <div className="combo-list" role="group" aria-label={label} tabIndex={-1}>
          {options.map((o) => (
            <label key={o.value} className="combo-check">
              <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      )}
      </div>
      {value.length > 0 && (
        <div className="chips">
          {value.map((v) => (
            <span key={v} className="chip">
              {labelOf(v)}
              {!disabled && <button type="button" aria-label={`Remove ${labelOf(v)}`} onClick={() => toggle(v)}>×</button>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
