# Places: working notes for contributors and coding agents

## Purpose
Record interesting places in a hurry, then see them by destination when planning or travelling. Not a trip planner, not a review site.

## People
- The first account is the admin (`users.role`). Everyone else joins by a one-time invitation, or by open sign-up when the admin enables it and email works.
- The admin sees who has an account (`admin.py`) and nothing they saved. There is no endpoint that returns another person's places, destinations, inbox or Google key, to the admin or anyone else. Keep it that way.
- One-time links (`tokens` table, stored hashed) come in three kinds: `invite`, `reset`, `verify`. A token of one kind must never work as another.
- Each person's Google key is sealed with `vault.py` and passed explicitly into `gplaces` calls as `key=`. The server-wide key serves the admin only (`auth.google_key_for`).
- Email links are built from `DOMAIN`, never from the request. Mail is sent after the database transaction commits, and for anything a stranger can trigger it is sent after the response, so timing reveals nothing.
- An email address counts only once confirmed (`email_verified`). Unconfirmed addresses receive no reset links, cannot sign in, and never block someone else from using the address.
- A confirmation link confirms only the address it was sent to. Reset and confirmation links die when the password or email changes.
- The admin never holds a reset link for someone who can be emailed. A link the admin does hold is marked `origin="admin"`, and using it sets `admin_reset_at` so the person is told.
- Tokens in links ride in the URL fragment (`/reset#token=...`), so they never reach server or proxy logs.
- `auth.client_ip` believes `X-Forwarded-For` only from a peer listed in `TRUSTED_PROXY`.

## The model
- **Inbox item**: something captured fast. A link, some text or an image, plus optional words from the user. Unresolved.
- **Place**: a real place. Usually from Google, sometimes just a name. Carries the user's note and the source link.
- **Destination**: owned by the user. Name, centre, radius (default 40 km). A located place joins the nearest destination whose radius covers it; otherwise a new destination is created, named from a hint (`gplaces.destination_hint`). Membership is stored on the place, so later edits to a destination never silently move places.
- **Route**: a person has many, each through places in any of their destinations (`saved_routes`): place ids in order, where it starts, and the day it was finished. `destination_id` there only says where the row is kept; `places._drop_dest` moves it on when that destination goes. The order is worked out on the device (`util.suggestOrder`). `util.routeStops` decides what is shown: stops still to visit, or every stop once it is finished. Places that are gone are skipped, so it never needs repairing.
- **Favorite**: a flag on a place. It only changes how the Visited tab is grouped.
- **Country**: a heading on the home screen, not a level in the model. A destination's country is what the user set on it, else the most common country among its places (`util.countryOf`). Places get a country from Google, or from the end of the address in a Maps link (`gplaces.country_from_address`).

## Rules that must keep holding
1. Every `/api` data route depends on `auth.current_user` and filters by `user_id`. `tests/test_security.py` walks the route table to enforce this.
2. The Google key is only ever sent in a request header from `gplaces.py`. Never build a URL containing it and never return one to the client.
3. `main.frontend` must not serve anything outside `STATIC_DIR`.
4. The server never fetches arbitrary user-supplied URLs. Only Google Maps short links are followed, host-checked at every hop.
   Links shared from the Google Maps phone app carry no coordinates, only a feature id. `gplaces.area_of_feature` decodes it to a rough area (often kilometres off). That area may choose a destination (`near_lat`/`near_lng`), and must never be stored or shown as a pin.
5. Refreshing a place from Google never changes its name, note or destination.
6. No inline styles in components. Tokens and all styles live in `app/ui/src/styles.css`.
7. Interactive things are `<button>` or `<a>`, with an accessible name.
8. `main.Guard` runs before any body is read. It must use the same cookie parser as the routes, refuse writes a browser does not label same-origin, turn away signed-out uploads, and cap body size.
9. Keyed requests to Google never follow redirects. Photos are fetched in two steps so the key is not sent to the image host.
10. Only places that joined a destination by distance move its centre (`geo.recentre`).
11. Anything read from a backup file is validated before it is stored (`transfer.py`).
12. A capture leaves the device queue only after the server confirms it. Each carries a `client_key` so a retry is stored once.

## Front end
- `store.jsx` holds all state. It keeps a copy in `localStorage` so the app reads offline, and commits server state with `flushSync` so navigation right after a save sees the new data.
- `router.jsx` is a ~70 line history router. Routes: `/`, `/d/:id`, `/route`, `/routes`, `/p/:id`, `/inbox`, `/inbox/:id`, `/find`, `/add`, `/share`, `/settings`.
- Visual language is shared with the owner's Dockby app: Roboto (bundled, not from a CDN), neutral greys, one amber accent (`--accent`), hairline cards with 16px corners, pill-shaped controls. Light and dark tokens sit at the top of `styles.css`; dark follows `prefers-color-scheme`. No serif type, no italics.
- The web manifest must not set `orientation`. On Android, `any` turns the app even when the phone's rotation is locked.
- Vite must not inline assets (`assetsInlineLimit: 0`): the content security policy only allows files from this site, so a font inlined as a `data:` URL is blocked.
- At 900 px and wider the shell shows a top bar and a rail, and a place opens as a panel over the map. Below that, pages are full screen with three bottom tabs.
- `public/sw.js` intercepts the Android share-target POST to `/share`, stores it in IndexedDB (`outbox`), and redirects to `/share?queued=1`. `pages/Share.jsx` uploads it. `store.flushOutbox` retries anything left. `main.share_fallback` handles the POST when the worker is not in control.

## Design rules
Agreed with the owner. Keep to them, so that every screen works the same way.
- **One way to do a thing.** No second button for what a search bar, tab or menu on the same screen already does.
- **Plus stands alone.** Adding is a `+` with an accessible name and no word. Words come with it only on an empty screen on a laptop, where the button is the one thing to do (a phone has the round `+` there, so no second button), for a specific action in a card ("Create invitation link"), and in a bottom bar, where every button has a label.
- **Amber is for the main add button on a phone** (`.fab`), favorites, ticked pins and counts. A laptop has the search bar at the top instead.
- **Delete is never a button in view.** It sits last in a three-dot menu, or under More while selecting. It asks first, or can be undone. Move is in the same place. Deleting an account, in Settings, is the exception, and asks.
- **Bottom bar.** The three tabs stay on every screen you can stay on, a destination and a saved route included. A bar of actions takes their place only while something is being selected or made, and always has a way out.
- **Lists start short.** Where one picks from everything saved, show what is chosen, and let search or the filter bring up the rest. A filter is a small menu under its button; choosing it again takes it off.
- **Say where a result is from.** "From Destinations" for what is saved, "From Google" only for what is not.
- **Every tap answers.** Anything that waits on a server says so on the button, and shows the outcome beside it or in a message.

## Deliberately left out
Categories and filter chips, nearby transit and hotels, review mining, notification emails, username changes. See `docs/design-review.html` for why. Email exists only for password reset and address confirmation.

## Not verified in this repository
- Live Google Places responses (tests use a stand-in).
- The Android share sheet on a physical device.
- Amap deep links and coordinate offsets for places in mainland China.
