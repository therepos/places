import { useEffect, useRef, useState } from "react";
import { useBackCloses } from "../router.jsx";
import { KINDS, kindOf } from "../util.js";
import Icon from "./Icon.jsx";

/** The filter button beside a search field, with a small menu of the kinds of place under it. `kind` is the one
 *  picked, or "all" for none. Picking it again takes it off, so the menu needs no "All". */
export default function KindMenu({ places, kind, onKind }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useBackCloses(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return undefined;
    ref.current.querySelector("[role=menu] button")?.focus();
    const outside = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const label = KINDS.find(([key]) => key === kind)?.[1];
  const kinds = KINDS.map(([key, name]) => [key, name, places.filter((p) => kindOf(p) === key).length])
    .filter(([key, , n]) => key !== "other" || n > 0 || kind === key);
  return (
    // Escape closes the menu and not the sheet it may be in.
    <div className="kind-menu" ref={ref} onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" className={`icon-btn filter-btn${label ? " on" : ""}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        aria-label={label ? `Filter: ${label}` : "Filter"}><Icon name="filter" /></button>
      {open && (
        <div role="menu" aria-label="Filter">
          {kinds.map(([key, name, n]) => (
            <button type="button" key={key} role="menuitemcheckbox" aria-checked={key === kind} onClick={() => { onKind(key === kind ? "all" : key); setOpen(false); }}>
              <span>{name}</span>{key === kind ? <Icon name="check" size={18} /> : <small>{n}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
