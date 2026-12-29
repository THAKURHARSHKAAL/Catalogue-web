import { useEffect, useRef, type ReactNode } from 'react';

export function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => {
      if (e.target !== ref.current) return; // cancelling the file picker also bubbles up here
      e.preventDefault();
      onClose();
    }}>
      <header>
        <h2>{title}</h2>
        <button className="quiet" onClick={onClose}>Close</button>
      </header>
      {children}
    </dialog>
  );
}
