import { useState } from "react";
import { api } from "../api.js";

/** Sends an email and says beside the button how it went. A mail server can take many seconds to answer. */
export default function SendMail({ path, label, note, onError }) {
  const [state, setState] = useState(null); // null | "sending" | { ok, text }
  const send = async () => {
    setState("sending");
    try {
      const res = await api(path, { method: "POST" });
      setState({ ok: true, text: `Sent to ${res.sent_to}. ${note}` });
    } catch (e) {
      setState({ ok: false, text: e.message });
      onError?.();
    }
  };
  return (
    <div className="send-mail">
      <button type="button" className="btn small" onClick={send} disabled={state === "sending"}>{state === "sending" ? "Sending…" : label}</button>
      <span role="status" className={state?.text ? (state.ok ? "ok" : "bad") : ""}>{state?.text || ""}</span>
    </div>
  );
}
