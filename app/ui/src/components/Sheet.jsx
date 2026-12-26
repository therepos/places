import { useEffect, useRef } from "react";
import { useApp } from "../store.jsx";
import { useBackCloses } from "../router.jsx";
import Icon from "./Icon.jsx";

/** Bottom sheet on phones, centred dialog on wide screens. `tall` takes most of the screen, for a sheet you
 *  type in and read results from: it then keeps to the part of the screen the keyboard leaves free. */
export default function Sheet({ title, onClose, children, tall = false }) {
  const ref = useRef(null);
  const wrap = useRef(null);
  useEffect(() => {
    const view = window.visualViewport;
    if (!tall || !view) return undefined;
    const fit = () => wrap.current?.style.setProperty("--free", `${view.height}px`);
    fit();
    view.addEventListener("resize", fit);
    return () => view.removeEventListener("resize", fit);
  }, [tall]);
  const { clearToast } = useApp();
  useBackCloses(true, onClose);
  // Once, when the sheet opens. It must not run again each time the screen behind redraws, or it would
  // wipe a message that arrives while the sheet is open and pull the cursor back to the first field.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    clearToast(); // a message left over from the last action must not sit on top of the sheet
    const previous = document.activeElement;
    const first = ref.current?.querySelector("input:not([data-quiet]), textarea, select, button:not(.sheet-close):not(.plain)");
    (first || ref.current)?.focus();
    const onKey = (e) => e.key === "Escape" && close.current();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={`sheet-wrap${tall ? " tall" : ""}`} ref={wrap} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`sheet${tall ? " tall" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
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
