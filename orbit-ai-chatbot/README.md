# Orbit AI — Multi-model chatbot

## Included
- `index.html` — app layout
- `style.css` — responsive dark UI
- `app.js` — model switching and API calls
- `remote.js`, `orbit-defaults.js`, `firebase-config.js` — load admin settings and keys from Firebase
- `account.js` — sign-in, cloud chats, limits, bans, usage stats and feedback (app side)
- `admin.html`, `admin.js`, `admin.css` — the admin control panel
- `firestore.rules`, `firebase.json` — security rules and hosting config

## Models
1. **Quin** — Groq (free tier, fast open models)
2. **Winz** — Google Gemini API (free tier)
3. **Broz** — OpenRouter free-model router

## Run
Serve the folder over http (Firebase needs it). For local development run a simple static server from this folder:
```bash
python -m http.server 8000
```
Then visit `http://localhost:8000`.

## API keys and admin panel (v20)
API keys are **no longer entered in the app**. The chat app has no key boxes, no `config.js`, and nothing is saved in the visitor's browser. Everything is controlled from **`admin.html`** and stored in Firebase (Firestore project `orbit-ai-531fa`):

- `config/keys` — the API keys, a list per provider (Quin/Groq, Winz/Gemini, Broz/OpenRouter, Hugging Face, Pollinations, AI Horde)
- `config/app` — everything else: models on/off, names and model ids, features, limits, extra AI instructions, Winz safety filters, branding and welcome text, announcement banner, maintenance mode
- `admins/<uid>` — who may use the admin page
- `users/<uid>`, `users/<uid>/chats/*` — accounts and private cloud chats
- `stats/<day>`, `feedback/*` — usage counters and 👍/👎 ratings

Changes apply to every open copy of the app within a few seconds.

### One-time setup
1. Firebase console → **Firestore Database** → create the database.
2. **Rules** tab → paste the contents of `firestore.rules` → **Publish**.
3. **Authentication** → Sign-in method → enable **Google** (and/or Email/Password). Make sure your hosting domain is under Authorized domains.
4. Host the folder over http(s): `firebase deploy` (a `firebase.json` is included) or locally `python -m http.server 8000`. Sign-in does not work from a `file://` page.
5. Open `admin.html`, sign in, copy the UID it shows, and create the document `admins/<that UID>` in Firestore (any field, e.g. `email`). Press "check again".
6. In the admin page → **API keys**, paste your keys and press Save. Use the **Test** buttons to check them.

### What's new in v21
**1. Several keys per provider.** In admin → API keys, put one key per line. Requests are spread across the keys, and when a key hits its rate limit (429) or is rejected (401/403) the next key takes over for the rest of that minute (limit) or ten minutes (rejected). Single-key setups work exactly as before.

**2. Accounts, cloud chats, limits and bans.**
- Users can sign in with Google or email and password (button in the sidebar). Signed-in chats sync live across devices; chats made as a guest are uploaded on first sign-in. On sign-out the device's copy is cleared.
- Chats are stored at `users/<uid>/chats` and **only the owner can read them**, not even admins.
- Admin → Features & limits: *Require sign-in*, which sign-in methods to offer, messages per day per user, and messages per day for guests.
- Admin → Users: see everyone, suspend or reinstate (with a message the user sees), and set a personal daily limit.
- Turn on Authentication → Google and/or Email/Password in the Firebase console, and re-publish `firestore.rules` (it has new sections).

**3. Usage and feedback.**
- Admin → Usage: messages per day, active users, success rate, fallbacks, key switches, and per-model answers, failures, average speed and 👍/👎.
- Signed-in users see 👍 / 👎 under answers. Admin → Feedback lists them with the question and the start of the answer, so you can see where a model needs work.
- Only signed-in users are counted. Turn on *Require sign-in* for complete numbers.

**Limits of a browser-only app (please read).** Bans, daily limits and statistics are enforced by the app in the visitor's browser. They stop normal users and give you real numbers, but someone who edits the page or calls the AI providers directly with a key found in the network tab can bypass them. For hard enforcement, move the AI calls into a Cloud Function that checks the user's account before calling the provider.

### What's new in v22 — pictures in answers and a new chat design

- **Pictures in answers.** When a photo would help (a place, animal, food, person, product, science topic) the AI places one at the start or middle of its answer, with a caption and source link. Tap a picture to open it full size. Code, maths and chit-chat get none.
- **Where pictures come from.** Free by default: Wikipedia, Wikimedia Commons and Openverse. For real **Google Images**, open admin → API keys and add a *Google Custom Search* key, then admin → AI behaviour → *Pictures in answers* and paste your search engine ID (cx; create one at programmablesearchengine.google.com with image search on). Google gives 100 searches a day free; results are cached in each browser for a week, and the free sources are the automatic backup.
- **Controls.** Admin can switch pictures on or off, pick the source, pictures per spot and spots per answer. Users can turn them off in Settings.
- **New chat design.** Each model has its own colour (a rail beside its answers), answers are set in a reading serif, your messages are bubbles, action buttons appear on hover, chats in the sidebar are grouped by day, there is a jump-to-latest button, and the layout is wider on desktop and tuned for phones.

### Security note
The chat app still calls Groq/Gemini/OpenRouter directly from the browser, so any key the app can use is visible to a determined visitor (browser dev tools → Network). Admin-only writes and removing keys from the UI protect the keys from being *changed or listed in the interface*, not from being *seen by a visitor*. Use free-tier keys, set spend limits at each provider, and rotate keys in the admin page if one leaks. To truly hide keys, move the API calls into a Cloud Function and keep the keys server-side.

Providers: Groq https://console.groq.com/keys · Gemini https://aistudio.google.com/app/apikey · OpenRouter https://openrouter.ai/keys

## Image generation (Pixo)
- Pick **Pixo · Images** in the model menu and describe what you want, or type `/image your idea` while using any model.
- Pixo uses up to **3 free image engines** (keys are added in the admin page) and switches automatically when one hits its limit or is down (an engine that hit a limit is skipped for 10 minutes):
  1. **Hugging Face** (FLUX.1-schnell, fast, free monthly credits) — needs a free `hf_` token (admin page).
  2. **Pollinations** — needs a key from enter.pollinations.ai. Use a **secret `sk_` key**, because publishable `pk_` keys are often refused for image requests.
  3. **AI Horde** — works with no key as the last backup, but can queue for a minute or two.
- The older keyless Pollinations endpoint is not used: it returns a placeholder bee picture instead of your image.
- Images are saved in the browser with the chat. If browser storage fills up, the oldest picture data is dropped but the prompt stays.

## Attachments, voice and the image viewer
- **📎 Attach** (or paste / drag in) images, PDFs and text or code files, up to 5 per message. Photos are shrunk to 1600px first. Files are stored in the browser (IndexedDB) and are removed when you delete the chat.
- Text and code files are read by every model. **Images and PDFs are read by Winz (Gemini)** — Orbit switches to Winz automatically for those messages and needs a Winz key.
- **🎤 Mic** types what you say (Chrome, Edge, Safari; needs https or localhost). **🔊 Listen** reads a reply aloud. Settings has voice language, reading speed, auto-read and auto-send, so you can hold a spoken conversation.
- Tap any generated or attached image to open it full screen. Tap it again to zoom, then Download or Esc / ✕ to close.

## Slash commands and voice conversation
- Type `/` in the message box for a command menu (arrow keys + Enter, or tap). Built in: `/summarize`, `/translate <language>`, `/explain`, `/fix`, `/rewrite`, `/shorter`, `/continue`, `/image`, `/model <quin|winz|broz|pixo>`, `/voice`, `/new`, `/clear`, `/export` (download chat as Markdown) and `/help`.
- Users add their own in Settings → Slash commands (the admin can turn this off), one per line: `email = Write a polite professional email about: {{input}}`.
- **🎧 Voice conversation** (top bar, or `/voice`): a full-screen hands-free mode. Orb states: listening, thinking, speaking. Tap the orb to interrupt or to send what you just said. Say "stop" to end. Needs Chrome, Edge or Safari and https or localhost. Every spoken turn also appears in the chat.

## Coda — a free model for hard coding tasks
- Pick **Coda · Coding** in the model menu, type `/code your task`, or just ask a hard coding question: with "Auto-use Coda" on (Settings), Orbit sends complex coding messages (pasted code, errors and stack traces, algorithms, "implement…", refactoring) to Coda automatically and tells you.
- Coda is free and needs no extra key. It runs on the **Broz (OpenRouter) key**: Orbit looks up the free coding models that OpenRouter currently offers (these change often), tries the best ones in order, and shows which one answered next to the CODA label. If none are available it uses your **Quin (Groq) key** with the high-effort reasoning setting. If everything fails, the normal auto-fallback tries Winz, Quin or Broz.
- Free models have daily limits (OpenRouter free: about 50 requests per day, 1,000 with a $10 balance).
