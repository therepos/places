import { useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { goBack, navigate } from "../router.jsx";
import { isMapsLink, looksLikeUrl } from "../util.js";
import Icon from "../components/Icon.jsx";

/** One box for everything: a place name, a Google Maps link, or any other link. */
export async function quickAdd(app, raw) {
  const text = raw.trim();
  if (!text) return;
  if (!looksLikeUrl(text)) return navigate(`/find?q=${encodeURIComponent(text)}`);
  if (isMapsLink(text)) return navigate(`/find?link=${encodeURIComponent(text)}`);
  const res = await app.capture({ url: text });
  if (!res) return;
  app.notify(res.queued ? "Saved on this device. It will sync when you are online." : "Saved to inbox");
  navigate(res.item ? `/inbox/${res.item.id}` : "/inbox");
}

export default function Add() {
  const app = useApp();
  const [text, setText] = useState("");
  const [note, setNote] = useState(null); // null = closed
  const file = useRef(null);

  const saved = (res) => {
    if (!res) return;
    app.notify(res.queued ? "Saved on this device. It will sync when you are online." : "Saved to inbox");
    navigate("/inbox", { replace: true });
  };
  const paste = async () => {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) return app.notify("The clipboard is empty.");
      setText(clip);
      quickAdd(app, clip);
    } catch {
      app.notify("Paste was not allowed. Press and hold the box above, then choose Paste.");
    }
  };

  return (
    <div className="page add">
      <header className="page-head tight">
        <button className="icon-btn" onClick={() => goBack("/")} aria-label="Back"><Icon name="back" /></button>
        <h1>Add</h1>
      </header>

      <form className="search big" onSubmit={(e) => { e.preventDefault(); quickAdd(app, text); }}>
        <Icon name="search" />
        <input value={text} onChange={(e) => setText(e.target.value)} autoFocus aria-label="Place name, or paste a link"
          placeholder="Place name, or paste a link" enterKeyHint="go" autoComplete="off" autoCapitalize="none" />
        {text.trim() && <button className="pill">Go</button>}
      </form>
      {navigator.clipboard?.readText && (
        <button className="btn ghost block" onClick={paste}><Icon name="paste" /> Paste from clipboard</button>
      )}

      <h2 className="label">Or save now, sort later</h2>
      <input ref={file} type="file" accept="image/*" hidden onChange={async (e) => {
        const picked = e.target.files?.[0];
        e.target.value = "";
        if (picked) saved(await app.capture({ file: picked }));
      }} />
      <button className="choice" onClick={() => file.current.click()}>
        <span className="choice-icon"><Icon name="image" /></span>
        <span><b>Screenshot or photo</b><small>Goes to your inbox</small></span>
      </button>
      {note === null ? (
        <button className="choice" onClick={() => setNote("")}>
          <span className="choice-icon"><Icon name="note" /></span>
          <span><b>Just a note</b><small>“Mei said try the dumpling place near the Bund”</small></span>
        </button>
      ) : (
        <form className="form note-form" onSubmit={async (e) => { e.preventDefault(); if (note.trim()) saved(await app.capture({ text: note.trim() })); }}>
          <label>Note<textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} autoFocus maxLength={300} placeholder="What do you want to remember?" /></label>
          <button className="btn block" disabled={!note.trim()}>Save to inbox</button>
        </form>
      )}
    </div>
  );
}
