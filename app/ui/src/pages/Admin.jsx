import { useCallback, useEffect, useState } from "react";
import { useApp } from "../store.jsx";
import { api } from "../api.js";
import { goBack } from "../router.jsx";
import { copyText, shortDate } from "../util.js";
import Icon from "../components/Icon.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";
import { Segmented } from "./Settings.jsx";

function Person({ p, mine, onManage }) {
  const body = (
    <>
      <span className="avatar">{(p.display_name || "?")[0].toUpperCase()}</span>
      <span className="t">
        <b>{p.display_name}</b>
        {mine && <span className="tag">You</span>}
        {p.role === "admin" && <span className="tag accent">Admin</span>}
        {p.disabled && <span className="tag warn">Disabled</span>}
        {p.pending && <span className="tag">Email not confirmed</span>}
        <small>@{p.username}{p.email && ` · ${p.email}`}</small>
        <small>Joined {shortDate(p.created)}{p.last_seen ? ` · last seen ${shortDate(p.last_seen)}` : " · not signed in yet"}</small>
      </span>
    </>
  );
  // Your own account is managed in Settings, so your row is not a button.
  if (mine) return <div className="person">{body}</div>;
  return <button className="person" onClick={onManage} aria-label={`Manage ${p.display_name}`}>{body}<Icon name="more" /></button>;
}

/** Sends a test email and says beside the button how it went. A mail server can take many seconds to answer. */
function MailTest() {
  const [state, setState] = useState(null); // null | "sending" | { ok, text }
  const send = async () => {
    setState("sending");
    try {
      const res = await api("/admin/test-email", { method: "POST" });
      setState({ ok: true, text: `Sent to ${res.sent_to}. If it is not there in a minute, check spam.` });
    } catch (e) {
      setState({ ok: false, text: e.message });
    }
  };
  return (
    <div className="mail-test">
      <button className="btn small" onClick={send} disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send a test email"}</button>
      <span role="status" className={state?.text ? (state.ok ? "ok" : "bad") : ""}>{state?.text || ""}</span>
    </div>
  );
}

/** Who has an account, how people get in, and a few server choices. Never anyone's places. */
export default function Admin() {
  const app = useApp();
  const [data, setData] = useState(null);
  const [fresh, setFresh] = useState(null); // a link just created: { title, url, note }
  const [person, setPerson] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const load = useCallback(() => api("/admin/overview").then(setData).catch((e) => app.notify(e.message)), [app]);
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const call = async (fn, done) => {
    try {
      const res = await fn();
      if (done) app.notify(done);
      await load();
      return res;
    } catch (e) {
      app.notify(e.message);
      return null;
    }
  };
  const absolute = (res) => res.link || `${location.origin}${res.path}`;
  const setting = (body, done) => call(() => api("/admin/settings", { method: "PATCH", body }), done);

  if (app.user.role !== "admin") return <div className="empty"><h1>Only the admin can open this</h1></div>;
  if (!data) return <div className="page"><p className="status" role="status">Loading…</p></div>;
  const { people, invites, settings } = data;

  return (
    <div className="page settings admin">
      <header className="page-head tight">
        <button className="icon-btn" onClick={() => goBack("/settings")} aria-label="Back"><Icon name="back" /></button>
        <h1>People and sign-up</h1>
      </header>

      <section>
        <h2 className="label">How people join</h2>
        <div className="card">
          <div className="pref">
            <span><b>Sign-up</b><small>{settings.signup_mode === "open" ? "Anyone who reaches this address can register" : "Only people you invite can register"}</small></span>
            <Segmented label="Sign-up" value={settings.signup_mode} options={[["invite", "Invite only"], ["open", "Open"]]}
              onChange={(mode) => mode !== settings.signup_mode && setting({ signup_mode: mode }, mode === "open" ? "Sign-up is open" : "Sign-up is by invitation")} />
          </div>
          {!settings.email_enabled && <p className="hint">Open sign-up needs email, so each new person can confirm their address. Email is not set up on this server.</p>}
        </div>
        <div className="card">
          <h3>Invite someone</h3>
          <p className="hint">Each link lets one person create an account and works for {settings.invite_days} {settings.invite_days === 1 ? "day" : "days"}.</p>
          <button className="btn small" onClick={async () => {
            const res = await call(() => api("/admin/invites", { method: "POST" }));
            if (res) setFresh({ title: "Invitation link", url: absolute(res), note: "Send this to one person. It is shown only now." });
          }}><Icon name="plus" /> Create invitation link</button>
          {fresh && (
            <>
              <div className="linkbox">
                <code>{fresh.url}</code>
                <button className="pill" onClick={async () => app.notify((await copyText(fresh.url)) ? "Link copied" : "Could not copy. Select the link instead.")}>Copy</button>
              </div>
              <p className="hint"><b>{fresh.title}.</b> {fresh.note}</p>
            </>
          )}
          {invites.length > 0 && (
            <ul>
              {invites.map((i) => (
                <li key={i.id} className="person">
                  <span className="t"><b>Unused invitation</b><small>Created {shortDate(i.created)}, works until {shortDate(i.expires)}</small></span>
                  <button className="text-btn danger" onClick={() => call(() => api(`/admin/invites/${i.id}`, { method: "DELETE" }), "Invitation withdrawn")}>Withdraw</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section>
        <h2 className="label">People · {people.length}</h2>
        <div className="card">
          <ul>
            {people.map((p) => (
              <li key={p.id}>
                <Person p={p} mine={p.id === app.user.id} onManage={() => setPerson(p)} />
              </li>
            ))}
          </ul>
        </div>
        <p className="hint">You can see who has an account. You cannot see what anyone saved.</p>
      </section>

      <section>
        <h2 className="label">Server</h2>
        <div className="card">
          <div className="pref">
            <span><b>Invitations work for</b><small>Days</small></span>
            <input aria-label="Days an invitation works for" type="number" inputMode="numeric" min={1} max={60} defaultValue={settings.invite_days}
              onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 60 && n !== settings.invite_days) setting({ invite_days: n }, "Saved"); else e.target.value = settings.invite_days; }} />
          </div>
          <div className="pref">
            <span><b>Image storage per person</b><small>MB of inbox screenshots</small></span>
            <input aria-label="Image storage per person, in megabytes" type="number" inputMode="numeric" min={10} max={100000} defaultValue={settings.storage_cap_mb}
              onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 10 && n <= 100000 && n !== settings.storage_cap_mb) setting({ storage_cap_mb: n }, "Saved"); else e.target.value = settings.storage_cap_mb; }} />
          </div>
        </div>
        <div className="card text">
          {settings.email_enabled ? (
            <>
              <p><b>Email is on.</b> Links in emails point to {settings.public_address}.</p>
              <MailTest />
            </>
          ) : (
            <p><b>Email is off.</b> To turn it on, add <code>DOMAIN</code>, <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_FROM</code>, <code>SMTP_USERNAME</code>, <code>SMTP_PASSWORD</code> and <code>SMTP_SECURITY</code> to the stack’s environment variables, the same ones Vaultwarden uses. Until then, you reset a forgotten password by creating a link for that person here.</p>
          )}
        </div>
      </section>

      {person && (
        <Sheet title={person.display_name} onClose={() => setPerson(null)}>
          <Option icon="link"
            label={person.can_email ? "Email them a password reset link" : "Create a password reset link"}
            hint={person.can_email
              ? `Goes to ${person.email}. You never see the link.`
              : "They have no confirmed email, so you pass it on yourself. They will be told the admin reset their password."}
            onClick={async () => {
              const p = person; setPerson(null);
              const res = await call(() => api(`/admin/people/${p.id}/reset`, { method: "POST" }));
              if (!res) return;
              if (res.emailed) return app.notify(`Reset link emailed to ${p.display_name}`);
              setFresh({ title: `Reset link for ${p.display_name}`, url: absolute(res), note: "Works once, for 24 hours. Send it to them privately. It is shown only now." });
              window.scrollTo(0, 0); document.querySelector("main")?.scrollTo?.(0, 0);
            }} />
          <Option icon={person.disabled ? "check" : "x"} label={person.disabled ? "Enable account" : "Disable account"}
            hint={person.disabled ? "They can sign in again" : "They are signed out and cannot sign in. Nothing is deleted."}
            onClick={() => { const p = person; setPerson(null); call(() => api(`/admin/people/${p.id}`, { method: "PATCH", body: { disabled: !p.disabled } }), p.disabled ? "Account enabled" : "Account disabled"); }} />
          <Option icon="trash" danger label="Remove account" hint="Deletes them and everything they saved" onClick={() => { setConfirm(person); setPerson(null); }} />
        </Sheet>
      )}
      {confirm && (
        <Sheet title={`Remove ${confirm.display_name}?`} onClose={() => setConfirm(null)}>
          <p className="sheet-note">This deletes their account and every place, destination and inbox item they saved. It cannot be undone, and you cannot make a copy for them first.</p>
          <div className="sheet-actions">
            <button className="btn ghost" onClick={() => setConfirm(null)}>Keep</button>
            <button className="btn danger" onClick={() => { const p = confirm; setConfirm(null); call(() => api(`/admin/people/${p.id}`, { method: "DELETE" }), `${p.display_name} was removed`); }}>Remove</button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
