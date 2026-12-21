# PL Predictor

A weekly Premier League prediction game for a group of friends.

- Predict the score of every fixture in the gameweek.
- **1 point** for the right result, **+2** for the exact score (3 total).
- Pick one **golden fixture** a week: its points are doubled.
- Picks lock **2 hours before the first kick-off** and stay hidden from the others until it starts.
- No picks by the deadline: every game counts as 0-0.
- Most points wins the week; level points is a drawn week. Weeks won are tallied for the season.
- Postponed matches score nothing until they're rearranged into a gameweek.
- **Tables:** the real Premier League table side by side with each player's imaginary one. That's real results from before the league started, then the player's own predicted score for every match played since.

## How it fits together

| Part | Where |
| --- | --- |
| Web page (plain HTML/JS, no build) | `public/`, hosted on Firebase Hosting |
| Scoring and table logic | `public/scoring.js` |
| Sign-in, leagues, predictions | Firebase Auth (Google) and Firestore |
| Who can read/write what | `firestore.rules` |
| Fixtures, scores, deadlines | `sync/`, run by `.github/workflows/sync.yml` every 15 min from the Fantasy Premier League feed |

Open the site with `?demo` to play with sample data and no sign-in.

## Tests

```bash
npm test            # scoring + feed mapping
npm run test:rules  # security rules on the Firestore emulator (needs Java)
```

## Setup

1. Create a Firebase project, add a web app, and paste its config into `public/firebase-config.js`.
2. In the Firebase console, create a Firestore database and enable **Google** under Authentication → Sign-in method.
3. Deploy: `npx firebase deploy --only hosting,firestore:rules`.
4. Firebase console → Project settings → Service accounts → **Generate new private key**. Add the JSON as the GitHub secret `FIREBASE_SERVICE_ACCOUNT`.
5. GitHub → Actions → *Sync Premier League data* → **Run workflow** once to load the fixtures.
