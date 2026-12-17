import { useEffect, useSyncExternalStore } from 'react';

/**
 * The browser tab title (fix list U5): "<page> · <business> · Ellen Great", so two open
 * tabs can be told apart. Routes give the page name; a screen can name what it shows.
 */
const APP = 'Ellen Great';
let section: string | null = null;
const details: { id: number; text: string }[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function apply() {
  const detail = details.at(-1)?.text;
  document.title = [detail, section, APP].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ');
  listeners.forEach((l) => l());
}

/** Set by the route that is showing (see TitleSync in main.tsx). */
export function setSectionTitle(t: string | null) {
  section = t;
  apply();
}

/** A screen names what it is showing, such as a business or a recipe. The latest mounted one wins. */
export function useDocumentTitle(text: string | null | undefined) {
  useEffect(() => {
    if (!text) return;
    const id = nextId++;
    details.push({ id, text });
    apply();
    return () => {
      const i = details.findIndex((d) => d.id === id);
      if (i >= 0) details.splice(i, 1);
      apply();
    };
  }, [text]);
}

export const useTitle = () => useSyncExternalStore((cb) => (listeners.add(cb), () => listeners.delete(cb)), () => document.title);
