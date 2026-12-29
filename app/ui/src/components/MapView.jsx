import { useEffect, useRef } from "react";
import L from "leaflet";
import Icon from "./Icon.jsx";

const CHECK = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.500l4.500 4.500L19 7.500"/></svg>';


/** `p.look` is the pin's classes. Colour: "fav" (a favorite), "visited", or neither for a place still to
 *  visit. Shape: "dot" (no number: not part of what is being shown, such as a place left off the route),
 *  "picked" (ticked while selecting) or "start" (where a route begins, when that is not one of its stops). */
function pinIcon(p, selected) {
  const look = p.look || (p.visited ? "visited" : "");
  const cls = `pin${look ? ` ${look}` : ""}${selected ? " selected" : ""}`;
  const inside = look === "picked" ? CHECK : /\b(dot|start)\b/.test(look) ? "" : p.num ?? "";
  // `p.more` is how many places grouped under this one share its pin.
  const more = p.more ? `<span class="more">+${p.more}</span>` : "";
  return L.divIcon({ className: "", iconSize: [28, 28], iconAnchor: [14, 14], html: `<div class="${cls}">${inside}${more}</div>` });
}

/** Map of a destination's places. `places` items: {id, lat, lng, name, num, visited}. */
/** `padRight` is the width of anything covering the right edge of the map, such as the place panel.
 *  The map is framed on its places, or only on those marked `focus` when there are any, and on all of `route`. With no places it shows `centre`, and says `empty`. */
export default function MapView({ places, selectedId, onSelect, me, onLocate, locating, tiles, padRight = 0, centre, route, empty = "Places saved without a map position are listed below." }) {
  const el = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);
  const meLayer = useRef(null);
  const routeLayer = useRef(null);
  const fitted = useRef("");
  const move = useRef(null); // the timer of the map's next move

  useEffect(() => {
    const m = L.map(el.current, { zoomControl: false, attributionControl: true });
    L.control.zoom({ position: "bottomright" }).addTo(m);
    if (tiles) {
      // OpenStreetMap refuses map tiles to pages that hide where they come from. The rest of the app sends
      // no referrer at all, so tell the tile server just the site address, never the page.
      L.tileLayer(tiles, { maxZoom: 19, referrerPolicy: "origin", attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(m);
    }
    m.setView([20, 0], 2);
    routeLayer.current = L.layerGroup().addTo(m); // under the pins
    layer.current = L.layerGroup().addTo(m);
    meLayer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      // Leaving the screen while the map is still gliding to its places: stop it first, or the glide
      // finishes on a map that is no longer there and throws.
      clearTimeout(move.current);
      m.stop();
      m._animatingZoom = false;
      m.off();
      m.remove();
    };
  }, [tiles]);

  useEffect(() => {
    const m = map.current;
    // Leaflet drops a move that comes while it is still zooming to the one before, and several can come at
    // once as a screen changes. So a move waits a moment and for any zoom to finish, and only the latest is made.
    const go = (next) => {
      clearTimeout(move.current);
      move.current = setTimeout(() => (m._animatingZoom ? go(next) : next()), 40);
    };
    layer.current.clearLayers();
    for (const p of places) {
      const marker = L.marker([p.lat, p.lng], {
        icon: pinIcon(p, p.id === selectedId), title: p.name, keyboard: true,
        zIndexOffset: p.id === selectedId ? 1000 : p.look === "dot" || p.visited ? 0 : 100,
      });
      marker.on("click", () => onSelect?.(p.id));
      marker.addTo(layer.current);
    }
    // Nothing to pin yet: show the destination's area rather than the whole world.
    if (!places.length && centre && fitted.current !== "centre") {
      fitted.current = "centre";
      go(() => m.setView([centre.lat, centre.lng], 11));
    }
    // Re-frame only when the set of places changes, not on every selection.
    const focus = places.filter((p) => p.focus);
    const framed = focus.length ? focus : places;
    const signature = `${route ? "route " : ""}${framed.map((p) => p.id).sort().join(",")}`;
    if (places.length && signature !== fitted.current) {
      fitted.current = signature;
      const frame = [...framed, ...(route || [])]; // a route may set out from somewhere that has no pin
      if (frame.length === 1) go(() => m.setView([frame[0].lat, frame[0].lng], 15));
      else go(() => m.fitBounds(L.latLngBounds(frame.map((p) => [p.lat, p.lng])), { paddingTopLeft: [36, 36], paddingBottomRight: [36 + padRight, 36], maxZoom: 16 }));
    }
  }, [places, selectedId, onSelect, centre, route]);

  useEffect(() => {
    const sel = places.find((p) => p.id === selectedId);
    // Move only as far as needed to bring the selected pin into the uncovered part of the map.
    if (sel && map.current) map.current.panInside([sel.lat, sel.lng], { paddingTopLeft: [48, 48], paddingBottomRight: [48 + padRight, 48] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, padRight]);

  // A suggested order is drawn as a dotted line through its stops. Straight lines, not roads.
  useEffect(() => {
    routeLayer.current.clearLayers();
    if (route?.length > 1) {
      L.polyline(route.map((p) => [p.lat, p.lng]), { className: "route-line", weight: 3, dashArray: "1 9", lineCap: "round", interactive: false }).addTo(routeLayer.current);
    }
  }, [route]);

  useEffect(() => {
    meLayer.current.clearLayers();
    if (!me) return;
    L.circleMarker([me.lat, me.lng], { radius: 14, stroke: false, fillColor: "#2563eb", fillOpacity: 0.18 }).addTo(meLayer.current);
    L.circleMarker([me.lat, me.lng], { radius: 6, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 }).addTo(meLayer.current);
  }, [me]);

  return (
    <div className="map">
      <div ref={el} className="map-canvas" role="application" aria-label="Map of saved places" />
      {!places.length && <div className="map-empty"><span>{empty}</span></div>}
      {onLocate && (
        <button className="map-btn locate" onClick={onLocate} disabled={locating}
          aria-label="Show places nearest to me first" title="Nearest to me first">
          <Icon name="locate" />
        </button>
      )}
    </div>
  );
}
