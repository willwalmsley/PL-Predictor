# Super 10 Predictor

A free weekly football score prediction game, live at https://super10predictor.web.app (`?demo` runs it on sample data with no sign-in). The owner is not a developer: they describe changes in plain words and expect them built, tested, deployed and pushed. Explain outcomes in plain English.

The owner wants questions and pushback at any time (ask, don't guess), and suggestions of plugins or skills whenever one would help. Their notes are in an Obsidian vault (`Projects/Super 10 Predictor/` there, with a `Change requests` note listing what to build next).

## Game rules (do not change without the owner asking)

- Predict every match in a gameweek. Right result = 1 point, exact score = +2 (3 total).
- One golden fixture per player per gameweek doubles that match's points.
- Picks lock 2 hours before the gameweek's first kick-off (`LOCK_HOURS` in `public/scoring.js`) and stay hidden from other members until that kick-off.
- No picks, or a blank game, counts as 0-0 once locked.
- Most points wins the week; level points is a draw. Leagues are ranked on weeks won.
- Postponed matches have `gw: null` and score nothing. A rearranged match counts only if it's played inside some gameweek's dates (`sync/transform-fd.mjs`).
- The league creator approves join requests, removes players (deleting their picks), renames or deletes the league. Members can leave. Late joiners play from the next open gameweek (`joined[uid]`).
- Each player's "predicted table" = real results before they started playing + their own picks for every finished match since.

## Layout

| Path | What |
| --- | --- |
| `public/` | The whole site: plain HTML/CSS/ES modules, no build step. Served by Firebase Hosting. |
| `public/scoring.js` | Pure game logic (scoring, deadlines, standings, tables). Shared with the tests and the sync job. |
| `public/app.js` | UI. Renders from state `S` with template strings; `esc()` every user-supplied value. |
| `public/backend-firebase.js` / `backend-demo.js` | Same interface; the demo is in-memory sample data. Keep them in step when adding backend actions. |
| `public/privacy.html` | Rules and privacy page. Update it when what's stored or the rules change. |
| `firestore.rules` | All access control. Any new write path needs a rule and a test. |
| `sync/sync.mjs` | GitHub Actions job (`.github/workflows/sync.yml`, every 10 min 10:00–23:50 UTC plus 04:00). Writes `football/season` and `gameweeks/{n}`, then saves each league's picks to `leagues/{id}/weeks/{gw}` once a gameweek kicks off. |
| `sync/transform-fd.mjs` | football-data.org v4 → app shapes (used when the `FOOTBALL_DATA_TOKEN` secret is set). `sync/transform.mjs` is the Fantasy Premier League fallback. |

## Data model (Firestore)

- `football/season`: `{ source, teams[{id,name,short}], fixtures[{id,gw,kickoff,home,away,hs,as,started,finished}] }`, one doc, read once per visit.
- `gameweeks/{n}`: `{ firstKickoff, deadline, finished }`. The rules read these to lock and reveal picks.
- `leagues/{6-char code}`: `{ name, owner, startGw, archivedThrough, members[], names{}, joined{}, requests{uid:{name,at}} }`.
- `leagues/{id}/predictions/{gw}_{uid}`: `{ uid, gw, picks{fixtureId:[h,a]}, golden }`.
- `leagues/{id}/weeks/{gw}`: `{ picks{uid:{picks,golden}} }`, written only by the sync job.

## Rules of thumb

- **Never change fixture IDs or the data source mid-season.** Saved picks are keyed by fixture ID and would stop matching.
- Stay on Firebase's free Spark plan (~50k reads/day). Count the reads any new feature adds per page view. Prefer one document per thing the page shows.
- No money, prizes or betting features. Don't use "Premier League"/"PL" in the product name or any club badges: trademark risk.
- Never commit secrets. `FIREBASE_SERVICE_ACCOUNT` and `FOOTBALL_DATA_TOKEN` live only in GitHub Actions secrets. The web config in `public/firebase-config.js` is public by design.
- Times: store UTC, show in the viewer's local time with `en-GB` formatting.

## Testing

```bash
npm ci
npm test            # scoring + both feed transforms (node:test)
npm run test:rules  # Firestore rules on the emulator (needs Java)
```

Then try the change in the demo: serve `public/` (e.g. `npx http-server public`) and open `/?demo` with Playwright at phone (390px) and desktop widths. Check there are no console errors.

## Deploying

- Firebase project `golden-fixture-pl26`. Hosting sites: `super10predictor` (main) and `golden-fixture-pl26` (redirects to main). See `firebase.json`.
- **Deploys are automatic.** Pushing to `main` (`willwalmsley/PL-Predictor`; no pull requests unless asked) runs `.github/workflows/deploy.yml`: unit tests, rules tests, then `firebase deploy --only hosting,firestore:rules`, using the `FIREBASE_SERVICE_ACCOUNT` secret. No Firebase sign-in is needed. After pushing, check the run passed (`gh api repos/willwalmsley/PL-Predictor/actions/runs?per_page=3`) and tell the owner it's live.
- Rules and site go out together, so a change that needs both is safe in one push. Firestore indexes are not deployed automatically; deploy them by hand if you ever add one.
- Manual fallback: the Firebase MCP tools (`firebase_deploy`) after the owner signs in with `firebase_login`.
- `.github/workflows/keepalive.yml` re-enables the scheduled sync weekly so GitHub's 60-day inactivity pause never stops it.
- After changing `sync/`, trigger the job (`gh api -X POST repos/willwalmsley/PL-Predictor/actions/workflows/sync.yml/dispatches -f ref=main`) and read its log.
