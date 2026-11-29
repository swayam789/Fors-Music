import { create } from "zustand";
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Music2 } from "lucide-react";
import { fmtTime } from "../api/yt";

// ------------------------------------------------------------------ overlay store
interface MenuItem { label: string; icon?: ReactNode; onClick?: () => void; danger?: boolean; sep?: boolean }
interface Overlay {
  menu: { x: number; y: number; items: MenuItem[]; head?: { title: string; sub?: string; img?: string } } | null;
  modal: ReactNode | null;
}
export const useOverlay = create<Overlay>(() => ({ menu: null, modal: null }));
export const openMenu = (e: { clientX: number; clientY: number }, items: MenuItem[], head?: { title: string; sub?: string; img?: string }) =>
  useOverlay.setState({ menu: { x: e.clientX, y: e.clientY, items, head } });
export const closeMenu = () => useOverlay.setState({ menu: null });
export const openModal = (node: ReactNode) => useOverlay.setState({ modal: node });
export const closeModal = () => useOverlay.setState({ modal: null });

export function ContextMenu() {
  const menu = useOverlay((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(menu.x, innerWidth - r.width - 8), y: Math.min(menu.y, innerHeight - r.height - 8) });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = () => closeMenu();
    const t = setTimeout(() => { addEventListener("mousedown", close); addEventListener("blur", close); addEventListener("resize", close); }, 0);
    return () => { clearTimeout(t); removeEventListener("mousedown", close); removeEventListener("blur", close); removeEventListener("resize", close); };
  }, [menu]);
  if (!menu) return null;
  return (
    <div className="ctxmenu" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
      {menu.head && (
        <div className="head">
          <Img src={menu.head.img} />
          <div style={{ minWidth: 0 }}><div className="tt">{menu.head.title}</div>{menu.head.sub && <div className="ta">{menu.head.sub}</div>}</div>
        </div>
      )}
      {menu.items.map((it, i) => it.sep ? <hr key={i} /> : (
        <button key={i} onClick={() => { closeMenu(); it.onClick?.(); }} style={it.danger ? { color: "#ff6b81" } : undefined}>
          {it.icon}{it.label}
        </button>
      ))}
    </div>
  );
}

export function ModalHost() {
  const modal = useOverlay((s) => s.modal);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeModal();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);
  if (!modal) return null;
  return <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && closeModal()}><div className="modal">{modal}</div></div>;
}

// ------------------------------------------------------------------ image with fallback
export function Img({ src, className, alt = "", onClick, style }: { src?: string; className?: string; alt?: string; onClick?: () => void; style?: React.CSSProperties }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  if (!src || bad) {
    return <div className={className} onClick={onClick} style={{ display: "grid", placeItems: "center", background: "linear-gradient(135deg, var(--elev-2), var(--elev))", color: "var(--text-3)", ...style }}><Music2 size={20} /></div>;
  }
  return <img src={src} className={className} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBad(true)} onClick={onClick} style={style} />;
}

// ------------------------------------------------------------------ slider
export function Slider({ value, max, onChange, onCommit, buffered, time, ariaLabel }: {
  value: number; max: number; onChange?: (v: number) => void; onCommit: (v: number) => void; buffered?: number; time?: boolean; ariaLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const valFrom = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * max;
  };
  const shown = drag ?? value;
  const pct = max > 0 ? Math.min(100, (shown / max) * 100) : 0;
  return (
    <div
      ref={ref} className={`slider${drag != null ? " drag" : ""}`} role="slider" aria-label={ariaLabel} aria-valuenow={value} aria-valuemax={max}
      onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); const v = valFrom(e.clientX); setDrag(v); onChange?.(v); }}
      onPointerMove={(e) => { const v = valFrom(e.clientX); setHover(v); if (drag != null) { setDrag(v); onChange?.(v); } }}
      onPointerUp={(e) => { if (drag != null) { onCommit(valFrom(e.clientX)); setDrag(null); } }}
      onPointerLeave={() => setHover(null)}
      onWheel={(e) => { if (!time) onCommit(Math.max(0, Math.min(max, value - Math.sign(e.deltaY) * max * 0.05))); }}
    >
      <div className="track">
        {buffered != null && max > 0 && <div className="buf" style={{ width: `${Math.min(100, (buffered / max) * 100)}%` }} />}
        <div className="fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="knob" style={{ left: `${pct}%` }} />
      {time && hover != null && max > 0 && <div className="tip" style={{ left: `${(hover / max) * 100}%` }}>{fmtTime(hover)}</div>}
    </div>
  );
}

export function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return <button className={`switch${on ? " on" : ""}`} role="switch" aria-checked={on} onClick={() => onChange(!on)} />;
}

export function Equalizer({ paused }: { paused?: boolean }) {
  return <span className={`eq${paused ? " paused" : ""}`}><i /><i /><i /></span>;
}

export function Skeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="page">
      <div className="skeleton" style={{ height: 36, width: 260, marginBottom: 26 }} />
      <div className="carousel" style={{ overflow: "hidden" }}>
        {Array.from({ length: 7 }).map((_, i) => <div key={i}><div className="skeleton" style={{ aspectRatio: "1" }} /><div className="skeleton" style={{ height: 14, marginTop: 10, width: "80%" }} /></div>)}
      </div>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className="skeleton" style={{ height: 48, margin: "14px 0" }} />)}
    </div>
  );
}

export function Prompt({ title, message, placeholder, initial = "", confirm = "Save", multiline, onSubmit }: {
  title: string; message?: string; placeholder?: string; initial?: string; confirm?: string; multiline?: boolean; onSubmit: (v: string) => void | Promise<void>;
}) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    if (!v.trim()) return;
    setBusy(true); setErr("");
    try { await onSubmit(v.trim()); closeModal(); } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <h3>{title}</h3>
      {message && <p>{message}</p>}
      {multiline
        ? <textarea className="field" autoFocus placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} />
        : <input className="field" autoFocus placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />}
      {err && <p style={{ color: "#ff6b81" }}>{err}</p>}
      <div className="row">
        <button className="btn" onClick={closeModal}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={submit}>{busy ? "Working…" : confirm}</button>
      </div>
    </>
  );
}
