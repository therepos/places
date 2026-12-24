import { useApp } from "../store.jsx";
import { api } from "../api.js";
import { shortDate } from "../util.js";
import { Link } from "../router.jsx";
import Icon from "../components/Icon.jsx";
import Photo from "../components/Photo.jsx";

export default function Home() {
  const { data, user, pending, adoptUser } = useApp();
  const byDest = {};
  data.places.forEach((p) => (byDest[p.destination_id] ||= []).push(p)); // places arrive newest first
  const dests = data.destinations
    .map((d) => ({ ...d, places: byDest[d.id] || [] }))
    .sort((a, b) => (b.places[0]?.id || 0) - (a.places[0]?.id || 0));
  const waiting = data.inbox.length + pending;

  return (
    <div className="page home">
      <header className="page-head">
        <h1>Destinations</h1>
        <Link to="/settings" className="avatar only-narrow" aria-label="Settings">{(user.display_name || "?")[0].toUpperCase()}</Link>
      </header>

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

      {dests.length === 0 ? (
        <div className="empty">
          <h2>Nothing filed yet</h2>
          <p>Share a post, a link or a screenshot to Travel and it lands in your inbox. Turn it into a place when you have a minute, and it files itself under the right destination.</p>
          <Link className="btn" to="/add"><Icon name="plus" /> Add your first place</Link>
          <p className="hint">On Android, install this app from the browser menu to see Travel in the share sheet.</p>
        </div>
      ) : (
        <ul className="dest-grid">
          {dests.map((d) => {
            const visited = d.places.filter((p) => p.visited).length;
            const shots = [...d.places.filter((p) => p.photo_count), ...d.places.filter((p) => !p.photo_count)].slice(0, 3);
            return (
              <li key={d.id}>
                <Link to={`/d/${d.id}`} className="dest-card">
                  <span className="strip">
                    {shots.map((p) => <Photo key={p.id} place={p} width={300} />)}
                    {shots.length === 0 && <span className="photo p7" />}
                  </span>
                  <span className="row">
                    <span className="serif name">{d.name}</span>
                    <span className="meta"><b>{d.places.length} {d.places.length === 1 ? "place" : "places"}</b>{visited > 0 && <small>{visited} visited</small>}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <Link to="/add" className="fab only-narrow" aria-label="Add a place"><Icon name="plus" size={20} /> Add</Link>
    </div>
  );
}
