import { useEffect, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { api } from "../api.js";
import { Link, goBack } from "../router.jsx";
import Icon from "../components/Icon.jsx";
import { GUIDE_URL } from "../util.js";
import SendMail from "../components/SendMail.jsx";
import Sheet from "../components/Sheet.jsx";

export function Segmented({ value, options, onChange, label }) {
  return (
    <div className="seg small" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" className={value === key ? "on" : ""} aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>
      ))}
    </div>
  );
}

export default function Settings() {
  const app = useApp();
  const { user } = app;
  const file = useRef(null);
  const [name, setName] = useState(user.display_name);
  const [email, setEmail] = useState(user.email);
  const [emailPw, setEmailPw] = useState("");
  const emailChanged = email.trim().toLowerCase() !== user.email;
  const [pw, setPw] = useState(null); // null = closed
  const [pwError, setPwError] = useState("");
  const [key, setKey] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [removing, setRemoving] = useState(false);

  // The link may be opened in another tab or on another device, so look again on coming back here.
  const waiting = Boolean(user.email && !user.email_verified);
  const recheck = () => api("/auth/me").then((me) => me.user?.email_verified && app.adoptUser(me.user)).catch(() => {});
  useEffect(() => {
    if (!waiting) return;
    const back = () => document.visibilityState === "visible" && recheck();
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  /** Save a change to the profile and report it. */
  const save = async (body, done) => {
    try {
      const res = await api("/auth/profile", { method: "PATCH", body });
      app.adoptUser(res.user);
      if (done) app.notify(typeof done === "function" ? done(res) : done);
    } catch (err) {
      app.notify(err.message);
    }
  };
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
  const saveKey = async (e) => {
    e.preventDefault();
    setKeyBusy(true);
    try {
      const res = await api("/auth/google-key", { method: "PUT", body: { key: key.trim() } });
      app.adoptUser(res.user);
      setKey("");
      app.notify("Key saved and working. Google lookup is on.");
    } catch (err) {
      app.notify(err.status === 422 ? "That does not look like a Google API key." : err.message);
    }
    setKeyBusy(false);
  };
  const removeKey = async () => {
    try {
      app.adoptUser((await api("/auth/google-key", { method: "DELETE" })).user);
      app.notify("Key removed.");
    } catch (err) { app.notify(err.message); }
  };
  const prefs = user.prefs;

  return (
    <div className="page settings">
      <header className="page-head tight">
        <button className="icon-btn only-narrow" onClick={() => goBack("/")} aria-label="Back"><Icon name="back" /></button>
        <h1>Settings</h1>
      </header>

      <section>
        <h2 className="label">Account</h2>
        <div className="card row">
          <span className="avatar large">{(user.display_name || "?")[0].toUpperCase()}</span>
          <span className="grow"><b>{user.display_name}</b>{user.role === "admin" && <span className="tag accent">Admin</span>}<small>@{user.username}</small></span>
          <button className="btn ghost small" onClick={app.signOut}>Sign out</button>
        </div>
        <form className="card" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save({ display_name: name.trim() }, "Name saved"); }}>
          <div className="field-row form">
            <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></label>
            <button className="btn ghost small" disabled={name.trim() === user.display_name}>Save</button>
          </div>
        </form>
        <form className="card" onSubmit={async (e) => {
          e.preventDefault();
          await save({ email, password: emailPw }, (res) => res.verification_sent ? "Saved. Open the link we emailed you to confirm it." : "Email saved");
          setEmailPw("");
        }}>
          <div className="form">
            <label><span>Email{user.email && (user.email_verified ? <span className="tag ok">Confirmed</span> : <span className="tag">Not confirmed</span>)}</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} placeholder="you@example.com" autoComplete="email" />
            </label>
            {emailChanged && (
              <div className="field-row">
                <label>Your password, to confirm the change
                  <input type="password" value={emailPw} onChange={(e) => setEmailPw(e.target.value)} autoComplete="current-password" required />
                </label>
                <button className="btn small">Save</button>
              </div>
            )}
          </div>
          <p className="hint">{!app.meta.email_enabled
            ? "This server cannot send email yet, so a forgotten password is reset by the admin."
            : user.email && !user.email_verified
              ? "Not confirmed yet. Until you open the link we email you, this address cannot be used to reset your password or to sign in."
              : "Used to reset a forgotten password. Nothing else is sent."}</p>
          {app.meta.email_enabled && user.email && !user.email_verified && !emailChanged && (
            <SendMail key={user.email} path="/auth/resend-mine" label="Resend" note="The link works for 48 hours. Check spam too." onError={recheck} />
          )}
        </form>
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
        {user.role === "admin" && (
          <Link className="card link" to="/admin"><span><Icon name="globe" /> People and sign-up</span><Icon name="chevron" size={16} /></Link>
        )}
      </section>

      <section>
        <h2 className="label">Preferences</h2>
        <div className="card">
          <div className="pref">
            <span><b>Appearance</b><small>Device follows your phone or computer</small></span>
            <Segmented label="Appearance" value={prefs.theme} onChange={(theme) => save({ theme })} options={[["system", "Device"], ["light", "Light"], ["dark", "Dark"]]} />
          </div>
          <div className="pref">
            <span><b>Distances</b></span>
            <Segmented label="Distances" value={prefs.units} onChange={(units) => save({ units })} options={[["km", "km"], ["mi", "miles"]]} />
          </div>
          <div className="pref">
            <span><b>Directions open in</b><small>Automatic: Amap in China, Google Maps elsewhere</small></span>
            <select aria-label="Directions open in" value={prefs.maps_app} onChange={(e) => save({ maps_app: e.target.value })}>
              <option value="">Automatic</option><option value="google">Google Maps</option><option value="amap">Amap 高德地图</option><option value="apple">Apple Maps</option>
            </select>
          </div>
          <div className="pref">
            <span><b>Reach of a new destination</b><small>Places within this many km are filed together</small></span>
            <input aria-label="Reach of a new destination, in kilometres" type="number" inputMode="numeric" min={5} max={300} defaultValue={prefs.radius_km}
              onBlur={(e) => { const km = Math.round(Number(e.target.value)); if (km >= 5 && km <= 300 && km !== prefs.radius_km) save({ radius_km: km }, "Saved"); else e.target.value = prefs.radius_km; }} />
          </div>
        </div>
      </section>

      <section>
        <h2 className="label">Google lookup</h2>
        <div className="card text">
          {user.google_key_tail ? (
            <>
              <p><b>On.</b> Using your key ending in {user.google_key_tail}. Typing a name finds the place with its hours, photos and local-language address.</p>
              <button className="text-btn danger" onClick={removeKey}>Remove my key</button>
            </>
          ) : app.meta.google ? (
            <p><b>On.</b> Using the key set on the server. You can add your own below instead.</p>
          ) : (
            <p><b>Off.</b> You can still save places from Google Maps links, or by name. Add your own Google key to search by name and get hours and photos.</p>
          )}
          {!user.google_key_tail && (
            <form className="form" onSubmit={saveKey}>
              <div className="field-row">
                <label>Your Google API key
                  <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} placeholder="AIza…" minLength={20} maxLength={200} required />
                </label>
                <button className="btn small" disabled={keyBusy || key.trim().length < 20}>{keyBusy ? "Testing…" : "Save"}</button>
              </div>
            </form>
          )}
          <p className="hint">Stored encrypted and never shown again. <a href={`${GUIDE_URL}#get-a-google-key`} target="_blank" rel="noopener noreferrer">How to get a key, and what it costs</a></p>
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
        <p className="hint">Restoring adds places you do not have yet. Nothing is overwritten.</p>
      </section>

      <section>
        <h2 className="label">Help</h2>
        <a className="card link" href={`${GUIDE_URL}#guide`} target="_blank" rel="noopener noreferrer"><span><Icon name="external" /> How to use Places</span><Icon name="chevron" size={16} /></a>
        <p className="hint">Installing, sharing from other apps, getting a Google key. Opens the guide on GitHub.</p>
      </section>

      <section>
        <h2 className="label">Leave</h2>
        <button className="card link danger" onClick={() => setRemoving(true)}><span className="text-danger"><Icon name="trash" /> Delete my account</span><Icon name="chevron" size={16} /></button>
      </section>

      {removing && <DeleteAccount onClose={() => setRemoving(false)} />}
    </div>
  );
}

function DeleteAccount({ onClose }) {
  const app = useApp();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  return (
    <Sheet title="Delete your account?" onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api("/auth/delete-account", { method: "POST", body: { password } });
          location.assign("/");
        } catch (err) { setError(err.message); }
      }}>
        <p className="sheet-note">This removes your account, every place, destination and inbox item you saved, and your Google key. It cannot be undone. Download a backup first if you might want them later.</p>
        <label>Your password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="sheet-actions"><button type="button" className="btn ghost" onClick={onClose}>Keep my account</button><button className="btn danger">Delete everything</button></div>
      </form>
    </Sheet>
  );
}
