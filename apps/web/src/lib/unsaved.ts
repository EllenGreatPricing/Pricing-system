import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useBlocker } from 'react-router';

const MESSAGE = 'You have changes that are not saved. Leave this page and lose them?';

// Each form with typed, unsaved work registers here. A router allows only one navigation
// blocker, so a single <UnsavedGuard /> at the root asks on behalf of all of them.
const dirtyForms = new Set<number>();
const listeners = new Set<() => void>();
let nextId = 1;
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const anyDirty = () => dirtyForms.size > 0;

/**
 * Fix list U6: while `dirty`, leaving the page (a link, the back button, closing or
 * reloading the tab) asks first. Use it on every form that holds typed work.
 */
export function useUnsavedChanges(dirty: boolean): () => void {
  const idRef = useRef<number | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const id = nextId++;
    idRef.current = id;
    dirtyForms.add(id);
    notify();
    return () => {
      dirtyForms.delete(id);
      if (idRef.current === id) idRef.current = null;
      notify();
    };
  }, [dirty]);
  // Call on a successful save, before closing or navigating: the effect above only clears on the
  // next render, which is too late for a navigation started in the same tick (audit: the browser
  // asked "Leave this page?" right after "Create recipe" had saved).
  return useCallback(() => {
    if (idRef.current === null) return;
    dirtyForms.delete(idRef.current);
    idRef.current = null;
    notify();
  }, []);
}

/** Mounted once, inside the router. */
export function UnsavedGuard() {
  const dirty = useSyncExternalStore(subscribe, anyDirty);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => anyDirty() && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(MESSAGE)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = MESSAGE;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return null;
}
