import { useCallback, useEffect, useMemo, useState } from "react";
import { useApp } from "../store.jsx";
import { Link, goBack, navigate } from "../router.jsx";
import { countryOf, formatKm, km, noteRecentDestination, onOurMap, openState } from "../util.js";
import Icon from "../components/Icon.jsx";
import MapView from "../components/MapView.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";
import PlaceView from "./PlaceView.jsx";

export default function Destination({ id, wide, selectedId }) {
  const app = useApp();
  const dest = app.data.destinations.find((d) => d.id === id);
  const [tab, setTab] = useState("todo");
  const [me, setMe] = useState(null);
  const [locating, setLocating] = useState(false);
  const [menu, setMenu] = useState(null); // null | "menu" | "rename" | "merge"

  const all = useMemo(() => app.data.places.filter((p) => p.destination_id === id), [app.data.places, id]);
  const country = dest ? countryOf(dest, all) : "";

  useEffect(() => { noteRecentDestination(app.user?.id, id); }, [app.user?.id, id]);
  const selected = all.find((p) => p.id === selectedId);

  useEffect(() => {
    if (selected) setTab(selected.visited ? "visited" : "todo");
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where each place sits on our map. In mainland China that differs from the stored position.
  const drawn = useCallback((p) => onOurMap(p, p.country || country), [country]);
  const { todo, visited } = useMemo(() => {
    const withDistance = all.map((p) => ({ ...p, dist: me && p.located ? km(me, drawn(p)) : null }));
    const order = (a, b) => (me ? (a.dist ?? 1e9) - (b.dist ?? 1e9) : b.id - a.id);
    return {
      todo: withDistance.filter((p) => !p.visited).sort(order).map((p, i) => ({ ...p, num: i + 1 })),
      visited: withDistance.filter((p) => p.visited).sort(order),
    };
  }, [all, me, drawn]);

  const pins = useMemo(() => [...todo, ...visited].filter((p) => p.located).map(drawn), [todo, visited, drawn]);
  const centre = useMemo(() => (dest?.lat != null ? onOurMap({ lat: dest.lat, lng: dest.lng }, country) : null), [dest?.lat, dest?.lng, country]);
  const onSelect = useCallback((pid) => navigate(`/p/${pid}`, { replace: location.pathname.startsWith("/p/") }), []);

  const locate = () => {
    if (me) return setMe(null);
    if (!navigator.geolocation) return app.notify("This device cannot share its location.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const nearest = Math.min(...all.filter((p) => p.located).map((p) => km(here, drawn(p))), Infinity);
        if (nearest > 300) return app.notify(`You are not near ${dest.name}, so the order stays as it is.`);
        setMe(here);
      },
      () => { setLocating(false); app.notify("Location is off or was not allowed."); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  if (!dest) {
    return (
      <div className="empty"><h1>That destination is not here</h1><p>It may have been merged or emptied.</p>
        <Link className="btn" to="/">Go to destinations</Link></div>
    );
  }

  const shown = tab === "todo" ? todo : visited;
  return (
    <div className={`dest-page${selected && wide ? " has-panel" : ""}`}>
      <div className="dest-map">
        <MapView places={pins} selectedId={selectedId} onSelect={onSelect} me={me} onLocate={locate} locating={locating} tiles={app.meta.tiles}
          padRight={wide && selected ? 400 : 0} centre={centre} />
        {!wide && <button className="map-btn back" onClick={() => goBack("/")} aria-label="Back to destinations"><Icon name="back" /></button>}
        {wide && selected && (
          <aside className="place-panel" aria-label={selected.name}>
            <PlaceView place={selected} panel onClose={() => navigate(`/d/${id}`, { replace: true })} />
          </aside>
        )}
      </div>

      <section className="dest-list" aria-label={`Places in ${dest.name}`}>
        <header className="dest-head">
          <div>
            {country && country !== dest.name && <span className="over">{country}</span>}
            <h1>{dest.name}</h1>
            <p>{all.length} {all.length === 1 ? "place" : "places"} · {me ? "nearest first" : "newest first"}</p>
          </div>
          <button className="icon-btn" onClick={() => setMenu("menu")} aria-label={`Options for ${dest.name}`}><Icon name="more" /></button>
        </header>
        <div className="seg" role="tablist" aria-label="Show">
          <button role="tab" aria-selected={tab === "todo"} className={tab === "todo" ? "on" : ""} onClick={() => setTab("todo")}>To visit · {todo.length}</button>
          <button role="tab" aria-selected={tab === "visited"} className={tab === "visited" ? "on" : ""} onClick={() => setTab("visited")}>Visited · {visited.length}</button>
        </div>
        {shown.length === 0 ? (
          <p className="list-empty">{tab === "todo" ? "You have visited everything here." : "Nothing ticked off yet."}</p>
        ) : (
          <ol className="place-list">
            {shown.map((p) => {
              const open = openState(p);
              return (
                <li key={p.id}>
                  <Link to={`/p/${p.id}`} className={`place-row${p.id === selectedId ? " on" : ""}`}
                    onClick={(e) => { if (wide && location.pathname.startsWith("/p/")) { e.preventDefault(); onSelect(p.id); } }}>
                    <span className={`num${p.visited ? " visited" : ""}`}>{p.visited ? <Icon name="check" size={13} /> : p.num}</span>
                    <span className="t">
                      <b>{p.name}</b>
                      <span className="sub">{[p.place_type, p.district].filter(Boolean).join(" · ") || (p.located ? "" : "No map position")}</span>
                      {p.note && <q>{p.note}</q>}
                    </span>
                    <span className="d">
                      {p.dist != null && <span>{formatKm(p.dist, app.units)}</span>}
                      {open && !p.visited && <em className={open.open ? "open" : ""}>{open.label}</em>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {menu === "menu" && (
        <Sheet title={dest.name} onClose={() => setMenu(null)}>
          <Option icon="note" label="Edit name, country or reach" hint={`${country || "No country yet"} · covers ${Math.round(dest.radius_km)} km around its centre`} onClick={() => setMenu("rename")} />
          {app.data.destinations.length > 1 && (
            <Option icon="move" label="Merge into another destination" hint="Moves every place here, then removes this one" onClick={() => setMenu("merge")} />
          )}
          <Option icon="download" label="Download for Google My Maps" hint="A KML file with every pin" href={`/api/destinations/${id}/kml`} onClick={() => setMenu(null)} />
        </Sheet>
      )}
      {menu === "rename" && <Rename dest={dest} detected={countryOf({ ...dest, country: "" }, all)} onClose={() => setMenu(null)} />}
      {menu === "merge" && (
        <Sheet title={`Merge ${dest.name} into`} onClose={() => setMenu(null)}>
          {app.data.destinations.filter((d) => d.id !== id).map((d) => (
            <Option key={d.id} icon="pin" label={d.name} onClick={async () => {
              setMenu(null);
              if (await app.mergeDestination(id, d.id)) { app.notify(`Merged into ${d.name}`); navigate(`/d/${d.id}`, { replace: true }); }
            }} />
          ))}
        </Sheet>
      )}
    </div>
  );
}

function Rename({ dest, detected, onClose }) {
  const app = useApp();
  const [name, setName] = useState(dest.name);
  const [country, setCountry] = useState(dest.country);
  const known = [...new Set([...app.data.places.map((p) => p.country), ...app.data.destinations.map((d) => d.country)].filter(Boolean))].sort();
  const [radius, setRadius] = useState(String(Math.round(dest.radius_km)));
  return (
    <Sheet title="Edit destination" onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        const km = Math.min(500, Math.max(1, Number(radius) || dest.radius_km));
        if (name.trim() && (await app.updateDestination(dest.id, { name: name.trim(), radius_km: km, country: country.trim() }))) onClose();
      }}>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></label>
        <label>Country
          <input value={country} onChange={(e) => setCountry(e.target.value)} maxLength={60} list="known-countries" placeholder={detected || "For example Japan"} />
          <small>{detected ? `Leave empty to keep ${detected}, taken from the places inside.` : "Groups this destination on the home screen."}</small>
        </label>
        <datalist id="known-countries">{known.map((c) => <option key={c} value={c} />)}</datalist>
        <label>Reach, in kilometres
          <input value={radius} onChange={(e) => setRadius(e.target.value)} type="number" inputMode="numeric" min={1} max={500} step={1} required />
          <small>New places within this distance of the centre are filed here.</small>
        </label>
        <button className="btn block">Save</button>
      </form>
    </Sheet>
  );
}
