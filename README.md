<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.
https://ai.studio/apps/0d0e4411-c5eb-4aba-97a4-93b6964f0898

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`
## Tests and checks

- `npm test` runs the test suite once (`npm run test:watch` re-runs on save).
- `npm run lint` type-checks the whole project.

Tests never talk to the real Firebase project: the front-end tests replace Firebase with fakes, and the API tests disable `firebase-admin` so `server.ts` falls back to local JSON files under `/tmp/data`.

GitHub Actions (`.github/workflows/ci.yml`) runs the type check, tests and build on every pull request and every push to `main`.
