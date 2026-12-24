import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "./styles.css";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(<App />);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    navigator.serviceWorker.ready.then((reg) => {
      const urls = [...document.querySelectorAll("script[src], link[rel=stylesheet][href]")]
        .map((el) => new URL(el.src || el.href, location.href))
        .filter((u) => u.origin === location.origin)
        .map((u) => u.pathname);
      reg.active?.postMessage({ type: "precache", urls });
    }).catch(() => {});
  });
}
