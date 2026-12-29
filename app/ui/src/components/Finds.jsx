import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import Icon from "./Icon.jsx";

/** Google's matches for what was typed, a moment after typing stops, to keep paid lookups low. */
function useGoogle(term, near, on) {
  const app = useApp();
  const [found, setFound] = useState(null); // null until a search has run
  const [status, setStatus] = useState("idle"); // idle | loading | error
  const seq = useRef(0);
  useEffect(() => {
    if (!on) { seq.current++; setFound(null); setStatus("idle"); return undefined; }
    // What was found for the words before must not stay up, with its Add buttons, while these are looked up.
    seq.current++;
    setFound(null);
    setStatus("loading");
    const timer = setTimeout(async () => {
      const mine = ++seq.current;
      try {
        const res = await app.search(term, near);
        if (mine !== seq.current) return;
        setFound(res.results.slice(0, 5));
        setStatus("idle");
      } catch (e) {
        if (mine !== seq.current) return;
        setFound([]);
        setStatus("error");
      }
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, on]);
  return { found, status };
}

/**
 * What Google has for a search, to go under what you have saved.
 *
 * Each Google search is a paid lookup, so filtering your own list must not spend one. When nothing saved
 * matches, Google is asked by itself. When something does, it waits to be asked: `offer` is then true and
 * `ask` does it, which is how another branch of a place you already have is found.
 *
 * Google may answer with a place you have saved, when its name is not what you typed. Those come apart, in
 * `saved`, to be listed with your own places and never as something new.
 */
export function useFinds(term, near, savedCount) {
  const app = useApp();
  const [asked, setAsked] = useState(false);
  useEffect(() => { if (!term) setAsked(false); }, [term]);
  const can = !!app.meta.google && term.length >= 3;
  const looking = can && (savedCount === 0 || asked);
  const { found: all, status } = useGoogle(term, near, looking);
  const { found, saved } = useMemo(() => {
    const mine = (r) => (r.saved_id && app.data.places.find((p) => p.id === r.saved_id)) || null;
    return { found: all && all.filter((r) => !mine(r)), saved: (all || []).map(mine).filter(Boolean) };
  }, [all, app.data.places]);
  return { looking, offer: can && !looking, ask: () => setAsked(true), found, saved, status };
}

/** The block under a list: Google's matches, each drawn by `row`, or the row that asks for them. */
export default function Finds({ finds, row }) {
  if (finds.offer) {
    return (
      <button className="opt more-google" onClick={finds.ask}>
        <span className="opt-icon"><Icon name="search" /></span>
        <span className="opt-text"><b>More from Google</b></span>
        <Icon name="chevron" size={18} />
      </button>
    );
  }
  if (!finds.looking || (finds.found?.length === 0 && finds.saved.length > 0)) return null;
  return (
    <div className="finds" aria-live="polite">
      <h2 className="list-head">From Google</h2>
      {finds.status === "loading" && !finds.found && <p className="status">Searching…</p>}
      {finds.status === "error" && <p className="status error">Search did not work. Try again.</p>}
      {finds.found && finds.found.length === 0 && finds.status !== "error" && <p className="status">Nothing found.</p>}
      {(finds.found || []).map(row)}
    </div>
  );
}

/** One of Google's matches, with a button that saves it. */
export function FindRow({ place, onAdd }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="opt find">
      <span className="opt-icon"><Icon name="pin" /></span>
      <span className="opt-text"><b>{place.name}</b><small>{[place.place_type, place.district || place.address].filter(Boolean).join(" · ")}</small></span>
      <button className="icon-btn add-found" disabled={busy} aria-label={`Add ${place.name}`}
        onClick={async () => { setBusy(true); try { await onAdd(place); } finally { setBusy(false); } }}><Icon name="plus" size={20} /></button>
    </div>
  );
}
