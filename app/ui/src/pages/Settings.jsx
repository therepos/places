import { useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { goBack } from "../router.jsx";
import Icon from "../components/Icon.jsx";

export default function Settings() {
  const app = useApp();
  const file = useRef(null);
  const [pw, setPw] = useState(null); // null = closed
  const [pwError, setPwError] = useState("");

  const changePassword = async (e) => {
    e.preventDefault();
    setPwError("");
    if (pw.next !== pw.again) return setPwError("The two new passwords do not match.");
    try {
      await app.changePassword({ current_password: pw.current, new_password: pw.next });
      setPw(null);
      app.notify("Password changed. Other devices were signed out.");
    } catch (err) {
      setPwError(err.status === 422 ? "The new password needs at least 8 characters." : err.message);
    }
  };

  return (
    <div className="page settings">
      <header className="page-head tight">
        <button className="icon-btn only-narrow" onClick={() => goBack("/")} aria-label="Back"><Icon name="back" /></button>
        <h1>Settings</h1>
      </header>

      <section>
        <h2 className="label">Account</h2>
        <div className="card row">
          <span className="avatar large">{(app.user.display_name || "?")[0].toUpperCase()}</span>
          <span className="grow"><b>{app.user.display_name}</b><small>@{app.user.username}</small></span>
          <button className="btn ghost small" onClick={app.signOut}>Sign out</button>
        </div>
        {pw === null ? (
          <button className="card link" onClick={() => setPw({ current: "", next: "", again: "" })}>Change password <Icon name="chevron" size={16} /></button>
        ) : (
          <form className="card form" onSubmit={changePassword}>
            <label>Current password<input type="password" autoComplete="current-password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
            <label>New password<input type="password" autoComplete="new-password" required minLength={8} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /><small>At least 8 characters.</small></label>
            <label>New password again<input type="password" autoComplete="new-password" required value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} /></label>
            {pwError && <p className="error" role="alert">{pwError}</p>}
            <div className="sheet-actions"><button type="button" className="btn ghost" onClick={() => setPw(null)}>Cancel</button><button className="btn">Change password</button></div>
          </form>
        )}
      </section>

      <section>
        <h2 className="label">Saving from other apps</h2>
        <div className="card text">
          <p><b>Android phone.</b> Open this site in Chrome or Samsung Internet, choose “Install app” or “Add to Home screen”. Travel then appears when you tap Share in Instagram, TikTok, Maps, your gallery and other apps.</p>
          <p><b>iPad.</b> Copy the link, open Travel, tap Add, then Paste. Add Travel to the Home Screen from Safari’s share menu for a full-screen app.</p>
          <p><b>Laptop.</b> Paste a link into the box at the top of the page.</p>
        </div>
      </section>

      <section>
        <h2 className="label">Google lookup</h2>
        <div className="card text">
          {app.meta.google
            ? <p><b>On.</b> Typing a name finds the place, its hours, photos and local-language address.</p>
            : <p><b>Off.</b> No Google key is set on the server. You can still save places from Google Maps links, or by name without a map position.</p>}
        </div>
      </section>

      <section>
        <h2 className="label">Backup</h2>
        <a className="card link" href="/api/export" download><span><Icon name="download" /> Download a backup</span><Icon name="chevron" size={16} /></a>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={async (e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (!picked) return;
          const res = await app.importBackup(picked);
          if (res) app.notify(`Restored ${res.imported} ${res.imported === 1 ? "place" : "places"}${res.inbox ? ` and ${res.inbox} inbox ${res.inbox === 1 ? "item" : "items"}` : ""}${res.skipped ? `, skipped ${res.skipped} already here` : ""}`);
        }} />
        <button className="card link" onClick={() => file.current.click()}><span><Icon name="upload" /> Restore from a backup</span><Icon name="chevron" size={16} /></button>
        <p className="hint">Restoring adds places you do not have yet. Nothing is overwritten. Backups from the previous version work too. Screenshots in the inbox are not part of a backup.</p>
      </section>
    </div>
  );
}
