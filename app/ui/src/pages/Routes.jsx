import { useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { Link, navigate, useBackCloses } from "../router.jsx";
import { destinationsOf, drawer, formatKm, routeStops, shortDate } from "../util.js";
import Icon from "../components/Icon.jsx";
import Tabs from "../components/Tabs.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";

/** Every saved route, under the destinations it runs through. The ones with no stop left to visit come last. */
export default function Routes({ wide }) {
  const app = useApp();
  const { data, units } = app;
  const [menu, setMenu] = useState(false);
  const [more, setMore] = useState(false); // the menu for the routes ticked
  const [picked, setPicked] = useState(null); // null, or the ids ticked while selecting
  const picking = picked !== null;
  const hold = useRef({ timer: null, fired: false, touch: false });
  useBackCloses(picking, () => setPicked(null));

  const groups = useMemo(() => {
    const drawn = drawer(data.destinations, data.places);
    const routes = data.routes.map((r) => {
      const shown = { ...r, ...routeStops(r, data.places, drawn) };
      return { ...shown, dests: destinationsOf(shown.stops, data.destinations) };
    }).filter((r) => r.stops.length > 0); // every place on it was deleted
    const names = (r) => r.dests.map((d) => d.name).join(" · ");
    const under = new Map();
    for (const r of routes.filter((x) => !x.finished)) {
      const key = r.dests.map((d) => d.id).sort((a, b) => a - b).join(); // the same destinations, whichever comes first
      if (!under.has(key)) under.set(key, { key, name: names(r), routes: [] });
      under.get(key).routes.push(r);
    }
    const finished = routes.filter((r) => r.finished).sort((a, b) => (b.done || "").localeCompare(a.done || "") || b.id - a.id)
      .map((r) => ({ ...r, note: [names(r), r.done && shortDate(r.done)].filter(Boolean).join(" · ") }));
    return [...[...under.values()].sort((a, b) => a.name.localeCompare(b.name)), ...(finished.length ? [{ key: "completed", name: "Completed", routes: finished }] : [])];
  }, [data]);
  const shown = groups.flatMap((g) => g.routes);
  const chosen = picking ? shown.filter((r) => picked.includes(r.id)) : [];
  const start = () => navigate("/route?new=1");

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
    setMore(false);
    setPicked(null);
    for (const r of old) await app.removeRoute(r.id);
    app.notify(`${many(old.length)} deleted`, { label: "Undo", run: () => putBack(old) });
  };
  // The routes were walked: their stops become visited, and the routes move to Completed.
  const finish = async () => {
    const old = chosen;
    setPicked(null);
    const done = [];
    for (const r of old) {
      const res = await app.finishRoute(r.id);
      if (res) done.push([r.id, res.visited]);
    }
    if (done.length) app.notify(`${many(done.length)} completed`, { label: "Undo", run: async () => { for (const [rid, visited] of done) await app.reopenRoute(rid, visited); } });
  };
  const edit = () => { const r = chosen[0]; setPicked(null); navigate(`/route?edit=${r.id}`); };
  const anyFinished = chosen.some((r) => r.finished);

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
            {wide && <button className="icon-btn" onClick={start} aria-label="New route" title="New route"><Icon name="plus" /></button>}
            {shown.length > 0 && <button className="icon-btn" onClick={() => setMenu(true)} aria-label="Options for routes"><Icon name="more" /></button>}
          </>
        )}
      </header>
      {groups.length === 0 ? (
        <div className="empty small">
          <p>No routes yet.</p>
          <p className="hint">Tap + and add the places for a day, from any of your destinations. The route is kept here.</p>
        </div>
      ) : groups.map(({ key, name, routes }) => (
        <section key={key} aria-label={name}>
          <h2 className="list-head">{name}</h2>
          <ul className="route-list">
            {routes.map((r) => {
              const on = picking && picked.includes(r.id);
              const text = <span className="opt-text"><b>{r.name}</b><small>{r.stops.length} {r.stops.length === 1 ? "stop" : "stops"} · {r.finished ? r.note : formatKm(r.total, units)}</small></span>;
              return (
                <li key={r.id} onPointerDown={press(r.id)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
                  onContextMenu={(e) => { if (hold.current.touch) e.preventDefault(); }}>
                  {picking ? (
                    <button className={`opt route-pick${on ? " on" : ""}`} role="checkbox" aria-checked={on} onClick={() => toggle(r.id)}>
                      <span className={`box${on ? " on" : ""}`} aria-hidden="true">{on && <Icon name="check" size={15} />}</span>
                      {text}
                    </button>
                  ) : (
                    <Link className="opt" to={`/route?route=${r.id}`} draggable={false}
                      onClick={(e) => { if (hold.current.fired) { hold.current.fired = false; e.preventDefault(); } }}>
                      <span className="opt-icon"><Icon name={r.finished ? "check" : "route"} /></span>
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
          {/* One route can be edited at a time. The others act on every route ticked. A completed one can only be deleted here. */}
          <button disabled={chosen.length !== 1 || anyFinished} onClick={edit}><Icon name="note" size={22} />Edit</button>
          <button disabled={!chosen.length || anyFinished} onClick={finish}><Icon name="check" size={22} />Mark visited</button>
          <button disabled={!chosen.length} onClick={() => setMore(true)}><Icon name="more" size={22} />More</button>
        </div>
      ) : !wide && (
        <>
          <button className="fab" onClick={start} aria-label="Add a route"><Icon name="plus" size={24} /></button>
          <Tabs path="/routes" />
        </>
      )}

      {more && (
        <Sheet title={`${chosen.length} selected`} onClose={() => setMore(false)}>
          <Option icon="trash" label="Delete" hint="The places on them stay" danger onClick={remove} />
        </Sheet>
      )}
      {menu && (
        <Sheet title="Routes" onClose={() => setMenu(false)}>
          <Option icon="check" label="Select" hint="Edit, mark visited or delete routes" onClick={() => { setMenu(false); setPicked([]); }} />
        </Sheet>
      )}
    </div>
  );
}
