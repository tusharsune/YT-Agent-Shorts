# Pegboard — handoff for Antigravity

You are taking over a finished front end and giving it a real Python backend and
real data. Read this whole file before writing anything. It is the single source
of truth for what Pegboard is, what already exists, what you must build, and the
rules you must follow while building it.

Open this folder (`pegboard-react/`) as the workspace root. Every path below is
relative to it.

---

## 0. First actions, in this order

1. Read this file completely.
2. Read the code listed in section 3. Do not skim: the UI has specific behaviors
   (section 4) that the backend must preserve.
3. Run `python --version`, `node --version`, `npm --version` and report them.
   The user is on **Windows 10** (PowerShell and Git Bash). Use `pathlib`, never
   hard-code `/` or `\`.
4. **Restate the project back in your own words** (what it is, who it is for,
   what this phase delivers) and wait for the user to confirm. Do not write code
   before they confirm.
5. Then work through the phases in section 10, one at a time, pausing for the
   user's sign-off between phases. Never start the next phase on your own.

---

## 1. What Pegboard is

Pegboard is a local, single-user web dashboard for a solo creator who produces
YouTube Shorts (cube and puzzle content plus universal, emotional short stories).

A 30–45 second Short needs 10–15+ pieces of media: scene **images**, **video**
clips and **voice** stems. The creator generates all of it **by hand** in
Google's consumer apps (Gemini app, AI Studio, Flow), because their Google AI Pro
subscription covers those apps but does **not** cover API calls.

**Pegboard does not generate media.** It is the tracking and orchestration layer:

- it queues every prompt that still needs media,
- lets the creator copy a prompt, generate elsewhere, and upload the result back
  (one file at a time, or a zip matched by filename),
- tracks each episode through its stages,
- schedules publish dates,
- and emails the creator when new prompts are waiting.

Ideas, scripts, hook scoring, SEO and packaging are produced by the creator
chatting with their coding agent. Those agents **write files into the episode
folders** (section 6). The dashboard only reads and displays them. **Never add a
"generate" button that calls an AI model.**

### Hard rules about cost and scope
- **No paid API calls for media generation, ever.** This is a deliberate decision,
  not a limitation to work around.
- Notifications are **plain SMTP email**. Not a chat bot, not push.
- **Out of scope for now** (leave clean extension points, build nothing):
  YouTube OAuth and auto-publishing, the video assembly/rendering engine, and
  user accounts or login.

---

## 2. The finished front end (do not redesign it)

Vite 8 + React 19 + React Router 7 (`BrowserRouter`), plain JavaScript, plain CSS.
No UI libraries, no state libraries. The user has approved the look and the
motion. **Your job is data, not design.**

### Routes
| Path | Screen |
|---|---|
| `/welcome` | Landing page. Heavy motion lives here and **only** here. Leave it alone. |
| `/home` | Overview: pending prompts, episodes in progress, next publish date |
| `/queue` | Prompt queue: copy, upload one file, upload a zip, batch export |
| `/episodes` | One module per Short with an 8-stage progress strip |
| `/library` | Searchable, sortable table of every fulfilled file |
| `/scripts` | Episode list plus script viewer with hook-strength meter |
| `/calendar` | Month view, assign publish dates, "Schedule all" |
| `/publish` | What has gone live, plus "Next up" |
| `/settings` | Voice profile editor, email notification config |
| `/reference` | A demo of the original interaction-lab page. Not part of the product. |

`/` and unknown paths redirect to `/home`.

### The 8 stages (array index = `stage` value)
`0 Idea`, `1 Script`, `2 Voice direction`, `3 Packaged`, `4 Media pending`,
`5 Assembled`, `6 Scheduled`, `7 Published`

### Design system (keep exactly)
- Palette: sage `#F1F4F2` (background), pine `#1B2E28` (ink), coral `#FF5D3B`
  (actions), teal `#1FB6A6` (done), sun `#FFC53D` (pending), paper `#FFFFFF` /
  `#F8FAF8` (surfaces). Defined as CSS custom properties in
  `src/styles/dashboard.css`. Reuse them, never hard-code new colors.
- Type: Sora (self-hosted in `public/fonts/`) for headings; `system-ui` for body.
- **Light only. No dark mode. No blur or glass effects anywhere.**
- Status is shown by a **colored left-edge bar** on rows, not badges. Corners are
  small, borders are thin, there are no soft drop shadows on the dashboard.
- Contrast: pine text on coral buttons (4.69:1). **Never white on coral.** Coral is
  a fill or bar, never text on the sage background.
- Focus ring: 2px pine, 2px offset. Keep `:focus-visible` everywhere.
- `prefers-reduced-motion` must always work (there is a global override at the end
  of `dashboard.css`).

### Motion rules (the dashboard is calm on purpose)
- **Nothing animates because a screen loaded.** Motion fires only on a real action.
- The approved action-driven moments: the **pegging** drop when a prompt is
  fulfilled, the calendar **chip settle** when a date is assigned, the hook-meter
  **grow** when a script is picked, and the row bar widening on hover or focus.
- **Do not add**: count-up numbers on Home, skeleton shimmer loaders, page
  transitions, confetti, or hover lifts on cards.
- Loading states must be plain static text, no shimmer.

### Writing and layout guardrails
Avoid ALL-CAPS labels, numbered badges on non-sequences, arrows tacked onto links,
middle-dot meta text, and identical rounded cards with soft shadows. Sentence case
everywhere. If you are about to add something that breaks these, ask first.

---

## 3. Code map: read these before coding

```
src/main.jsx, src/App.jsx          routes
src/state/PegboardContext.jsx      THE seam you will replace: reducer + view state
src/data/mock.js                   the mock episodes, prompts and voice profile
src/lib/constants.js               STAGES, EXT, ROUTES, generatedFileName()
src/lib/dates.js                   TODAY (a fixed mock date), date helpers
src/lib/settle.js                  calendar stagger cap (see section 4)
src/layouts/DashboardLayout.jsx    rail, nav badge, route-change focus + title
src/pages/dashboard/*.jsx          the 8 screens
src/components/                    ZipReceipt, ExportPreview, StageStrip, Status, PageHead
src/styles/*.css                   dashboard.css, welcome.css, reference.css
```

Each route injects only its own stylesheet (`?inline` import rendered as a
`<style>` tag in its layout) because the three stylesheets share class names. Do
not merge them or convert them to CSS-in-JS.

---

## 4. Behaviors the backend must preserve

These are easy to break. Each one is covered by the UI today.

1. **A fulfilled row stays visible.** On the Prompt queue, rows shown are a
   *snapshot of ids* taken when the screen opens or the filter changes. Fulfilling
   a prompt does **not** re-run the filter, so the row stays and its peg can drop.
   After wiring the API, keep this: update the prompt's data in place, do not
   re-fetch-and-refilter the visible list.
2. **Pegging is the signature interaction.** Row gets `is-done` and `is-pegging`
   at once, with a per-row `--d` delay. Zip uploads stagger rows 80 ms apart.
3. **Episode auto-advance.** When the last pending prompt of an episode is
   fulfilled and it is at stage 4, it moves to stage 5 and the queue shows a
   success line ("Ep N has everything it needs and moved to Assembled.") with a
   "Schedule it" link.
4. **Zip receipt.** After a zip: each matched file listed against its scene and
   type, plus any unmatched file with its reason. The mock invents one unmatched
   file. **Real matching replaces it** (section 7).
5. **Batch export** is per episode. Its text format is fixed by `exportText()` in
   `PromptQueue.jsx`: header lines, then `Scene N (type)` followed by the prompt.
   The API should return exactly that text so the preview and the download match.
6. **Calendar.** One episode per day. Past days are not assignable. "Schedule all"
   gives each assembled-but-unscheduled episode the next free day starting
   tomorrow. Only up to **4** chips animate (`settle.js`); beyond that they just
   appear. Do not loosen that cap.
7. **Library** sorts by type, file, episode or date (default newest first), filters
   by episode and by last 7 or 30 days, and searches filename **and** prompt text.
8. **Settings dot.** An unsaved voice-profile edit shows a dot on "Save profile";
   saving clears it. Saving must really persist now.
9. **View state survives route changes** (queue filter, library sort, calendar
   month, selected script). Keep that in `ui` state; only the *data* moves to the API.
10. **Dates** are plain `YYYY-MM-DD` strings in local time. No timezone suffixes.

---

## 5. Target architecture

```
Browser (React, Vite)  <-- /api, /media -->  FastAPI (Python)  <-->  files on disk
```

- **Backend:** FastAPI served by uvicorn, bound to **127.0.0.1 only**.
- **Storage:** plain files, **one folder per episode**. **No database, no ORM, no
  single flat JSON file.** (This was a deliberate decision by the user.)
- **Dev:** two terminals. Vite on `5173` proxies `/api` and `/media` to the backend
  on `8000` (add `server.proxy` to `vite.config.js`). No CORS configuration needed.
- **Prod-ish:** `npm run build`, then FastAPI serves `dist/` and falls back to
  `index.html` for client routes (`BrowserRouter` needs this).

### Backend layout (create `backend/`)
```
backend/
  requirements.txt
  .env.example            (committed; real .env is NOT)
  app/
    main.py               app factory, static mounts, SPA fallback
    config.py             settings from env (data dir, SMTP, dry-run flag)
    models.py             pydantic models (the API contract)
    storage.py            read/write episode folders, atomic writes, locking
    matching.py           zip filename matching (section 7)
    exporting.py          batch export text
    notify.py             SMTP email
    scheduling.py         schedule + schedule-all rules
    routes/               episodes.py, prompts.py, library.py, calendar.py, settings.py
    seed.py               turns src/data/mock.js into real folders (section 10, phase A)
  tests/                  pytest
```

### Dependencies: flag before adding
Allowed without asking: `fastapi`, `uvicorn`, `pydantic`, `python-multipart`
(needed for uploads), and the standard library (`zipfile`, `smtplib`, `pathlib`,
`json`, `re`, `email`). Use **stdlib `smtplib`** for email; do not add an email
library.
`pytest` and `httpx` are allowed as dev-only test dependencies.
**Anything else: stop and ask, naming the library and the exact trade-off.** The
same rule applies to the front end: no new npm dependency (no react-query, axios,
zustand, etc.) without flagging it first. Use `fetch`.

---

## 6. Data on disk

Default data root: `<project>/data/` (configurable through `PEGBOARD_DATA_DIR`).
Add `data/`, `backend/.env` and `backend/.venv/` to `.gitignore`.

```
data/
  settings/
    voice_profile.md
    notifications.json        non-secret config only (host, port, from, to, enabled)
  episodes/
    001-the-cube-that-solves-itself/        folder name = zero-padded id + slug
      meta.json
      script.json
      prompts.json
      media/
        ep01_s01_image.png
        ep01_s01_voice.wav
      renders/                (reserved: future assembly output)
```

### `meta.json`
```json
{
  "schema": 1,
  "id": 1,
  "title": "The cube that solves itself",
  "stage": 4,
  "publishDate": null,
  "publishedAt": null,
  "youtubeUrl": null,
  "createdAt": "2026-11-01"
}
```
`stage` is an integer 0–7. `publishDate` is `YYYY-MM-DD` or null.

### `script.json` (written by the creator's chat agent)
```json
{
  "schema": 1,
  "hook": { "score": 8.6, "note": "Strong curiosity gap in the first line." },
  "scenes": [
    { "line": "Nobody taught this cube how to solve itself.",
      "visual": "Macro shot, scrambled cube on a worn desk.",
      "voice": "Calm, close-mic, slightly amused." }
  ]
}
```

### `prompts.json` (written by the creator's chat agent)
```json
{
  "schema": 1,
  "prompts": [
    { "id": "ep01-s01-image", "scene": 1, "type": "image",
      "text": "Macro shot of a scrambled 3x3 cube ...",
      "status": "pending", "file": null, "fulfilledAt": null, "originalName": null }
  ]
}
```
- `type` is `image`, `video` or `voice`. `status` is `pending` or `fulfilled`.
- Prompt ids are stable strings (`epNN-sNN-type`). The mock uses sequential
  integers; the API should expose the string id and the UI should switch to it
  (it is only used as a React key and a lookup).
- Canonical stored filename is **`epNN_sNN_type.ext`** (e.g. `ep01_s03_image.png`).
  Always store under the canonical name and keep what the user actually uploaded in
  `originalName`. Never trust an uploaded filename for a path.

### Rules for storage code
- **Atomic writes:** write to a temp file in the same folder, then `os.replace`.
- **Locking:** one `threading.Lock` per episode around read-modify-write.
- **Path safety:** every path is built from a validated episode id and a fixed
  filename pattern. Reject anything containing `..`, drive letters or separators.
- New episode folders dropped in by the creator's tools must be picked up on the
  next read. There is no index to rebuild.

---

## 7. Zip and upload matching (the real logic)

The mock currently fulfils everything visible and invents an unmatched file. Replace
it with real matching in `matching.py`.

**Filename pattern:** `ep<NN>_s<NN>_<type>.<ext>`, case-insensitive. Be tolerant of
`ep1_s3_image`, `Ep01-S03-Image`, and a leading folder name inside the zip. Extract
`(episode, scene, type)` and match to a prompt that is currently `pending`.

**Allowed extensions:** image `png jpg jpeg webp`; video `mp4 mov webm`;
voice `wav mp3 m4a`. The extension must agree with the type.

**Outcomes per file in the zip**
- `matched`: found a pending prompt. Save as the canonical name, mark `fulfilled`.
- `unmatched`: give a human reason, for example "No scene or type in the filename",
  "No pending prompt for scene 3 image", "Already fulfilled", "Unsupported file type".
  Unmatched files are **not saved** and the user is told to upload that one on its row.

**Return the receipt** the UI already renders:
```json
{ "zip": "bundle.zip",
  "matched":   [{ "id": "ep01-s01-image", "scene": 1, "type": "image", "ep": 1, "file": "ep01_s01_image.png" }],
  "unmatched": [{ "name": "ep01_cover.png", "reason": "No scene or type in the filename" }] }
```

**Safety (non-negotiable):** guard against zip-slip (never extract by member name;
read members to memory or a temp dir and write only canonical names), cap total
uncompressed size and member count (zip bombs), ignore directories and `__MACOSX`,
and cap single-upload size. Return clear 4xx errors, never a stack trace.

**Single-file upload** to a specific prompt: the user chose the prompt, so skip the
filename match, but still validate extension against the prompt's type.

After any fulfilment, if the episode is at stage 4 and has no pending prompts left,
set stage 5 (section 4, behavior 3) and tell the client it advanced.

---

## 8. API contract

JSON in and out. Dates are `YYYY-MM-DD`. Errors are `{ "detail": "..." }` with a
proper status code. Keep field names stable; the UI reads these directly.

| Method and path | Purpose |
|---|---|
| `GET /api/meta` | `{ today }`. Replaces the hard-coded `TODAY` in `src/lib/dates.js`. |
| `GET /api/overview` | `{ pendingPrompts, inProgress, live, nextPublish }` (derived) |
| `GET /api/episodes` | All episodes: `id, slug, title, stage, date, hook, pendingCount` |
| `GET /api/episodes/{id}` | One episode with `script` scenes |
| `GET /api/prompts?status=&episode=` | Prompts with `ep, scene, type, text, status, file, date` |
| `POST /api/prompts/{promptId}/fulfil` | multipart `file`; returns the updated prompt and `episodeAdvanced` |
| `POST /api/episodes/{id}/fulfil-zip` | multipart `file`; returns the receipt (section 7) and `episodeAdvanced` |
| `GET /api/episodes/{id}/export` | `text/plain`, the exact batch-export text |
| `GET /api/library?q=&episode=&range=&sort=&dir=` | Fulfilled files |
| `GET /media/{episodeId}/{filename}` | Serves a media file (path-safe) |
| `PUT /api/episodes/{id}/schedule` | `{ date }` or `{ date: null }` to clear; enforces one per day, not in the past |
| `POST /api/schedule/all` | Applies the next-free-days rule; returns the assignments |
| `PATCH /api/episodes/{id}` | Limited: `stage`, `youtubeUrl`, `publishedAt` (manual "mark published") |
| `GET /api/publish-log` | Published episodes, newest first |
| `GET` / `PUT /api/settings/voice-profile` | `{ text }` |
| `GET` / `PUT /api/settings/notifications` | Non-secret config. Never returns the password. |
| `POST /api/settings/notifications/test` | Sends a test email (respects dry-run) |

**Stage rules**
- 0 to 3 are set by the creator's tools writing files, not by buttons. The API may
  *derive* a minimum stage from which files exist (script present means at least 1,
  and so on), but never lower one that is already higher.
- 4 to 5 is automatic (section 7).
- 5 to 6 happens when a date is assigned. Clearing the date at stage 6 returns to 5.
- 6 to 7 is a manual "mark published" for now (YouTube automation is a later phase).

---

## 9. Email notifications (SMTP)

- Settings come from `backend/.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
  `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_TO`, `SMTP_STARTTLS`) and the non-secret
  `notifications.json`. **The password lives only in `.env`.** Never write it to the
  data folder, never log it, never return it from the API, never commit it.
- Trigger: when an episode gains new `pending` prompts (a new or changed
  `prompts.json`), send **one** email per episode listing how many prompts are
  waiting. Do not send on every read. Remember what was already announced (store
  a `notifiedPrompts` list in the episode's `meta.json`).
- Respect the "Email me when new prompts are ready" setting.
- `NOTIFY_DRY_RUN=true` logs what would be sent instead of sending. Tests and the
  seed script **must** run dry. Never email during development without the user
  saying so.
- If SMTP is not configured, the Settings screen already says "Not connected".
  Keep that true and honest.

---

## 10. Work plan (one phase at a time, sign-off between each)

For every phase: say what you will change, change only that, run it, show proof,
then stop and wait for the user.

**A. Backend scaffold and seed**
- Create `backend/`, a virtualenv, `requirements.txt`, `.env.example`, `main.py`.
- `seed.py` converts `src/data/mock.js` into real episode folders under `data/`
  (including empty placeholder media for the fulfilled prompts).
- Read-only endpoints: `meta`, `overview`, `episodes`, `episodes/{id}`, `prompts`.
- Done when: `uvicorn` starts, the endpoints return the seeded data, tests pass.

**B. Front end reads from the API**
- Add `src/api/client.js` (a thin `fetch` wrapper). Replace the reducer's initial
  data in `PegboardContext.jsx` with data loaded from the API. Add the Vite proxy.
- Replace `TODAY` with the value from `/api/meta`.
- Plain-text loading and error lines only. No shimmer.
- Done when: every screen looks **pixel-identical** to before with the seeded data.
  Compare screenshots at 1440x900 against the pre-change UI.

**C. Real fulfilment**
- Single upload and zip upload through the API with real matching and real files.
- Keep behaviors 1, 2, 3 and 4 from section 4 intact.
- Done when: real files land in `media/`, `prompts.json` updates, the receipt shows
  real matched and unmatched rows, and the episode advances.

**D. Export, library, media serving**
- Batch export from the API. Library from the API. Serve media safely.

**E. Calendar, schedule, publish log**
- Real scheduling rules, Schedule all, manual "mark published".

**F. Settings and SMTP**
- Persist the voice profile. Notification settings and test email, dry-run first.

**G. Hardening**
- pytest coverage for matching, zip safety, path safety, scheduling and stage rules.
- A short `README` with exact run commands for Windows.

---

## 11. How to verify your work

- Backend: `pytest` green; hit each endpoint and show real output.
- Front end: `npm run build` must succeed. Run the app, click the real flows
  (single upload, zip, export, schedule, save settings) and report what happened.
- Never claim something works without running it. If you could not verify a step,
  say so plainly.
- When the UI must stay identical, prove it with screenshots, not by assertion.

---

## 12. Working rules (apply to everything)

1. **Do not run git commands or touch GitHub** unless the user asks. No commits,
   no pushes, no repository checks.
2. **Ask before adding any dependency**, Python or npm, naming the trade-off.
3. **Ask before deleting** anything you did not create in this session. Look at the
   target first and say what it is.
4. If you spot a small improvement that was not asked for, **flag it and wait**
   instead of adding it.
5. Do not redesign, restyle or add motion. If a needed new UI state (an error line,
   an empty state) is unavoidable, keep it static and in the existing style, and
   tell the user.
6. Secrets (SMTP password) never leave `backend/.env`. Do not paste them into chat.
7. The app is single-user and local. Keep the server bound to `127.0.0.1`.
8. Prefer small, readable code over clever code. The user directs a coding agent but
   is not a professional developer, so explain what you did in plain language.

---

## 13. Questions to ask the user before Phase A

Ask these in one short message, only if not already answered:
1. Where should the `data/` folder live (default `<project>/data`)?
2. Which Python version is installed, and should you create `backend/.venv`?
3. Is the canonical filename `epNN_sNN_type.ext` right for how they name files?
4. Which email provider will they use for SMTP (so you know the host and port)?

---

## 14. Glossary
- **Episode / Short:** one video, one folder under `data/episodes/`.
- **Prompt:** one piece of media still needed (image, video or voice) for a scene.
- **Fulfil:** attach the generated file to its prompt. In the UI this is "pegging".
- **Peg:** the round marker that drops into a hole when a prompt is fulfilled.
- **Stage:** where an episode is, 0 to 7.
- **Chat agent:** the creator's own coding assistant that writes scripts and prompt
  lists into episode folders. It is not part of this app.
