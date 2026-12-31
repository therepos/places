## Usage

Saves places shared from any app and shows them by destination on a map, from a phone or browser, as one Docker container.

## Structure

```
places
├── AGENTS.md
├── CLAUDE.md
├── context.md
├── .github
│   └── workflows
├── Dockerfile
├── docker-compose.yml
├── docker-entrypoint.sh
├── places.env
├── app
├── docs
└── tests
```

- **context.md** - working notes on how the app is built and the rules it must keep.
- **workflows** - on every change to `main`, GitHub tests the app and publishes `ghcr.io/therepos/places:latest`.
- **docker-compose.yml** - a sample stack: the app opens at `http://<host-ip>:3610`. The live stack is in `therepos/docker`.
- **places.env** - every setting, all optional: copy it to `.env`, or load it into the Portainer stack.
- **docs** - the design review and mocks behind this version, and the sample screens.

## App

```
Places
├── Destinations
├── Routes
├── Inbox
└── Settings
    ├── Google lookup
    ├── Backup
    └── People and sign-up
```

- **Destinations** - a place joins the nearest destination that covers it, never one in another country.
- **Inbox** - shares wait here until turned into places; a Google Maps link is filed as a place straight away.
- **Google lookup** - each person's own Google key, restricted to Places API (New); without one, places save by link or name only.
- **Backup** - restoring adds what is missing and overwrites nothing; inbox screenshots are not in a backup.
- **People and sign-up** - admin only: invitation links, password resets, disabling or removing an account.

## Server

```
server
├── first account
├── HTTPS
├── /data
│   ├── places.db
│   ├── uploads
│   └── secret.key
└── manage.py
```

- **first account** - becomes the admin and closes sign-up: create it at once, before a stranger can.
- **HTTPS** - needed to install on a phone, to receive shares and to work offline; expose the proxy, never port 3610.
- **data** - everything is in this folder: copy it for a full backup, and before an update.
  - **secret.key** - unlocks the saved Google keys, unless `SECRET_KEY` is set instead.
- **manage.py** - locked-out admin: `docker exec places python manage.py reset-link <username>` prints a link, good for one hour.

## Variables

```
places.env
├── PLACES_DOMAIN
├── SMTP_HOST
├── GOOGLE_PLACES_API_KEY
├── TRUSTED_PROXY
└── COOKIE_SECURE
```

- **PLACES_DOMAIN** - the public address; links in emails are built from it.
- **SMTP_HOST** - with the other `SMTP_` lines, email for password resets; needed before sign-up can be opened to anyone.
- **GOOGLE_PLACES_API_KEY** - serves the admin only.
- **TRUSTED_PROXY** - the proxy's address; without it wrong passwords can briefly lock a username for everyone.
- **COOKIE_SECURE** - set to `1` only when the proxy cannot send `X-Forwarded-Proto`.

## References

- [Google Cloud Console](https://console.cloud.google.com/)
