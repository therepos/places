import { useEffect, useRef, useSyncExternalStore } from "react";

const listeners = new Set();
let depth = 0; // how many in-app steps back are safe

// Things open on top of a screen: a sheet, or selecting. Each one holds a history entry of its own,
// so the phone's back button closes it and leaves the screen where it is.
const layers = []; // innermost last

// A step back that we ask for ourselves finishes later, and a browser settles where it lands when it is
// asked, not when it happens. So changes to history go through one queue and never overlap such a step.
const queue = [];
let stepping = null; // the timer of a step back of ours that has not finished yet
function run() {
  while (!stepping && queue.length) queue.shift()();
}
function later(change) {
  queue.push(change);
  run();
}
function settled() {
  clearTimeout(stepping);
  stepping = null;
  run();
}
/** Drop the history entry of a layer that was closed from the screen. */
function stepBack() {
  later(() => {
    stepping = setTimeout(settled, 1500); // a step that never arrives must not hold the app up
    history.back();
  });
}

function emit() {
  listeners.forEach((fn) => fn());
}
window.addEventListener("popstate", () => {
  if (stepping) return settled();
  const top = layers.pop();
  if (top) { top.gone = true; top.close(); return; }
  depth = Math.max(0, depth - 1);
  emit();
});
// Reloaded while something was open: drop its entry, or the first press of back would do nothing.
if (history.state?.layer) stepBack();

function go(to, replace) {
  if (to === location.pathname + location.search) return;
  if (replace) history.replaceState({}, "", to);
  else {
    history.pushState({}, "", to);
    depth += 1;
  }
  emit();
  window.scrollTo(0, 0);
}

export function navigate(to, { replace = false } = {}) {
  later(() => {
    if (to === location.pathname + location.search) return;
    // Leaving with something still open: step back over the entries it holds first, so that pressing
    // back on the next screen returns to this one and not to a leftover of the sheet.
    const open = layers.splice(0).filter((layer) => { layer.gone = true; return layer.pushed; });
    if (!open.length) return go(to, replace);
    queue.unshift(() => go(to, replace));
    stepping = setTimeout(settled, 1500);
    history.go(-open.length);
  });
}

/** Go back if we got here from inside the app, otherwise go to a sensible parent. */
export function goBack(fallback = "/") {
  if (depth > 0 || layers.length) later(() => history.back());
  else navigate(fallback, { replace: true });
}

/** While `open`, the device's back button calls `close` and stays on this screen. */
export function useBackCloses(open, close) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const layer = { close: () => latest.current(), gone: false, pushed: false };
    layers.push(layer);
    later(() => {
      if (layer.gone) return; // closed again before its turn came
      history.pushState({ layer: true }, "");
      layer.pushed = true;
    });
    return () => {
      if (layer.gone) return; // the back button, or leaving the screen, already took its entry
      layer.gone = true;
      layers.splice(layers.indexOf(layer), 1);
      if (layer.pushed) stepBack();
    };
  }, [open]);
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
