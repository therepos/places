import { Component, useEffect, useState } from "react";
import { AppProvider, useApp } from "./store.jsx";
import { Link, linkToken, matchRoute, navigate, useLocation } from "./router.jsx";
import Icon from "./components/Icon.jsx";
import Auth from "./pages/Auth.jsx";
import Home from "./pages/Home.jsx";
import Destination from "./pages/Destination.jsx";
import PlaceView from "./pages/PlaceView.jsx";
import Inbox from "./pages/Inbox.jsx";
import Find from "./pages/Find.jsx";
import Add, { quickAdd } from "./pages/Add.jsx";
import Share from "./pages/Share.jsx";
import Settings from "./pages/Settings.jsx";
import Admin from "./pages/Admin.jsx";
import { api } from "./api.js";

export function useWide() {
  const query = "(min-width: 900px)";
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

/** If a screen fails to draw, say so and offer a way out instead of a blank page. */
class ErrorBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="empty" role="alert">
        <h1>Something went wrong</h1>
        <p>This screen could not be shown. Your places are safe.</p>
        <button className="btn" onClick={() => location.assign("/")}>Reload Travel</button>
      </div>
    );
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <Root />
      </AppProvider>
    </ErrorBoundary>
  );
}

function Root() {
  const app = useApp();
  const { path, query } = useLocation();
  const wide = useWide();

  if (app.boot === "loading") {
    return <div className="splash" role="status"><span className="wordmark"><Icon name="pinFill" size={22} />Travel</span></div>;
  }
  // A reset link must work whether or not someone is signed in on this device.
  if (!app.user || path === "/reset") return <><Auth path={path} query={query} /><Toast /></>;

  let page;
  let m;
  let top = false; // top-level pages show the bottom tabs on phones
  if (path === "/share") return <><Share query={query} /><Toast /></>;
  if (path === "/") { page = <Home />; top = true; }
  else if (path === "/inbox") { page = <Inbox />; top = true; }
  else if ((m = matchRoute("/d/:id", path))) page = <Destination id={Number(m.id)} wide={wide} />;
  else if ((m = matchRoute("/p/:id", path))) {
    const place = app.data.places.find((p) => p.id === Number(m.id));
    if (!place) page = <Missing what="place" />;
    else if (wide) page = <Destination id={place.destination_id} wide selectedId={place.id} />;
    else page = <PlaceView place={place} />;
  }
  else if ((m = matchRoute("/inbox/:id", path))) page = <Find key={path} itemId={Number(m.id)} />;
  else if (path === "/find") page = <Find key={query.toString()} q={query.get("q") || ""} link={query.get("link") || ""} />;
  else if (path === "/add") page = <Add />;
  else if (path === "/settings") page = <Settings />;
  else if (path === "/admin") page = <Admin />;
  else if (path === "/verify") page = <Confirm />;
  else if (path === "/join") page = <Missing what="invitation" signedIn />;
  else page = <Missing what="page" />;

  return (
    <div className={wide ? "shell wide" : "shell"}>
      <a className="skip" href="#main">Skip to content</a>
      {wide && <TopBar />}
      <div className="frame">
        {wide && <Rail path={path} />}
        <main id="main" tabIndex={-1}>
          {app.offline && (
            <div className="offline" role="status"><Icon name="cloudOff" size={15} /> Offline. Showing your saved copy.</div>
          )}
          {page}
        </main>
      </div>
      {!wide && top && <Tabs path={path} />}
      <Toast />
    </div>
  );
}

function Missing({ what, signedIn }) {
  return (
    <div className="empty">
      <h1>{signedIn ? "You are already signed in" : `That ${what} is not here`}</h1>
      <p>{signedIn ? "An invitation is for someone without an account. Sign out first to use it." : "It may have been deleted or moved."}</p>
      <Link className="btn" to="/">Go to destinations</Link>
    </div>
  );
}

/** Confirms an email address from the emailed link, for someone already signed in. */
function Confirm() {
  const app = useApp();
  const [token] = useState(linkToken);
  const [state, setState] = useState("working");
  useEffect(() => {
    api("/auth/verify", { method: "POST", body: { token } })
      .then(async () => {
        const me = await api("/auth/me");
        if (me.user) app.adoptUser(me.user);
        setState("done");
      })
      .catch(() => setState("failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="empty" role="status">
      <h1>{state === "working" ? "Confirming your email…" : state === "done" ? "Your email is confirmed" : "This link is no longer valid"}</h1>
      {state === "failed" && <p>Open Settings and save your email again to get a new link.</p>}
      {state !== "working" && <Link className="btn" to={state === "done" ? "/" : "/settings"}>{state === "done" ? "Go to destinations" : "Open Settings"}</Link>}
    </div>
  );
}

function TopBar() {
  const app = useApp();
  const [text, setText] = useState("");
  return (
    <header className="topbar">
      <Link to="/" className="wordmark" aria-label="Travel, home"><Icon name="pinFill" size={22} />Travel</Link>
      <form className="quick" role="search" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { quickAdd(app, text); setText(""); } }}>
        <Icon name="search" />
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Search your places, or paste a link to save it"
          placeholder="Search your places, or paste a link to save it" />
      </form>
      <span className="grow" />
      <Link to="/add" className="btn small add"><Icon name="plus" /> Add</Link>
      <Link to="/settings" className="avatar" aria-label="Settings">{(app.user.display_name || "?")[0].toUpperCase()}</Link>
    </header>
  );
}

function Rail({ path }) {
  const { data, pending } = useApp();
  const counts = {};
  data.places.forEach((p) => { counts[p.destination_id] = (counts[p.destination_id] || 0) + 1; });
  const current = (() => {
    const d = matchRoute("/d/:id", path);
    if (d) return Number(d.id);
    const p = matchRoute("/p/:id", path);
    return p ? data.places.find((x) => x.id === Number(p.id))?.destination_id : null;
  })();
  const waiting = data.inbox.length + pending;
  return (
    <nav className="rail" aria-label="Main">
      <Link to="/inbox" className={`rail-row${path.startsWith("/inbox") ? " on" : ""}`}>
        <Icon name="inbox" /> Inbox {waiting > 0 && <span className="badge">{waiting}</span>}
      </Link>
      <Link to="/" className={`rail-row${path === "/" ? " on" : ""}`}><Icon name="globe" /> All destinations</Link>
      <div className="label">Destinations</div>
      {data.destinations.map((d) => (
        <Link key={d.id} to={`/d/${d.id}`} className={`rail-row dest${current === d.id ? " on" : ""}`}>
          <span className="serif">{d.name}</span><span className="count">{counts[d.id] || 0}</span>
        </Link>
      ))}
      {!data.destinations.length && <p className="rail-hint">They appear here as you save places.</p>}
    </nav>
  );
}

function Tabs({ path }) {
  const { data, pending } = useApp();
  const waiting = data.inbox.length + pending;
  return (
    <nav className="tabs" aria-label="Main">
      <Link to="/" className={path === "/" ? "on" : ""} aria-current={path === "/" ? "page" : undefined}>
        <span className="tab-icon"><Icon name="globe" size={20} /></span>Destinations
      </Link>
      <Link to="/inbox" className={path === "/inbox" ? "on" : ""} aria-current={path === "/inbox" ? "page" : undefined}>
        <span className="tab-icon"><Icon name="inbox" size={20} />{waiting > 0 && <span className="badge">{waiting}</span>}</span>Inbox
      </Link>
    </nav>
  );
}

function Toast() {
  const { toast } = useApp();
  return (
    <div className="toast-zone" aria-live="polite">
      {toast && (
        <div className="toast" key={toast.key}>
          <span>{toast.message}</span>
          {toast.action && <button onClick={() => { toast.action.run(); }}>{toast.action.label}</button>}
        </div>
      )}
    </div>
  );
}

export { navigate };
