"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

/** The less frequent actions of one file. Choosing one, clicking elsewhere or Escape closes it. */
export default function FileMenu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); toggle.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return <div className="file-menu" ref={box}>
    <button ref={toggle} type="button" className="file-menu-toggle" aria-expanded={open} aria-label={label} onClick={() => setOpen(value => !value)}><MoreHorizontal size={18}/></button>
    {open && <div className="file-menu-list" onClick={() => setOpen(false)}>{children}</div>}
  </div>;
}
