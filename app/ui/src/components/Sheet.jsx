import { useEffect, useRef } from "react";
import { useApp } from "../store.jsx";
import { useBackCloses } from "../router.jsx";
import Icon from "./Icon.jsx";

/** Bottom sheet on phones, centred dialog on wide screens. */
export default function Sheet({ title, onClose, children }) {
  const ref = useRef(null);
  const { clearToast } = useApp();
  useBackCloses(true, onClose);
  useEffect(() => {
    clearToast(); // a message left over from the last action must not sit on top of the sheet
    const previous = document.activeElement;
    const first = ref.current?.querySelector("input:not([data-quiet]), textarea, select, button:not(.sheet-close):not(.plain)");
    (first || ref.current)?.focus();
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="sheet-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn sheet-close" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Option({ icon, label, hint, danger, onClick, href }) {
  const body = (
    <>
      <span className={`opt-icon${danger ? " danger" : ""}`}>{typeof icon === "string" ? <Icon name={icon} /> : icon}</span>
      <span className="opt-text"><b>{label}</b>{hint && <small>{hint}</small>}</span>
    </>
  );
  if (href) return <a className="opt" href={href} target="_blank" rel="noopener noreferrer" onClick={onClick}>{body}</a>;
  return <button className={`opt${danger ? " danger" : ""}`} onClick={onClick}>{body}</button>;
}
