import { useMemo, useState } from "react";
import { useApp } from "../store.jsx";
import { api } from "../api.js";
import { groupByCountry, matchParts, recentDestination, searchSaved, shortDate, tint } from "../util.js";
import { Link } from "../router.jsx";
import Icon from "../components/Icon.jsx";

/** Past this many destinations, or places, scrolling stops being the quickest way in. */
const LONG_LIST = 8;
const MANY_PLACES = 24;
const places = (n) => `${n} ${n === 1 ? "place" : "places"}`;

function Row({ to, name, sub, count, parts }) {
  return (
    <li>
      <Link to={to} className="dest-card">
        <span className={`dest-badge ${tint(name)}`} aria-hidden="true">{name.trim()[0]?.toUpperCase()}</span>
        <span className="t">
          <span className="name">{parts ? <>{parts[0]}<mark>{parts[1]}</mark>{parts[2]}</> : name}</span>
          {sub && sub !== name && <small>{sub}</small>}
        </span>
        {count != null && <span className="count">{places(count)}</span>}
        <Icon name="chevron" size={16} />
      </Link>
    </li>
  );
}

function Group({ title, total, children, hint }) {
  return (
    <div className="dest-group">
      {title && <div className="head"><h2>{title}</h2>{total && <span>{total}</span>}</div>}
      <ul className="dest-rows">{children}</ul>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export default function Home() {
  const { data, user, pending, adoptUser } = useApp();
  const [text, setText] = useState("");
  const groups = useMemo(() => groupByCountry(data.destinations, data.places), [data.destinations, data.places]);
  const found = useMemo(() => searchSaved(text, groups.flatMap((g) => g.destinations), data.places), [text, groups, data.places]);
  const waiting = data.inbox.length + pending;
  const manyDestinations = data.destinations.length > LONG_LIST;
  const long = manyDestinations || data.places.length > MANY_PLACES;
  const searching = long && text.trim().length > 0;
  const recent = manyDestinations ? groups.flatMap((g) => g.destinations).find((d) => d.id === recentDestination(user.id)) : null;
  const headings = groups.length > 1;

  return (
    <div className="page home">
      <header className="page-head">
        <h1>Destinations</h1>
        <Link to="/settings" className="avatar only-narrow" aria-label="Settings">{(user.display_name || "?")[0].toUpperCase()}</Link>
      </header>

      {long && (
        <label className={`home-search only-narrow${text ? " on" : ""}`}>
          <Icon name="search" size={18} />
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search"
            aria-label="Search destinations and places" placeholder="Search destinations and places" />
          {text && <button type="button" className="icon-btn plain" onClick={() => setText("")} aria-label="Clear search"><Icon name="x" size={16} /></button>}
        </label>
      )}

      {searching ? (
        <div className="dest-groups" aria-live="polite">
          {found.destinations.length > 0 && (
            <Group title="Destinations" total={`${found.destinations.length} ${found.destinations.length === 1 ? "match" : "matches"}`}>
              {found.destinations.map((d) => <Row key={d.id} to={`/d/${d.id}`} name={d.name} parts={matchParts(d.name, text)} sub={d.country} count={d.count} />)}
            </Group>
          )}
          {found.places.length > 0 && (
            <Group title="Places" total={`${found.places.length} ${found.places.length === 1 ? "match" : "matches"}`}>
              {found.places.map((p) => (
                <Row key={p.id} to={`/p/${p.id}`} name={p.name} parts={matchParts(p.name, text)}
                  sub={[p.place_type, p.destination_name && `in ${p.destination_name}`].filter(Boolean).join(" · ")} />
              ))}
            </Group>
          )}
          {found.destinations.length + found.places.length === 0 ? (
            <div className="empty small">
              <p>Nothing you saved matches “{text.trim()}”.</p>
              <Link className="btn ghost" to={`/find?q=${encodeURIComponent(text.trim())}`}><Icon name="plus" /> Add it as a new place</Link>
            </div>
          ) : <p className="hint">Searches the names, kinds, notes and addresses you have saved.</p>}
        </div>
      ) : (
        <>
          {user.admin_reset_at && (
            <div className="notice warn" role="status">
              <Icon name="link" size={16} />
              <span><b>Your password was reset with a link the admin created</b> on {shortDate(user.admin_reset_at)}. If that was not you, change your password in Settings and ask them about it.</span>
              <button className="text-btn" onClick={async () => adoptUser((await api("/auth/seen-reset-notice", { method: "POST" })).user)}>Dismiss</button>
            </div>
          )}

          {waiting > 0 && (
            <Link to="/inbox" className="inbox-banner">
              <span className="dot">{waiting}</span>
              <span><b>In your inbox</b><small>Saved, not sorted yet</small></span>
              <em>Sort <Icon name="chevron" size={14} /></em>
            </Link>
          )}

          {data.destinations.length === 0 ? (
            <div className="empty">
              <h2>Nothing filed yet</h2>
              <p>Share a post, a link or a screenshot to Places and it lands in your inbox. Turn it into a place when you have a minute, and it files itself under the right destination.</p>
              <Link className="btn only-wide" to="/add"><Icon name="plus" /> Add your first place</Link>
              <p className="hint">On Android, install this app from the browser menu to see Places in the share sheet.</p>
            </div>
          ) : (
            <div className="dest-groups">
              {recent && (
                <Group title="Recent">
                  <Row to={`/d/${recent.id}`} name={recent.name} sub={recent.country} count={recent.count} />
                </Group>
              )}
              {groups.map((g) => (
                <Group key={g.country || "none"} title={headings ? g.country || "No country yet" : ""} total={headings ? places(g.total) : ""}
                  hint={headings && !g.country ? "Filed without Google lookup. Open one and edit it to set its country." : ""}>
                  {g.destinations.map((d) => <Row key={d.id} to={`/d/${d.id}`} name={d.name} count={d.count} />)}
                </Group>
              ))}
            </div>
          )}
        </>
      )}

      <Link to="/add" className="fab only-narrow" aria-label="Add a place"><Icon name="plus" size={24} /></Link>
    </div>
  );
}
