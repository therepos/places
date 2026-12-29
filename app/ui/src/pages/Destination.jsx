import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useApp } from "../store.jsx";
import { Link, goBack, navigate, useBackCloses, useLocation } from "../router.jsx";
import { KINDS, countryOf, destinationsOf, directionsUrl, drawer, formatKm, kindOf, km, mapsAppFor, matchParts, noteRecentDestination, onOurMap, openState, placeMatches, recentDestination, routeStops, routeUrl, shortDate, suggestOrder, todayHours } from "../util.js";
import Icon from "../components/Icon.jsx";
import MapView from "../components/MapView.jsx";
import Tabs from "../components/Tabs.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";
import KindMenu from "../components/KindMenu.jsx";
import Finds, { FindRow, useFinds } from "../components/Finds.jsx";
import PlaceView from "./PlaceView.jsx";

const MAP_NAMES = { google: "Google Maps", amap: "Amap", apple: "Apple Maps" };
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The route that was worked out last, kept here until it is saved. It is gone when the page is loaded again.
let drafted = null;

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

const fits = (p, show) => show === "all" || (show === "fav" ? p.favorite : show === "visited" ? p.visited : kindOf(p) === show);

/** What the list can be narrowed to: a kind of place, your favorites, or where you have been. */
const KIND_KEYS = new Set(KINDS.map(([key]) => key));
const SHOWS = { all: "", ...Object.fromEntries(KINDS), fav: "Favorites", visited: "Visited" };

/** A destination: its places on a map and in a list. With no `id` it stands for all of a person's places, which is
 *  where a route is put together and shown, because a route can run through any of them:
 *  /route?new=1, /route?edit=<route>, /route?route=<route>. A route not saved yet goes by the name "new". */
export default function Destination({ id, wide, selectedId }) {
  const app = useApp();
  const anywhere = id == null;
  const dest = app.data.destinations.find((d) => d.id === id);
  const [show, setShow] = useState("all"); // a key of SHOWS
  const [listHidden, setListHidden] = useState(listPutAway);
  const hideList = (hide) => { listPutAway = hide; setListHidden(hide); if (hide && !ticking) setPicked(null); };
  const [me, setMe] = useState(null);
  const [locating, setLocating] = useState(false);
  const [menu, setMenu] = useState(null); // null | "menu" | "rename" | "route-menu" | "route-name" | "route-save" | "start" | "move" | "delete" | "filter"
  const [picked, setPicked] = useState(null); // null, or the ids ticked while selecting
  const picking = picked !== null;
  const [text, setText] = useState(""); // what is typed in the search field
  const asked = text.trim();
  const { query } = useLocation();
  // Editing a route: its stops are ticked here, to add to or take away from, before it is routed again.
  const editing = (anywhere && (query.get("edit") === "new" ? drafted : app.data.routes.find((r) => r.id === Number(query.get("edit"))))) || null;
  const making = anywhere && query.get("new") === "1"; // a new route, with nothing ticked yet
  const ticking = Boolean(editing) || making; // places are being ticked for one route, and nothing else
  const editStarted = useRef(null);
  const [opened, setOpened] = useState(() => new Set()); // the groups that are open, by the place at their head
  const [before, setBefore] = useState([]); // what was ticked for a route when the search or filter began
  const stopPicking = () => { setPicked(null); if (ticking) goBack("/routes"); }; // leaving the ticks leaves the route
  useBackCloses(picking, stopPicking);
  const hold = useRef({ timer: null, fired: false, touch: false });

  const all = useMemo(() => (anywhere ? app.data.places : app.data.places.filter((p) => p.destination_id === id)), [app.data.places, anywhere, id]);
  const country = dest ? countryOf(dest, all) : "";
  // The route named in the address is the one showing.
  const plan = (anywhere && (query.get("route") === "new" ? drafted : app.data.routes.find((r) => r.id === Number(query.get("route"))))) || null; // { id, name, ids, start: "me" | "point" | place id, here, label, done }
  const draft = plan?.id === "new";
  const base = !anywhere ? `/d/${id}` : plan ? `/route?route=${plan.id}` : "/route?new=1";
  const routeQuery = plan ? `?route=${plan.id}` : "";
  const fromPoint = plan && (plan.start === "me" || plan.start === "point") && plan.here; // the route leaves from a point, not a stop

  useEffect(() => { if (id != null) noteRecentDestination(app.user?.id, id); }, [app.user?.id, id]);
  const selected = all.find((p) => p.id === selectedId);

  // Where each place sits on our map. In mainland China that differs from the stored position.
  const drawn = useMemo(() => drawer(app.data.destinations, app.data.places), [app.data.destinations, app.data.places]);
  const { todo, visited, stops, total, finished } = useMemo(() => {
    const withDistance = all.map((p) => ({ ...p, dist: me && p.located ? km(me, drawn(p)) : null }));
    const order = (a, b) => (me ? (a.dist ?? 1e9) - (b.dist ?? 1e9) : b.id - a.id);
    // Stops still to visit, in the saved order. A stop drops off once it is visited, until all of them are:
    // the route is then finished, and shows every stop again.
    const { stops, total, finished } = plan ? routeStops(plan, withDistance, drawn) : { stops: [], total: 0, finished: false };
    const stopIds = new Set(stops.map((p) => p.id));
    let todo = [...stops, ...withDistance.filter((p) => !p.visited && !stopIds.has(p.id)).sort(order)];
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
    let done = withDistance.filter((p) => p.visited && !stopIds.has(p.id)).sort((a, b) => b.favorite - a.favorite || order(a, b));
    if (!stops.length) { todo = grouped(todo); done = grouped(done); }
    // Every place has a number, running down the list. A place grouped under another is numbered from it:
    // 3.1, 3.2. While a route is showing, only its stops have numbers.
    const number = counter();
    return {
      todo: todo.map((p) => ({ ...p, num: !stops.length || p.stop ? number(p) : null })),
      visited: done.map((p) => ({ ...p, num: stops.length ? null : number(p) })),
      stops, total, finished,
    };
  }, [all, me, drawn, plan]);
  const planned = stops.length > 0;
  // One list: places to visit, then the ones already visited. A kind, Favorites, Visited or a search narrows
  // it and the map together. The numbers then run over what is left, unless a route has given them out.
  const everything = useMemo(() => [...todo, ...visited], [todo, visited]);
  // A route is a screen of its own: only its stops, in order, with no search or filter.
  const narrowed = !planned && (show !== "all" || asked !== "");
  // While a route is put together the screen is one of two: the list of its places, or, with something typed or
  // filtered, places to tick. Add goes back to the list with them, Cancel without them.
  const finding = ticking && narrowed;
  const toList = () => { setText(""); setShow("all"); };
  useBackCloses(finding, toList);
  useEffect(() => { if (finding) setBefore(picked || []); }, [finding]); // eslint-disable-line react-hooks/exhaustive-deps
  const added = finding ? (picked || []).filter((pid) => !before.includes(pid)).length : 0;
  const changed = finding && (added > 0 || before.some((pid) => !picked?.includes(pid)));

  // Putting a route together starts from an empty list: it holds the places ticked, in the order they were, and
  // a search or a filter brings up others to tick.
  const listed = useMemo(() => {
    if (planned) return todo.filter((p) => p.stop);
    if (ticking && !narrowed) return (picked || []).map((pid) => everything.find((p) => p.id === pid)).filter(Boolean).map((p) => ({ ...p, under: false }));
    if (!narrowed) return everything;
    const kept = everything.filter((p) => fits(p, show) && placeMatches(p, asked));
    const here = new Set(kept.map((p) => p.id));
    const left = kept.map((p) => (p.under && !here.has(p.parent_id) ? { ...p, under: false } : p)); // its head is filtered out
    // A route keeps its own numbers while any of its stops is in view. Otherwise the numbers run over what is left.
    const number = counter();
    return left.some((p) => p.stop) ? left : left.map((p) => ({ ...p, num: number(p), kids: 0 })); // what is found is shown open
  }, [everything, todo, planned, narrowed, show, asked, ticking, picked]);
  // A group is closed until it is opened. It is shown open while places are being ticked, and when a search
  // or filter has found what is in it.
  const groupsOpen = narrowed || planned || picking;
  const inView = (p) => !p.under || groupsOpen || opened.has(p.parent_id);
  // Your places in other destinations: the ones a search finds, so that one you already have is never offered
  // as new, and the ones ticked, which stay in view when the search is cleared.
  const { away, hits } = useMemo(() => {
    if (anywhere) return { away: [], hits: 0 };
    const elsewhere = app.data.places.filter((p) => p.destination_id !== id);
    const found = asked.length < 2 ? [] : elsewhere.filter((p) => fits(p, show) && placeMatches(p, asked)).slice(0, 20);
    const kept = elsewhere.filter((p) => picked?.includes(p.id) && !found.includes(p));
    return { away: [...kept, ...found], hits: found.length };
  }, [app.data.places, anywhere, id, asked, show, picked]);
  // What Google has for what was typed, to add without leaving the list.
  // It looks near this destination, or for a route near what is ticked, or else near where you were last.
  const lastDest = app.data.destinations.find((d) => d.id === recentDestination(app.user?.id) && d.lat != null) || app.data.destinations.find((d) => d.lat != null);
  const around = dest || lastDest;
  const near = (anywhere && all.find((p) => p.located && picked?.includes(p.id))) || (around?.lat != null ? { lat: around.lat, lng: around.lng } : null);
  const finds = useFinds(planned ? "" : asked, near, listed.length + hits);
  // Places you have that only Google's search brought up. They are listed with your own.
  const known = useMemo(() => finds.saved.filter((p) => ![...listed, ...away].some((l) => l.id === p.id)), [finds.saved, listed, away]);
  const numbered = useMemo(() => new Map(narrowed ? listed.map((p) => [p.id, p.num]) : []), [narrowed, listed]);

  // A place shown under another shares its pin, which says how many it stands for. While ticking places,
  // or when one of them is open, each has a pin of its own.
  const tucked = useMemo(() => new Set(picking ? [] : listed.filter((p) => p.under && p.id !== selectedId).map((p) => p.id)), [listed, picking, selectedId]);
  const mapped = useMemo(() => {
    const ticked = (p) => picking && picked.includes(p.id);
    if (planned) return listed;
    if (!ticking) return [...everything, ...away.filter(ticked)];
    const shown = [...listed, ...known];
    return [...shown, ...everything.filter((p) => ticked(p) && !shown.some((l) => l.id === p.id))];
  }, [planned, listed, ticking, everything, away, known, picking, picked]);
  const pins = useMemo(() => mapped.filter((p) => p.located && !tucked.has(p.id)).map((p) => ({
    ...drawn(p),
    focus: ticking && Boolean(picked?.includes(p.id)), // a match far away must not zoom the map out from what is ticked
    more: listed.filter((k) => k.parent_id === p.id && tucked.has(k.id)).length,
    num: numbered.has(p.id) ? numbered.get(p.id) : p.num,
    // One colour says it all: yellow a favorite, grey visited, dark still to visit. A dot has no number.
    look: picking ? (picked.includes(p.id) ? "picked" : "dot")
      : `${(narrowed ? numbered.get(p.id) : p.num) == null ? "dot " : ""}${p.favorite ? "fav" : p.visited ? "visited" : ""}`.trim(),
  })).concat(planned && !picking && plan.start === "point" && plan.here ? [{ id: -1, name: plan.label, lat: plan.here.lat, lng: plan.here.lng, look: "start" }] : []),
  [mapped, listed, tucked, drawn, ticking, picking, picked, planned, plan, narrowed, numbered]);
  const routeOn = planned;
  const route = useMemo(() => (routeOn && !picking ? [...(fromPoint ? [fromPoint] : []), ...stops.map(drawn)] : null), [routeOn, picking, fromPoint, stops, drawn]);
  const aroundCountry = around ? countryOf(around, app.data.places) : "";
  const centre = useMemo(() => (around?.lat != null ? onOurMap({ lat: around.lat, lng: around.lng }, aroundCountry) : null), [around?.lat, around?.lng, aroundCountry]);

  const toggle = useCallback((pid) => setPicked((now) => now && (now.includes(pid) ? now.filter((x) => x !== pid) : [...now, pid])), []);
  // On a wide screen the place opens beside the list, so the route that is showing has to come along.
  const placeLink = useCallback((pid) => `/p/${pid}${wide ? routeQuery : ""}`, [wide, routeQuery]);
  const open = useCallback((pid) => { if (pid > 0) navigate(placeLink(pid), { replace: location.pathname.startsWith("/p/") }); }, [placeLink]);
  const takeOff = (p) => {
    toggle(p.id);
    app.notify(`${p.name} removed`, { label: "Undo", run: () => toggle(p.id) });
  };
  const onSelect = ticking && !narrowed ? undefined : picking ? toggle : open;

  const locate = () => {
    if (me) return setMe(null);
    if (!navigator.geolocation) return app.notify("This device cannot share its location.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const nearest = Math.min(...(planned ? stops : all).filter((p) => p.located).map((p) => km(here, drawn(p))), Infinity);
        if (nearest > 300) return app.notify(planned ? "You are not near this route." : `You are not near ${dest ? dest.name : "your places"}, so the order stays as it is.`);
        setMe(here);
      },
      () => { setLocating(false); app.notify("Location is off or was not allowed."); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  useEffect(() => {
    const key = editing ? `edit ${editing.id}` : making ? "new" : null;
    if (!key) { editStarted.current = null; return; }
    if (editStarted.current === key) return;
    editStarted.current = key;
    setMenu(null);
    setText("");
    setShow("all");
    const first = editing ? editing.ids : [];
    setPicked(first.filter((pid) => all.some((p) => p.id === pid && !p.visited)));
  });

  // ── selecting ──
  const startPicking = (first) => { setMenu(null); setPicked(first ? [first] : []); };
  const chosen = picking ? [...everything, ...away].filter((p) => picked.includes(p.id)) : [];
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
    if (picking) {
      setPicked((now) => [...new Set([...(now || []), res.place.id])]);
      return app.notify(ticking ? "Added to the route" : res.duplicate ? "Already saved, now ticked" : "Saved and ticked");
    }
    if (res.destination.id !== id) return app.notify(`Saved to ${res.destination.name}`, { label: "View", run: () => navigate(`/d/${res.destination.id}`) });
    app.notify(res.duplicate ? "Already saved" : "Saved");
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
      if (all.every((p) => ids.includes(p.id))) navigate(`/d/${res.destination.id}`, { replace: true }); // nothing is left here
    } else if (action === "delete") {
      app.notify(`${count(res.changed, "place", "places")} deleted`);
      if (all.every((p) => ids.includes(p.id))) navigate("/", { replace: true }); // the destination went with its last place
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
    drafted = { id: "new", name: editing ? editing.name : "New route", replaces: editing?.id === "new" ? editing.replaces : editing?.id, label: "", here: null,
      ...(from.kind === "place" ? { ids: [start, ...ids], start }
        : { ids, start: from.kind === "point" ? "point" : "me", here: { lat: first.lat, lng: first.lng }, label: from.kind === "point" ? from.name : "" }) };
    navigate("/route?route=new", { replace: !!ticking }); // the ticking screen gives way to its result
  };
  // The name a new route is offered: the first "Route N" not in use.
  const nextName = () => {
    const taken = new Set(app.data.routes.map((r) => r.name.toLowerCase()));
    let n = 1;
    while (taken.has(`route ${n}`)) n += 1;
    return `Route ${n}`;
  };
  const saveDraft = async (name) => {
    const body = plan.here ? { ids: plan.ids, here: plan.here, label: plan.label || "", name } : { ids: plan.ids, start: plan.start, name };
    const res = plan.replaces ? await app.changeRoute(plan.replaces, body) : await app.saveRoute(body);
    if (!res) return false;
    setMenu(null);
    navigate(`/route?route=${res.route.id}`, { replace: true });
    app.notify(plan.replaces ? "Saved" : "Saved in Routes");
    return true;
  };
  const cancelDraft = () => goBack("/routes");
  const routeFrom = (from) => {
    if (from.kind !== "me") return makeRoute(from);
    if (!navigator.geolocation) return app.notify("This device cannot share its location. Pick a place to start from.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (Math.min(...routable.map((p) => km(here, drawn(p)))) > 300) return app.notify("You are not near these places. Pick a place to start from.");
        setMe(here);
        makeRoute(from, here);
      },
      () => { setLocating(false); app.notify("Location is off or was not allowed. Pick a place to start from."); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };
  const leaveRoute = () => {
    flushSync(() => setMenu(null)); // the menu holds a step of its own, which has to go before the step back
    goBack("/routes");
  };
  // These leave first, so that the route is not missing from under the screen that shows it.
  const removeRoute = async () => {
    const old = plan;
    leaveRoute();
    if (await app.removeRoute(old.id)) app.notify("Deleted", { label: "Undo", run: async () => { if (await app.restoreRoute(old)) app.notify("Back in Routes"); } });
  };
  // The route was walked: every stop becomes visited, and the route is kept among the completed ones.
  const finishRoute = async () => {
    const old = plan;
    leaveRoute();
    const res = await app.finishRoute(old.id);
    if (res) app.notify(`${old.name} completed`, { label: "Undo", run: () => app.reopenRoute(old.id, res.visited) });
  };
  const reopenRoute = async () => { setMenu(null); if (await app.reopenRoute(plan.id)) app.notify("Every stop is to visit again"); };
  // Google Maps takes a whole route in one link. Other map apps take one destination, so they get the next stop.
  const through = planned ? destinationsOf(stops, app.data.destinations) : [];
  const lead = planned ? through[0] : dest;
  const mapsApp = mapsAppFor({ destChoice: lead?.maps_app, usual: app.user?.prefs?.maps_app, country: planned ? stops[0].country || (lead ? countryOf(lead, all) : "") : country });
  const title = planned ? plan.name : dest ? dest.name : editing ? editing.name : "New route";

  if (anywhere && !planned && !ticking) {
    return (
      <div className="empty"><h1>That route is not here</h1><p>It may have been deleted.</p>
        <Link className="btn" to="/routes">Go to routes</Link></div>
    );
  }
  if (!anywhere && !dest) {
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
  const destName = (p) => app.data.destinations.find((d) => d.id === p.destination_id)?.name || "";
  // Its area, or its destination when the list it is in is not of one destination.
  const placeArea = (p) => ((anywhere && !planned) || (dest && p.destination_id !== id) ? destName(p) : p.district);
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
          <span className="sub">{marked([p.place_type, p.under ? "" : p.at ? `at ${p.at}` : placeArea(p)].filter(Boolean).join(" · ") || (p.located || p.under ? "" : "No map position"))}</span>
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
              : (state || !todayHours(p)) && <em className={state?.open ? "open" : ""}>{state ? state.label : "No hours"}</em>}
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
  // A place on the list of a route that is being put together: what it is, and a button to take it off.
  const listRow = (p) => (
    <li key={p.id}>
      <div className="place-row">
        <span className="main"><span className="t"><b>{p.name}</b><span className="sub">{[p.place_type, placeArea(p)].filter(Boolean).join(" · ")}</span></span></span>
        <button className="take-off" onClick={() => takeOff(p)} aria-label={`Remove ${p.name}`}><Icon name="x" size={20} /></button>
      </div>
    </li>
  );
  // Headings appear only when a list really has two kinds of rows in it.
  const go = listed.filter((p) => !p.visited);
  const done = listed.filter((p) => p.visited);
  const kindName = KIND_KEYS.has(show) ? ` · ${SHOWS[show]}` : "";
  const inOrder = (rows) => [...rows].sort((a, b) => a.visited - b.visited || destName(a).localeCompare(destName(b))); // one destination after the other
  const groups = planned ? [["", listed]]
    : ticking ? [[narrowed ? `From Destinations${kindName}` : "", narrowed ? [...inOrder(listed), ...known] : listed]]
    : [
      ["", [...go, ...known.filter((p) => p.destination_id === id)]],
      [show === "visited" ? "" : "Visited", done],
      ["From other destinations", [...away, ...known.filter((p) => p.destination_id !== id)]],
    ];
  const nothing = groups.every(([, rows]) => !rows.length);

  const bar = finding ? (
    <div className="dest-bar acts" role="toolbar" aria-label="Places to add">
      <button disabled={!changed} onClick={toList} aria-label={added ? `Add ${count(added, "place", "places")}` : "Add"}>
        <span className="bar-icon"><Icon name="plus" size={22} />{added > 0 && <span className="badge">{added}</span>}</span>Add
      </button>
      <button onClick={() => { setPicked(before); toList(); }}><Icon name="x" size={22} />Cancel</button>
    </div>
  ) : picking && ticking ? (
    <div className="dest-bar acts" role="toolbar" aria-label={editing ? `Edit ${editing.name}` : "New route"}>
      <button disabled={routable.length < 2} onClick={() => setMenu("start")}><Icon name="chevron" size={22} />Next</button>
      <button onClick={stopPicking}><Icon name="x" size={22} />Cancel</button>
    </div>
  ) : picking ? (
    <div className="dest-bar acts" role="toolbar" aria-label="Selected places">
      <button disabled={routable.length < 2} onClick={() => setMenu("start")}><Icon name="route" size={22} />Route</button>
      <button disabled={!chosen.length} onClick={() => bulk(allVisited ? "unvisited" : "visited")}><Icon name={allVisited ? "refresh" : "check"} size={22} />{allVisited ? "To visit" : "Visited"}</button>
      <button disabled={!chosen.length} onClick={() => bulk(allFavorite ? "unfavorite" : "favorite")}><Icon name={allFavorite ? "starFill" : "star"} size={22} />{allFavorite ? "Unfavorite" : "Favorite"}</button>
      <button disabled={!chosen.length} onClick={() => setMenu("more")}><Icon name="more" size={22} />More</button>
    </div>
  ) : planned && draft ? (
    <div className="dest-bar acts route" role="toolbar" aria-label="New route">
      <button onClick={() => setMenu("route-save")}><Icon name="check" size={22} />Save</button>
      <button onClick={() => navigate("/route?edit=new", { replace: true })}><Icon name="note" size={22} />Edit</button>
      <button onClick={cancelDraft}><Icon name="x" size={22} />Cancel</button>
    </div>
  ) : !wide ? <Tabs path={planned ? "/route" : `/d/${id}`} /> : null;
  // Google Maps takes the whole route. Other map apps take one place, so they get the next stop.
  const mapsHref = !planned ? "" : mapsApp !== "google" ? directionsUrl(mapsApp, stops[0])
    : routeUrl(fromPoint ? stops : stops.slice(1), plan.start === "point" ? plan.here : fromPoint ? null : stops[0]);

  return (
    <div className={`dest-page${selected && wide ? " has-panel" : ""}${wide && listHidden ? " list-hidden" : ""}`}>
      <div className="dest-map">
        <MapView places={pins} selectedId={selectedId} onSelect={onSelect} me={me || (planned && plan.start === "me" ? plan.here : null)} onLocate={locate} locating={locating} tiles={app.meta.tiles}
          padRight={wide && selected ? 400 : 0} centre={centre} route={route} empty={ticking ? "The places you add show here." : undefined} />
        {!wide && <button className="map-btn back" onClick={() => goBack(anywhere ? "/routes" : "/")} aria-label={anywhere ? "Back to routes" : "Back to destinations"}><Icon name="back" /></button>}
        {wide && (
          <button className="map-btn back" onClick={() => hideList(!listHidden)} aria-expanded={!listHidden}
            aria-label={listHidden ? "Show the list" : "Hide the list"}><Icon name={listHidden ? "chevron" : "back"} /></button>
        )}
        {wide && selected && (
          <aside className="place-panel" aria-label={selected.name}>
            <PlaceView place={selected} panel onClose={() => navigate(base, { replace: true })} />
          </aside>
        )}
      </div>

      <section className="dest-list" aria-label={dest ? `Places in ${dest.name}` : title}>
        <header className="dest-head">
          <div>
            {/* A route is headed by its own name, with the destinations it runs through above it. */}
            {planned ? <span className="over">{through.map((d) => d.name).join(" · ")}</span>
              : editing && (editing.id !== "new" || editing.replaces) ? <span className="over">Edit route</span>
              : country && country !== dest?.name && <span className="over">{country}</span>}
            <h1>{title}</h1>
            <p aria-live="polite">{picking
              ? `${ticking && !finding ? count(chosen.length, "place", "places") : `${chosen.length} selected`}${ticking && routable.length < 2 ? ` · ${finding ? "tick" : "add"} ${routable.length ? "one more" : "two"}${routable.length < chosen.length ? " still to visit" : ""}` : ""}`
              : narrowed ? `${SHOWS[show] ? `${SHOWS[show]} · ` : ""}${listed.length} of ${count(all.length, "place", "places")}`
              : planned ? `${finished ? `Completed${plan.done ? ` ${shortDate(plan.done)}` : ""} · ` : ""}${count(stops.length, "stop", "stops")} · ${formatKm(total, app.units)}`
              : `${count(all.length, "place", "places")} · ${me ? "nearest first" : "newest first"}`}</p>
          </div>
          {picking ? !ticking && ( // a route's Cancel is in the bar, beside Next
            <>
              <button className="text-btn" onClick={() => setPicked((now) => [...new Set([...now, ...listed.map((p) => p.id)])])}>Select all</button>
              <button className="btn small" onClick={stopPicking}>Cancel</button>
            </>
          ) : (
            <>
              {planned && !draft && <a className="icon-btn" href={mapsHref} target="_blank" rel="noopener noreferrer" aria-label={`Open in ${MAP_NAMES[mapsApp]}`} title={MAP_NAMES[mapsApp]}><Icon name="nav" /></a>}
              {!draft && <button className="icon-btn" onClick={() => setMenu(planned ? "route-menu" : "menu")} aria-label={`Options for ${title}`}><Icon name="more" /></button>}
            </>
          )}
        </header>
        {(all.length > 0 || anywhere) && !planned && (
          <div className="dest-find">
            <label className={`home-search dest-search${text ? " on" : ""}`}>
              <Icon name="search" size={18} />
              <input type="search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search"
                aria-label={`Search ${SHOWS[show] || (dest ? dest.name : "your places")}`} placeholder={ticking && !finding && listed.length > 0 ? "Search to add more" : SHOWS[show] && !KIND_KEYS.has(show) ? `Search ${SHOWS[show]}` : "Search"} />
              {text && <button type="button" className="icon-btn plain" onClick={() => setText("")} aria-label="Clear search"><Icon name="x" size={16} /></button>}
            </label>
            {ticking ? <KindMenu places={all} kind={show} onKind={setShow} /> : (
              <button className={`icon-btn filter-btn${show !== "all" ? " on" : ""}`} onClick={() => setMenu("filter")}
                aria-label={SHOWS[show] ? `Filter: ${SHOWS[show]}` : "Filter"}><Icon name="filter" /></button>
            )}
          </div>
        )}
        {nothing && !finds.looking ? (
          <p className="list-empty" aria-live="polite">{asked ? `Nothing here matches “${asked}”.` : SHOWS[show] ? `Nothing under ${SHOWS[show]}.` : ticking ? "Search or filter to find places to add." : "No places here yet."}</p>
        ) : groups.map(([title, rows], i) => rows.length > 0 && (
          <div key={i}>
            {title && <h2 className="list-head">{title} · {rows.length}</h2>}
            <ol className="place-list">
              {planned && fromPoint && (
                <li key="start">
                  <div className="place-row from">
                    <span className={`num start${plan.start === "me" ? " me" : ""}`} aria-hidden="true" />
                    <span className="main"><span className="t"><b>{plan.start === "me" ? "My location" : plan.label}</b><span className="sub">Start</span></span></span>
                  </div>
                </li>
              )}
              {ticking && !finding ? rows.map(listRow) : rows.filter(inView).flatMap((p) => [row(p), p.kids > 0 && !groupsOpen && (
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

      {menu === "menu" && dest && (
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
      {menu === "start" && <StartSheet stops={routable} was={editing} drawn={drawn} near={near} busy={locating} onClose={() => setMenu(null)} onRoute={routeFrom} />}
      {/* Delete is always behind a menu, never a button that can be tapped by mistake. */}
      {menu === "more" && (
        <Sheet title={`${chosen.length} selected`} onClose={() => setMenu(null)}>
          <Option icon="move" label="Move" hint="To another destination, or a new one" onClick={() => setMenu("move")} />
          <Option icon="trash" label="Delete" hint="Asks once more first" danger onClick={() => setMenu("delete")} />
        </Sheet>
      )}
      {menu === "delete" && (
        <Sheet title={`Delete ${count(chosen.length, "place", "places")}?`} onClose={() => setMenu(null)}>
          <p className="sheet-note">{chosen.length <= 3 ? chosen.map((p) => p.name).join(", ") : `${chosen.length} places`}. Your notes on them go too. This cannot be undone.</p>
          <div className="sheet-actions">
            <button className="btn ghost" onClick={() => setMenu(null)}>Keep</button>
            <button className="btn danger" onClick={() => bulk("delete")}>Delete</button>
          </div>
        </Sheet>
      )}
      {menu === "route-menu" && plan && (
        <Sheet title={plan.name} onClose={() => setMenu(null)}>
          {finished
            ? <Option icon="refresh" label="Reopen" hint="Every stop is to visit again" onClick={reopenRoute} />
            : <Option icon="check" label="Mark visited" hint="Every stop, and the route moves to Completed" onClick={finishRoute} />}
          <Option icon="note" label="Rename" onClick={() => setMenu("route-name")} />
          {!finished && <Option icon="route" label="Edit" hint="Add or take away stops" onClick={() => { setMenu(null); navigate(`/route?edit=${plan.id}`, { replace: true }); }} />}
          <Option icon="trash" label="Delete" hint="The places on it stay" danger onClick={removeRoute} />
        </Sheet>
      )}
      {menu === "route-name" && plan && <RouteName title="Rename route" initial={plan.name} onClose={() => setMenu(null)}
        onSave={async (name) => Boolean(await app.renameRoute(plan.id, name))} />}
      {menu === "route-save" && plan && <RouteName title="Save route" initial={plan.replaces ? plan.name : nextName()} onClose={() => setMenu(null)} onSave={saveDraft} />}
      {menu === "rename" && dest && <Rename dest={dest} detected={countryOf({ ...dest, country: "" }, all)} onClose={() => setMenu(null)} />}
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

/** Where a route starts. It offers your location and the places ticked. Anywhere else is found by a search or a
 *  filter: another place you have saved, such as your hotel, or one of Google's. `was` is the route being edited,
 *  whose start is the one chosen to begin with. */
function StartSheet({ stops, was, drawn, near, busy, onClose, onRoute }) {
  const app = useApp();
  const [text, setText] = useState("");
  const [kind, setKind] = useState("all");
  const term = text.trim();
  const asking = term !== "" || kind !== "all";
  const ticked = new Set(stops.map((p) => p.id));
  const places = [...stops, ...app.data.places.filter((p) => p.located && !ticked.has(p.id))];
  const matching = asking ? places.filter((p) => fits(p, kind) && placeMatches(p, term)) : [];
  const finds = useFinds(term, near, matching.length);
  const saved = [...matching, ...finds.saved.filter((p) => p.located && !matching.some((m) => m.id === p.id))];
  const destName = (p) => app.data.destinations.find((d) => d.id === p.destination_id)?.name;
  // A ticked place is a stop to start at. Any other place is only where the route sets out from.
  const optionOf = (p) => (ticked.has(p.id)
    ? { kind: "place", id: p.id, key: `p${p.id}`, name: p.name, sub: [p.place_type, destName(p), "on this route"].filter(Boolean).join(" · ") }
    : { kind: "point", key: `s${p.id}`, name: p.name, sub: [p.place_type, destName(p)].filter(Boolean).join(" · "), lat: drawn(p).lat, lng: drawn(p).lng });
  const optionOfFound = (r) => ({ kind: "point", key: `g${r.google_place_id}`, name: r.name, sub: [r.place_type, r.district].filter(Boolean).join(" · "), ...onOurMap({ lat: r.lat, lng: r.lng }, r.country) });
  const [from, setFrom] = useState(() => {
    if (was?.start === "point" && was.here) return { kind: "point", key: "was", name: was.label, lat: was.here.lat, lng: was.here.lng };
    const stop = stops.find((p) => p.id === was?.start);
    return stop ? optionOf(stop) : { kind: "me" };
  });
  const chosen = from.kind === "me" ? "me" : from.key;
  const choice = (option) => {
    const key = option.kind === "me" ? "me" : option.key;
    return (
      <button key={key} className="opt pick" role="radio" aria-checked={key === chosen} onClick={() => setFrom(option)}>
        <span className="opt-icon"><Icon name={option.kind === "me" ? "locate" : "pin"} /></span>
        <span className="opt-text"><b>{option.kind === "me" ? "My location" : option.name}</b>{option.sub && <small>{option.sub}</small>}</span>
        <span className={`dot${key === chosen ? " on" : ""}`} aria-hidden="true" />
      </button>
    );
  };
  const mine = (asking ? saved : stops).map(optionOf);
  const googles = finds.looking ? (finds.found || []).map(optionOfFound) : [];
  // What was chosen stays in view, at the top, when the search or filter that found it is gone.
  const out = from.kind !== "me" && ![...mine, ...googles].some((o) => o.key === from.key);
  return (
    <Sheet title="Start from" onClose={onClose} tall>
      <div className="dest-find start-find">
        <label className={`home-search dest-search start-search${text ? " on" : ""}`}>
          <Icon name="search" size={18} />
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search" aria-label="Search for a place to start from" placeholder="Search" data-quiet="" />
          {text && <button type="button" className="icon-btn plain" onClick={() => setText("")} aria-label="Clear"><Icon name="x" size={16} /></button>}
        </label>
        <KindMenu places={places} kind={kind} onKind={setKind} />
      </div>
      <div className="sheet-scroll" role="radiogroup" aria-label="Start from">
        {choice({ kind: "me" })}
        {out && choice(from)}
        {asking && mine.length > 0 && <h2 className="list-head">From Destinations{kind !== "all" && ` · ${SHOWS[kind]}`} · {mine.length}</h2>}
        {mine.map(choice)}
        {asking && mine.length === 0 && !finds.looking && <p className="status">Nothing you saved matches.</p>}
        <Finds finds={finds} row={(r) => choice(optionOfFound(r))} />
      </div>
      <button className="btn block route-go" disabled={busy} onClick={() => onRoute(from)}>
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
