import { useEffect, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { navigate } from "../router.jsx";
import { api } from "../api.js";
import { outbox, toForm } from "../outbox.js";
import { sourceName } from "../util.js";
import Icon from "../components/Icon.jsx";

/** Where a share from another app lands. The capture is already stored before this renders. */
export default function Share({ query }) {
  const app = useApp();
  const [phase, setPhase] = useState("working"); // working | saved | queued | none
  const [shown, setShown] = useState(null); // { title, url, image }
  const [words, setWords] = useState("");
  const live = useRef({ serverId: null, entry: null, words: "" });

  useEffect(() => {
    (async () => {
      const id = Number(query.get("id"));
      if (id) { // the server stored it directly
        live.current.serverId = id;
        await app.refresh();
        setPhase("saved");
        return;
      }
      const entries = await outbox.all();
      const entry = entries[entries.length - 1];
      if (!entry) return setPhase("none");
      live.current.entry = entry;
      setShown({ title: entry.title || entry.text, url: entry.url, image: entry.file ? URL.createObjectURL(entry.file) : "" });
      // Keep it in the queue until the server confirms. Mark it as being sent so a
      // background sync does not send it at the same moment.
      await outbox.put({ ...entry, claimed: Date.now() });
      try {
        const res = await api("/inbox", { method: "POST", form: toForm(entry) });
        await outbox.remove(entry.id);
        live.current.serverId = res.item.id;
        live.current.entry = null;
        setShown({ title: res.item.title, url: res.item.url, image: res.item.has_image ? `/api/inbox/${res.item.id}/image` : "" });
        setPhase("saved");
        app.flushOutbox().then(() => app.refresh());
      } catch (e) {
        if ([400, 413, 415].includes(e.status)) { // the server will never accept this one
          await outbox.remove(entry.id);
          live.current.entry = null;
          app.notify(e.message);
          setPhase("none");
        } else { // offline, signed out, or the server is busy: it stays queued and is retried
          await outbox.put({ ...entry, claimed: 0 });
          setPhase("queued");
        }
      }
      app.setPending((await outbox.all()).length);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The server copy, once the app state has loaded it.
  const item = app.data.inbox.find((i) => i.id === live.current.serverId);
  const view = shown || (item && { title: item.title, url: item.url, image: item.has_image ? `/api/inbox/${item.id}/image` : "" });

  const persist = () => {
    const text = live.current.words.trim();
    if (!text) return;
    const { serverId, entry } = live.current;
    if (serverId) {
      fetch(`/api/inbox/${serverId}`, { method: "PATCH", keepalive: true, credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ words: text }) }).catch(() => {});
    } else if (entry) outbox.put({ ...entry, claimed: 0, words: text });
  };
  // People leave with the system back button, so save the words whenever the page is hidden.
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && persist();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", persist);
    return () => { document.removeEventListener("visibilitychange", onHide); window.removeEventListener("pagehide", persist); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const leave = (to) => { persist(); setTimeout(() => { app.refresh(); navigate(to, { replace: true }); }, 60); };

  if (phase === "working") return <main className="share"><p className="status" role="status">Saving…</p></main>;
  if (phase === "none") {
    return (
      <main className="share">
        <h1>Nothing to save</h1>
        <p>Share a link, some text or an image to Travel from another app.</p>
        <button className="btn block" onClick={() => navigate("/", { replace: true })}>Open Travel</button>
      </main>
    );
  }
  return (
    <main className="share">
      <div className={`tick${phase === "queued" ? " wait" : ""}`}><Icon name={phase === "queued" ? "cloudOff" : "check"} size={26} /></div>
      <h1>{phase === "queued" ? "Saved on this device" : "Saved to inbox"}</h1>
      <p>{phase === "queued" ? "It could not reach the server just now. It will arrive in your inbox once you are connected." : "Sort it later. Press back to return to where you were."}</p>

      {view && (view.title || view.url || view.image) && (
        <div className="link-card">
          {view.image ? <img src={view.image} alt="" /> : <span className="thumb p4"><Icon name="link" /></span>}
          <span><b>{view.title || sourceName(view.url) || "Image"}</b>{view.url && <small>{sourceName(view.url)}</small>}</span>
        </div>
      )}

      <label className="words">Add a few words (optional)
        <textarea rows={2} maxLength={300} value={words} placeholder="The matcha one, third in the reel"
          onChange={(e) => { setWords(e.target.value); live.current.words = e.target.value; }} />
      </label>

      <span className="grow" />
      <button className="btn block" onClick={() => leave("/inbox")}>Done</button>
      {phase === "saved" && live.current.serverId && (
        <button className="text-btn" onClick={() => leave(`/inbox/${live.current.serverId}`)}>Find the place now</button>
      )}
    </main>
  );
}
