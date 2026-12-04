# Public site and desktop builds

Status: validating

Branch: public-site

Worktree: .worktrees/public-site

Mode: hands-off

Goal: A player on road-game.online can play the release or dev in the browser, install the release or dev app on a Mac or a Windows PC and open it, and open any build in testing. A crash in an installed app files a GitHub issue with a stack mapped to game source, the same way a web crash does. Players use the page to choose how to play. The committee uses the issues to fix desktop bugs. Confirming it needs a user step: a browser download that opens on a real Mac and a real Windows PC, and one forced error in an installed app that files an issue with mapped frames. Useless if: the Mac app downloads but macOS refuses to open it; an installer holds a different game bundle than its channel's web build, so its stacks cannot be mapped; the error service rejects reports from a current desktop app; a download link breaks while a new build uploads; the dev app overwrites the release app or its saves; the page links a build folder that was deleted; a failed desktop build goes unnoticed while the page keeps an old installer.

## Context

- The bare domain redirects to itch.io in `factory/infra/stacks/caddy/Caddyfile`. The server also hosts `/dev/`, `/rc/` and one folder per issue build. Nothing lists them for players.
- `desktop/` packs a Mac dmg and a Windows installer by hand. Its `identity: null` leaves the Mac app unsigned, and Apple Silicon calls a downloaded unsigned app "damaged" with no way to open it. An ad-hoc signature gives the normal Open Anyway flow instead.
- A dmg can only be built on macOS, so the Mac installer needs a GitHub macOS runner. The repo is public, so runners and release storage cost nothing.
- The factory builds each channel's game bundle on the server. `takeMaps` in `factory/src/sourcemaps.ts` stores that bundle's source maps by commit. The error service maps a stack frame by the file name of the bundle, so maps only fit the exact bundle they came from.
- `pruneMaps` keeps release maps forever and drops other maps after `FACTORY_ERROR_MAP_DAYS`, which is 14. A report whose commit has no maps is rejected with `commit`.
- The error service accepts only origins in `FACTORY_ERROR_ORIGINS`. The desktop app runs at `app://game`, which is not on the list.
- `feedbackBuild` in `game/src/ui/feedback-form.ts` takes the build name from the page path. In the desktop app the path is `/index.html`.
- The dashboard is plain HTML, CSS and one `dashboard.js` with no build step. Each snapshot event re-renders its panels by hand-written DOM code. `dashboard.js` is type-checked through `checkJs` against the server's `Snapshot` type.
- The quality gate in `quality/quality.mjs` runs tsc on the `factory/dashboard` project, and runs `browser.test.mjs` when a commit touches `factory/dashboard/` or `factory/src/dashboard/`. `style-guard.test.ts` reads `factory/dashboard/dashboard.css` by path. oxlint and tsc cover `.tsx` and not `.svelte`.
- `workflow_dispatch` runs the workflow file of the ref it names, and the factory dispatches on `main`. The game suite already splits its contract this way: a thin workflow on `main`, and the runner in the tested commit.
- `factory/docs/process.md` is the factory spec. A new job stage or state field also updates its diagrams, `docs/state.md`, `src/position.ts`, `src/ctl.ts` and `src/dashboard/labels.ts` in the same commit.

## Design

### Shape

The factory owns every build a player can run. For each channel it builds the game bundle once, publishes it to the web, and hands the same bundle to GitHub Actions to wrap into installers. The factory records each published installer in its state, and the public pages read that state through the dashboard snapshot. Nothing on the pages asks GitHub at view time.

The work is three tasks. Tasks 1 and 2 are independent. Task 3 needs both.

1. Desktop distribution with error reports.
2. Dashboard moved to Preact, with no visible change.
3. Home page on the same stack.

### Task 1: desktop distribution

Why the factory hands over its own bundle: if CI built the game again, its bundle would need to match the server's byte for byte for the maps to fit, across different machines and Node setups. Handing over the bundle makes that true by construction. The cost is one upload of the bundle zip per desktop build, see UK1.

- After a channel's web publish succeeds, the factory zips that exact bundle into `home/desktop/<channel>/<version>.zip` and marks the channel as waiting for a desktop build. The release channel does this in `publish` in `factory/src/stages/ship.ts`, which ship and hotfix share. The dev channel does this in `buildDev` in `factory/src/deploy.ts`.
- The tick starts a `desktop` job for a waiting channel. A newer dev commit replaces an older one that has not started, so fast dev landings build only the latest.
- The job creates a draft release `desktop-<channel>-<version>`, uploads the zip to it and dispatches `.github/workflows/desktop.yml` on `main` with the commit, channel and release. It then follows the run with the dispatch and poll code of `factory/src/stages/remote-suite.ts`, made general.
- The workflow on `main` stays thin. It checks out the given commit and runs `desktop/scripts/ci-pack` from that commit, so the pack steps always match the shell they pack.
- The pack script downloads the zip into `game/dist`, builds `desktop/`, packs on `macos-latest` or `windows-latest`, checks the Mac app with `codesign --verify --deep --strict`, and uploads the installer to the draft. A last step deletes the zip from the draft.
- When the run passes, the job publishes the draft as a prerelease, records the installer links and version in state, and deletes the channel's previous desktop release. The page switches links only at that moment, so no link points at a file that is still uploading.
- A failed run is a failed job. It goes to the factory failures list, the dashboard and Hermes like every other job. The page keeps showing the last published installer with its version.
- The Mac build is universal and ad-hoc signed. The app version is the game version, so the installed app names its build.
- The dev app packs as `ROAM Dev` with its own app id, so it installs next to the release app and keeps its own save folder. The release app keeps today's app id, so saves made with hand-packed builds stay.
- The new job stage and state fields follow the factory rules: `process.md` and its diagrams, `docs/state.md`, `src/position.ts`, `src/ctl.ts` and a label in `src/dashboard/labels.ts`.

### Task 1: desktop error reports

- `app://game` joins `FACTORY_ERROR_ORIGINS`.
- The installer holds the factory's bundle, so the maps `takeMaps` stored for that commit fit desktop stacks. Nothing new uploads maps.
- Release installers report for as long as they live, since release maps are never pruned. A dev installer reports for 14 days after its commit was published. After that its reports are rejected with `commit`, like an old web dev tab. The dev section of the home page says dev installs must be updated by hand.
- Reports and feedback gain a `host` field, `web` or `desktop`, read from `desktopHost` in `game/src/three/save-db.ts`. The issue body shows it.
- `feedbackBuild` uses the build-time flag for release and dev, and the page path only for issue builds.

### Task 2: frontend stack

Both pages use Preact with TSX, built by Vite as one multi-page build.

- Why a component framework: each snapshot event re-renders every panel, and today that is hand-written DOM code for each one. Components render from typed `Snapshot` data, escape text by default, and share the header, links and tokens between the two pages.
- Preact over React: the same component model that agents write well, at a few KB, which matters on the player page.
- TSX over Svelte: oxlint and tsc already check TSX, so the gate needs no change. Svelte files would need svelte-check and a gate change.
- Over htmx: the dashboard keeps tabs, paging, tooltips and charts in the browser, so htmx would add server templates next to the same client code.
- Over vanilla split into ES modules: that fixes file size but keeps hand-written DOM updates for every panel.

The source stays in `factory/dashboard/` with its `tsconfig.json`, and `dashboard.css` stays at its path, so the gate's project list, browser trigger and style guard apply unchanged. The Vite output goes to `factory/dashboard/dist/`, which oxlint already ignores. The build runs in `factory-layout.sh` after `npm ci`. The dashboard server serves files from that output. The CSP stays `script-src 'self'`, since Vite bundles everything.

The move keeps every element id, role and text of the current page. `browser.test.mjs` keeps its assertions and only changes its harness to serve the built output, so it proves the move changed nothing.

### Task 3: home page

- The dashboard server serves the home page at `/`, and Caddy proxies `/` to it instead of redirecting to itch.
- The page reads the snapshot once on load. The snapshot gains the desktop installers per channel with their versions, the dev web version, and a build link on each public card whose folder `cleanBuilds` keeps.
- It shows three groups. Release has play on itch.io and the Mac and Windows installers. Dev has play `/dev/` and its installers. In testing has the release candidate and each card with a build. A channel whose desktop build is running says so next to the installer it still offers.
- It has one short line per OS on opening an unsigned app.

TDD: yes for the factory desktop job, its state, the snapshot fields and the report `host` field. The workflow is proven by a real run, and the pages by `browser.test.mjs`.

### Backwards compatibility

- Builds made before Task 1 send no `host`. That includes the live itch release until the next ship. The service accepts a missing `host` and leaves its line out of the issue, as it already does for `language` and `screen`. Requiring the field would drop every report from the live release until then.
- The bare domain stops redirecting to itch.io. Old links to the domain land on the home page, which links to itch.io first.

### Invariants

- IV1 — Each channel's game bundle is built once per commit by the factory. Its web publish and its installers carry the same files.
- IV2 — The error service holds the source maps of every release installer, and of every dev installer for 14 days after its commit was published.
- IV3 — The page offers an installer only after its release is published with both files.
- IV4 — The dev app and the release app have different app ids and save folders.
- IV5 — No Mac installer uploads unless its app passes `codesign --verify --deep --strict`.
- IV6 — A failed desktop build appears in the factory failures list.
- IV7 — A report's build comes from the build-time flag for release and dev, never from the page path.
- IV8 — The page links a build folder only for cards in the columns `cleanBuilds` keeps.
- IV9 — The home page and the dashboard share one stack, one token set, one server and one snapshot.
- IV10 — Player-written text, such as issue titles, renders as text.

### Principles

- PC1 — The pages read only factory state. GitHub is read by the factory, never by a page view.
- PC2 — The dashboard move changes no element id, role or text. An assertion the browser test needs to change is a sign the move changed behavior.

### Assumptions

- AS1 — Chromium sends `Origin: app://game` on a fetch from the app scheme, and the service's CORS reply lets it through.
- AS2 — An ad-hoc signed universal dmg opens through Open Anyway on macOS 15 and later after a browser download. `codesign --verify` cannot prove this, so the user checks it.
- AS3 — The server can upload one bundle zip per desktop build to GitHub without slowing other factory work.

### Unknowns

- UK1 — The bundle zip size without maps. The local `game/dist` is 172 MB with maps.
- UK2 — Whether issue builds set `ERROR_REPORT_BUILD`, which decides the exact `feedbackBuild` rule.
- UK3 — Whether the game version, such as `2.155.16+796953476`, is accepted as the Mac bundle version and the Windows file version, or needs a mapped form.

### Out of scope

- Auto-update. An installed app stays on its build until the player installs a newer one.
- Signing with an Apple Developer ID or a Windows certificate.
- Uncaught errors in the Electron main process. It is 118 lines, and its save failures already reach the game's reporter as rejected calls.
- Desktop installers for issue builds.

## Plan

Approach: Task 1 runs now as three parallel phases with disjoint files. Task 2 runs as PH4 once the user approved its quality gate change. Task 3 waits for both.

### PH1 — Factory desktop job
- 1.1 `factory/src/types.ts:142-160` (modify)
  - Add `'desktop'` to `JobStage`, `QUEUE_OF.desktop = 'branch'`, `JOB_ISSUE.desktop = 'none'`.
  - Add `DesktopChannel = 'main' | 'dev'`, `DesktopBundle = { sha: string; archive: string }`, `DesktopRelease = { sha: string; tag: string; mac: string; windows: string; at: string }`.
  - Add to `FactoryState`: `desktopWaiting: Partial<Record<DesktopChannel, DesktopBundle>>`, `desktopPublished: Partial<Record<DesktopChannel, DesktopRelease>>`, `desktopFailed: Partial<Record<DesktopChannel, string>>`.
- 1.2 `factory/src/state.ts:6` (modify) — empty maps for the three fields in `EMPTY_STATE`.
- 1.3 `factory/src/desktop-bundle.ts` (create)
  - `archiveBundle(ctx: Ctx, dist: string, channel: DesktopChannel, sha: string): DesktopBundle` — writes `home/desktop/<channel>/<sha>.tar.gz` from `dist` without `.map` files, temp file then rename, removes the channel's older archives, records `desktopWaiting[channel]` and clears `desktopFailed[channel]` under the state lock.
  - Respects: IV1, GPC5.
- 1.4 `factory/src/stages/ship.ts:72-84` (modify) — `buildAndPush` calls `archiveBundle(ctx, <dist>, 'main', <main head sha>)` after `requireLiveOnItch` passes.
- 1.5 `factory/src/deploy.ts:39-52` (modify) — `buildDev` calls `archiveBundle(ctx, <dist>, 'dev', head)` after a successful publish.
- 1.6 `factory/src/github.ts:360-420` (modify)
  - `dispatchWorkflow(workflow: string, inputs: Record<string, string>): Promise<number>` — the body of `dispatchSuite` with the workflow and inputs as arguments. `dispatchSuite` calls it.
  - `workflowRun(id: number): Promise<{ done: boolean; passed: boolean; url: string }>`.
  - `createDraftRelease(tag: string, target: string, title: string): Promise<void>`, `uploadReleaseAsset(tag: string, path: string): Promise<void>`, `publishPrerelease(tag: string): Promise<void>`, `releaseAssetUrls(tag: string): Promise<Record<string, string>>`, `deleteRelease(tag: string): Promise<void>`, `releaseExists(tag: string): Promise<boolean>`.
- 1.7 `factory/src/stages/remote-suite.ts:41-55` (modify) — export `throughOutage` and `pollPause` for reuse. No behavior change.
- 1.8 `factory/src/stages/desktop.ts` (create)
  - `runDesktop(ctx: Ctx, log: string): Promise<void>` — picks `main` before `dev` from `desktopWaiting`. Tag is `desktop-<channel>-<short sha>`. Deletes a leftover release with that tag, creates the draft, uploads the archive, dispatches `desktop.yml` with `sha`, `channel` and `tag`, polls `workflowRun` through `throughOutage` and `pollPause` and logs the run URL.
  - On pass: publishes the prerelease, reads `ROAM-mac.dmg` and `ROAM-windows.exe` URLs and throws if either is missing, records `desktopPublished[channel]`, clears the waiting entry when its sha still matches, deletes the previous release of the channel and the local archive.
  - On fail: records `desktopFailed[channel] = sha` and throws with the run URL, so the job lands in `failures`.
  - Respects: IV3, IV6, PC1.
- 1.9 `factory/src/job.ts:35,167-172` (modify) — `desktop` joins the issueless `Exclude` list and `ISSUELESS` maps it to `runDesktop`.
- 1.10 `factory/src/tick.ts:39,186-193` (modify) — `desktop` joins `NOT_CARD_LIMITED_STAGES`. `desktopJob(state)` returns `{ stage: 'desktop', issue: null }` when a waiting channel's sha differs from its `desktopFailed` sha. It joins `branchCandidates`.
- 1.11 `factory/src/dashboard/labels.ts:12-16` (modify) — `desktop: 'Desktop build'`.
- 1.12 `factory/settings.env:81,201` (modify) — `desktop=0.4` in `FACTORY_STAGE_MEMORY_GB`. `app://game` joins `FACTORY_ERROR_ORIGINS`.
- 1.13 Docs (modify): `factory/docs/state.md` for the three fields and the archive folder, `factory/docs/process.md:176,200,210`, `factory/docs/stages.md:157-163`, `factory/docs/diagrams/release.dot` and `hotfix.dot` with the desktop step, then `npm run diagrams`. `src/ctl.ts` and `src/position.ts` only if their tests require the stage.
- Commit: Factory builds desktop installers from each published bundle

### PH2 — Desktop packing in CI
- 2.1 `desktop/electron-builder.yml:1-25` (modify) — Mac target `dmg` with arch `universal`, `identity: "-"`, `mac.artifactName: ROAM-mac.${ext}`, `win.artifactName: ROAM-windows.${ext}`.
- 2.2 `desktop/scripts/game-version.mjs` (create) — prints `gameVersion` from `game/src/version.ts` for the checked-out commit.
- 2.3 `desktop/scripts/ci-pack.sh` (create), args `<channel> <tag> <platform>`
  - Downloads `game-dist.tar.gz` from the draft into `game/dist`, runs `npm ci` and `npm run build` in `desktop/`, packs with `-c.extraMetadata.version=<game version>`.
  - On `dev` adds `-c.productName="ROAM Dev" -c.appId=com.roam.game.dev`.
  - On Mac runs `codesign --verify --deep --strict` on the packed app and fails on error.
  - Uploads `ROAM-mac.dmg` or `ROAM-windows.exe` to the draft.
  - Respects: IV1, IV4, IV5.
- 2.4 `.github/workflows/desktop.yml` (create) — `workflow_dispatch` with inputs `sha`, `channel`, `tag`. `permissions: contents: write`. Concurrency group `desktop-<channel>`. Matrix `macos-latest` and `windows-latest`, `shell: bash`, `actions/setup-node` with Node 22 as `perf-ci.yml` uses, checkout of `sha` with `fetch-depth: 0`, then `desktop/scripts/ci-pack.sh`. A last job deletes `game-dist.tar.gz` from the draft.
- 2.5 Root `CLAUDE.md` desktop lines and `game/docs/publishing.md` (modify) — desktop installers section.
- Commit: Desktop installers pack in GitHub Actions from the factory's bundle

### PH3 — Desktop error reports
- 3.1 `factory/src/error-reports/report.ts:9-82` (modify) — `ReportContext.host?: 'web' | 'desktop'`, checked with `orMissing` in `CONTEXT_FIELDS`.
- 3.2 `factory/src/error-reports/service.ts:172-188` and `factory/src/error-reports/feedback.ts:165-180` (modify) — a `- Host:` line when `host` is set.
- 3.3 `game/src/three/error-report.ts:75-79` (modify) — `capture()` sets `host` from `desktopHost(window)`.
- 3.4 `game/src/ui/feedback-form.ts:19-22,135` (modify) — `feedbackBuild(releaseFlag, pathname, desktop: boolean)` returns the flag on desktop. Web behavior stays the same. Respects: IV7.
- Tests: service accepts a report with and without `host`, rejects a bad `host`, and the issue body shows it. `feedbackBuild` returns `dev` on desktop with path `/index.html`.
- Commit: Error and feedback reports name the desktop host

### PH4 — Frontend stack
- Preact and `@preact/preset-vite` in `factory/package.json`. Vite multi-page build from `factory/dashboard/` into `factory/dashboard/dist/` with `base: '/factory/'`. Chart.js stays a separate script so `window.Chart` remains.
- `factory/src/dashboard/server.ts:11-19,103-107` serves files from the dist folder by path, with the same 404 rules. `browser.test.mjs:11,120-129` serves dist.
- `style-guard.test.ts:35-42` gains JSX patterns for `style={` and `title={`.
- `factory-layout.sh:52-55` and `factory-update.sh:102-103` run the build after `npm ci`.
- The pre-commit browser check runs in Docker with no network and a read-only mount, so `quality/quality.mjs:194-200` builds the dashboard on the host first. `quality/quality.test.mjs` covers the new step.

### PH5 — Home page
- 5.1 Data and serving, implementer A.
  - `factory/src/dashboard/snapshot.ts` `buildOperations` adds `site` per IF2. `PublicCard` gains `build` per IF2, set only for cards in `AWAITING_RELEASE`, which moves from `factory/src/tick.ts:486` to `factory/src/types.ts` and is imported by both. Respects: IV8, PC1.
  - `factory/src/dashboard/server.ts` serves `dist/home.html` at `/` with the same headers. `server.test.ts` covers it.
  - `factory/infra/stacks/caddy/Caddyfile` replaces `redir / {$ITCH_URL} temporary` with a `handle /` that proxies to the dashboard socket. `compose.yaml` drops `ITCH_URL`. `factory/infra/deploy/deploy.py` drops `FACTORY_ITCH_URL` and `itch_url` if nothing else reads them.
  - Docs: the Caddyfile comment, `factory/infra/README.md` with the dashboard build step too, `game/docs/publishing.md`, `factory/hermes/release-post.md`, a Home page paragraph in `factory/dashboard/README.md`, and `factory/docs/state.md` if it lists snapshot fields.
- 5.2 Page, implementer B.
  - `factory/dashboard/home.html` and `factory/dashboard/app/home/*.tsx` as a second entry in `factory/vite.config.dashboard.ts`. It reads `/factory/api/snapshot` once. Shared header, tokens and fonts with the dashboard. Rules go in `dashboard.css`.
  - Three groups. Release has Play in browser with `playUrl`, and Mac and Windows downloads. Dev has Play in browser with `site.devUrl` and its downloads. In testing has `candidateUrl` and each card with a `build`. A channel with `building` true says a new build is on its way. A channel with no installer says none is published yet.
  - One line per OS on opening an unsigned app. Mac: try to open it, then click Open Anyway under Privacy and Security in System Settings. Windows: click More info, then Run anyway. Dev installs update by hand.
  - `browser.test.mjs` serves `/` from `dist/home.html` and checks the links, a missing snapshot, no installer yet, a building channel, and a card title with markup rendered as text. Respects: IV9, IV10.
- Commit A: The dashboard snapshot carries the site links, and Caddy serves the home page at the bare domain
- Commit B: Home page lets players pick web or desktop builds

### Test strategy
- PH1, TDD: `archiveBundle` writes the archive without maps and records the channel. `desktopJob` picks a waiting channel and skips a failed sha. `runDesktop` with GitHub fakes: a passing run records links and deletes the previous release, a failing run records `desktopFailed` and throws, a missing asset throws.
- PH2: one real dispatch after the workflow reaches `main`. Deferred.
- PH3, TDD: as listed in the phase.

### Order & dependencies
- PH1, PH2, PH3 and PH4 run in parallel on disjoint files. PH5 waits for PH1 and PH4.

### Risks / rollback
- RK1 — `workflow_dispatch` needs `desktop.yml` on `main`, so the desktop job fails loudly until the workflow lands there. Landing it is a user step.
- RK2 — The archive upload per dev build may be slow on the server uplink, see UK1 and AS3. Rollback is removing `desktop` from `branchCandidates`.
- RK3 — The version string may break Mac or Windows version fields, see UK3. The first CI run shows it.

### Interfaces
- IF2 — `Operations.site: { devUrl: string | null; desktop: Record<DesktopChannel, { sha: string; mac: string; windows: string; at: string } | null>; building: Record<DesktopChannel, boolean> }`, where `building` is true when `desktopWaiting` has the channel and its sha is not in `desktopFailed`. `PublicCard.build: string | null`, the full URL `<publicUrl>/<build name>/`. Non-blocking: the page codes against this shape while A builds it.
- IF1 — The draft release `desktop-<channel>-<short sha>` holds `game-dist.tar.gz` from PH1. PH2 uploads `ROAM-mac.dmg` and `ROAM-windows.exe` to it. Workflow inputs are `sha`, `channel` and `tag`.

### Interface graph
- PH1 -> IF1 @ factory/src, factory/settings.env, factory/docs
- PH2 IF1 -> @ desktop/, .github/workflows/desktop.yml, CLAUDE.md, game/docs/publishing.md
- PH3 -> @ factory/src/error-reports, game/src/three/error-report.ts, game/src/ui/feedback-form.ts
- PH5A -> IF2 @ factory/src/dashboard/snapshot.ts, factory/src/dashboard/server.ts, factory/src/dashboard/server.test.ts, factory/src/dashboard/*snapshot*.test.ts, factory/src/types.ts, factory/src/tick.ts, factory/infra/stacks, factory/infra/deploy, factory/infra/README.md, game/docs/publishing.md, factory/hermes/release-post.md, factory/dashboard/README.md, factory/docs/state.md
- PH5B IF2 -> @ factory/dashboard/home.html, factory/dashboard/app/home, factory/vite.config.dashboard.ts, factory/dashboard/dashboard.css, factory/dashboard/browser.test.mjs
- PH4 -> @ factory/dashboard, factory/src/dashboard/server.ts, factory/src/dashboard/server.test.ts, factory/src/dashboard/main.ts, factory/src/dashboard/style-guard.test.ts, factory/package.json, factory/package-lock.json, factory/vite.config.dashboard.ts, factory/infra/files, quality/quality.mjs, quality/quality.test.mjs

## Conclusion

Outcome: built and verified locally at `dfdb1cfb2`. The goal still needs the real GitHub run, the open test on a real Mac and Windows PC, one forced desktop error, and the server deploy, listed under Deferred.

Invariants:
- IV1 — the factory archives the bundle it published, and CI only unpacks it. Checked by the archive probe and `desktop-bundle.test.ts`.
- IV2 — the desktop bundle is the factory's, so the maps `takeMaps` stored fit. Retention is unchanged.
- IV3 — links come from `desktopPublished`, set after publish. The replaced release stays one more build in `desktopRetired`.
- IV4 — the dev app packs as `com.roam.game.dev` with package name `roam-desktop-dev`.
- IV5 — `ci-pack.sh` runs `codesign --verify --deep --strict` before upload. It passed on the local universal app.
- IV6 — a failed desktop job records `desktopFailed` and throws into `failures`, covered by `desktop.test.ts`.
- IV7 — `feedbackBuild` returns the build flag on desktop, covered by `feedback-form.test.ts`.
- IV8 — `PublicCard.build` is set only in `AWAITING_RELEASE` columns, covered by `public-github.test.ts`.
- IV9 — both pages are entries of one Vite build in `factory/dashboard/`, served by one server from one snapshot.
- IV10 — a title with an `img onerror` tag rendered as text in the smoke and in `browser.test.mjs`.

### Assumptions check
- AS1 — held — the Electron probe saw `Origin: app://game` on preflight and POST, and got 204.
- AS2 — unverifiable here — needs a browser download on a real Mac.
- AS3 — unverifiable here — needs the server uplink.

### Unknowns outcome
- UK1 — still-open — the archive size is known only after the first server build.
- UK2 — resolved — issue builds set no `ERROR_REPORT_BUILD`, so web feedback keeps the path rule and desktop uses the flag.
- UK3 — resolved for Mac, `2.155.47+hash` is accepted. Windows is still open until the first CI run.

Review findings:
- Important: the split between `desktop.yml` on `main` and `ci-pack.sh` in the dispatched commit was undocumented. Fixed in `factory/CLAUDE.md` and `game/docs/publishing.md`.
- Important: `stages.md` still said a pass deletes the previous release. Fixed.
- Important: no retry path named for `desktopFailed`. `factory set-state desktopFailed.<channel> --delete` already clears it, and `stages.md` now names it.
- Important: an archive failure could fail a live dev publish or Ship after itch.io. Ship now archives before the butler push, and the dev build archives after recording its commit, with a regression test.

Verified by: the local server and Chromium smoke, the Electron origin probe, the local universal Mac pack with codesign verify, and the browser check in the pre-commit hook.

### Hands-off decisions
- uverify: fixed links breaking for open pages after a new publish — keep one retired release per channel in `desktopRetired`.
- ureview: fixed the four important findings above in `dfdb1cfb2`.
- uplan: plan auto-approved.
- uexecute: the user approved the `quality/quality.mjs` change for the dashboard build, so PH4 runs.
- uplan: release and tag names use the short commit sha. Versions show the sha the game's Help menu also shows.
- uplan: `desktop=0.4` stage memory, the same as `waste`, another job that only reads files and calls APIs. Adjust after the first measured run.
- uplan: the desktop job polls without the suite's start deadline. The branch queue timeout bounds it.
- uplan: `feedbackBuild` changes only for the desktop host, so web feedback keeps its current build names.

### Deviations from plan
- PH1 `runDesktop(ctx)` takes no `log` argument, since the run URL goes through `ctx.log`.
- PH1 hard-links the archive as `game-dist.tar.gz` in a temp folder before upload, because `gh` names an asset after its file.
- PH1 GitHub release and workflow methods live in module-level helpers in `github.ts`, because `ghClient` would pass the 300-line lint limit.
- PH1 records `desktopFailed` for any job error, like `devFailed`, so a failed upload also skips that commit until a newer bundle arrives.
- PH2 `pack:mac` drops `--mac dmg` and `CSC_IDENTITY_AUTO_DISCOVERY=false`, which overrode the universal target and the ad-hoc identity.
- PH2 dev packs also set `extraMetadata.name=roam-desktop-dev`. Electron takes the save folder from the package name, so the app id alone did not keep IV4.
- PH4 `role="tabpanel"` on `<main>` goes through a spread, since Preact's types allow only `role="main"` there.
- PH4 the page unmounts its views after a render error until the next valid snapshot, where the old page kept its last DOM.
- PH2 deletes `game-dist.tar.gz` only after both packs pass. A failed run leaves it, and the next job recreates the draft anyway.

### Code smells
- `factory/src/dashboard/snapshot.ts` `buildOperations` shows the branch queue as 1 slot, while `limits()` in `factory/src/tick.ts:213` allows any number.
- `factory/src/deploy.test.ts:107` and `:116` are two tests with the same name and body.
- `factory/src/stages/remote-suite.ts` `throughOutage` throws `SuiteMachineError`, whose text names the full suite, also for desktop run reads.
- `factory/src/github.ts:362` `createRelease` ignores an existing tag.
- `factory/dashboard/app/workers.tsx` `readSchedulerStatus` has no label for `memory-low` and shows undefined. The old `dashboard.js` had the same gap.

### Deferred (needs user input)
- PH4 screenshot `analytics-hourly` differs from the old page by 19 to 21 pixels on the dotted underline of the Design label in Time by stage. The old page differs from itself by the same pixels after a repaint. Crops are `tmp/crops/old-hourly-1440-design-label.png` and `tmp/crops/new-hourly-1440-design-label.png` in the worktree. Confirm they match.
- Land `.github/workflows/desktop.yml` on `main` — the factory dispatches workflows on `main` — push it there.
- First real desktop run — needs `desktop.yml` on `main` and factory code on the server, both arrive with the next release. It proves `gh` drafts by tag, the Windows pack and the Windows file version from `2.155.47+hash`.
- Open test — download each installer in a browser on a real Mac and a real Windows PC and open it with the page's steps. Then force one error in the installed app and check the issue has mapped frames.
- Server deploy — run `uv run pyinfra -y inventory.py deploy/dashboard.py` after the release, so Caddy serves the home page at `/`.

## Verify

Result: passed

Happy-path:
- CK1 — the real `DashboardServer` with the built dist and a snapshot from the real `buildOperations` serves `/` and `/factory/`, and the home page in Chromium shows every link — held. Release, dev and testing links resolved, a building channel and a channel with no installer showed their lines.
- CK2 (IV1) — the archive from `archiveBundle` extracts the way `ci-pack.sh` expects, with no `.map` files — held. `tar` listed `./index.html` and `./assets/a.js` only.
- CK3 (IV5) — the packed Mac app fails codesign verify — held. `codesign --verify --deep --strict` passed on the universal `ROAM Dev.app`, with x86_64 and arm64.

Negative:
- CK4 — the server leaks files at `/index.html`, `/home.html`, `/factory/home.html` or `/../secret` — held, all 404 with the CSP header.
- CK5 (IV10) — a card title with an `img onerror` tag runs as markup — held, it rendered as text and no dialog fired.
- CK6 — a download link breaks for a page that loaded before a new publish — broke, then fixed in `e4f528fb0`. The job deleted the previous release at once. It now keeps one retired release per channel in `desktopRetired` and deletes the one before it.

Invariants / assumptions:
- CK7 (AS1) — Electron sends no `app://game` origin or CORS fails — held. A probe app on the same privileged scheme posted gzip content, the server saw `OPTIONS origin=app://game, POST origin=app://game` and the fetch got 204, with the allow list read from `factory/settings.env`.
- CK8 (IV4) — the dev app shares the release app's save folder — held. The packed dev app has id `com.roam.game.dev` and package name `roam-desktop-dev`, where the release has `roam-desktop`.
- CK9 (UK3) — the game version breaks the Mac version fields — held on Mac, `CFBundleShortVersionString` is `2.155.47+f70e2f3d2`. Windows is deferred.

Interfaces:
- CK10 (IF1) — the factory and the workflow disagree on input names or asset names — held. Both use `sha`, `channel`, `tag`, `game-dist.tar.gz`, `ROAM-mac.dmg` and `ROAM-windows.exe`.
- CK11 (IF2) — the page and the snapshot disagree on `site` or `build` — held, the dashboard tsconfig typecheck and the smoke passed.

Smoke: local server, built pages and Chromium, plus the Electron origin probe, all passed. Factory 2087 tests, game report tests, desktop tests, all typechecks and `npm run quality` passed.
Goal: proxy only — no real GitHub draft release, Actions run, Windows pack, browser download on a real Mac or Windows PC, or server deploy has run. Those are listed under Deferred.
