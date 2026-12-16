# Golf Ball Vault

Golf Ball Vault is a collection tracker for golf balls, live at [golfballvault.app](https://golfballvault.app) and on iOS. Players can:

- Browse the ball catalog and add missing balls with photos
- Track their own collection (locker and bag) and a wishlist
- Log rounds and lost balls
- Connect with friends, compare on the leaderboard, and make trading cards
- Import and export their collection as a spreadsheet

## Stack

- **Front end:** React 19, Vite, Tailwind CSS 4, zustand (`src/`)
- **Server:** Express in `server.ts`, with Firebase Admin and Firestore for data and Firebase Auth for accounts (`server/` holds helpers and tests)
- **Hosting:** Vercel. `npm run build` bundles the server to `dist/server.cjs`, which `api/index.ts` serves; every push to `main` deploys.
- **iOS:** Capacitor 8 wrapper in `ios/` (bundle `com.williamkshaw.vicevault`)

## Run locally

**Prerequisites:** Node.js 22

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env.local` and fill in what you need. Without Firebase credentials the server stores data in local JSON files under `data/`, which is fine for development.
3. Start the app: `npm run dev` (Express plus Vite on one port)

## iOS

- `npm run ios:sync` builds the web app and syncs it into the Xcode project.
- `npm run ios:open` opens the project in Xcode.

## Tests and checks

- `npm test` runs the test suite once (`npm run test:watch` re-runs on save).
- `npm run lint` type-checks the whole project.

Tests never talk to the real Firebase project: the front-end tests replace Firebase with fakes, and the API tests disable `firebase-admin` so `server.ts` falls back to local JSON files under `/tmp/data`.

GitHub Actions (`.github/workflows/ci.yml`) runs the type check, tests and build on every pull request and every push to `main`.
