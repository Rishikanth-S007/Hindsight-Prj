# Shadow Architect

Shadow Architect reviews pull requests against your team's own history. When a PR touches code that has caused an incident, a hotfix or a hard decision before, it comments on the PR with what happened and the safer path, pointing at the exact file and line.

It is a small Node and Express service with a plain HTML dashboard. It works with nothing configured (local matching on sample data), and gets more capable as you connect GitHub, Groq and Hindsight.

**Live preview:** the dashboard also runs on bundled sample data at `/?preview=1`, with no server needed. Everything in it is fictional and labelled as sample data.

## How it works

1. **Memories.** A memory is a past incident, hotfix, architecture decision or "won't fix", tied to files and (optionally) function names, with a resolution.
2. **A PR is opened or updated.** GitHub sends a signed webhook. The server fetches the changed files and diff hunks.
3. **Matching is local and deterministic.** A memory is surfaced only when something concrete ties it to the change: the file path, a directory it covers, or a function it names that appears in the changed lines or the hunk's enclosing function. Nothing is surfaced on severity alone. Six standing rules (auth, payment retries, production config, rate limiting, migrations, secrets) are checked the same way.
4. **One comment per PR.** The comment lists the matches with file and line, and is edited on later pushes instead of posting a new one each time.
5. **Optional extras, never the verdict.** Groq can write a short labelled summary. Hindsight can add a labelled reflection. Neither can change severity, and if either is down the comment is still posted without it.
6. **Learning loop.** When a revert, hotfix or incident-fix PR is merged, it is added to a **Candidates** queue. A person checks it, writes the resolution and approves it, and only then does it become a memory.

If GitHub cannot return the files, nothing is posted and the failure is recorded. The app never says a change "looks safe" when it could not check.

## Quick start (local, nothing to configure)

Needs Node 18 or newer.

```bash
git clone https://github.com/Rishikanth-S007/Hindsight-Prj.git
cd Hindsight-Prj
npm install
cp .env.example .env
DEMO_MODE=1 npm start
```

Open `http://localhost:3000`. `DEMO_MODE=1` loads 12 fictional sample memories in memory only (nothing is written to disk). Without it, the memory bank starts empty until you add memories. `npm run seed` writes the sample set to `data/memories.json` if you want it saved.

Three tabs plus a queue:

- **Reviews:** each reviewed PR, with margin notes tied to diff lines.
- **Candidates:** merged reverts, hotfixes and incident fixes waiting for you.
- **Memory bank:** every memory, as a list or a folder map.
- **Status:** what is connected right now. Secrets are never shown.

## Modes

| Mode | What you set | What happens |
| --- | --- | --- |
| Local-only (default) | nothing | Matching on local memories. No network calls except GitHub if configured. |
| + GitHub | `GITHUB_WEBHOOK_SECRET`, `GITHUB_TOKEN` | Reviews real PRs and posts the comment. |
| + Groq | `GROQ_API_KEY` | A short labelled summary above the rules and history. |
| + Hindsight | `HINDSIGHT_API_KEY`, `HINDSIGHT_BANK_ID` | Approved memories are also sent to Hindsight, and strong matches can get a labelled reflection built from them. |

Hindsight Cloud has no permanent free tier, so it stays off until you set both values. The Status tab always says plainly which of these are on.

**Where memories live.** Your memories are kept in `data/memories.json` (`DATA_DIR`), and that file is the source of truth. Hindsight is write-only context for reflections: when it retains text, a model extracts facts from it and the original is not kept, so the app cannot read its own memories back from Hindsight. On a host with a temporary disk, mount a persistent volume for `DATA_DIR` or approved memories are lost on redeploy, and back the file up.

## Configuration

Copy `.env.example` to `.env`. Placeholders count as unset.

| Variable | Purpose |
| --- | --- |
| `PORT` | Port to listen on (default 3000). |
| `DATA_DIR` | Where `memories.json`, `reviews.json` and `candidates.json` live (default `./data`). |
| `DEMO_MODE` | `1` loads the fictional sample memories in memory. |
| `GITHUB_WEBHOOK_SECRET` | Required to accept webhooks. Without it every webhook is rejected. |
| `GITHUB_TOKEN` | Used to read PR files and post the comment. Needs permission to read pull requests and write comments. |
| `GITHUB_OWNER`, `GITHUB_REPO` | If both are set, only that repository is reviewed. |
| `WEBHOOK_CONCURRENCY` | PRs processed at once (default 2). |
| `GROQ_API_KEY`, `GROQ_MODEL` | Summaries. Default model `openai/gpt-oss-120b`. |
| `GROQ_DAILY_CAP`, `GROQ_MAX_INPUT_TOKENS`, `GROQ_MAX_OUTPUT_TOKENS`, `GROQ_TIMEOUT_MS`, `GROQ_MAX_WAIT_MS` | Keep calls inside Groq's small free tier. `GROQ_DAILY_CAP=0` turns Groq off. |
| `HINDSIGHT_API_KEY`, `HINDSIGHT_BANK_ID` | Connect Hindsight. `HINDSIGHT_PIPELINE_ID` is still accepted as the old name of the bank ID. |
| `HINDSIGHT_BASE_URL` | Default `https://api.hindsight.ai`. Change it for a self-hosted server. |
| `HINDSIGHT_REFLECT`, `HINDSIGHT_REFLECT_DAILY_CAP`, `HINDSIGHT_REFLECT_BUDGET` | Reflection is a billed call, so it runs only for a strong local match, once per PR commit, up to the daily cap (default 10). |
| `ADMIN_TOKEN` | Needed to add memories and to approve or reject candidates. Use 16 or more random characters (`openssl rand -hex 24`). Without it those endpoints answer 503. |
| `TRUST_PROXY` | Number of reverse proxies in front of the server (Render: `1`). Needed so the wrong-token lockout sees real client addresses. |

## Connect GitHub

1. Expose the server (for local tries, `ngrok http 3000`).
2. In the repository: **Settings → Webhooks → Add webhook**.
3. Payload URL `https://<your-host>/webhook`, content type `application/json`, secret = your `GITHUB_WEBHOOK_SECRET`.
4. Events: **Pull requests** only.

The webhook checks the HMAC signature on the raw body, ignores repeated deliveries, restricts to your repository if you set one, and processes PRs through a bounded queue. Opened, updated, reopened and ready-for-review PRs are reviewed. A PR that is closed and merged may become a candidate. A PR closed without merging is ignored.

## The HTTP API

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | none | Liveness. |
| `GET /api/status` | none | What is connected (no secrets). |
| `GET /api/reviews` | none | Review records. |
| `GET /api/memories` | none | Memories. |
| `GET /api/candidates` | none | The approval queue. |
| `POST /api/memories` | `ADMIN_TOKEN` | Add a memory. |
| `POST /api/candidates/:id/approve` | `ADMIN_TOKEN` | Turn a candidate into a memory (body: `{"edits": {...}}`, resolution required). |
| `POST /api/candidates/:id/reject` | `ADMIN_TOKEN` | Reject a candidate (body: `{"reason": "..."}`). |
| `POST /webhook` | GitHub signature | PR events. |

Writes send `Authorization: Bearer <ADMIN_TOKEN>`. The token is compared in constant time, and ten wrong tokens in ten minutes from one address gets a 429.

### Read endpoints are public

`/api/reviews`, `/api/memories` and `/api/candidates` need no login. That is deliberate for a portfolio demo, where the data is fictional. **If you point this at a private repository, put authentication in front of the whole app** (a reverse proxy with basic auth, an access gateway, or a private network), because reviews and memories can contain file paths, PR titles and incident descriptions.

## Safety choices

- Secrets are redacted from diffs, PR text and memories before anything is stored or sent to an LLM, and memories containing secrets are refused.
- PR titles, bodies and diffs are treated as untrusted text in LLM prompts, and model output is stripped of links, images, HTML and @mentions. A summary that claims a change is safe is dropped.
- The dashboard puts server text on the page with `textContent` only, never HTML.
- Nothing becomes a memory automatically. A person writes the resolution and approves it.
- Sample data is always labelled, and is never written to disk as if it were real.

## Deploying

The real service is a long-running Node process. Any host that runs Node works (Render, Fly, a VM). Set `DATA_DIR` to a persistent volume if you want memories and reviews to survive restarts, set `TRUST_PROXY=1` behind a proxy, and set `ADMIN_TOKEN`.

For a portfolio preview with no backend, deploy this repository to Vercel as is. `vercel.json` serves `public/` as a static site (no install or build step), sends `/` to `/?preview=1`, and allows framing only from `https://rishikanth-s.vercel.app`. Any static host works: serve the `public/` folder. It opens on sample data at `/?preview=1`, and also falls back to sample data if it cannot reach a server. Regenerate the samples with `npm run fixtures` after changing the matcher or sample memories (a test fails if they are stale).

## Hindsight commands

```bash
npm run hindsight:check       # connection check; shows how many facts the bank holds
npm run hindsight:bootstrap   # create the bank (append -- --seed-sample --yes to load the sample set)
npm run hindsight:sync        # send every real memory in data/memories.json to Hindsight (safe to repeat: each is replaced by id)
```

## Tests

```bash
npm test
```

267 tests run with Node's built-in runner, plus jsdom for the dashboard. GitHub, Hindsight and Groq are replaced by local fake servers, so the suite needs no keys and no network.

## Known limitations and what has not been tested live

- The Hindsight, Groq and GitHub integrations have been tested against local fake servers that follow their documented contracts, not against the live services. Before relying on them, check:
  - **GitHub:** the bot's comment is found and edited on a second push (with a personal token and with an app token), and a real merged-PR payload creates a candidate.
  - **Hindsight:** `npm run hindsight:check`, then approve a candidate and confirm the bank's fact count goes up and that a reflection call returns and is labelled. This has been run once against a sandbox bank: reflections work, and that run is what showed that memories cannot be read back from Hindsight (see above).
  - **Groq:** a real summary comes back inside the free-tier limits, and the cool-down behaves on a 429.
  - **Proxy:** with `TRUST_PROXY=1` on your host, wrong-token lockouts count per client, not per proxy.
- Matching is by path and function name. It does not understand code semantics, so a risky change to a file no memory names is not caught.
- Because the comment is edited rather than re-posted, GitHub does not notify people again on later pushes.
- The Groq free tier is small. The daily cap keeps the app inside it, and past the cap comments are posted without a summary.
- Everything in the sample data (for example "Incident #41") is fictional.

## Project structure

```text
src/
  server.js          starts the app
  app.js             routes, webhook, admin endpoints
  config.js          reads and validates environment variables
  agentCore.js       reviews one PR end to end
  matcher.js         deterministic matching of memories to changed lines
  directives.js      the six standing rules
  patch.js           diff parsing
  learning.js        spots merged reverts, hotfixes and incident fixes
  candidateStore.js  the approval queue
  memoryService.js   validates and stores memories
  githubClient.js    PR files and the single edited comment
  hindsightClient.js Hindsight API client
  reflect.js         when a reflection is allowed to run
  groqClient.js      Groq transport, retries, cool-down, daily cap
  llmClient.js       prompt building and comment assembly
  textSafety.js, secrets.js   sanitising and redaction
public/              the dashboard (plain HTML, CSS and JS, bundled fonts) and sample/ data
scripts/             fixtures generator and the Hindsight CLI
fixtures/            sample pull requests used to build the preview
test/                the test suite
```
