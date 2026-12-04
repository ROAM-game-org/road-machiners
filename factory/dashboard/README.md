# Factory dashboard

A read-only public page at `/factory/` that explains factory work. Overview shows activity, scheduling waits, release gates and server load. Analytics shows measured usage and time. Delivery shows how long issues take to reach dev, where they loop back and how often they are refused. Flow draws the board as a value stream: where cards wait, where jobs work on them and where they move. Hermes's `factory_status` tool reads the same JSON from `/factory/api/snapshot`, so the page and Hermes never disagree. Visitors cannot start jobs or change state. `/factory/api/badges/<name>` serves the root README's live pills in the shields.io endpoint format: `release` counts the next release's features, and `building` counts open cards past triage. The code is in `src/dashboard/`, and the page in this folder. The page is Preact with TSX, built by Vite. `app/` holds its components, one file per panel group, and `dashboard.css` holds its styles.

## Home page

The same server serves a home page at `/`, and Caddy proxies the bare domain to it. It reads `/factory/api/snapshot` once on load and shows three groups: Release, Dev and In testing. `operations.site` holds the dev link, the published installers per channel and a flag per channel for a desktop build in progress. Each public card in Approval, Hardening or Merging has a `build` link, the folder `cleanBuilds` keeps for it. The server stops at start when `dist/home.html` is missing.

## Local use

From `factory/`:

1. Run `npm ci`. It installs `@duckdb/node-api`, a native module with prebuilt binaries. Then copy `dashboard/.env.example` to `dashboard/.env`. It also reads `settings.env` and `.env`.
2. Set `DASHBOARD_PORT`, or `DASHBOARD_SOCKET` for an absolute socket path.
3. Leave `DASHBOARD_CHANNEL_URL` empty to get the link of `FACTORY_PUBLIC_CHANNEL` from the bot, or set `DASHBOARD_HIDE_TELEGRAM=1` to show no channel.
4. Run `npm run build:dashboard`. It writes the page to `dashboard/dist/`, which git ignores. The server serves only that folder and stops at start when `dist/index.html` is missing. The server reads the folder once at start. After each change to `app/`, `index.html` or `dashboard.css`, build again and restart `npm run dashboard`.
5. Run `npm run dashboard` and open `http://127.0.0.1:8787/factory/`. GitHub reads need `gh` logged in.

## What the numbers mean

- Every number comes from SQL over `$FACTORY_HOME/ledger.jsonl`. This keeps each number readable in one file. `src/dashboard/analytics.ts` loads the ledger lines into an in-memory DuckDB and runs one file of `src/dashboard/queries/` per panel. It reruns only when the ledger file has grown since the last good run, since the factory only appends to it, and at most once per `FACTORY_DASHBOARD_ANALYTICS_MINUTES`. It runs each file once for the 24-hour, 7-day and 30-day ranges, with the parameters `$now`, `$days` and `$budget_ms`.
- `queries/base.sql` builds the typed tables jobs, agents, model_usage, cards, scheduler and scheduler_waits from the lines. `queries/macros.sql` holds the range filters that panels share.
- Queries read each line as JSON and filter it by kind. So a new ledger kind or field changes nothing until a query uses it.
- A panel returns its rows or its error. A failing panel shows its name and the error type where the panel would be, and the other panels keep their rows. A missing query file fails only its own panel.
- The page is public and a DuckDB error can quote ledger text, so the full error goes only to `logs/dashboard.log`.
- A ledger line that cannot be parsed, a line with a bad time and an agent record with a bad cost are left out. The `problems` panel counts them, and the page shows the counts.
- Job outcomes, durations, costs and tokens come from the factory ledger. Older lines have cost but no tokens, and a missing count shows as unavailable, never as zero.
- Every agent run in the ledger records only its own spend, and the dashboard sums the records. A run with a CLI result records the CLI's `total_cost_usd`. It covers only that run, because the container keeps no Claude cost state. A run that ends without a result, by death or kill, is priced from its transcript. Only messages stamped at or after the run's start count, so a resumed session is not charged twice.
- Wasted spend is the spend of jobs whose outcome is not done and not held. These are failed, died, timeout and stopped.
- The 24-hour, 7-day and 30-day ranges are rolling UTC windows. Hermes chat, agent runs outside the factory and hosting costs are not counted.
- Cards waiting is the average number of cards held back at once over the measured clock time. A card that waits behind its own running job does not count. Its tooltip and the stage bars show summed card-time, so 20 cards waiting for one hour count as 20 hours. Worker time sums the same way across parallel jobs. Gaps longer than three ticks are left out of both and counted.
- Runner heartbeats show a job is alive. Agent activity reports are labelled apart and never prove a check passed. Scheduler explanations come from job selection.
- A factory script, like the release playtest's suite and plays or a build, prints each step as it starts and its phase. So a worker shows the substep that runs, never `npm ci` for a whole script, and a phase shows only while its script runs. Each step counts as progress.
- CPU, container CPU, memory, GPU and disk readings are whole-host percentages. A reading that fails or is not supported shows as unavailable.
- A pause shows as a banner in danger ink from the pause file. Raw pause notes never leave the server.
- The GitHub source has two parts: board cards and the merge queue. Both come from one board read, which counts only when it is whole. A failed or cut read keeps the last whole board, and the source turns stale. The Funnel and the Merge queue then show that board with "Last read" and its time in their headings. Before the first whole read they show unavailable. The merge queue part carries its own error when its cards cannot be sorted. The full error goes only to `logs/dashboard.log`.
- Next release lists the merge records in factory state: the open release's merges minus its removals, or the merges into dev since the last cut when no release is open. A reverted merge is left out, and an issue merged twice is one change. It shows unavailable until the tick has filled the records once.
- The Queues table shows each worker queue with its busy slots, its cards waiting to start and why they wait. A card the scheduler reports twice for one stage counts once. The tooltip on a reason lists its cards. A queue that is full while cards wait shows its busy count in bright ink.
- The merge queue lists the public Merging cards: the running batch first, then the cards the next batch takes in board order, then stuck and held cards.
- While `DASHBOARD_HIDE_TELEGRAM=1`, the API returns no channel link or posts.

Agents report their phase with `factory-status <activity>`, with no free text. `FACTORY_OBSERVATION_HEARTBEAT_MS` and `FACTORY_OBSERVATION_MAX_EVENT_BYTES` in `settings.env` set the liveness sampling and the event size limit.

## Delivery numbers

The Delivery tab reads only the card lines of the ledger, with the panels `delivery_coverage`, `lead`, `dwell`, `loops`, `rejections` and `delivery_retries`. The words that group them are in `src/dashboard/vocabulary.ts`: delivery stages, loop steps, gates, the column to stage map, retry stages and outcomes. They are typed against the factory's unions and load into DuckDB tables. So a new card step, column or outcome fails typecheck there. The board shows where a card is now, and job lines give worker time, so neither tells when a card entered a column. The tab shows nothing for history before the first card line, and states when that was.

- Time in stage is calendar time from the move into a stage to the next move out, waits included. It is never worker time, which Analytics shows. Testing is the preview, Hardening the harden stage and Merging the merge queue. Older lines, written before the Merging column, count Approval after hardening or `factory merge` as the merge queue. A `factory move` into Testing counts as preview.
- A stage counts in a range when it ended in that range. Stages still open are counted with their mean age and are not in the means.
- Issue to dev runs from the time the issue was opened to its first merge into dev. Both come from the ledger: the `entered` card line records the issue's open time as `opened`, and the `merged` line records the merge. Weekly Ship is not its end. Votes and triage waits are inside it. Issues merged in the range count. Hotfixes, the release card and ad hoc tasks are left out. A merge whose card entered before `opened` was recorded counts under No open date.
- In flight counts cards that triage accepted and that are not yet merged or closed. It starts at the first triage acceptance, so it needs card records. A merge with no recorded acceptance is counted apart.
- Loops count each move back by its transition, with the cards it touched. The loop rate is cards with a loop over cards with any move in the range.
- Failed job retries count card jobs that failed, died or timed out. The tick runs those again in the same column, so they are not loops. A job a control order stopped is no retry, but its spend counts as wasted.
- Each rejection rate has its own base: triage refusals over triage decisions, design refusals over design decisions, and Deny over committee approvals and denials. Each card counts once per gate, by its latest decision in the range. Pending cards, failed jobs, patches, redesigns, removals and operator drops are not rejections.
- Hotfixes, the release card and ad hoc tasks run other paths, so they are left out and counted.
- A line equal to the card's previous line is a copy from a resumed job or a repeated tick, and is dropped. A move into the column the card is in starts no new stage.
- The Delivery queries read card lines of the last 180 days. A card that moved before the first card line is counted as joined before records.

## Flow

The Flow tab reads the same stage visits as Time in stage, through the `stage_visits` macro in `queries/macros.sql`, with the panels `flow_stages` and `flow_moves`. So a stage's blocks on Flow add up to its done count times its mean on Delivery, when no visit is unmeasured.

- Each stage box splits its visits' calendar time into one block per actor: waiting, agent, checks, build, and git and GitHub. The block times come from the `parts` of the card's own jobs of that stage, each clipped to the visit. Job time outside its parts is git and GitHub. Waiting is the rest of the visit. A block with no time in the period is hidden. `STAGE_WORK` in `src/dashboard/vocabulary.ts` maps each stage to its job stages and says whether it waits on workers or on the committee.
- A merge job has no issue, so its time counts on the cards of its `batch`, from its ledger line.
- A visit that overlaps a job written before jobs listed their parts, or a merge run with no `batch`, is left out of every block, and the box counts it as unmeasured.
- Analytics' Time by stage splits each job stage's worker time the same way. Jobs written before parts existed count as not split.
- The stage with the most waiting for a worker gets a frame in danger ink. Committee waiting has its own color and never gets the frame.
- Arrows count moves between stages in the period. A move to the next stage runs between the boxes. A move back runs below them, and a move that skips a stage, or ends the card early, runs above them. Each count has a tooltip with its stages.
- A visit counts in a range when it ended in that range, like Time in stage.

## Add a panel

1. Write `src/dashboard/queries/<name>.sql`. It returns the panel's rows.
2. Add its row type to `PanelRows` and its columns to `PANEL_COLUMNS` in `src/dashboard/analytics.ts`. A query that returns other columns fails its panel.
3. Add its component in `dashboard/app/` and render it from the view of its tab. Read its rows with `readSelected` or `readRow`, and run `npm run build:dashboard`.
4. Add a test in `src/dashboard/usage-queries.test.ts` or `src/dashboard/delivery-queries.test.ts`.

## Production

Code reaches the server with every merge into `main`. The service and its Caddy route need a one-time install from `factory/infra/` with `uv run pyinfra -y inventory.py deploy/dashboard.py`. It installs `roam-factory-dashboard.service` with Telegram hidden and updates Caddy. It does not restart Hermes or stop jobs. Rerunning it resets Telegram to hidden.

The service listens on `/opt/factory/dashboard/http.sock`, and Caddy proxies `/factory/` to it. Each deploy of `main` restarts it.

Check it after an install:

- `systemctl status roam-factory-dashboard.service` and `/opt/factory/home/logs/dashboard.log`.
- `https://<domain>/factory/health` answers, and `https://<domain>/factory/` updates through `/factory/api/events`.
- A `POST` returns 405, and a private path returns 404.

## Staying in step with the factory

- The page's words for columns, job stages, queues, activities, wait reasons, delivery stages, loops and merge queue states live in `src/dashboard/labels.ts`. Each list is keyed by the factory's own type, so a new column, stage, queue, activity or wait reason fails `npm run typecheck` until it has a label. The snapshot carries the labels to the page, and a key with no label shows as itself.
- The sources in `dashboard/app/` are type-checked by `dashboard/tsconfig.json`. They import the server's `Snapshot` and `PanelRows` types from `src/dashboard/`, so a field the server renames or drops fails the check.
- The funnel and the card counts follow the labels, so a new column needs no CSS or page edit.
- A commit that touches this folder or `src/dashboard/` builds the page on the host and then runs the browser check below in the pre-commit hook. A failed build fails the commit.

## Look

The page follows the game's UI design system in `game/docs/ui.md`. Its token block at the top of `dashboard.css` copies the game's token names and values from `game/src/ui/tokens.css`, because the factory never imports game code. A change to a shared token in the game is copied here by hand. The dashboard adds its own tokens only for its layout sizes and chart series.

- Every other rule uses a token. `src/dashboard/style-guard.test.ts` fails on a raw color or size outside the token block, on a font size off the type scale, on a native `title` tooltip, on an inline `style` attribute and on an arrow mark. It scans `index.html` and every `.ts` and `.tsx` file in `app/`.
- Vertical space has two steps, `--gap-tight` inside a group and `--gap-wide` between groups.
- A value that explains itself carries `data-explain`, with label and value rows and an optional short note. It shows a dotted underline and opens the shared tooltip. A tooltip never repeats the value it opens on.
- A zero count is faint, a full queue with cards waiting is bright, and the accent marks only the selected toggle and keyboard focus.

## Browser check

From the repo root, with root, factory and game dependencies installed, build the page with `npm run build:dashboard` in `factory/`. Then this runs the built page in `dashboard/dist/` against fixtures with no network. It checks desktop fit, pagination, live updates, keyboard use, missing data and escaped markup. The image tag must match the installed Playwright version. The pre-commit hook builds the staged copy and picks the tag by itself.

```sh
mkdir -p tmp/browser-evidence
VERSION=$(node -p "require('./game/node_modules/playwright/package.json').version")
docker run --rm --init --network none --memory 2g --cpus 2 --shm-size 512m --mount type=bind,src="$PWD",dst=/work,readonly --mount type=bind,src="$PWD/tmp/browser-evidence",dst=/evidence --workdir /work mcr.microsoft.com/playwright:v$VERSION-noble node factory/dashboard/browser.test.mjs /work/game/node_modules/playwright/index.mjs /evidence
```

The bundled Barlow Semi Condensed and IBM Plex Mono fonts use the SIL Open Font License, with their licenses in `fonts/`.
