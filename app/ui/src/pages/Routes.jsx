import { useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { Link, navigate, useBackCloses } from "../router.jsx";
import { countryOf, formatKm, routeLeft } from "../util.js";
import Icon from "../components/Icon.jsx";
import Tabs from "../components/Tabs.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";
import Finds, { FindRow, useFinds } from "../components/Finds.jsx";

/** Every saved route, under its destination. A route with no stop left to visit is finished, and is left out. */
export default function Routes({ wide }) {
  const app = useApp();
  const { data, units } = app;
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState(null); // null, or the ids ticked while selecting
  const picking = picked !== null;
  const hold = useRef({ timer: null, fired: false, touch: false });
  useBackCloses(picking, () => setPicked(null));

  const groups = useMemo(() => data.destinations.map((dest) => {
    const places = data.places.filter((p) => p.destination_id === dest.id);
    const country = countryOf(dest, places);
    const routes = data.routes.filter((r) => r.destination_id === dest.id)
      .map((r) => ({ ...r, ...routeLeft(r, places, country) })).filter((r) => r.stops.length > 0);
    return { dest, routes };
  }).filter((g) => g.routes.length > 0).sort((a, b) => a.dest.name.localeCompare(b.dest.name)), [data]);
  const shown = groups.flatMap((g) => g.routes);
  const chosen = picking ? shown.filter((r) => picked.includes(r.id)) : [];

  const toggle = (rid) => setPicked((now) => (now.includes(rid) ? now.filter((x) => x !== rid) : [...now, rid]));
  // Holding a route starts selecting with it ticked. The tap that follows the hold must not open it.
  const press = (rid) => (e) => {
    if (picking || (e.pointerType === "mouse" && e.button !== 0)) return;
    hold.current = { fired: false, touch: e.pointerType !== "mouse", timer: setTimeout(() => { hold.current.fired = true; setPicked([rid]); }, 550) };
  };
  const release = () => clearTimeout(hold.current.timer);

  const many = (n) => `${n} ${n === 1 ? "route" : "routes"}`;
  const putBack = async (old) => { for (const r of old) await app.restoreRoute(r); };
  const remove = async () => {
    const old = chosen;
    setPicked(null);
    for (const r of old) await app.removeRoute(r.id);
    app.notify(`${many(old.length)} deleted`, { label: "Undo", run: () => putBack(old) });
  };
  // The routes were walked: their stops become visited, and the routes go.
  const finish = async () => {
    const old = chosen;
    setPicked(null);
    const visited = [];
    for (const r of old) visited.push(...((await app.finishRoute(r.id))?.visited || []));
    app.notify(`${visited.length} visited`, { label: "Undo", run: async () => { if (visited.length) await app.bulkPlaces(visited, "unvisited"); await putBack(old); } });
  };
  const edit = () => { const r = chosen[0]; setPicked(null); navigate(`/d/${r.destination_id}?edit=${r.id}`); };

  return (
    <div className="page routes">
      <header className="page-head">
        <div>
          <h1>Routes</h1>
          {picking && <span className="sub" aria-live="polite">{chosen.length} selected</span>}
        </div>
        {picking ? (
          <>
            <button className="text-btn" onClick={() => setPicked(shown.map((r) => r.id))}>Select all</button>
            <button className="btn small" onClick={() => setPicked(null)}>Cancel</button>
          </>
        ) : (
          <>
            {wide && <button className="btn small add" onClick={() => setAdding(true)}><Icon name="plus" /> New route</button>}
            {shown.length > 0 && <button className="icon-btn" onClick={() => setMenu(true)} aria-label="Options for routes"><Icon name="more" /></button>}
          </>
        )}
      </header>
      {groups.length === 0 ? (
        <div className="empty small">
          <p>No routes yet.</p>
          <p className="hint">Tap Add, pick a destination and tick the places for a day. The route is kept here.</p>
        </div>
      ) : groups.map(({ dest, routes }) => (
        <section key={dest.id} aria-label={dest.name}>
          <h2 className="list-head">{dest.name}</h2>
          <ul className="route-list">
            {routes.map((r) => {
              const on = picking && picked.includes(r.id);
              const text = <span className="opt-text"><b>{r.name}</b><small>{r.stops.length} {r.stops.length === 1 ? "stop" : "stops"} · {formatKm(r.total, units)}</small></span>;
              return (
                <li key={r.id} onPointerDown={press(r.id)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
                  onContextMenu={(e) => { if (hold.current.touch) e.preventDefault(); }}>
                  {picking ? (
                    <button className={`opt route-pick${on ? " on" : ""}`} role="checkbox" aria-checked={on} onClick={() => toggle(r.id)}>
                      <span className={`box${on ? " on" : ""}`} aria-hidden="true">{on && <Icon name="check" size={15} />}</span>
                      {text}
                    </button>
                  ) : (
                    <Link className="opt" to={`/d/${dest.id}?route=${r.id}`} draggable={false}
                      onClick={(e) => { if (hold.current.fired) { hold.current.fired = false; e.preventDefault(); } }}>
                      <span className="opt-icon"><Icon name="route" /></span>
                      {text}
                      <Icon name="chevron" size={18} />
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {picking ? (
        <div className="dest-bar acts" role="toolbar" aria-label="Selected routes">
          {/* One route can be edited at a time. Done and Delete act on every route ticked. */}
          <button disabled={chosen.length !== 1} onClick={edit}><Icon name="note" size={22} />Edit</button>
          <button disabled={!chosen.length} onClick={finish}><Icon name="check" size={22} />Done</button>
          <button className="danger" disabled={!chosen.length} onClick={remove}><Icon name="trash" size={22} />Delete</button>
        </div>
      ) : !wide && (
        <>
          <button className="fab" onClick={() => setAdding(true)} aria-label="Add a route"><Icon name="plus" size={20} /> Add</button>
          <Tabs path="/routes" />
        </>
      )}
      {adding && <NewRoute onClose={() => setAdding(false)} />}

      {menu && (
        <Sheet title="Routes" onClose={() => setMenu(false)}>
          <Option icon="check" label="Select" hint="Edit, finish or delete routes" onClick={() => { setMenu(false); setPicked([]); }} />
        </Sheet>
      )}
    </div>
  );
}

/** Where a new route begins: one of your destinations, or a place you have not saved yet, found by search. */
function NewRoute({ onClose }) {
  const app = useApp();
  const [text, setText] = useState("");
  const term = text.trim();
  const sizes = {};
  app.data.places.forEach((p) => { sizes[p.destination_id] = (sizes[p.destination_id] || 0) + 1; });
  const dests = app.data.destinations.filter((d) => d.name.toLowerCase().includes(term.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  const finds = useFinds(term, null, dests.length);
  // The app files a new place where it belongs, which may be a destination made for it. The route starts there.
  const add = async (found) => {
    const res = await app.savePlace({ google_place_id: found.google_place_id });
    if (!res) return;
    onClose();
    navigate(`/d/${res.destination.id}?new=1&tick=${res.place.id}`);
    app.notify(`Saved to ${res.destination.name}`);
  };
  return (
    <Sheet title="New route" onClose={onClose} tall>
      <div className="dest-find start-find">
        <label className={`home-search dest-search start-search${text ? " on" : ""}`}>
          <Icon name="search" size={18} />
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search"
            aria-label="Search for a destination or a new place" placeholder="Search" data-quiet="" />
          {text && <button type="button" className="icon-btn plain" onClick={() => setText("")} aria-label="Clear"><Icon name="x" size={16} /></button>}
        </label>
      </div>
      <div className="sheet-scroll">
        {dests.length > 0 && <h2 className="list-head">Destinations</h2>}
        {dests.map((d) => (
          <Option key={d.id} icon="pin" label={d.name} hint={`${sizes[d.id] || 0} ${sizes[d.id] === 1 ? "place" : "places"}`}
            onClick={() => { onClose(); navigate(`/d/${d.id}?new=1`); }} />
        ))}
        {dests.length === 0 && !finds.looking && (
          <p className="status">{term ? `No destination matches “${term}”.` : "Save a place first, and a route can be made from it."}
            {!app.meta.google && term ? " With a Google key, a new place could be added from here." : ""}</p>
        )}
        <Finds finds={finds} row={(r) => <FindRow key={r.google_place_id} place={r} onAdd={add} />} />
      </div>
    </Sheet>
  );
}
