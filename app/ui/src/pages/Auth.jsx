import { useEffect, useState } from "react";
import { useApp } from "../store.jsx";
import { api } from "../api.js";
import { linkToken, navigate } from "../router.jsx";
import Icon from "../components/Icon.jsx";

/** Everything a signed-out person can do: sign in, join, ask for a reset link, use one. */
export default function Auth({ path }) {
  const app = useApp();
  const [token] = useState(linkToken);
  const start = path === "/join" ? "join" : path === "/reset" ? "reset" : path === "/verify" ? "verify"
    : app.meta.signup.first ? "register" : "login";
  const [view, setView] = useState(start);
  const [form, setForm] = useState({ username: "", password: "", display_name: "", email: "" });
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState(null); // null = checking
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const go = (next) => { setView(next); setError(""); if (path !== "/") navigate("/", { replace: true }); };

  useEffect(() => {
    if (view === "join") api("/auth/invite", { method: "POST", body: { token } }).then((r) => setInvite(r.valid)).catch(() => setInvite(false));
    if (view === "verify") {
      api("/auth/verify", { method: "POST", body: { token } })
        .then(() => { setNote("Your email is confirmed. Sign in to continue."); go("login"); })
        .catch((e) => { setError(e.message); setView("login"); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn) => {
    setError(""); setBusy(true);
    try { await fn(); } catch (err) { setError(err.status === 422 ? "Check what you entered and try again." : err.message); }
    setBusy(false);
  };
  const submit = (e) => {
    e.preventDefault();
    if (view === "login") return run(() => app.signIn("login", { username: form.username, password: form.password }));
    if (view === "register" || view === "join") {
      return run(async () => {
        const res = await app.register({ ...form, invite: view === "join" ? token : "" });
        if (res.verify) { setNote(`We sent a confirmation link to ${form.email}. Open it, then sign in.`); go("login"); }
        else navigate("/", { replace: true });
      });
    }
    if (view === "forgot") {
      return run(async () => {
        await api("/auth/forgot", { method: "POST", body: { email: form.email } });
        setNote("If that address has an account, a reset link is on its way. It works for 30 minutes."); go("login");
      });
    }
    if (view === "reset") {
      return run(async () => {
        await api("/auth/reset", { method: "POST", body: { token, new_password: form.password } });
        setForm({ ...form, password: "" });
        setNote("Your password is changed. Sign in with the new one."); go("login");
      });
    }
  };

  const joining = view === "register" || view === "join";
  const needEmail = view === "register" ? !app.meta.signup.first : app.meta.email_enabled;
  const lede = {
    login: "Places you want to visit, filed by destination.",
    register: app.meta.signup.first ? "Create the first account. It will run this server." : "Create your account to start saving places.",
    join: "You have been invited. Create your account to start saving places.",
    forgot: "Enter the email on your account and we will send a link to choose a new password.",
    reset: "Choose a new password.",
    verify: "Confirming your email…",
  }[view];

  return (
    <main className="auth">
      <form onSubmit={submit} className="auth-card">
        <h1 className="wordmark big"><Icon name="pinFill" size={34} />Travel</h1>
        <p className="lede">{lede}</p>
        {note && <p className="notice" role="status"><Icon name="check" size={16} /><span>{note}</span></p>}
        {app.offline && <p className="error" role="alert">You are offline. Connect to continue.</p>}

        {view === "join" && invite === false ? (
          <>
            <p className="error" role="alert">This invitation is no longer valid. Ask for a new one.</p>
            <button type="button" className="btn block ghost" onClick={() => go("login")}>Go to sign in</button>
          </>
        ) : view === "verify" ? null : (
          <>
            {joining && (
              <label>Your name
                <input value={form.display_name} onChange={set("display_name")} autoComplete="name" maxLength={60} />
              </label>
            )}
            {(view === "login" || joining) && (
              <label>{view === "login" ? "Username or email" : "Username"}
                <input value={form.username} onChange={set("username")} autoComplete="username" autoCapitalize="none"
                  autoCorrect="off" spellCheck={false} required minLength={2} maxLength={view === "login" ? 254 : 40} />
              </label>
            )}
            {(view === "forgot" || (joining && (needEmail || app.meta.email_enabled || app.meta.signup.first))) && (
              <label>Email{joining && !needEmail ? " (optional)" : ""}
                <input type="email" value={form.email} onChange={set("email")} autoComplete="email" required={view === "forgot" || needEmail}
                  maxLength={254} aria-describedby={joining ? "email-hint" : undefined} />
              </label>
            )}
            {view !== "forgot" && (
              <label>{view === "reset" ? "New password" : "Password"}
                <input type="password" value={form.password} onChange={set("password")} required
                  autoComplete={view === "login" ? "current-password" : "new-password"} minLength={view === "login" ? 1 : 8} maxLength={200}
                  aria-describedby={view !== "login" ? "password-hint" : undefined} />
              </label>
            )}
            {(joining || view === "reset") && (
              <p className="hint form-hint">
                <span id="password-hint">Passwords need at least 8 characters.</span>
                {joining && (needEmail || app.meta.email_enabled || app.meta.signup.first) && <span id="email-hint"> Your email is only used to confirm it is you and to get you back in.</span>}
              </p>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            {view === "login" && /Confirm your email/.test(error) && app.meta.email_enabled && (
              <button type="button" className="btn ghost block" onClick={() => run(async () => {
                await api("/auth/resend", { method: "POST", body: { who: form.username } });
                setNote("If that account is waiting for confirmation, a new link is on its way.");
              })}>Send the confirmation link again</button>
            )}
            <button className="btn block" disabled={busy || (view === "join" && invite === null)}>
              {busy ? "One moment…" : { login: "Sign in", register: "Create account", join: "Create account", forgot: "Send reset link", reset: "Change password" }[view]}
            </button>

            {view === "login" && <button type="button" className="text-btn" onClick={() => go("forgot")}>Forgot password?</button>}
            {view === "login" && app.meta.signup.open && <button type="button" className="text-btn" onClick={() => go("register")}>Create an account</button>}
            {view !== "login" && !app.meta.signup.first && <button type="button" className="text-btn" onClick={() => go("login")}>Back to sign in</button>}
          </>
        )}
      </form>
    </main>
  );
}
