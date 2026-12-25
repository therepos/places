import { useCallback, useEffect, useMemo, useState } from "react";
import { useApp } from "../store.jsx";
import { Link, goBack, navigate } from "../router.jsx";
import { countryOf, directionsUrl, formatKm, km, mapsAppFor, noteRecentDestination, onOurMap, openState, readPlan, routeUrl, suggestOrder, todayHours, writePlan } from "../util.js";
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
  const [menu, setMenu] = useState(null); // null | "menu" | "rename" | "merge" | "start"
  // A suggested order for today: { ids, start: "me" | place id, here? }. Kept on this device until tomorrow.
  const [plan, setPlanState] = useState(() => readPlan(app.user?.id, id));
  const setPlan = useCallback((next) => { setPlanState(next); writePlan(app.user?.id, id, next); }, [app.user?.id, id]);

  const all = useMemo(() => app.data.places.filter((p) => p.destination_id === id), [app.data.places, id]);
  const country = dest ? countryOf(dest, all) : "";

  useEffect(() => { noteRecentDestination(app.user?.id, id); }, [app.user?.id, id]);
  const selected = all.find((p) => p.id === selectedId);

  useEffect(() => {
    if (selected) setTab(selected.visited ? "visited" : "todo");
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where each place sits on our map. In mainland China that differs from the stored position.
  const drawn = useCallback((p) => onOurMap(p, p.country || country), [country]);
  const { todo, visited, stops, total } = useMemo(() => {
    const withDistance = all.map((p) => ({ ...p, dist: me && p.located ? km(me, drawn(p)) : null }));
    const order = (a, b) => (me ? (a.dist ?? 1e9) - (b.dist ?? 1e9) : b.id - a.id);
    let todo = withDistance.filter((p) => !p.visited).sort(order);
    let stops = [], total = 0;
    if (plan) {
      // Stops still to visit, in the suggested order. Anything saved since then follows them.
      const place = (pid) => todo.find((p) => p.id === pid && p.located);
      stops = plan.ids.map(place).filter(Boolean);
      let at = plan.start === "me" ? plan.here : null;
      stops = stops.map((p) => {
        const leg = at ? km(at, drawn(p)) : null;
        at = drawn(p);
        total += leg || 0;
        return { ...p, leg };
      });
      todo = [...stops, ...todo.filter((p) => !stops.some((s) => s.id === p.id))];
    }
    return {
      todo: todo.map((p, i) => ({ ...p, num: i + 1 })),
      visited: withDistance.filter((p) => p.visited).sort(order),
      stops, total,
    };
  }, [all, me, drawn, plan]);
  const planned = stops.length > 0;

  const pins = useMemo(() => [...todo, ...visited].filter((p) => p.located).map(drawn), [todo, visited, drawn]);
  const route = useMemo(() => (planned ? [...(plan.start === "me" && plan.here ? [plan.here] : []), ...stops.map(drawn)] : null), [planned, plan, stops, drawn]);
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

  const canOrder = all.filter((p) => !p.visited && p.located);
  const orderFrom = (start, here) => {
    const points = canOrder.filter((p) => p.id !== start).map((p) => ({ id: p.id, ...drawn(p) }));
    const first = start === "me" ? here : drawn(canOrder.find((p) => p.id === start));
    const ids = suggestOrder(points.map(({ id, lat, lng }) => ({ id, lat, lng })), first);
    setPlan({ ids: start === "me" ? ids : [start, ...ids], start, here: start === "me" ? here : null });
    setTab("todo");
  };
  const startFromHere = () => {
    setMenu(null);
    if (!navigator.geolocation) return app.notify("This device cannot share its location. Pick a place to start from.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const nearest = Math.min(...canOrder.map((p) => km(here, drawn(p))));
        if (nearest > 300) return app.notify(`You are not near ${dest.name}. Pick a place to start from, such as your hotel.`);
        setMe(here);
        orderFrom("me", here);
      },
      () => { setLocating(false); app.notify("Location is off or was not allowed. Pick a place to start from."); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };
  // Google Maps takes a whole route in one link. Other map apps take one destination, so they get the next stop.
  const mapsApp = mapsAppFor({ destChoice: dest?.maps_app, usual: app.user?.prefs?.maps_app, country });
  const MAP_NAMES = { google: "Google Maps", amap: "Amap", apple: "Apple Maps" };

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
        <MapView places={pins} selectedId={selectedId} onSelect={onSelect} me={me || (planned && plan.start === "me" ? plan.here : null)} onLocate={locate} locating={locating} tiles={app.meta.tiles}
          padRight={wide && selected ? 400 : 0} centre={centre} route={route} />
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
            <p>{planned
              ? `${stops.length} ${stops.length === 1 ? "stop" : "stops"} · ${formatKm(total, app.units)} in this order`
              : `${all.length} ${all.length === 1 ? "place" : "places"} · ${me ? "nearest first" : "newest first"}`}</p>
          </div>
          <button className="icon-btn" onClick={() => setMenu("menu")} aria-label={`Options for ${dest.name}`}><Icon name="more" /></button>
        </header>
        <div className="seg" role="tablist" aria-label="Show">
          <button role="tab" aria-selected={tab === "todo"} className={tab === "todo" ? "on" : ""} onClick={() => setTab("todo")}>To visit · {todo.length}</button>
          <button role="tab" aria-selected={tab === "visited"} className={tab === "visited" ? "on" : ""} onClick={() => setTab("visited")}>Visited · {visited.length}</button>
        </div>
        {tab === "todo" && !planned && canOrder.length > 1 && (
          <button className="btn ghost block order-btn" onClick={() => setMenu("start")}><Icon name="route" size={18} /> Suggest an order</button>
        )}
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
                      {planned && !p.visited
                        ? (p.leg != null ? <span>{formatKm(p.leg, app.units)}{p.num === 1 ? " from you" : ""}</span> : p.num === 1 && p.id === plan.start ? <span>Start</span> : null)
                        : p.dist != null && <span>{formatKm(p.dist, app.units)}</span>}
                      {planned && !p.visited && /^closed$/i.test(todayHours(p).trim())
                        ? <em className="shut">Closed today</em>
                        : open && !p.visited && <em className={open.open ? "open" : ""}>{open.label}</em>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
        {tab === "todo" && planned && (
          <div className="plan-bar">
            {mapsApp === "google"
              ? <a className="btn add block" href={routeUrl(plan.start === "me" ? stops : stops.slice(1), plan.start === "me" ? null : stops[0])} target="_blank" rel="noopener noreferrer"><Icon name="nav" size={18} /> Open the route in Google Maps</a>
              : <a className="btn add block" href={directionsUrl(mapsApp, stops[0])} target="_blank" rel="noopener noreferrer"><Icon name="nav" size={18} /> Open the next stop in {MAP_NAMES[mapsApp]}</a>}
            {mapsApp === "google" && stops.length > (plan.start === "me" ? 10 : 11) && <p className="hint">Google Maps takes ten stops at a time, so this opens the first ten.</p>}
            <button className="text-btn" onClick={() => setPlan(null)}>Back to newest first</button>
          </div>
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
      {menu === "start" && (
        <Sheet title="Start from" onClose={() => setMenu(null)}>
          <p className="sheet-note">Places puts your {canOrder.length} stops into the shortest order from this point. Pick a saved place, such as your hotel, to plan ahead.</p>
          <Option icon="locate" label="Where I am now" hint="Uses your location once" onClick={startFromHere} />
          {canOrder.map((p) => (
            <Option key={p.id} icon="pin" label={p.name} hint={[p.place_type, p.district].filter(Boolean).join(" · ") || "Start here"}
              onClick={() => { setMenu(null); orderFrom(p.id); }} />
          ))}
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
