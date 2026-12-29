import { useApp } from "../store.jsx";
import { Link } from "../router.jsx";
import Icon from "./Icon.jsx";

/** The bottom bar on phones. `path` decides which tab is shown as current. */
export default function Tabs({ path }) {
  const { data, pending } = useApp();
  const waiting = data.inbox.length + pending;
  const home = path === "/" || path.startsWith("/d/");
  return (
    <nav className="tabs" aria-label="Main">
      <Link to="/" className={home ? "on" : ""} aria-current={path === "/" ? "page" : undefined}>
        <span className="tab-icon"><Icon name="globe" size={20} /></span>Destinations
      </Link>
      <Link to="/routes" className={path === "/routes" || path === "/route" ? "on" : ""} aria-current={path === "/routes" ? "page" : undefined}>
        <span className="tab-icon"><Icon name="route" size={20} /></span>Routes
      </Link>
      <Link to="/inbox" className={path === "/inbox" ? "on" : ""} aria-current={path === "/inbox" ? "page" : undefined}>
        <span className="tab-icon"><Icon name="inbox" size={20} />{waiting > 0 && <span className="badge">{waiting}</span>}</span>Inbox
      </Link>
    </nav>
  );
}
