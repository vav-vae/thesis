"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

export default function ActionDialog({ label, onDismiss, busy, children }: {
  label: string;
  onDismiss: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={ref} aria-label={label} aria-busy={busy} className="action-dialog"
      onCancel={event => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}>
      {children}
    </dialog>
  );
}
