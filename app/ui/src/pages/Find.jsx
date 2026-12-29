import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { Link, goBack, navigate } from "../router.jsx";
import { formatKm, isMapsLink, safeUrl, sourceName, tint, nameFromLink } from "../util.js";
import Icon from "../components/Icon.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";
import { ItemThumb, itemTitle } from "./Inbox.jsx";

/** Turn an inbox item, a typed name or a Google Maps link into a saved place. */
export default function Find({ itemId, q = "", link = "" }) {
  const app = useApp();
  // Keep showing the item after it is marked as sorted and leaves the inbox.
  const kept = useRef(null);
  const current = itemId ? app.data.inbox.find((i) => i.id === itemId) : null;
  if (current) kept.current = current;
  const item = current || kept.current;
  const mapsLink = link || (item && isMapsLink(item.url) ? item.url : "");
  const [query, setQuery] = useState(q);
  const [results, setResults] = useState(null);
  const [status, setStatus] = useState("idle"); // idle | loading | done | error
  const [error, setError] = useState("");
  const [pin, setPin] = useState(null); // what a Google Maps link points at
  const [added, setAdded] = useState([]);
  const [saving, setSaving] = useState(null);
  const [manual, setManual] = useState(false);
  const [menu, setMenu] = useState(false);
  const input = useRef(null);
  const seq = useRef(0);

  const source = item
    ? { note: item.words, source_url: item.url, source_title: item.title }
    : { note: "", source_url: "", source_title: "" };

  const run = async (text, near) => {
    const term = text.trim();
    if (term.length < 2) return;
    if (!app.meta.google) {
      if (pin) return; // a link is being saved: there is nothing to look up, and no error to show
      setStatus("error");
      setError("Google lookup is switched off on this server. You can still save the place by name.");
      return;
    }
    const mine = ++seq.current;
    setStatus("loading");
    try {
      const res = await app.search(term, near);
      if (mine !== seq.current) return;
      setResults(res.results);
      setStatus("done");
    } catch (e) {
      if (mine !== seq.current) return;
      setResults(null);
      setStatus("error");
      setError(e.message);
    }
  };

  // A Google Maps link already names the place: read it, then look it up.
  useEffect(() => {
    if (!mapsLink) {
      if (q) run(q);
      return;
    }
    let live = true;
    app.resolveLink(mapsLink).then((res) => {
      if (!live || res.kind !== "maps") return;
      const name = nameFromLink(res.name, item?.title);
      // A link that names the place by its street address still tells us the country.
      setPin({ ...res, name, address: res.name.includes(",") ? res.name : "" });
      if (res.name) {
        setQuery(name);
        const near = res.lat != null ? { lat: res.lat, lng: res.lng }
          : res.near_lat != null ? { lat: res.near_lat, lng: res.near_lng } : null;
        if (app.meta.google) run(res.name, near);
      }
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Search a moment after typing stops, to keep paid lookups low.
  useEffect(() => {
    if (query.trim().length < 3 || query === q || (pin && query === pin.name)) return;
    const t = setTimeout(() => run(query), 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const already = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (term.length < 2) return [];
    return app.data.places.filter((p) => p.name.toLowerCase().includes(term) || p.local_name.toLowerCase().includes(term)).slice(0, 4);
  }, [query, app.data.places]);

  const finish = (res, name) => {
    setSaving(null);
    if (!res) return;
    const destName = res.destination?.name || "your places";
    if (res.duplicate) app.notify(`${name} is already saved`);
    else app.notify(`Saved to ${destName}`, { label: "View", run: () => navigate(`/p/${res.place.id}`) });
    if (item && isMapsLink(item.url)) {
      // A Maps link is one place, so there is nothing left in this inbox item to sort.
      app.updateInbox(item.id, { done: true });
      navigate(`/p/${res.place.id}`, { replace: true });
    } else if (item) {
      setAdded((a) => [...a, { id: res.place.id, name: res.place.name }]);
      setResults(null); setQuery(""); setStatus("idle"); setPin(null);
    } else navigate(`/p/${res.place.id}`, { replace: true });
  };

  const save = async (r) => {
    setSaving(r.google_place_id);
    finish(await app.savePlace({ google_place_id: r.google_place_id, ...source }), r.name);
  };
  const savePin = async () => {
    const name = (query.trim() || pin.name || "").trim();
    if (!name) return input.current?.focus();
    if (!pin.joins?.id) return setManual(true); // a new destination needs a name from you, not the place's name
    setSaving("pin");
    finish(await app.savePlace({ name, lat: pin.lat, lng: pin.lng, google_maps_url: mapsLink, address: pin.address || "", ...source,
      destination_name: pin.joins?.id ? "" : name }), name);
  };

  // Links shared from the Google Maps phone app say roughly where a place is, but not exactly.
  const rough = pin && pin.lat == null && pin.near_lat != null;
  const showRough = rough && (!app.meta.google || status === "error" || (status === "done" && !results?.length));
  const linkInfo = rough || pin?.lat != null
    ? { url: mapsLink, lat: pin.lat, lng: pin.lng, near_lat: pin.near_lat, near_lng: pin.near_lng, address: pin.address || "", guess: pin.joins?.name || "", preferNew: !pin.joins?.id }
    : null;
  const saveRough = async () => {
    const name = (query.trim() || pin.name || "").trim();
    if (!name) return input.current?.focus();
    if (!pin.joins?.id) return setManual(true); // a new destination needs a name from you
    setSaving("pin");
    finish(await app.savePlace({ name, google_maps_url: mapsLink, near_lat: pin.near_lat, near_lng: pin.near_lng, address: pin.address || "", ...source }), name);
  };

  if (itemId && !item) {
    return <div className="empty"><h1>That item is no longer in your inbox</h1><Link className="btn" to="/inbox">Back to inbox</Link></div>;
  }

  const done = async () => {
    await app.updateInbox(item.id, { done: true });
    navigate("/inbox", { replace: true });
  };
  const discard = async () => {
    setMenu(false);
    if (await app.deleteInbox(item.id)) { app.notify("Removed from inbox"); navigate("/inbox", { replace: true }); }
  };

  return (
    <div className="page find">
      <header className="page-head tight">
        <button className="icon-btn" onClick={() => goBack(item ? "/inbox" : "/")} aria-label="Back"><Icon name="back" /></button>
        <h1>Find place</h1>
        {safeUrl(item?.url) && <a className="pill outline" href={safeUrl(item.url)} target="_blank" rel="noopener noreferrer">Open post <Icon name="external" size={12} /></a>}
        {item && <button className="icon-btn" onClick={() => setMenu(true)} aria-label="Options for this post"><Icon name="more" /></button>}
      </header>

      {item && (
        <div className="source">
          {item.has_image
            ? <a href={`/api/inbox/${item.id}/image`} target="_blank" rel="noopener noreferrer" aria-label="Open the image full size"><ItemThumb item={item} className="large" /></a>
            : <ItemThumb item={item} />}
          <span><b>{itemTitle(item)}</b>{item.words && <q>{item.words}</q>}{item.url && <small>{sourceName(item.url)}</small>}</span>
        </div>
      )}

      <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); run(query); }}>
        <Icon name="search" />
        <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={!mapsLink}
          aria-label="Place name" placeholder="Type the place name" enterKeyHint="search" autoComplete="off" />
        {query && <button type="button" className="clear" onClick={() => { setQuery(""); setResults(null); setStatus("idle"); input.current?.focus(); }} aria-label="Clear"><Icon name="x" size={15} /></button>}
      </form>

      {pin?.lat != null && (
        <>
          <h2 className="label">From the link</h2>
          <div className="result">
            <span className="thumb p2"><Icon name="pin" /></span>
            <span className="t">
              <b>{query.trim() || pin.name || "Pinned location"}</b>
              <span className="sub">Exact position from Google Maps</span>
              <Joins joins={pin.joins} />
            </span>
            <button className="pill" onClick={savePin} disabled={saving === "pin"}>{saving === "pin" ? "Saving" : "Save"}</button>
          </div>
        </>
      )}

      {showRough && (
        <>
          <h2 className="label">From the link</h2>
          <div className="result">
            <span className="thumb p2"><Icon name="pin" /></span>
            <span className="t">
              <b>{query.trim() || pin.name || "Place from Google Maps"}</b>
              <span className="sub">Saved without a map pin</span>
              <Joins joins={pin.joins} />
            </span>
            <button className="pill" onClick={saveRough} disabled={saving === "pin"}>{saving === "pin" ? "Saving" : "Save"}</button>
          </div>
          <p className="hint">Links shared from the Google Maps phone app carry no exact position. Edit the name above if it reads oddly. Directions will open your original link.</p>
        </>
      )}

      {already.length > 0 && (
        <>
          <h2 className="label">Already saved</h2>
          {already.map((p) => (
            <Link key={p.id} to={`/p/${p.id}`} className="result">
              <span className={`thumb ${tint(p.name)}`}><Icon name="check" /></span>
              <span className="t"><b>{p.name}</b><span className="sub">{[p.place_type, p.district].filter(Boolean).join(" · ")}</span></span>
              <Icon name="chevron" size={16} />
            </Link>
          ))}
        </>
      )}

      <div aria-live="polite">
        {status === "loading" && <p className="status">Searching…</p>}
        {status === "error" && <p className="status error">{error}</p>}
        {status === "done" && results?.length === 0 && pin?.lat == null && <p className="status">No match on Google. Check the spelling, or add the city.</p>}
      </div>

      {results?.length > 0 && (
        <>
          <h2 className="label">Google</h2>
          <ul className="results">
            {results.map((r) => (
              <li key={r.google_place_id} className="result">
                <span className={`thumb ${tint(r.name)}`}><Icon name="pin" /></span>
                <span className="t">
                  <b>{r.name}</b>
                  <span className="sub">{[r.place_type, r.district || r.address].filter(Boolean).join(" · ")}</span>
                  {!r.saved_id && <Joins joins={r.joins} />}
                </span>
                {r.saved_id
                  ? <Link className="pill outline" to={`/p/${r.saved_id}`}>Saved</Link>
                  : <button className="pill" onClick={() => save(r)} disabled={saving === r.google_place_id}>{saving === r.google_place_id ? "Saving" : "Save"}</button>}
              </li>
            ))}
          </ul>
        </>
      )}

      {query.trim().length >= 2 && status !== "loading" && !showRough && (
        <button className="text-btn manual" onClick={() => setManual(true)}>Save “{query.trim()}” without Google</button>
      )}

      {added.length > 0 && (
        <div className="added"><Icon name="check" size={15} /> Added from this post: {added.map((a) => a.name).join(", ")}</div>
      )}

      {item && (
        <footer className="find-foot">
          <button className="btn" onClick={done}>{added.length ? "Done with this post" : "Mark as sorted"}</button>
        </footer>
      )}

      {menu && (
        <Sheet title="Inbox" onClose={() => setMenu(false)}>
          <Option icon="trash" label="Delete" hint="Takes this post out of the inbox" danger onClick={discard} />
        </Sheet>
      )}
      {manual && <Manual name={query.trim()} source={source} link={linkInfo} onClose={() => setManual(false)} onSaved={(res) => { setManual(false); finish(res, query.trim()); }} />}
    </div>
  );
}

function Joins({ joins, fallback }) {
  const { units } = useApp();
  if (!joins) return null;
  if (joins.id) return <span className="joins"><Icon name="check" size={12} /> Joins {joins.name}{joins.km != null && ` · ${formatKm(joins.km, units)} from centre`}</span>;
  return <span className="joins new"><Icon name="plus" size={12} /> {joins.name || fallback ? `New destination: ${joins.name || fallback}` : "New destination, you name it"}</span>;
}

function Manual({ name, source, link, onClose, onSaved }) {
  const app = useApp();
  const dests = app.data.destinations;
  const [form, setForm] = useState({
    name,
    dest: link?.preferNew || !dests[0] ? "new" : String(dests[0].id),
    fresh: link?.guess || "",
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <Sheet title={link ? "Save from the link" : "Save without Google"} onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        const body = { name: form.name.trim(), ...source };
        if (link) Object.assign(body, { google_maps_url: link.url, near_lat: link.near_lat, near_lng: link.near_lng, address: link.address });
        if (link?.lat != null) Object.assign(body, { lat: link.lat, lng: link.lng });
        if (form.dest === "new") body.destination_name = form.fresh.trim();
        else body.destination_id = Number(form.dest);
        onSaved(await app.savePlace(body));
      }}>
        <p className="sheet-note">{link?.lat != null
          ? "It is saved with the exact position from your link."
          : link
          ? "It is saved without a map pin. Directions will open your Google Maps link."
          : "It is saved by name only, with no map position, hours or photos."}</p>
        <label>Name<input value={form.name} onChange={set("name")} required maxLength={200} /></label>
        <label>Destination
          <select value={form.dest} onChange={set("dest")}>
            {dests.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            <option value="new">New destination…</option>
          </select>
        </label>
        {form.dest === "new" && <label>New destination name<input value={form.fresh} onChange={set("fresh")} required maxLength={80} placeholder="Shanghai" /></label>}
        <button className="btn block">Save</button>
      </form>
    </Sheet>
  );
}
