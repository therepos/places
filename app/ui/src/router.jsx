import { useSyncExternalStore } from "react";

const listeners = new Set();
let depth = 0; // how many in-app steps back are safe

function emit() {
  listeners.forEach((fn) => fn());
}
window.addEventListener("popstate", () => {
  depth = Math.max(0, depth - 1);
  emit();
});

export function navigate(to, { replace = false } = {}) {
  if (to === location.pathname + location.search) return;
  if (replace) history.replaceState({}, "", to);
  else {
    history.pushState({}, "", to);
    depth += 1;
  }
  emit();
  window.scrollTo(0, 0);
}

/** Go back if we got here from inside the app, otherwise go to a sensible parent. */
export function goBack(fallback = "/") {
  if (depth > 0) history.back();
  else navigate(fallback, { replace: true });
}

export function useLocation() {
  const href = useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    () => location.pathname + location.search
  );
  const [path, query = ""] = href.split("?");
  return { path, query: new URLSearchParams(query) };
}

export function Link({ to, children, onClick, ...rest }) {
  return (
    <a
      href={to}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        onClick?.(e);
        navigate(to);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

/** The one-time token in an emailed link. It rides in the fragment, which is never sent to a server. */
export function linkToken() {
  return new URLSearchParams(location.hash.slice(1)).get("token") || new URLSearchParams(location.search).get("token") || "";
}

/** matchRoute("/d/:id", "/d/12") -> { id: "12" } */
export function matchRoute(pattern, path) {
  const a = pattern.split("/").filter(Boolean);
  const b = path.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}
