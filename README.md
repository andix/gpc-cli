# gpc-cli

Headless automation for the parts of **Google Play Console**, **AdMob**, **AdSense** and **Firebase** that the official
Play Developer API does not cover: publishing ready changes, sending changes for review, managed publishing,
App content declarations, Data safety, store listing graphics, creating apps, AdMob apps/ad units, AdSense sites/units and Firebase projects/Android apps (google-services.json).

It drives a real Google Chrome with Playwright, using a Chrome profile you sign in to once by hand.
Uploads, tracks, store listing text/graphics, contact details and Data safety go through the Google Play Developer API
with a built-in client (no other CLI needed, Node 20+ only); the rest is driven in Chrome.

## Requirements

- Linux, Node.js 20+, Google Chrome (`/usr/bin/google-chrome`, or set `GPC_PUBLISH_CHROME`)
- Python 3 + Pillow (only for `listing frame`)
- `npm install`

## Sign in (once)

```bash
./run.sh login
```

A normal Chrome window opens. Sign in to the Google account that owns the Play developer account
(type the password yourself). The session is stored in `~/.config/gpc-cli/chrome-profile/` on your machine;
nothing is stored in this folder. **Never commit that profile**: it holds your Google session cookies.

## Play Developer API setup (once)

Create a service account with Play Console access (Users and permissions), download its JSON key, then:

```bash
export GPC_SERVICE_ACCOUNT=/path/to/key.json      # or put "serviceAccount" in ~/.config/gpc-cli/config.json
./run.sh tracks <pkg>                             # check it works: release state per track
```

## Common commands

```bash
./run.sh status [pkg...]          # what is in review / ready to publish
./run.sh publish [pkg...]         # publish ready changes
./run.sh review [pkg...]          # send unsent changes for review (--restart-review to replace a running review)
./run.sh managed on|off <pkg...|--all>
./run.sh issues [pkg...]          # policy issues with evidence
./run.sh setup <pkg>              # what is still missing before release
./run.sh create --name "App" --package com.example.app --accept-declarations [--dry-run]
./run.sh content <pkg> [--scan|--status|--only a,b]   # App content from declarations/<pkg>.json
./run.sh ds-fix <pkg> [preset]    # Data safety from presets/<preset>.json
./run.sh listing help             # titles, descriptions, images, framed screenshots
./run.sh tracks <pkg...>           # release state of internal/alpha/beta/production
./run.sh release <pkg> --aab app.aab [--mapping m.txt] [--release-status completed] [--in-app-update-priority 5] [--notes-text "..."] [--validate-only]   # upload + all tracks in one edit
./run.sh release-batch --file releases.json [--release-status completed] [--in-app-update-priority 5]   # many apps
./run.sh form-factor <pkg> [--add tv|wear|auto|xr|pc] [--track shared|dedicated] [--dry-run]   # Advanced settings > Form factors
./run.sh admob list | units <pkg> | setup <pkg> --formats banner,rewarded
./run.sh admob sensitive [block-all]   # list / block all sensitive ad categories (account-wide)
./run.sh firebase list | apps <project-id>
./run.sh firebase create --name "My App" [--project-id my-app-123] [--analytics] [--gemini]
./run.sh firebase add-android <project-id> --package com.example.app [--name "App"] [--out app/google-services.json]
./run.sh firebase config <project-id> --package com.example.app --out app/google-services.json
./run.sh firebase sha <project-id> --package com.example.app --add AA:BB:...   # SHA-1/SHA-256 fingerprint
./run.sh firebase auth-google <project-id>   # Authentication + Google sign-in
./run.sh firebase rtdb-create <project-id> [--location asia-southeast1]   # Realtime Database, locked rules
./run.sh firebase sa-key <project-id> --out ~/secrets/key.json   # Admin SDK key, written 0600, never printed
./run.sh adsense sites | check <domain> | add-site|verify|request-review <domain> | units | create-unit --name n
```

Extra options: `--headed` (show the browser), `--dry-run`, `--json`, `--refresh`.

## Per-app data (kept local, git-ignored)

| Folder | Contents |
|---|---|
| `declarations/<pkg>.json` | App content answers (start from `presets/declarations-example.json`) |
| `data-safety/` | Exported / generated Data safety CSVs |
| `store/<pkg>/` | Raw captures, `captions.json`, generated listing images |

Checkboxes that make a legal statement (for example children's privacy law certification) are only ticked
when your declarations file says so; the tool stops instead of ticking them on its own.

## Security

- No credentials live in this repository. Google sign-in is the local Chrome profile; the Play Developer API client reads a
  service-account JSON that stays outside this folder (`GPC_SERVICE_ACCOUNT=/path/key.json`, or `serviceAccount` in
  `~/.config/gpc-cli/config.json`). Its contents are never printed.
- `.gitignore` excludes per-app data, images, keys, keystores and credential files.

## Disclaimer

Not affiliated with Google. Play Console / AdMob / AdSense pages change; selectors may need updating.
Use on your own accounts and follow Google's terms of service.
