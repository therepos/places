import { useState } from "react";
import { useApp } from "../store.jsx";
import Icon from "../components/Icon.jsx";

export default function Auth() {
  const app = useApp();
  const [mode, setMode] = useState(app.meta.signup_open ? "register" : "login");
  const [form, setForm] = useState({ username: "", password: "", display_name: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await app.signIn(mode, form);
    } catch (err) {
      setError(err.status === 422 ? "Check the username and password." : err.message);
    }
    setBusy(false);
  };

  const register = mode === "register";
  return (
    <main className="auth">
      <form onSubmit={submit} className="auth-card">
        <h1 className="wordmark big"><Icon name="pinFill" size={34} />Travel</h1>
        <p className="lede">{register ? "Create your account to start saving places." : "Places you want to visit, filed by destination."}</p>
        {app.offline && <p className="error" role="alert">You are offline. Connect to sign in.</p>}
        {register && (
          <label>Your name
            <input value={form.display_name} onChange={set("display_name")} autoComplete="name" maxLength={60} />
          </label>
        )}
        <label>Username
          <input value={form.username} onChange={set("username")} autoComplete="username" autoCapitalize="none"
            autoCorrect="off" spellCheck={false} required minLength={2} maxLength={40} />
        </label>
        <label>Password
          <input type="password" value={form.password} onChange={set("password")} required
            autoComplete={register ? "new-password" : "current-password"} minLength={register ? 8 : 1} maxLength={200} />
          {register && <small>At least 8 characters.</small>}
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn block" disabled={busy}>{busy ? "One moment…" : register ? "Create account" : "Sign in"}</button>
        {app.meta.signup_open && (
          <button type="button" className="text-btn" onClick={() => { setMode(register ? "login" : "register"); setError(""); }}>
            {register ? "I already have an account" : "Create an account"}
          </button>
        )}
      </form>
    </main>
  );
}
