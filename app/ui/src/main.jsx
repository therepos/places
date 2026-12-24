import { createRoot } from "react-dom/client";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import "leaflet/dist/leaflet.css";
import "./styles.css";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(<App />);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    navigator.serviceWorker.ready.then((reg) => {
      // Scripts, styles and the font files actually used on this device.
      const loaded = performance.getEntriesByType("resource").map((entry) => entry.name);
      const tagged = [...document.querySelectorAll("script[src], link[rel=stylesheet][href]")].map((el) => el.src || el.href);
      const urls = [...new Set([...tagged, ...loaded])]
        .map((href) => new URL(href, location.href))
        .filter((u) => u.origin === location.origin && u.pathname.startsWith("/assets/"))
        .map((u) => u.pathname);
      reg.active?.postMessage({ type: "precache", urls });
    }).catch(() => {});
  });
}
