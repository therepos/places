# Places

Save places you come across. Open a destination when you travel.

1. **Capture.** Share a post, link or screenshot from any app. It lands in your inbox in one tap.
2. **Sort.** Later, on any device, turn an inbox item into one or more real places. Your note and the original link stay attached.
3. **Go.** Open a destination to see everything on a map, nearest first, and tick places off as you visit.

A destination is yours: a name, a centre and a radius. A new place joins the nearest destination that covers it, or starts a new one. It never joins one in another country: a place in Singapore starts Singapore, however near Johor Bahru is. Google's idea of a "city" is only used as a naming suggestion.

Directions open in Amap for places in mainland China, where Google Maps does not work well, and in Google Maps everywhere else. You can choose another app for one destination or for all of them.

The home screen lists destinations under their country. Once the list is long, a search box finds any destination or place you saved, and the destination you used last sits at the top.

Self-hosted. One Docker container, one SQLite file.

![Capture, sort and go on a phone](docs/screens-phone.jpg)

![Destination with map and place panel on a laptop](docs/screens-laptop.jpg)

![Dark theme, which follows the device setting](docs/screens-dark.jpg)

## Guide

For people using Places. Running your own server starts at [Run it](#run-it).

### Install it

- **Android.** Open your Places address in Chrome or Samsung Internet. Choose "Install app" or "Add to Home screen" from the browser menu. Other browsers can show the site but cannot add Places to the share sheet.
- **iPad and iPhone.** Open it in Safari, tap Share, then "Add to Home Screen".
- **Laptop.** Use it in the browser. Chrome and Edge also offer "Install" in the address bar.

### Save from other apps

- **Android.** Once installed, Places appears when you tap Share in Instagram, TikTok, Google Maps, your gallery and other apps. One tap puts the post in your inbox. Shares are kept on the phone if you are offline and sent later.
- **iPad and iPhone.** Safari cannot add a web app to the share sheet. Copy the link, open Places, tap +, then Paste.
- **Laptop.** Paste a link into the box at the top of the page.

A Google Maps link is filed as a place straight away. Any other link, image or text waits in the inbox until you turn it into a place.

### Get a Google key

Without a key you can still save places from Google Maps links or by name. With your own key, typing a name finds the place with its hours, photos and local-language address.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project. Google asks for a billing account.
2. Under APIs and Services, enable **Places API (New)**.
3. Under Credentials, create an API key. Restrict it to Places API (New) only.
4. Under Billing, set a budget alert. Personal use normally stays inside Google's free monthly allowance.
5. In Places, open Settings and paste the key under Google lookup.

Your key is tested once, stored encrypted, and never shown again, not to you and not to the admin in the app. Whoever runs the server could still read it from the machine, which is why step 3 matters.

A search costs one basic Text Search call. Saving a place costs up to two Place Details calls. Nothing is fetched while you browse.

### Directions

Directions open in Amap for places in mainland China and in Google Maps everywhere else. To use another app for one destination, open a place there, tap the three dots, then "Choose map app". To use one app everywhere, set it in Settings.

### Plan a day

In a destination, hold a place, or open the three-dot menu and tap **Select**. Tick the places you want. The bar at the bottom then offers:

- **Route.** It starts from your location unless you choose otherwise: one of the ticked places, or, with a Google key, any place you search for, such as your hotel. The sheet for choosing it takes most of the screen, so what you type and what is found stay above the keyboard. The stops are put in the shortest order, numbered on the map and joined by a dotted line, with the distance between each. Google Maps opens every stop as one route. In mainland China, Amap opens the next stop.
- **Visited.** Marks the ticked places as visited. It reads **To visit** when all of them already are.
- **Favorite.** Stars the ticked places. It reads **Unfavorite** when all of them already are.
- **More.** Holds **Move**, which sends them to another destination, or a new one, and **Delete**, which asks once, then removes them. Moving every place out merges the two destinations.

Distances are straight lines, so the real walk is somewhat longer.

### Routes

Start one from the **Routes** tab with **+**, then search or use the filter to find places, tick the ones to visit and tap **Add**. That brings you back to the list of places on the route, where **×** takes one off, and you can search for more. They can be in any of your destinations, so a route can cross from one to another, such as Singapore to Johor Bahru. You can also start inside a destination, from its three-dot menu and **Select**; search there to tick a place from elsewhere. While ticking, the search field also adds places you have not saved yet.

With two places or more on the list, tap **Next** and choose where the route starts: your location, one of its places, or anywhere else you find by search or filter. The new route is then shown by itself: only its stops, in order.

- **Save** keeps it. It asks for a name, offered as "Route 1", which you can type over.
- **Edit** goes back to the list, to add or take off places.
- **Cancel** throws it away. Nothing is kept until you save.

Saved routes live under the **Routes** tab, on all your devices, headed by the destinations they run through. Open one, and the arrow at the top opens it in Google Maps, or your map app. The tabs at the bottom stay, as they do in a destination. The three-dot menu offers:

- **Mark visited.** Marks every stop visited and moves the route to **Completed**, at the end of the tab.
- **Rename.**
- **Edit.** Opens the list of its places: add or take some off, tap **Next**, and save. The route keeps its name unless you type another.
- **Delete.** Lets the route go and marks nothing.

A stop you mark visited drops off its route. When the last one is, the route is completed too. A completed route shows all its stops again, and its menu has **Reopen**, which puts them back to visit.

A start that is not one of the stops is shown above them, without a number.

On the Routes tab itself, hold a route, or open the three-dot menu and tap **Select**, to tick several. **Mark visited**, and **Delete** under **More**, then act on all of them, and **Edit** on one.

### Find a place, and notes

Every destination has a search field above its list. It looks through each place's name, category, area, address and your notes, for all the words you type, in any order. It narrows the map as well. Places ticked while searching stay ticked when the search is cleared.

Places that match in your other destinations are listed below, so you never add one twice. What you have saved is always listed as from your destinations, and only what you have not as **From Google**.

With a Google key, the same field finds places you have not saved yet. When nothing you saved matches, Google's matches appear under the field, each with a **+** to add it. When something does match, tap **More from Google** to see them. That way filtering your own list never spends a lookup. A new place is filed where it belongs, which is usually the destination you are in.

The button beside it filters the list. Pick one:

- **Eat, Do, Shop or Stay.** Places sorts each place into one of the four from what Google says it is. Do holds sights and things to do. Anything that fits none, or was saved without a Google key, goes under Other. Only the kinds a destination has are listed.
- **Favorites** or **Visited.**

While a filter is on, the button is dark, the heading names it, and the field searches within it.

Words of your own go in a place's **Notes**: open the place and tap Notes, or tap what you wrote to change it. A note like "coffee" or "bring visitors" makes the place findable by those words.

On a phone, the back button closes whatever is open first: a sheet, then selecting, then the screen.

On a laptop or tablet, the arrow at the top-left of the map puts the list away so the map has the room. The same arrow brings it back.

### Groups

A shop inside a mall, or a café at a hotel, can be shown under that place. The two share one pin on the map, and each page links to the other. In the list the group is closed until you tap the line under its head, such as "2 places here". Opened, its places are numbered from the head: 3.1, 3.2.

- **By itself.** When Google says one place is in another and you have saved both in the same destination, Places groups them.
- **By hand.** Open the place, then the three-dot menu, then **Group**, and pick the place it is at. **Nowhere** takes it out again, and Google will not put it back.

A grouped place is still a place of its own, with its own number, notes, visited mark and star, and it can be a stop on a route. Groups are one level deep.

### Visited and favorites

A destination is one list. Places still to visit come first. Visited ones follow, with their words in grey.

Every place has a number, in the list and on the map. Its colour says where the place stands:

- **Dark.** Still to visit.
- **Yellow.** A favorite, visited or not.
- **Grey.** Visited.

Tap a number to switch visited on or off. A place you mark visited moves down the list, and drops off a route if it was on one. The message that follows offers a star to make it a favorite.

A favorite is also made with the star beside a place's name, on its own page, or by ticking several places and tapping **Favorite**. To see only your favorites, such as when someone asks where to go, use the filter.

While a route is showing, only its stops have numbers. Every other place is a small dot.

### Backup

Settings has "Download a backup" and "Restore from a backup". Restoring adds places you do not have yet and overwrites nothing. Screenshots in the inbox are not part of a backup.

Screens above use sample data.

## Run it

```bash
docker compose up -d
```

The app listens on port 3610 (see `docker-compose.yml`). Open it and create the first account straight away: until one exists, whoever reaches the server first can claim it. **The first account is the admin**, and sign-up closes behind it.

## Several people on one server

Each person has their own account and sees only their own places, destinations and inbox.

- **Joining.** The admin creates an invitation link under Settings, then People and sign-up. Each link lets one person in. The admin can instead open sign-up to anyone, once email is set up.
- **What the admin sees.** Name, username, email, when each person joined and was last seen. Nothing they saved, and not their Google key.
- **What the admin can do.** Help someone reset a password, disable an account, or remove an account with everything in it.
- **Resetting someone's password.** If the person has a confirmed email, the reset link is emailed to them and the admin never sees it. If not, the admin gets a link to pass on by hand. That link could also be used by the admin, so the person is told at their next sign-in that the admin reset their password. Set up email to close that gap.
- **What the admin cannot be stopped from doing.** Whoever runs the server can read the database file directly. The separation is inside the app, not from the server's owner.
- **Confirmed email.** An address only counts once its owner opens the link sent to it. Until then it cannot receive reset links or be used to sign in, so a mistyped address is harmless. **Resend** in Settings sends a new link.
- **Each person can** change their name, email and password, choose light or dark, km or miles, a default map app, add their own Google key, download a backup, and delete their account.

If the admin is locked out, run this on the server and open the link it prints:

```bash
docker exec places python manage.py reset-link <username>
```

### Email (optional)

Email lets people reset a forgotten password themselves, and is required before sign-up can be opened to anyone. It uses the same settings as Vaultwarden, so one mail account can serve both. Set these in the stack's environment variables:

| Variable | Example | Purpose |
|---|---|---|
| `DOMAIN` | `https://places.example.com` | Public address of the app. Links in emails are built from it |
| `SMTP_HOST` | `smtp.example.com` | Mail server |
| `SMTP_PORT` | `587` | Defaults to 587, or 465 with `force_tls` |
| `SMTP_FROM` | `places@example.com` | Sender address |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | | Mail account |
| `SMTP_SECURITY` | `starttls` | `starttls`, `force_tls` or `off` |

Then use "Send a test email" on the People and sign-up page. It says there how it went. Without email, the admin resets a forgotten password by creating a link for that person.

Mail is always sent encrypted unless `SMTP_SECURITY` is set to `off` on purpose.

### HTTPS is needed for the good parts

Installing the app on a phone, receiving shares from other apps and offline use all require HTTPS. Put the container behind a reverse proxy or tunnel that provides it (Caddy, Nginx Proxy Manager, Tailscale Serve, Cloudflare Tunnel).

- The proxy should send `X-Forwarded-Proto: https` and `X-Forwarded-For`. If it cannot send the first, set `COOKIE_SECURE=1`.
- Set `TRUSTED_PROXY` to the proxy's address, for example `192.168.1.10`. Sign-in throttling then counts each visitor separately. Without it every visitor appears to come from the proxy, so repeated wrong passwords for one username can briefly lock that username for everyone.
- Expose only the proxy to the internet, not port 3610. If the proxy runs on the same host, change the port mapping to `127.0.0.1:3610:8000`.
- Over plain HTTP on your home network the app still works, but the session cookie is not marked Secure.

### Google lookup (optional, one key per person)

Each person adds their own Google key in Settings, so each pays for their own lookups. See [Get a Google key](#get-a-google-key). A key set on the server with `GOOGLE_PLACES_API_KEY` serves the admin only.

Without a key you can still save places:

- A Google Maps link copied from a laptop browser saves with its exact position.
- A link shared from the Google Maps phone app carries no position. It saves under the right destination without a map pin, and Directions opens the original link.
- Anything else saves by name, with no map position.

A key stays on the server. It is sent to Google in a request header only, never placed in a URL and never sent to the browser. Photos are streamed through the server.

### Settings

Every setting is listed in `places.env`. Copy it to `.env` next to `docker-compose.yml`, or load it into a Portainer stack with "Load variables from .env file".

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_PLACES_API_KEY` | empty | Google lookup for the admin. Everyone else adds their own key in Settings |
| `DOMAIN`, `SMTP_*` | empty | Email, see above |
| `SECRET_KEY` | generated | Encrypts stored Google keys. If unset, a key file is created in the data folder, next to the database. Set this instead if you want a copy of the data folder alone to be useless for reading keys |
| `TRUSTED_PROXY` | empty | Address or network of your reverse proxy, comma separated. Only it is believed about a visitor's address |
| `COOKIE_SECURE` | auto | `1` forces the Secure flag on the session cookie |
| `MAP_TILE_URL` | OpenStreetMap | Map tile URL template |
| `DB_PATH` | `/data/places.db` | Database file. Uploaded images go in `uploads/` beside it |

## Upgrading from the previous version

Back up the data folder first. On first start the database is migrated in place:

- Every existing place is filed under a destination by distance.
- Notes are kept. Routes, tags and categories are no longer shown, but their data is left in the database.
- Everyone is signed out once, because old session tokens are discarded.
- Stored photo links that contained the Google key are scrubbed.
- Places that an old import left without an owner are given to the account, when there is exactly one account.

Backups made by the previous version can be restored from Settings.

### From when the app was called Travel

The app, its image and its database file were renamed to Places. To move an existing server over:

1. Change the image in your stack to `ghcr.io/therepos/places:latest`.
2. Keep the same data folder mounted at `/data`. On first start `travel.db` is renamed to `places.db`, and nothing else in the folder changes.
3. Everyone signs in again on each device, and reinstalls the app if they had it on a home screen.

## Development

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q                 # backend tests

cd app && DB_PATH=./dev.db STATIC_DIR=./ui/dist uvicorn main:app --reload
cd app/ui && npm install && npm run dev   # proxies /api to localhost:8000
```

```
app/
  main.py      app wiring, security headers, share fallback, static files
  auth.py      accounts, sessions, invitations, password reset, one's own settings
  admin.py     what the admin can see and do. Never anyone's places
  mailer.py    outgoing email
  vault.py     encryption of stored Google keys
  manage.py    rescue commands for a locked-out admin
  db.py        SQLite schema and migration from the old schema
  geo.py       distances and the rule that files a place under a destination
  gplaces.py   Google Places client and Google Maps link parsing
  places.py    destinations, places, search, photos
  inbox.py     quick captures: links, text, images
  transfer.py  backup and restore
  ui/          React + Vite front end, Leaflet map, service worker in public/sw.js
tests/         pytest suite, including security regressions
docs/          design review and mocks that led to this version
```

## Data and backup

Everything is in the `/data` volume: `places.db` and `uploads/`. Copy that folder for a complete backup.

Settings has "Download a backup", a JSON file of your destinations, places and inbox text. It does not include inbox screenshots. Restoring adds what is missing and never overwrites. Each destination can also be downloaded as KML for Google My Maps.

## License

MIT
