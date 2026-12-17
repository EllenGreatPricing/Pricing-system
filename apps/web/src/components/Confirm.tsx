import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Button, Modal } from './ui';

/**
 * Fix list U2: a step that cannot be taken back (approving, releasing to the client,
 * approving a costing) asks first, naming exactly what it applies to.
 */
export type ConfirmOptions = {
  title: string;
  /** What will happen, in a sentence. */
  body: ReactNode;
  /** The record it applies to, shown as a short list: report, version, business. */
  details?: { label: string; value: ReactNode }[];
  confirmLabel: string;
  tone?: 'primary' | 'danger';
};

const Ctx = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => {
    resolver.current?.(false);
    setOpen(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);
  const close = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpen(null);
  };
  return (
    <Ctx.Provider value={confirm}>
      {children}
      <Modal
        open={!!open}
        onClose={() => close(false)}
        title={open?.title ?? ''}
        footer={
          <>
            <Button variant="secondary" onClick={() => close(false)}>Cancel</Button>
            <Button variant={open?.tone === 'danger' ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>{open?.confirmLabel}</Button>
          </>
        }
      >
        <div className="stack">
          <p>{open?.body}</p>
          {open?.details && (
            <dl className="figures">
              {open.details.map((d) => (
                <div key={d.label}>
                  <dt>{d.label}</dt>
                  <dd>{d.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </Modal>
    </Ctx.Provider>
  );
}

/** `if (!(await confirm({...}))) return;` */
export const useConfirm = () => useContext(Ctx);
