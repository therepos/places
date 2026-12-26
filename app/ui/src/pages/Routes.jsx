import { useMemo } from "react";
import { useApp } from "../store.jsx";
import { Link } from "../router.jsx";
import { countryOf, formatKm, routeLeft } from "../util.js";
import Icon from "../components/Icon.jsx";

/** Every saved route, under its destination. A route with no stop left to visit is finished, and is left out. */
export default function Routes() {
  const { data, units } = useApp();
  const groups = useMemo(() => data.destinations.map((dest) => {
    const places = data.places.filter((p) => p.destination_id === dest.id);
    const country = countryOf(dest, places);
    const routes = data.routes.filter((r) => r.destination_id === dest.id)
      .map((r) => ({ ...r, ...routeLeft(r, places, country) })).filter((r) => r.stops.length > 0);
    return { dest, routes };
  }).filter((g) => g.routes.length > 0).sort((a, b) => a.dest.name.localeCompare(b.dest.name)), [data]);

  return (
    <div className="page routes">
      <header className="page-head"><h1>Routes</h1></header>
      {groups.length === 0 ? (
        <div className="empty small">
          <p>No routes yet.</p>
          <p className="hint">In a destination, tick the places for a day and tap Route. It is kept here.</p>
        </div>
      ) : groups.map(({ dest, routes }) => (
        <section key={dest.id} aria-label={dest.name}>
          <h2 className="list-head">{dest.name}</h2>
          <ul className="route-list">
            {routes.map((r) => (
              <li key={r.id}>
                <Link className="opt" to={`/d/${dest.id}?route=${r.id}`}>
                  <span className="opt-icon"><Icon name="route" /></span>
                  <span className="opt-text"><b>{r.name}</b><small>{r.stops.length} {r.stops.length === 1 ? "stop" : "stops"} · {formatKm(r.total, units)}</small></span>
                  <Icon name="chevron" size={18} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
