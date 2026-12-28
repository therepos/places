import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { Link, goBack, navigate, useBackCloses, useLocation } from "../router.jsx";
import { KINDS, countryOf, directionsUrl, formatKm, kindOf, km, mapsAppFor, matchParts, noteRecentDestination, onOurMap, openState, placeMatches, routeUrl, suggestOrder, todayHours } from "../util.js";
import Icon from "../components/Icon.jsx";
import MapView from "../components/MapView.jsx";
import Tabs from "../components/Tabs.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";
import Finds, { FindRow, useFinds } from "../components/Finds.jsx";
import PlaceView from "./PlaceView.jsx";

const MAP_NAMES = { google: "Google Maps", amap: "Amap", apple: "Apple Maps" };
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// A route that has been worked out but not saved yet, by destination. It lasts until it is saved, cancelled
// or the page is loaded again.
const drafts = new Map();

// On a wide screen the list can be put away to give the map the room. It stays that way from one
// destination to the next, until the page is loaded again.
let listPutAway = false;

/** Numbers for a list, top to bottom: 1, 2, 3, and 3.1, 3.2 for the places grouped under the third. */
const counter = () => {
  let n = 0;
  let k = 0;
  return (p) => {
    if (p.under) { k += 1; return `${n}.${k}`; }
    n += 1;
    k = 0;
    return n;
  };
};

/** What the list can be narrowed to: a kind of place, your favorites, or where you have been. */
const KIND_KEYS = new Set(KINDS.map(([key]) => key));
const SHOWS = { all: "", ...Object.fromEntries(KINDS), fav: "Favorites", visited: "Visited" };

export default function Destination({ id, wide, selectedId }) {
  const app = useApp();
  const dest = app.data.destinations.find((d) => d.id === id);
  const [show, setShow] = useState("all"); // a key of SHOWS
  const [listHidden, setListHidden] = useState(listPutAway);
  const hideList = (hide) => { listPutAway = hide; setListHidden(hide); if (hide) setPicked(null); };
  const [me, setMe] = useState(null);
  const [locating, setLocating] = useState(false);
  const [menu, setMenu] = useState(null); // null | "menu" | "rename" | "route-menu" | "route-name" | "route-save" | "start" | "move" | "delete" | "filter"
  const [picked, setPicked] = useState(null); // null, or the ids ticked while selecting
  const picking = picked !== null;
  const [text, setText] = useState(""); // what is typed in the search field
  const asked = text.trim();
  const { query } = useLocation();
  // Editing a route: its stops are ticked here, to add to or take away from, before it is routed again.
  const editing = app.data.routes.find((r) => r.id === Number(query.get("edit")) && r.destination_id === id) || null;
  // A new route started from the Routes tab opens the same way, with nothing ticked, or one place just added.
  const making = query.get("new") === "1";
  const ticking = editing || making; // places are being ticked for one route, and nothing else
  const editStarted = useRef(null);
  const [opened, setOpened] = useState(() => new Set()); // the groups that are open, by the place at their head
  const stopPicking = () => { setPicked(null); if (ticking) goBack("/routes"); }; // leaving the ticks leaves the route
  useBackCloses(picking, stopPicking);
  const hold = useRef({ timer: null, fired: false, touch: false });

  const all = useMemo(() => app.data.places.filter((p) => p.destination_id === id), [app.data.places, id]);
  const country = dest ? countryOf(dest, all) : "";
  // A destination can hold several routes. The one named in the address is the one showing.
  const plan = (query.get("route") === "new" ? drafts.get(id) : app.data.routes.find((r) => r.id === Number(query.get("route")) && r.destination_id === id)) || null; // { id, name, ids, start: "me" | "point" | place id, here, label }
  const draft = plan?.id === "new";
  const routeQuery = plan ? `?route=${plan.id}` : "";
  const fromPoint = plan && (plan.start === "me" || plan.start === "point") && plan.here; // the route leaves from a point, not a stop

  useEffect(() => { noteRecentDestination(app.user?.id, id); }, [app.user?.id, id]);
  const selected = all.find((p) => p.id === selectedId);

  // Where each place sits on our map. In mainland China that differs from the stored position.
  const drawn = useCallback((p) => onOurMap(p, p.country || country), [country]);
  const { todo, visited, stops, total } = useMemo(() => {
    const withDistance = all.map((p) => ({ ...p, dist: me && p.located ? km(me, drawn(p)) : null }));
    const order = (a, b) => (me ? (a.dist ?? 1e9) - (b.dist ?? 1e9) : b.id - a.id);
    let todo = withDistance.filter((p) => !p.visited).sort(order);
    let stops = [], total = 0;
    if (plan) {
      // Stops still to visit, in the saved order. A stop drops off once it is visited.
      const place = (pid) => todo.find((p) => p.id === pid && p.located);
      let at = fromPoint || null;
      stops = plan.ids.map(place).filter(Boolean).map((p) => {
        const leg = at ? km(at, drawn(p)) : null;
        at = drawn(p);
        total += leg || 0;
        return { ...p, leg, stop: true };
      });
      todo = [...stops, ...todo.filter((p) => !stops.some((s) => s.id === p.id))];
    }
    // A place grouped under another sits right below it, when both are in the same part of the list.
    // `at` is the name of the place it is grouped under, for when it is shown apart from it.
    const names = new Map(all.map((p) => [p.id, p.name]));
    const grouped = (list) => {
      const here = new Set(list.map((p) => p.id));
      const below = new Map();
      list.forEach((p) => { if (here.has(p.parent_id)) below.set(p.parent_id, [...(below.get(p.parent_id) || []), p]); });
      return list.filter((p) => !here.has(p.parent_id))
        .flatMap((p) => [{ ...p, kids: (below.get(p.id) || []).length }, ...(below.get(p.id) || []).map((k) => ({ ...k, under: true }))])
        .map((p) => ({ ...p, at: p.parent_id ? names.get(p.parent_id) || "" : "" }));
    };
    // Favorites first among the visited, so the places worth going back to are the first thing seen.
    let done = withDistance.filter((p) => p.visited).sort((a, b) => b.favorite - a.favorite || order(a, b));
    if (!stops.length) { todo = grouped(todo); done = grouped(done); }
    // Every place has a number, running down the list. A place grouped under another is numbered from it:
    // 3.1, 3.2. While a route is showing, only its stops have numbers.
    const number = counter();
    return {
      todo: todo.map((p) => ({ ...p, num: !stops.length || p.stop ? number(p) : null })),
      visited: done.map((p) => ({ ...p, num: stops.length ? null : number(p) })),
      stops, total,
    };
  }, [all, me, drawn, plan]);
  const planned = stops.length > 0;
  // One list: places to visit, then the ones already visited. A kind, Favorites, Visited or a search narrows
  // it and the map together. The numbers then run over what is left, unless a route has given them out.
  const everything = useMemo(() => [...todo, ...visited], [todo, visited]);
  // A route is a screen of its own: only its stops, in order, with no search or filter.
  const narrowed = !planned && (show !== "all" || asked !== "");
  const listed = useMemo(() => {
    if (planned) return todo.filter((p) => p.stop);
    if (!narrowed) return everything;
    const fits = (p) => show === "all" || (show === "fav" ? p.favorite : show === "visited" ? p.visited : kindOf(p) === show);
    const kept = everything.filter((p) => fits(p) && placeMatches(p, asked));
    const here = new Set(kept.map((p) => p.id));
    const left = kept.map((p) => (p.under && !here.has(p.parent_id) ? { ...p, under: false } : p)); // its head is filtered out
    // A route keeps its own numbers while any of its stops is in view. Otherwise the numbers run over what is left.
    const number = counter();
    return left.some((p) => p.stop) ? left : left.map((p) => ({ ...p, num: number(p), kids: 0 })); // what is found is shown open
  }, [everything, todo, planned, narrowed, show, asked]);
  // A group is closed until it is opened. It is shown open while places are being ticked, and when a search
  // or filter has found what is in it.
  const groupsOpen = narrowed || planned || picking;
  const inView = (p) => !p.under || groupsOpen || opened.has(p.parent_id);
  // What Google has for what was typed, to add without leaving the list.
  const finds = useFinds(planned ? "" : asked, dest?.lat != null ? { lat: dest.lat, lng: dest.lng } : null, listed.length);
  const numbered = useMemo(() => new Map(narrowed ? listed.map((p) => [p.id, p.num]) : []), [narrowed, listed]);

  // A place shown under another shares its pin, which says how many it stands for. While ticking places,
  // or when one of them is open, each has a pin of its own.
  const tucked = useMemo(() => new Set(picking ? [] : listed.filter((p) => p.under && p.id !== selectedId).map((p) => p.id)), [listed, picking, selectedId]);
  const pins = useMemo(() => (planned ? listed : everything).filter((p) => p.located && !tucked.has(p.id)).map((p) => ({
    ...drawn(p),
    more: listed.filter((k) => k.parent_id === p.id && tucked.has(k.id)).length,
    num: numbered.has(p.id) ? numbered.get(p.id) : p.num,
    // One colour says it all: yellow a favorite, grey visited, dark still to visit. A dot has no number.
    look: picking ? (picked.includes(p.id) ? "picked" : "dot")
      : `${(narrowed ? numbered.get(p.id) : p.num) == null ? "dot " : ""}${p.favorite ? "fav" : p.visited ? "visited" : ""}`.trim(),
  })).concat(planned && !picking && plan.start === "point" && plan.here ? [{ id: -1, name: plan.label, lat: plan.here.lat, lng: plan.here.lng, look: "start" }] : []),
  [everything, listed, tucked, drawn, picking, picked, planned, plan, narrowed, numbered]);
  const routeOn = planned;
  const route = useMemo(() => (routeOn && !picking ? [...(fromPoint ? [fromPoint] : []), ...stops.map(drawn)] : null), [routeOn, picking, fromPoint, stops, drawn]);
  const centre = useMemo(() => (dest?.lat != null ? onOurMap({ lat: dest.lat, lng: dest.lng }, country) : null), [dest?.lat, dest?.lng, country]);

  const toggle = useCallback((pid) => setPicked((now) => (now.includes(pid) ? now.filter((x) => x !== pid) : [...now, pid])), []);
  // On a wide screen the place opens beside the list, so the route that is showing has to come along.
  const placeLink = useCallback((pid) => `/p/${pid}${wide ? routeQuery : ""}`, [wide, routeQuery]);
  const open = useCallback((pid) => { if (pid > 0) navigate(placeLink(pid), { replace: location.pathname.startsWith("/p/") }); }, [placeLink]);
  const onSelect = picking ? toggle : open;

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

  useEffect(() => {
    const key = editing ? `edit ${editing.id}` : making ? `new ${query.get("tick") || ""}` : null;
    if (!key) { editStarted.current = null; return; }
    if (editStarted.current === key) return;
    editStarted.current = key;
    setMenu(null);
    const first = editing ? editing.ids : [Number(query.get("tick"))];
    setPicked(first.filter((pid) => all.some((p) => p.id === pid && !p.visited)));
  });

  // ── selecting ──
  const startPicking = (first) => { setMenu(null); setPicked(first ? [first] : []); };
  const chosen = picking ? everything.filter((p) => picked.includes(p.id)) : [];
  const routable = chosen.filter((p) => p.located && !p.visited); // a route runs through places still to visit
  const allVisited = chosen.length > 0 && chosen.every((p) => p.visited);
  const allFavorite = chosen.length > 0 && chosen.every((p) => p.favorite);
  // Holding a row starts selecting with that row ticked. The tap that follows the hold must not open the place.
  const press = (pid) => (e) => {
    if (planned || picking || (e.pointerType === "mouse" && e.button !== 0)) return; // a route is not a place to select from
    hold.current = { fired: false, touch: e.pointerType !== "mouse", timer: setTimeout(() => { hold.current.fired = true; startPicking(pid); }, 550) };
  };
  const release = () => clearTimeout(hold.current.timer);

  // One of Google's matches was added. The app files it where it belongs, which is usually here.
  const addFound = async (found) => {
    const res = await app.savePlace({ google_place_id: found.google_place_id });
    if (!res) return;
    setText("");
    if (res.destination.id !== id) return app.notify(`Saved to ${res.destination.name}`, { label: "View", run: () => navigate(`/d/${res.destination.id}`) });
    if (picking) setPicked((now) => [...new Set([...(now || []), res.place.id])]);
    app.notify(picking ? "Saved and ticked" : res.duplicate ? "Already saved" : "Saved");
  };
  const markVisited = async (p) => {
    await app.setVisited(p.id, true);
    app.notify("Visited", { label: "Undo", run: () => app.setVisited(p.id, false) },
      p.favorite ? undefined : { icon: "star", label: "Favorite", run: () => { app.setFavorite(p.id, true); app.notify("Favorite"); } });
  };
  const markToVisit = async (p) => {
    await app.setVisited(p.id, false);
    app.notify("To visit", { label: "Undo", run: () => app.setVisited(p.id, true) });
  };
  const bulk = async (action, where) => {
    const ids = chosen.map((p) => p.id);
    // Undo puts back only what really changed: ticking a place that was already visited changes nothing.
    const changing = chosen.filter((p) => ({ visited: !p.visited, unvisited: p.visited, favorite: !p.favorite, unfavorite: p.favorite })[action]);
    setPicked(null);
    setMenu(null);
    const res = await app.bulkPlaces(ids, action, where);
    if (!res) return;
    if (action === "move") {
      app.notify(`${res.changed} moved`, { label: "View", run: () => navigate(`/d/${res.destination.id}`) });
      if (ids.length === all.length) navigate(`/d/${res.destination.id}`, { replace: true }); // nothing is left here
    } else if (action === "delete") {
      app.notify(`${count(res.changed, "place", "places")} deleted`);
      if (ids.length === all.length) navigate("/", { replace: true }); // the destination went with its last place
    } else {
      const n = changing.length;
      const said = { visited: `${n} visited`, unvisited: `${n} to visit`, favorite: count(n, "favorite", "favorites"), unfavorite: `${n} unfavorited` }[action];
      const back = { visited: "unvisited", unvisited: "visited", favorite: "unfavorite", unfavorite: "favorite" }[action];
      app.notify(said, { label: "Undo", run: () => app.bulkPlaces(changing.map((p) => p.id), back) });
    }
  };

  // ── the route ──
  // `from` is where it starts: { kind: "me" }, { kind: "place", id } or { kind: "point", name, lat, lng } for somewhere searched for.
  const makeRoute = async (from, here) => {
    const start = from.kind === "place" ? from.id : null;
    const first = from.kind === "place" ? drawn(routable.find((p) => p.id === start)) : from.kind === "me" ? here : from;
    const points = routable.filter((p) => p.id !== start).map((p) => { const at = drawn(p); return { id: p.id, lat: at.lat, lng: at.lng }; });
    const ids = suggestOrder(points, first);
    setMenu(null);
    setPicked(null);
    // Nothing is saved yet: the route is shown first, to be saved or cancelled.
    drafts.set(id, { id: "new", destination_id: id, name: editing ? editing.name : "New route", replaces: editing?.id, label: "", here: null,
      ...(from.kind === "place" ? { ids: [start, ...ids], start }
        : { ids, start: from.kind === "point" ? "point" : "me", here: { lat: first.lat, lng: first.lng }, label: from.kind === "point" ? from.name : "" }) });
    navigate(`/d/${id}?route=new`, { replace: !!ticking }); // the ticking screen gives way to its result
  };
  const again = (old) => app.saveRoute(id, old.here ? { ids: old.ids, here: old.here, label: old.label || "", name: old.name } : { ids: old.ids, start: old.start, name: old.name });
  // The name a new route is offered: the first "Route N" this destination is not using.
  const nextName = () => {
    const taken = new Set(app.data.routes.filter((r) => r.destination_id === id).map((r) => r.name.toLowerCase()));
    let n = 1;
    while (taken.has(`route ${n}`)) n += 1;
    return `Route ${n}`;
  };
  const saveDraft = async (name) => {
    const body = plan.here ? { ids: plan.ids, here: plan.here, label: plan.label || "", name } : { ids: plan.ids, start: plan.start, name };
    const res = plan.replaces ? await app.changeRoute(plan.replaces, body) : await app.saveRoute(id, body);
    if (!res) return false;
    setMenu(null);
    drafts.delete(id);
    navigate(`/d/${id}?route=${res.route.id}`, { replace: true });
    app.notify(plan.replaces ? "Saved" : "Saved in Routes");
    return true;
  };
  const cancelDraft = () => { drafts.delete(id); goBack(`/d/${id}`); };
  const restore = async (old) => { if (await again(old)) app.notify("Back in Routes"); };
  const routeFrom = (from) => {
    if (from.kind !== "me") return makeRoute(from);
    if (!navigator.geolocation) return app.notify("This device cannot share its location. Pick a place to start from.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (Math.min(...routable.map((p) => km(here, drawn(p)))) > 300) return app.notify(`You are not near ${dest.name}. Pick a place to start from.`);
        setMe(here);
        makeRoute(from, here);
      },
      () => { setLocating(false); app.notify("Location is off or was not allowed. Pick a place to start from."); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };
  const removeRoute = async () => {
    const old = plan;
    if (!(await app.removeRoute(old.id))) return;
    goBack("/routes");
    app.notify("Deleted", { label: "Undo", run: () => restore(old) });
  };
  // The route was walked: every stop becomes visited, and the route goes.
  const finishRoute = async () => {
    const old = plan;
    const res = await app.finishRoute(old.id);
    if (!res) return;
    goBack("/routes");
    app.notify(`${res.visited.length} visited`, { label: "Undo", run: async () => { await app.bulkPlaces(res.visited, "unvisited"); restore(old); } });
  };
  // Google Maps takes a whole route in one link. Other map apps take one destination, so they get the next stop.
  const mapsApp = mapsAppFor({ destChoice: dest?.maps_app, usual: app.user?.prefs?.maps_app, country });

  if (!dest) {
    return (
      <div className="empty"><h1>That destination is not here</h1><p>It may have been merged or emptied.</p>
        <Link className="btn" to="/">Go to destinations</Link></div>
    );
  }

  // What was typed, picked out in a row.
  const marked = (words) => {
    const [before, hit, after] = asked ? matchParts(words, asked) : [words, "", ""];
    return hit ? <>{before}<mark>{hit}</mark>{after}</> : words;
  };
  const row = (p) => {
    const state = openState(p);
    const on = picking && picked.includes(p.id);
    // The circle at the left carries the place's number, and its colour says where the place stands:
    // yellow a favorite, grey visited, dark still to visit. Tapping it switches visited on or off.
    const tone = p.favorite ? " fav" : p.visited ? " visited" : "";
    const lead = picking
      ? <span className={`box${on ? " on" : ""}`} aria-hidden="true">{on && <Icon name="check" size={15} />}</span>
      : p.num == null ? <span className={`num off${tone}`} aria-hidden="true" />
      : <button className={`num${tone}${String(p.num).length > 2 ? " long" : ""}`} onClick={() => (p.visited ? markToVisit(p) : markVisited(p))}
          aria-label={p.visited ? `Mark ${p.name} to visit` : `Mark ${p.name} visited`}>{p.num}</button>;
    const text = (
      <>
        <span className="t">
          <b>{marked(p.name)}</b>
          <span className="sub">{marked([p.place_type, p.under ? "" : p.at ? `at ${p.at}` : p.district].filter(Boolean).join(" · ") || (p.located || p.under ? "" : "No map position"))}</span>
          {p.note && <q>{marked(p.note)}</q>}
        </span>
        {(
          <span className="d">
            {/* On a route each stop shows its own leg: the first from the start, the rest as "+" from the stop before.
                Places off the route show no distance, so every number on the screen means the same thing. */}
            {p.stop
              ? (p.leg != null ? <span>{p.num === 1 ? "" : "+"}{formatKm(p.leg, app.units)}</span> : p.num === 1 ? <span>Start</span> : null)
              : !planned && p.dist != null && <span>{formatKm(p.dist, app.units)}</span>}
            {p.stop && /^closed$/i.test(todayHours(p).trim())
              ? <em className="shut">Closed today</em>
              : state && <em className={state.open ? "open" : ""}>{state.label}</em>}
          </span>
        )}
      </>
    );
    return (
      <li key={p.id}>
        <div className={`place-row${p.id === selectedId ? " on" : ""}${on ? " picked" : ""}${p.visited ? " done" : ""}${p.under ? " sub" : ""}`}
          onPointerDown={press(p.id)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
          onContextMenu={(e) => { if (hold.current.touch) e.preventDefault(); }}>
          {picking ? (
            <button className="main" role="checkbox" aria-checked={on} onClick={() => toggle(p.id)}>{lead}{text}</button>
          ) : (
            <>
              {lead}
              <Link to={placeLink(p.id)} className="main" draggable={false}
                onClick={(e) => {
                  if (hold.current.fired) { hold.current.fired = false; return e.preventDefault(); }
                  if (wide && location.pathname.startsWith("/p/")) { e.preventDefault(); open(p.id); }
                }}>{text}</Link>
            </>
          )}
        </div>
      </li>
    );
  };
  // Headings appear only when a list really has two kinds of rows in it.
  const go = listed.filter((p) => !p.visited);
  const done = listed.filter((p) => p.visited);
  const groups = [
    ...(planned && go.some((p) => p.stop) && go.some((p) => !p.stop) ? [["", go.filter((p) => p.stop)], ["Others", go.filter((p) => !p.stop)]] : [["", go]]),
    [show === "visited" ? "" : "Visited", done],
  ];

  const bar = picking && ticking ? (
    <div className="dest-bar acts" role="toolbar" aria-label={editing ? `Edit ${editing.name}` : "New route"}>
      <button disabled={routable.length < 2} onClick={() => setMenu("start")}><Icon name="route" size={22} />Route</button>
    </div>
  ) : picking ? (
    <div className="dest-bar acts" role="toolbar" aria-label="Selected places">
      <button disabled={routable.length < 2} onClick={() => setMenu("start")}><Icon name="route" size={22} />Route</button>
      <button disabled={!chosen.length} onClick={() => bulk(allVisited ? "unvisited" : "visited")}><Icon name={allVisited ? "refresh" : "check"} size={22} />{allVisited ? "To visit" : "Visited"}</button>
      <button disabled={!chosen.length} onClick={() => bulk(allFavorite ? "unfavorite" : "favorite")}><Icon name={allFavorite ? "starFill" : "star"} size={22} />{allFavorite ? "Unfavorite" : "Favorite"}</button>
      <button disabled={!chosen.length} onClick={() => setMenu("move")}><Icon name="move" size={22} />Move</button>
      <button className="danger" disabled={!chosen.length} onClick={() => setMenu("delete")}><Icon name="trash" size={22} />Delete</button>
    </div>
  ) : planned && draft ? (
    <div className="dest-bar acts route" role="toolbar" aria-label="New route">
      <button onClick={() => setMenu("route-save")}><Icon name="check" size={22} />Save</button>
      <button onClick={cancelDraft}><Icon name="x" size={22} />Cancel</button>
    </div>
  ) : planned ? (
    <div className="dest-bar acts route" role="toolbar" aria-label="Route">
      {/* Google Maps takes the whole route. Other map apps take one place, so they get the next stop. */}
      <a href={mapsApp === "google" ? routeUrl(fromPoint ? stops : stops.slice(1), plan.start === "point" ? plan.here : fromPoint ? null : stops[0]) : directionsUrl(mapsApp, stops[0])}
        target="_blank" rel="noopener noreferrer"><Icon name="nav" size={22} />{MAP_NAMES[mapsApp]}</a>
      <button onClick={finishRoute}><Icon name="check" size={22} />Done</button>
      <button className="danger" onClick={removeRoute}><Icon name="trash" size={22} />Delete</button>
    </div>
  ) : !wide ? <Tabs path={`/d/${id}`} /> : null;

  return (
    <div className={`dest-page${selected && wide ? " has-panel" : ""}${wide && listHidden ? " list-hidden" : ""}`}>
      <div className="dest-map">
        <MapView places={pins} selectedId={selectedId} onSelect={onSelect} me={me || (planned && plan.start === "me" ? plan.here : null)} onLocate={locate} locating={locating} tiles={app.meta.tiles}
          padRight={wide && selected ? 400 : 0} centre={centre} route={route} />
        {!wide && <button className="map-btn back" onClick={() => goBack("/")} aria-label="Back to destinations"><Icon name="back" /></button>}
        {wide && (
          <button className="map-btn back" onClick={() => hideList(!listHidden)} aria-expanded={!listHidden}
            aria-label={listHidden ? "Show the list" : "Hide the list"}><Icon name={listHidden ? "chevron" : "back"} /></button>
        )}
        {wide && selected && (
          <aside className="place-panel" aria-label={selected.name}>
            <PlaceView place={selected} panel onClose={() => navigate(`/d/${id}${routeQuery}`, { replace: true })} />
          </aside>
        )}
      </div>

      <section className="dest-list" aria-label={`Places in ${dest.name}`}>
        <header className="dest-head">
          <div>
            {/* A route is headed by its own name, with the destination above it. */}
            {planned ? <span className="over">{dest.name}</span>
              : picking && ticking ? <span className="over">{editing ? `Edit ${editing.name}` : "New route"}</span>
              : country && country !== dest.name && <span className="over">{country}</span>}
            <h1>{planned ? plan.name : dest.name}</h1>
            <p aria-live="polite">{picking
              ? `${chosen.length} selected${ticking && routable.length < 2 ? ` · tick ${routable.length ? "one more" : "two"}` : ""}`
              : narrowed ? `${SHOWS[show] ? `${SHOWS[show]} · ` : ""}${listed.length} of ${count(all.length, "place", "places")}`
              : planned ? `${count(stops.length, "stop", "stops")} · ${formatKm(total, app.units)}`
              : `${count(all.length, "place", "places")} · ${me ? "nearest first" : "newest first"}`}</p>
          </div>
          {picking ? (
            <>
              {!ticking && <button className="text-btn" onClick={() => setPicked((now) => [...new Set([...now, ...listed.map((p) => p.id)])])}>Select all</button>}
              <button className="btn small" onClick={stopPicking}>Cancel</button>
            </>
          ) : (
            <>
              {!draft && <button className="icon-btn" onClick={() => setMenu(planned ? "route-menu" : "menu")} aria-label={`Options for ${planned ? plan.name : dest.name}`}><Icon name="more" /></button>}
            </>
          )}
        </header>
        {all.length > 0 && !planned && (
          <div className="dest-find">
            <label className={`home-search dest-search${text ? " on" : ""}`}>
              <Icon name="search" size={18} />
              <input type="search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search"
                aria-label={`Search ${SHOWS[show] || dest.name}`} placeholder={SHOWS[show] && !KIND_KEYS.has(show) ? `Search ${SHOWS[show]}` : "Search"} />
              {text && <button type="button" className="icon-btn plain" onClick={() => setText("")} aria-label="Clear search"><Icon name="x" size={16} /></button>}
            </label>
            <button className={`icon-btn filter-btn${show !== "all" ? " on" : ""}`} onClick={() => setMenu("filter")}
              aria-label={SHOWS[show] ? `Filter: ${SHOWS[show]}` : "Filter"}><Icon name="filter" /></button>
          </div>
        )}
        {listed.length === 0 && !finds.looking ? (
          <p className="list-empty" aria-live="polite">{asked ? `Nothing here matches “${asked}”.` : SHOWS[show] ? `Nothing under ${SHOWS[show]}.` : "No places here yet."}</p>
        ) : groups.map(([title, rows], i) => rows.length > 0 && (
          <div key={i}>
            {title && <h2 className="list-head">{title} · {rows.length}</h2>}
            <ol className="place-list">
              {rows.filter(inView).flatMap((p) => [row(p), p.kids > 0 && !groupsOpen && (
                <li key={`group ${p.id}`} className="group-toggle">
                  <button aria-expanded={opened.has(p.id)} onClick={() => setOpened((now) => { const next = new Set(now); if (!next.delete(p.id)) next.add(p.id); return next; })}>
                    <Icon name="chevron" size={16} />{count(p.kids, "place", "places")} here
                  </button>
                </li>
              )])}
            </ol>
          </div>
        ))}
        {!planned && <Finds finds={finds} row={(r) => <FindRow key={r.google_place_id} place={r} onAdd={addFound} />} />}
        {wide && bar}
      </section>
      {!wide && bar}

      {menu === "menu" && (
        <Sheet title={dest.name} onClose={() => setMenu(null)}>
          {all.length > 0 && <Option icon="check" label="Select" hint="Route, visit, move or delete several places" onClick={() => startPicking()} />}
          <Option icon="note" label="Edit" hint={`${country || "No country yet"} · covers ${Math.round(dest.radius_km)} km around its centre`} onClick={() => setMenu("rename")} />
          <Option icon="download" label="Download" hint="A file with every pin, for Google My Maps" href={`/api/destinations/${id}/kml`} onClick={() => setMenu(null)} />
        </Sheet>
      )}
      {menu === "filter" && (
        <Sheet title="Show" onClose={() => setMenu(null)}>
          <div role="radiogroup" aria-label="Show">
            {/* The four kinds are always listed, so the choices are the same everywhere. Other only when there is one. */}
            {[["all", "All", all.length],
              ...KINDS.map(([key, label]) => [key, label, all.filter((p) => kindOf(p) === key).length]).filter(([key, , n]) => key !== "other" || n > 0 || show === key),
              ["fav", "Favorites", all.filter((p) => p.favorite).length], ["visited", "Visited", visited.length]].map(([key, label, n]) => (
              <button key={key} className={`opt pick${key === "fav" ? " apart" : ""}`} role="radio" aria-checked={show === key}
                onClick={() => { setShow(key); setMenu(null); }}>
                <span className="opt-text"><b>{label}</b></span>
                <span className="n">{n}</span>
                <span className={`dot${show === key ? " on" : ""}`} aria-hidden="true" />
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {menu === "start" && <StartSheet stops={routable} places={all} drawn={drawn} dest={dest} busy={locating} onClose={() => setMenu(null)} onRoute={routeFrom} />}
      {menu === "delete" && (
        <Sheet title={`Delete ${count(chosen.length, "place", "places")}?`} onClose={() => setMenu(null)}>
          <p className="sheet-note">{chosen.length <= 3 ? chosen.map((p) => p.name).join(", ") : `${chosen.length} places in ${dest.name}`}. Your notes on them go too. This cannot be undone.</p>
          <div className="sheet-actions">
            <button className="btn ghost" onClick={() => setMenu(null)}>Keep</button>
            <button className="btn danger" onClick={() => bulk("delete")}>Delete</button>
          </div>
        </Sheet>
      )}
      {menu === "route-menu" && plan && (
        <Sheet title={plan.name} onClose={() => setMenu(null)}>
          <Option icon="note" label="Rename" onClick={() => setMenu("route-name")} />
          <Option icon="check" label="Edit" hint="Add or take away stops" onClick={() => { setMenu(null); navigate(`/d/${id}?edit=${plan.id}`, { replace: true }); }} />
          <Option icon="globe" label={dest.name} hint="Every place here" onClick={() => { setMenu(null); navigate(`/d/${id}`); }} />
        </Sheet>
      )}
      {menu === "route-name" && plan && <RouteName title="Rename route" initial={plan.name} onClose={() => setMenu(null)}
        onSave={async (name) => Boolean(await app.renameRoute(plan.id, name))} />}
      {menu === "route-save" && plan && <RouteName title="Save route" initial={plan.replaces ? plan.name : nextName()} onClose={() => setMenu(null)} onSave={saveDraft} />}
      {menu === "rename" && <Rename dest={dest} detected={countryOf({ ...dest, country: "" }, all)} onClose={() => setMenu(null)} />}
      {menu === "move" && <MoveSheet from={dest} count={chosen.length} onClose={() => setMenu(null)} onMove={(where) => bulk("move", where)} />}
    </div>
  );
}

/** Where ticked places go: another destination, or a new one. Moving everything out merges the two. */
function MoveSheet({ from, count: n, onClose, onMove }) {
  const app = useApp();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const others = app.data.destinations.filter((d) => d.id !== from.id);
  const sizes = {};
  app.data.places.forEach((p) => { sizes[p.destination_id] = (sizes[p.destination_id] || 0) + 1; });
  if (naming) {
    return (
      <Sheet title="New" onClose={onClose}>
        <form className="form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onMove({ destination_name: name.trim() }); }}>
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="Sentosa" /></label>
          <button className="btn block">Move {n}</button>
        </form>
      </Sheet>
    );
  }
  return (
    <Sheet title="Move to" onClose={onClose}>
      {others.map((d) => (
        <Option key={d.id} icon="pin" label={d.name} hint={count(sizes[d.id] || 0, "place", "places")} onClick={() => onMove({ destination_id: d.id })} />
      ))}
      <Option icon="plus" label="New" onClick={() => setNaming(true)} />
    </Sheet>
  );
}

/** Where a route starts: your location unless you pick one of your places here, or search for anywhere else. */
function StartSheet({ stops, places, drawn, dest, busy, onClose, onRoute }) {
  const app = useApp();
  const [from, setFrom] = useState({ kind: "me" });
  const [text, setText] = useState("");
  const [kind, setKind] = useState("all");
  const [kindsOpen, setKindsOpen] = useState(false);
  const term = text.trim();
  // Your places here: the ticked ones first, then the rest, such as your hotel.
  const ticked = new Set(stops.map((p) => p.id));
  const kinds = KINDS.filter(([key]) => key !== "other" || places.some((p) => p.located && kindOf(p) === key));
  const saved = [...stops, ...places.filter((p) => p.located && !ticked.has(p.id))]
    .filter((p) => (kind === "all" || kindOf(p) === kind) && placeMatches(p, term));
  const finds = useFinds(term, dest.lat != null ? { lat: dest.lat, lng: dest.lng } : null, saved.length);
  const chosen = from.kind === "me" ? "me" : from.kind === "place" ? `p${from.id}` : from.key;
  // What can be chosen right now. Route waits while the choice made is not among them.
  const offered = new Set([
    ...(!term && kind === "all" ? ["me"] : []),
    ...saved.map((p) => (ticked.has(p.id) ? `p${p.id}` : `s${p.id}`)),
    ...(finds.looking ? (finds.found || []).map((r) => `g${r.google_place_id}`) : []),
  ]);
  const choice = (key, icon, label, sub, value) => {
    return (
      <button key={key} className="opt pick" role="radio" aria-checked={key === chosen} onClick={() => setFrom(value)}>
        <span className="opt-icon"><Icon name={icon} /></span>
        <span className="opt-text"><b>{label}</b>{sub && <small>{sub}</small>}</span>
        <span className={`dot${key === chosen ? " on" : ""}`} aria-hidden="true" />
      </button>
    );
  };
  // A ticked place is a stop to start at. Any other place is only where the route sets out from.
  const savedChoice = (p) => (ticked.has(p.id)
    ? choice(`p${p.id}`, "pin", p.name, [p.place_type, "ticked"].filter(Boolean).join(" · "), { kind: "place", id: p.id })
    : choice(`s${p.id}`, "pin", p.name, p.place_type, { kind: "point", key: `s${p.id}`, name: p.name, ...(({ lat, lng }) => ({ lat, lng }))(drawn(p)) }));
  const list = (
    <>
      {!term && kind === "all" && choice("me", "locate", "My location", "", { kind: "me" })}
      {saved.map(savedChoice)}
      <Finds finds={finds} row={(r) => choice(`g${r.google_place_id}`, "pin", r.name, [r.place_type, r.district].filter(Boolean).join(" · "),
        { kind: "point", key: `g${r.google_place_id}`, name: r.name, ...onOurMap({ lat: r.lat, lng: r.lng }, r.country) })} />
    </>
  );
  return (
    <Sheet title="Start from" onClose={onClose} tall>
      <div className="dest-find start-find">
        <label className={`home-search dest-search start-search${text ? " on" : ""}`}>
          <Icon name="search" size={18} />
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search" aria-label="Search for a place to start from" placeholder="Search" data-quiet="" />
          {text && <button type="button" className="icon-btn plain" onClick={() => { setText(""); setFrom({ kind: "me" }); }} aria-label="Clear"><Icon name="x" size={16} /></button>}
        </label>
        {kinds.length > 0 && (
          <button className={`icon-btn filter-btn${kind !== "all" ? " on" : ""}`} aria-expanded={kindsOpen} onClick={() => setKindsOpen(!kindsOpen)}
            aria-label={kind === "all" ? "Filter" : `Filter: ${KINDS.find(([key]) => key === kind)[1]}`}><Icon name="filter" /></button>
        )}
      </div>
      {kindsOpen && (
        <div className="kind-row" role="radiogroup" aria-label="Show">
          {[["all", "All"], ...kinds].map(([key, label]) => (
            <button key={key} role="radio" aria-checked={kind === key} className={kind === key ? "on" : ""} onClick={() => setKind(key)}>{label}</button>
          ))}
        </div>
      )}
      <div className="sheet-scroll" role="radiogroup" aria-label="Start from">
        {list}
        {saved.length === 0 && !finds.looking && (term || kind !== "all") && <p className="status">Nothing you saved here matches.</p>}
      </div>
      <button className="btn block route-go" disabled={busy || !offered.has(chosen)} onClick={() => onRoute(from)}>
        <Icon name="route" size={18} /> {busy ? "Locating" : "Route"}
      </button>
    </Sheet>
  );
}

function RouteName({ title, initial, onSave, onClose }) {
  const [name, setName] = useState(initial);
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        if (name.trim() && (await onSave(name.trim()))) onClose();
      }}>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} maxLength={60} required placeholder="Day 1" /></label>
        <button className="btn block">Save</button>
      </form>
    </Sheet>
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
