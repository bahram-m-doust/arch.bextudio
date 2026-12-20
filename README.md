# Bextudio Studio

Spatial-experience design process (10 phases, 7 human gates) for any brand,
with your own interface and one OpenRouter key.

```
bextudio-studio/
├── backend/    API: TypeScript on Node.js, no packages to install
├── frontend/   Web app: static server + browser modules, no packages to install
└── start.mjs   starts both
```

## Run

Needs **Node.js 22.18 or newer** (it runs the TypeScript files directly). There is no `npm install`.

1. Open `backend/.env` and put your key in `OPENROUTER_API_KEY=`. Set `OPENROUTER_MODEL` to a model id from openrouter.ai/models.
2. `node start.mjs`
3. Open http://localhost:3000 and sign in with `admin@example.com` / `dev-admin-password` (from `backend/.env`; development only).

With an empty key the app runs in **mock mode**: every phase works with fixed sample output and no network call. The top bar shows which mode is active.

First steps in the app: Brands → new brand → import the brand's knowledge → Users → add a designer and a client for the brand → Projects → new project → run the phases.

## What was checked, and what was not

| Check | Result |
|---|---|
| Backend tests (`cd backend && npm test`): takeoff against 12 reference scenarios, list-query engine, tokens, env, OpenRouter client against a fake server, and an end-to-end run of the API | 53 pass |
| Frontend tests (`cd frontend && npm test`) | 6 pass |
| Real browser run (headless Chromium) through sign-in, brand, knowledge import, users, skills, brand sign-in page, all 10 phases and 7 gates, staleness, narrow screen | 18 steps pass, no console errors |
| **A real OpenRouter call** | **Not done.** The build machine had no network. The client is tested against a simulated server only. Expect to adjust `OPENROUTER_MODEL`; if a model returns badly shaped output the app says so and nothing is saved. |

## How it works

- **Brand sign-in.** Each brand has its own address, `/b/<slug>/login`, with its name and colour. Only that brand's users (and platform admins) can sign in there. A brand user sees only that brand's data.
- **Roles.** `admin` (platform: all brands, general skills), `brand_admin` (one brand: knowledge, users), `designer` (runs phases), `client` (approves gates).
- **General skills.** Eight skills, one per AI phase, written once in the admin panel and used by every brand. Editing one raises its version and marks outputs made with the old text as stale.
- **Brand knowledge.** Documents per brand, numbered K1, K2, … Import a folder (for example a brand plugin's folder) or text files, or write documents by hand. Text formats only: md, txt, json, csv, yaml, html. PDF, images and archives are skipped and reported.
- **Full read.** Every AI phase receives the brand's instructions and **all** of its knowledge documents. If that is larger than `LLM_MAX_CONTEXT_CHARS`, nothing is sent and the app says why; knowledge is never cut silently.
- **Numbers come from code.** The model proposes booth parameters; code clamps them, then computes takeoff and estimate. Rates are the demo's sample rates, not market prices.
- **Gates and staleness.** A gated phase unlocks the next one only when approved. Every output remembers what it was made from; changing the brief, the knowledge, a skill or an earlier phase marks everything downstream as needing a rerun, and a stale output cannot be approved.

## Backend

```
backend/
├── .env  sample.env  production.env
├── src/
│   ├── main.ts, app.ts
│   ├── config/env.ts          env file per NODE_ENV, validation
│   ├── common/                server (guards, CORS, rate limit, envelope, error filter),
│   │                          roles, access (brand isolation), validate, errors, db
│   ├── helpers/               token (sign/verify/extract), password, response, list-query
│   ├── modules/               auth, brands (+knowledge), admin (users, skills), projects
│   └── studio/                phases, engine, skills, llm (OpenRouter), mock-llm, takeoff
└── test/
```

- **Auth guard.** A route declares access in one option: `auth: 'public' | 'user' | ['admin', …]`. The guard verifies the JWT and puts `user`, `userId` and `role` on the request context. (Plain Node cannot run TypeScript decorators, so this is an option instead of `@Decorator`.)
- **Tokens.** Access token: 15 minutes, `Authorization: Bearer`. Refresh token: httpOnly cookie, rotated on every use; replaying an old one ends all of that user's sessions.
- **Environment.** `NODE_ENV=production` reads `production.env`, otherwise `.env`. Production refuses to start with a `CHANGE_ME` value, equal secrets, an insecure cookie or `*` in CORS.
- **Rate limit and CORS.** Per-IP limit on everything, a stricter one on sign-in and on running phases; only origins in `CORS_ORIGINS`.
- **One response shape**, for success and error:

```json
{ "success": true, "statusCode": 200, "message": "OK", "data": [],
  "error": null,
  "meta": { "requestId": "…", "timestamp": "…", "path": "/api/v1/projects", "method": "GET", "durationMs": 3,
            "pagination": { "page": 1, "limit": 20, "totalItems": 7, "totalPages": 1, "hasNextPage": false, "hasPreviousPage": false },
            "sort": [{ "field": "updatedAt", "direction": "desc" }], "filters": [], "search": null } }
```

  On an error `success` is false, `data` is null, `error` is `{ code, details[] }` and `meta.pagination` is null.
- **Filters, sort, pagination.** `?page=1&limit=20&sort=-updatedAt,name&search=expo&filter[status]=active&filter[createdAt][gte]=2026-01-01`. Operators: `eq ne gt gte lt lte in nin contains startsWith endsWith isNull`. Each list declares the fields it exposes; the commented sample is at the top of `src/modules/projects.ts`.

## Frontend

```
frontend/
├── .env  .env.production  sample.env     PUBLIC_ values only, sent to the browser
├── server.ts                             static server, /config.js from the env file
└── public/
    ├── styles.css                        Bextudio design tokens and ds-* classes
    └── js/
        ├── app.js                        routes, guards, shell with the page outlet
        ├── api.js                        the JWT handling
        ├── helpers.js, dom.js
        └── pages/                        login, projects, brands, admin, list
```

- **Guard on the layout.** `app.js` lists every route with its access. Protected routes render inside the shell, whose content area is the outlet.
- **`api.js`** keeps the access token in memory only, refreshes it before expiry and once after a 401, shares one refresh between parallel calls, and unwraps the response shape.
- **Design.** Colours, type and card shapes follow the Bextudio design system files. Button backgrounds use the darker primary so white text is readable. The interface is Persian, right to left.

## Limits

- **Storage is one JSON file** (`backend/data/db.json`). Right for one server; replace `common/db.ts` with a database before scaling out. Rate-limit counters are in memory.
- **Not built:** PDF knowledge extraction, 3D model, image generation (phase 5 produces image prompts as text), prices from Iranian websites.
- **Takeoff shape is the demo's booth type** (platform, header, columns, counter, product wall, meeting room, storage). Other booth types need their own formulas.
- **Frameworks.** This build uses neither NestJS nor Next.js: they could not be installed on the build machine, and the requirement was that it must run. Folder roles (config, helpers, guards, modules) match the earlier NestJS/Next.js skeleton, so moving over is mechanical.
- **Before production:** fill `backend/production.env`, set `frontend/.env.production`, serve both over HTTPS behind a reverse proxy, back up `backend/data/`.

## فرم بریف، خروجی‌های خوانا و تصویر اتود

- **فرم بریف** در اولین برگهٔ هر پروژه است. تعریف فرم در `backend/src/studio/brief-form.ts` است و رابط کاربری آن را از `GET /system` می‌گیرد؛ برای افزودن یا حذف یک فیلد فقط همان فایل را تغییر دهید.
- ابعاد، ارتفاع، موقعیت غرفه و تجهیزاتِ فرم مستقیم وارد متره می‌شوند و پیشنهاد مدل آن‌ها را عوض نمی‌کند.
- هر فاز نمای مخصوص خود را دارد (`frontend/public/js/pages/views.js`).
- **تصویر اتود**: در `backend/.env` (روی سرور `backend/production.env`) مقدار `OPENROUTER_IMAGE_MODEL` را برابر شناسهٔ یکی از مدل‌های تصویر OpenRouter بگذارید (فهرست: https://openrouter.ai/models?output_modalities=image). اگر خالی باشد، دکمهٔ «ساخت تصویر» نمایش داده نمی‌شود و بقیهٔ برنامه کار می‌کند. تصویرها در `backend/data/images` ذخیره می‌شوند.
