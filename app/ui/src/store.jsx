import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { noteRecentDestination } from "./util.js";
import { api } from "./api.js";
import { CLAIM_MS, outbox, toForm } from "./outbox.js";
import { navigate } from "./router.jsx";

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

const EMPTY = { destinations: [], places: [], inbox: [], routes: [] };

/** Photos and inbox images are cached for offline use. Never let them outlive the session they belong to. */
function clearPrivateCaches() {
  try {
    window.caches?.delete("places-photos-v1");
  } catch { /* not available */ }
}
const USER_KEY = "places:user";
const LAST_USER_KEY = "places:last-user"; // survives sign-out, to notice when someone else signs in here
const stateKey = (id) => `places:state:${id}`;

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the app still works online */
  }
}

export function AppProvider({ children }) {
  const [boot, setBoot] = useState("loading"); // loading | ready
  const [user, setUser] = useState(null);
  const [meta, setMeta] = useState({ signup: { first: false, open: false }, email_enabled: false, tiles: "" });
  const [data, setData] = useState(EMPTY);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState(0); // captures waiting to sync
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  /** `action` is a labelled button such as Undo. `extra` is an icon button beside it: { icon, label, run }. */
  const notify = useCallback((message, action, extra) => {
    clearTimeout(toastTimer.current);
    setToast({ message, action, extra, key: Date.now() });
    toastTimer.current = setTimeout(() => setToast(null), action || extra ? 7000 : 3500);
  }, []);

  const clearToast = useCallback(() => { clearTimeout(toastTimer.current); setToast(null); }, []);

  const applyState = useCallback((next, uid) => {
    // Commit before returning, so a caller that navigates next sees the new data.
    flushSync(() => setData({ ...EMPTY, ...next })); // a server from before routes leaves them out
    write(stateKey(uid), next);
  }, []);

  // Two reloads can overlap, such as one from coming back to the app and one after a save. The answer to the
  // older one must not replace a newer answer, or what was just saved would vanish from the screen.
  const asked = useRef(0);
  const shown = useRef(0);
  const refresh = useCallback(async (uid) => {
    const id = uid ?? user?.id;
    if (!id) return;
    const mine = ++asked.current;
    try {
      const next = await api("/state");
      if (mine > shown.current) {
        shown.current = mine;
        applyState(next, id);
      }
      setOffline(false);
    } catch (e) {
      if (e.status === 401) { // session ended elsewhere: leave nothing of this account on the device
        setUser(null);
        setData(EMPTY);
        write(USER_KEY, null);
        write(stateKey(id), null);
        clearPrivateCaches();
      } else if (e.status === 0) setOffline(true);
    }
  }, [user, applyState]);

  const flushing = useRef(false);
  const flushOutbox = useCallback(async () => {
    if (flushing.current) return 0;
    flushing.current = true;
    let sent = 0;
    try {
      for (const entry of await outbox.all()) {
        if (entry.claimed && Date.now() - entry.claimed < CLAIM_MS) continue; // another screen is sending it
        try {
          await api("/inbox", { method: "POST", form: toForm(entry) });
          await outbox.remove(entry.id);
          sent += 1;
        } catch (e) {
          if (e.status === 400 || e.status === 413 || e.status === 415) await outbox.remove(entry.id); // can never succeed
          else break;
        }
      }
      setPending((await outbox.all()).length);
    } finally {
      flushing.current = false;
    }
    return sent;
  }, []);

  // Start-up: who am I, then my data. Falls back to the saved copy when offline.
  useEffect(() => {
    (async () => {
      try {
        const [me, config] = await Promise.all([api("/auth/me"), api("/config")]);
        setMeta({ signup: me.signup, email_enabled: me.email_enabled, tiles: config.tiles });
        write("places:meta", { tiles: config.tiles });
        if (me.user) {
          setUser(me.user);
          write(USER_KEY, me.user);
          write(LAST_USER_KEY, me.user.id);
          setData({ ...EMPTY, ...read(stateKey(me.user.id)) });
          // The share landing page handles the capture it was opened for.
          if (location.pathname !== "/share") await flushOutbox();
          await refresh(me.user.id);
        } else write(USER_KEY, null);
      } catch {
        const cached = read(USER_KEY);
        if (cached) {
          setUser(cached);
          setData({ ...EMPTY, ...read(stateKey(cached.id)) });
          setMeta((m) => ({ ...m, ...(read("places:meta") || {}) }));
          setPending((await outbox.all()).length);
        }
        setOffline(true);
      }
      setBoot("ready");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!user) return;
    const back = async () => {
      const sent = await flushOutbox();
      await refresh();
      if (sent) notify(sent === 1 ? "1 capture synced to your inbox" : `${sent} captures synced to your inbox`);
    };
    const gone = () => setOffline(true);
    const visible = () => document.visibilityState === "visible" && refresh();
    window.addEventListener("online", back);
    window.addEventListener("offline", gone);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", back);
      window.removeEventListener("offline", gone);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [user, flushOutbox, refresh, notify]);

  /** Run a change against the server, then reload. Reports failures as a toast. */
  const act = useCallback(async (fn, { quiet = false } = {}) => {
    try {
      const result = await fn();
      await refresh();
      return result;
    } catch (e) {
      if (!quiet) notify(e.message);
      if (e.status === 401) setUser(null);
      return null;
    }
  }, [refresh, notify]);

  const actions = useMemo(() => ({
    signIn: async (mode, body) => {
      const res = await api(`/auth/${mode}`, { method: "POST", body });
      clearPrivateCaches();
      // Captures queued by whoever used this browser before must not land in this person's inbox.
      if (read(LAST_USER_KEY) !== res.user.id) await outbox.clear();
      write(LAST_USER_KEY, res.user.id);
      setUser(res.user);
      write(USER_KEY, res.user);
      setData({ ...EMPTY, ...read(stateKey(res.user.id)) });
      await flushOutbox();
      await refresh(res.user.id);
    },
    signOut: async () => {
      try {
        await api("/auth/logout", { method: "POST" });
      } catch (e) {
        if (e.status === 0) {
          // The session lives on the server. Pretending to sign out would leave this device signed in.
          notify("You are offline. Connect to the internet to sign out of this device.");
          return;
        }
      }
      if (user) write(stateKey(user.id), null);
      write(USER_KEY, null);
      await outbox.clear();
      clearPrivateCaches();
      navigate("/", { replace: true }); // the next person to sign in starts at home, not on this page
      setUser(null);
      setData(EMPTY);
      try {
        const me = await api("/auth/me");
        setMeta((m) => ({ ...m, signup: me.signup, email_enabled: me.email_enabled }));
      } catch { /* offline */ }
    },
    /** Create an account. Returns { verify: true } when the person must confirm their email first. */
    register: async (body) => {
      const res = await api("/auth/register", { method: "POST", body });
      if (res.user) {
        clearPrivateCaches();
        await outbox.clear();
        write(LAST_USER_KEY, res.user.id);
        setUser(res.user);
        write(USER_KEY, res.user);
        setData(EMPTY);
        await refresh(res.user.id);
      }
      return res;
    },
    /** Replace the signed-in person's details after they change something about their account. */
    adoptUser: (next) => {
      setUser(next);
      write(USER_KEY, next);
    },
    search: (q, near) => api(`/search?q=${encodeURIComponent(q)}${near ? `&lat=${near.lat}&lng=${near.lng}` : ""}`),
    resolveLink: (url) => api("/resolve-link", { method: "POST", body: { url } }),
    savePlace: async (body) => {
      const res = await act(() => api("/places", { method: "POST", body }));
      if (res?.destination) noteRecentDestination(user?.id, res.destination.id);
      return res;
    },
    updatePlace: (id, body) => act(() => api(`/places/${id}`, { method: "PATCH", body })),
    setVisited: (id, visited) => {
      setData((d) => ({ ...d, places: d.places.map((p) => (p.id === id ? { ...p, visited } : p)) }));
      return act(() => api(`/places/${id}`, { method: "PATCH", body: { visited } }));
    },
    setFavorite: (id, favorite) => {
      setData((d) => ({ ...d, places: d.places.map((p) => (p.id === id ? { ...p, favorite } : p)) }));
      return act(() => api(`/places/${id}`, { method: "PATCH", body: { favorite } }));
    },
    /** One action on several places: "visited", "unvisited", "delete", or "move" with where to. */
    bulkPlaces: (ids, action, where) => act(() => api("/places/bulk", { method: "POST", body: { ids, action, ...where } })),
    /** Keep a route. Answers { route }, with the id and name it was given. */
    saveRoute: (route) => act(() => api("/routes", { method: "POST", body: route })),
    removeRoute: (routeId) => act(() => api(`/routes/${routeId}`, { method: "DELETE" })),
    /** Give a route other stops or another start. Its name stays unless one is sent. Answers { route }. */
    changeRoute: (routeId, route) => act(() => api(`/routes/${routeId}`, { method: "PUT", body: route })),
    /** Put back a route that was let go, as it was. */
    restoreRoute: (old) => act(() => api("/routes", { method: "POST",
      body: old.here ? { ids: old.ids, here: old.here, label: old.label || "", name: old.name } : { ids: old.ids, start: old.start, name: old.name } })),
    renameRoute: (routeId, name) => act(() => api(`/routes/${routeId}`, { method: "PATCH", body: { name } })),
    /** The route was walked: its stops become visited and it is kept as finished. Answers { visited: [place ids] }. */
    finishRoute: (routeId) => act(() => api(`/routes/${routeId}/done`, { method: "POST" })),
    /** Take a finished route up again. Its stops are to visit once more: the ones in `ids`, or all of them. */
    reopenRoute: (routeId, ids) => act(() => api(`/routes/${routeId}/reopen`, { method: "POST", body: ids ? { ids } : {} })),
    deletePlace: (id) => act(() => api(`/places/${id}`, { method: "DELETE" })),
    refreshPlace: (id) => act(() => api(`/places/${id}/refresh`, { method: "POST" })),
    updateDestination: (id, body) => act(() => api(`/destinations/${id}`, { method: "PATCH", body })),
    mergeDestination: (id, into) => act(() => api(`/destinations/${id}/merge`, { method: "POST", body: { into } })),
    /** Save to the inbox, or queue it on this device when offline. */
    capture: async (entry) => {
      try {
        const res = await api("/inbox", { method: "POST", form: toForm(entry) });
        await refresh();
        return { item: res.item, queued: false };
      } catch (e) {
        if (e.status !== 0) {
          notify(e.message);
          return null;
        }
        await outbox.add(entry);
        setPending((await outbox.all()).length);
        return { item: null, queued: true };
      }
    },
    updateInbox: (id, body) => act(() => api(`/inbox/${id}`, { method: "PATCH", body })),
    deleteInbox: (id) => act(() => api(`/inbox/${id}`, { method: "DELETE" })),
    changePassword: (body) => api("/auth/password", { method: "POST", body }),
    importBackup: (file) => {
      const form = new FormData();
      form.append("file", file);
      return act(() => api("/import", { method: "POST", form }));
    },
  }), [act, refresh, flushOutbox, notify, user]);

  // Follow the person's theme choice on this device.
  const theme = user?.prefs?.theme;
  useEffect(() => {
    if (theme) window.applyPlacesTheme?.(theme);
  }, [theme]);

  const value = {
    boot, user, data, offline, pending, toast, notify, clearToast, refresh, flushOutbox, setPending, ...actions,
    meta: { ...meta, google: Boolean(user?.google) }, // lookup is per person: their own key
    units: user?.prefs?.units || "km",
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
