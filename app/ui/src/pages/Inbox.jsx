import { useApp } from "../store.jsx";
import { Link } from "../router.jsx";
import { ago, sourceName, tint } from "../util.js";
import Icon from "../components/Icon.jsx";

export function itemTitle(item) {
  if (item.title) return item.title;
  if (item.kind === "image") return "Screenshot";
  if (item.kind === "text") return "Note";
  // A bare link: show enough of it to tell one post from another.
  return item.url.replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "") || "Link";
}

export function ItemThumb({ item, className = "" }) {
  if (item.has_image) return <span className={`thumb ${className}`}><img src={`/api/inbox/${item.id}/image`} alt="" loading="lazy" /></span>;
  return (
    <span className={`thumb ${tint(item.url || item.title || item.id)} ${className}`}>
      <Icon name={item.kind === "link" ? "link" : "note"} />
    </span>
  );
}

export default function Inbox() {
  const { data, pending, offline, flushOutbox, refresh, notify } = useApp();
  const sync = async () => {
    const sent = await flushOutbox();
    await refresh();
    notify(sent ? `${sent} synced` : "Still offline. They will sync on their own.");
  };
  return (
    <div className="page inbox">
      <header className="page-head">
        <h1>Inbox</h1>
        {data.inbox.length > 0 && <span className="sub">{data.inbox.length} to sort</span>}
        {/* A phone has the round + instead. On a laptop an empty inbox has its own button. */}
        {data.inbox.length > 0 && <Link to="/add" className="icon-btn only-wide" aria-label="Add" title="Add"><Icon name="plus" /></Link>}
      </header>

      {pending > 0 && (
        <div className="notice">
          <Icon name="cloudOff" size={16} />
          <span>{pending} {pending === 1 ? "capture is" : "captures are"} saved on this device and waiting to sync.</span>
          {!offline && <button className="text-btn" onClick={sync}>Sync now</button>}
        </div>
      )}

      {data.inbox.length === 0 ? (
        <div className="empty">
          <h2>Inbox is clear</h2>
          <p>Share a post, link or screenshot to Places from any app. It waits here until you turn it into a place.</p>
          <Link className="btn only-wide" to="/add"><Icon name="plus" /> Add something</Link>
        </div>
      ) : (
        <ul className="inbox-list">
          {data.inbox.map((item) => (
            <li key={item.id}>
              <Link to={`/inbox/${item.id}`} className="inbox-item">
                <ItemThumb item={item} />
                <span className="t">
                  <b>{itemTitle(item)}</b>
                  {item.words && <q>{item.words}</q>}
                  <span className="f">
                    <span>{[item.url && sourceName(item.url), ago(item.created)].filter(Boolean).join(" · ")}</span>
                    <span className="pill tonal">Find place</span>
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link to="/add" className="fab only-narrow" aria-label="Add"><Icon name="plus" size={24} /></Link>
    </div>
  );
}
