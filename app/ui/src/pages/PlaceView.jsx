import { useState } from "react";
import { useApp } from "../store.jsx";
import { Link, goBack, navigate } from "../router.jsx";
import { directionsUrl, formatKm, km, openState, safeUrl, shortDate, sourceName, todayHours, countryOf, mapsAppFor } from "../util.js";
import Icon from "../components/Icon.jsx";
import Photo from "../components/Photo.jsx";
import Sheet, { Option } from "../components/Sheet.jsx";

const MAP_APPS = [
  { key: "google", label: "Google Maps", hint: "Best outside mainland China", mark: "G" },
  { key: "amap", label: "Amap 高德地图", hint: "Works in mainland China", mark: "高" },
  { key: "apple", label: "Apple Maps", hint: "On iPad and iPhone", mark: "A" },
];

export default function PlaceView({ place, panel = false, onClose }) {
  const app = useApp();
  const dest = app.data.destinations.find((d) => d.id === place.destination_id);
  const [sheet, setSheet] = useState(null); // menu | maps | edit | group | move | delete
  // Grouping: the place this one is shown under, the places shown under it, and what it could go under.
  const nearby = app.data.places.filter((p) => p.destination_id === place.destination_id && p.id !== place.id);
  const head = nearby.find((p) => p.id === place.parent_id) || null;
  const grouped = nearby.filter((p) => p.parent_id === place.id);
  const candidates = nearby.filter((p) => !p.parent_id).map((p) => {
    const far = place.located && p.located ? km(place, p) : null;
    return { id: p.id, name: p.name, far, hint: [p.place_type, far != null && `${formatKm(far, app.units)} away`].filter(Boolean).join(" · ") };
  }).sort((a, b) => (a.far ?? 1e9) - (b.far ?? 1e9) || a.name.localeCompare(b.name));
  const open = openState(place);
  const today = todayHours(place);
  const copyText = place.local_address || place.address || place.name;
  // The map app chosen for this destination, else the person's usual one, else whichever works in this country.
  const country = place.country || (dest ? countryOf(dest, app.data.places) : "");
  const mapsApp = mapsAppFor({ destChoice: dest?.maps_app, usual: app.user?.prefs?.maps_app, country });
  const automatic = !dest?.maps_app && !app.user?.prefs?.maps_app;
  const sourceUrl = safeUrl(place.source_url);
  const website = safeUrl(place.website);
  const mapsUrl = safeUrl(place.google_maps_url);
  const Title = panel ? "h2" : "h1";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText);
      app.notify("Address copied");
    } catch {
      app.notify("Could not copy. Press and hold the address instead.");
    }
  };
  const chooseApp = (key) => {
    setSheet(null);
    if (dest && dest.maps_app !== key) app.updateDestination(dest.id, { maps_app: key });
  };
  const remove = async () => {
    setSheet(null);
    const others = app.data.places.some((p) => p.destination_id === place.destination_id && p.id !== place.id);
    if (await app.deletePlace(place.id)) {
      app.notify(`Deleted ${place.name}`);
      navigate(others ? `/d/${place.destination_id}` : "/", { replace: true });
    }
  };

  const photos = Array.from({ length: Math.min(place.photo_count, 6) }, (_, i) => i);
  return (
    <article className={`place${panel ? " panel" : ""}`}>
      <div className={`hero${photos.length ? "" : " bare"}`}>
        {photos.length ? (
          <div className="carousel" tabIndex={0} aria-label={`${photos.length} photos of ${place.name}`}>
            {photos.map((i) => <Photo key={i} place={place} index={i} width={900} />)}
          </div>
        ) : <Photo place={place} />}
        {panel
          ? <button className="map-btn back" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
          : <button className="map-btn back" onClick={() => goBack(`/d/${place.destination_id}`)} aria-label="Back"><Icon name="back" /></button>}
        <button className="map-btn more" onClick={() => setSheet("menu")} aria-label={`Options for ${place.name}`}><Icon name="more" /></button>
      </div>

      <div className="place-body">
        <div className="title-row">
          <Title className="serif title">{place.name}</Title>
          <button className={`star${place.favorite ? " on" : ""}`} aria-pressed={place.favorite} aria-label="Favorite"
            onClick={() => app.setFavorite(place.id, !place.favorite)}><Icon name={place.favorite ? "starFill" : "star"} size={24} /></button>
        </div>
        {place.local_name && <p className="local" lang="und">{place.local_name}</p>}
        {/* Grouped under another place, it says so in place of its area: "at Mid Valley Southkey". */}
        <p className="kind">{(head ? [place.place_type] : [place.place_type, place.district, dest?.name]).filter(Boolean).join(" · ")}
          {head && <>{place.place_type ? " · " : ""}at <Link to={`/p/${head.id}`}>{head.name}</Link></>}</p>

        {/* Notes: a quiet row when empty, and only what you wrote once there is something. Either way, tapping it opens it. */}
        {place.note || sourceUrl ? (
          <div className="why">
            {place.note
              ? <button className="note-text" onClick={() => setSheet("edit")} aria-label={`Notes: ${place.note}`}>{place.note}</button>
              : <button className="note-add" onClick={() => setSheet("edit")}><Icon name="notes" size={18} /><span>Notes</span><Icon name="plus" size={18} /></button>}
            {sourceUrl && (
              <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="link" size={13} /> From {sourceName(sourceUrl)} · saved {shortDate(place.saved)}
              </a>
            )}
          </div>
        ) : (
          <button className="why add" onClick={() => setSheet("edit")}><Icon name="notes" size={18} /><span>Notes</span><Icon name="plus" size={18} /></button>
        )}

        <div className="actions">
          <a className="btn" href={directionsUrl(mapsApp, place)} target="_blank" rel="noopener noreferrer"><Icon name="nav" /> Directions</a>
          <button className={`btn ghost${place.visited ? " done" : ""}`} aria-pressed={place.visited}
            onClick={() => app.setVisited(place.id, !place.visited)}>
            <Icon name="check" /> {place.visited ? "Visited" : "Mark visited"}
          </button>
        </div>

        {grouped.length > 0 && (
          <section className="here" aria-label={`Places at ${place.name}`}>
            <h2 className="list-head">Here · {grouped.length}</h2>
            <ul>
              {grouped.map((k) => (
                <li key={k.id}>
                  <Link className="opt" to={`/p/${k.id}`}>
                    <span className="opt-text"><b>{k.name}</b>{k.place_type && <small>{k.place_type}</small>}</span>
                    <Icon name="chevron" size={18} />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <dl className="facts">
          {today && (
            <div>
              <dt><Icon name="clock" /><span className="sr">Hours</span></dt>
              <dd>
                <details>
                  <summary>{open && <b className={open.open ? "open" : "closed"}>{open.label}</b>} Today {today}</summary>
                  <ul>{place.hours.map((h) => <li key={h}>{h}</li>)}</ul>
                </details>
              </dd>
            </div>
          )}
          {(place.address || place.local_address) && (
            <div>
              <dt><Icon name="pin" /><span className="sr">Address</span></dt>
              {/* Tapping the address copies it. Directions, above, is the way to the map. */}
              <dd>
                <button className="copy-address" onClick={copy} aria-label={`Copy the address: ${place.address || place.local_address}`}>
                  {place.address}{place.local_address && <small lang="und">{place.local_address}</small>}
                </button>
              </dd>
            </div>
          )}
          {place.phone && <div><dt><Icon name="phone" /><span className="sr">Phone</span></dt><dd><a href={`tel:${place.phone.replace(/[^+\d]/g, "")}`}>{place.phone}</a></dd></div>}
          {website && <div><dt><Icon name="web" /><span className="sr">Website</span></dt><dd><a href={website} target="_blank" rel="noopener noreferrer">{website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a></dd></div>}
        </dl>

        <p className="google">
          {place.rating > 0 && <>{place.rating.toFixed(1)} on Google · {place.rating_count.toLocaleString()} reviews{place.price_level && ` · ${place.price_level}`} · </>}
          {mapsUrl && <a href={mapsUrl} target="_blank" rel="noopener noreferrer">View on Google Maps</a>}
          {!place.located && <> This place has no map position.</>}
        </p>
      </div>

      {sheet === "menu" && (
        <Sheet title={place.name} onClose={() => setSheet(null)}>
          <Option icon="note" label="Edit" hint="Name, note or link" onClick={() => setSheet("edit")} />
          {/* A place that already heads a group cannot go under another: groups are one level deep. */}
          {grouped.length === 0 && candidates.length > 0 && (
            <Option icon="pin" label="Group" hint={head ? head.name : "A mall, hotel or market this place is in"} onClick={() => setSheet("group")} />
          )}
          {app.data.destinations.length > 1 && <Option icon="move" label="Move" hint="To another destination" onClick={() => setSheet("move")} />}
          <Option icon="nav" label="Map" hint={`Now: ${MAP_APPS.find((a) => a.key === mapsApp)?.label}${automatic ? ", chosen for this country" : ""}`} onClick={() => setSheet("maps")} />
          {place.has_google && app.meta.google && (
            <Option icon="refresh" label="Refresh" hint="Hours and photos. Keeps your name and note" onClick={async () => {
              setSheet(null);
              if (await app.refreshPlace(place.id)) app.notify("Updated from Google");
            }} />
          )}
          <Option icon="trash" label="Delete" danger onClick={() => setSheet("delete")} />
        </Sheet>
      )}

      {sheet === "group" && (
        <Sheet title="Group" onClose={() => setSheet(null)}>
          <div role="radiogroup" aria-label="Group under">
            {[{ id: 0, name: "Nowhere", hint: "It stands by itself" }, ...candidates].map((c) => {
              const on = (head?.id || 0) === c.id;
              return (
                <button key={c.id} className="opt pick" role="radio" aria-checked={on} onClick={async () => {
                  setSheet(null);
                  if (!on && (await app.updatePlace(place.id, { parent_id: c.id }))) app.notify(c.id ? `Grouped at ${c.name}` : "No longer grouped");
                }}>
                  <span className="opt-text"><b>{c.name}</b><small>{c.hint}</small></span>
                  <span className={`dot${on ? " on" : ""}`} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </Sheet>
      )}

      {sheet === "maps" && (
        <Sheet title="Open directions in" onClose={() => setSheet(null)}>
          {MAP_APPS.map((a) => (
            <Option key={a.key} href={directionsUrl(a.key, place)} onClick={() => chooseApp(a.key)} label={a.label}
              hint={dest?.maps_app === a.key ? "Used for this destination" : automatic && mapsApp === a.key ? "Used now, chosen for this country" : a.hint}
              icon={<span className={`app-mark ${a.key}`}>{a.mark}</span>} />
          ))}
          <Option icon="copy" label={place.local_address ? "Copy local address" : "Copy address"} hint="Paste into any app, or show a driver" onClick={() => { setSheet(null); copy(); }} />
          {dest?.maps_app && (
            <Option icon="refresh" label="Decide for me" hint="Amap in mainland China, Google Maps everywhere else" onClick={() => chooseApp("")} />
          )}
          <p className="sheet-note">Your choice is remembered for {dest?.name || "this destination"}.</p>
        </Sheet>
      )}

      {sheet === "edit" && <Edit place={place} onClose={() => setSheet(null)} />}

      {sheet === "move" && (
        <Sheet title="Move to" onClose={() => setSheet(null)}>
          {app.data.destinations.filter((d) => d.id !== place.destination_id).map((d) => (
            <Option key={d.id} icon="pin" label={d.name} onClick={async () => {
              setSheet(null);
              if (await app.updatePlace(place.id, { destination_id: d.id })) app.notify(`Moved to ${d.name}`);
            }} />
          ))}
        </Sheet>
      )}

      {sheet === "delete" && (
        <Sheet title={`Delete ${place.name}?`} onClose={() => setSheet(null)}>
          <p className="sheet-note">This removes the place and your note. It cannot be undone.</p>
          <div className="sheet-actions">
            <button className="btn ghost" onClick={() => setSheet(null)}>Keep</button>
            <button className="btn danger" onClick={remove}>Delete</button>
          </div>
        </Sheet>
      )}
    </article>
  );
}

function Edit({ place, onClose }) {
  const app = useApp();
  const [form, setForm] = useState({ name: place.name, note: place.note, source_url: place.source_url });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <Sheet title="Edit place" onClose={onClose}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        if (await app.updatePlace(place.id, { ...form, name: form.name.trim() || place.name })) onClose();
      }}>
        <label>Notes<textarea value={form.note} onChange={set("note")} rows={3} maxLength={4000} placeholder="What to order, when to go, who told you" /></label>
        <label>Name<input value={form.name} onChange={set("name")} maxLength={200} required /></label>
        <label>Link to the post<input value={form.source_url} onChange={set("source_url")} type="url" inputMode="url" placeholder="https://" maxLength={2000} /></label>
        <button className="btn block">Save</button>
      </form>
    </Sheet>
  );
}
