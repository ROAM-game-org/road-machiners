# Publishing

The game is published on itch.io as a browser game. `npm run itch` runs from `game/`. It builds the last commit in a clean worktree and uploads it with butler, the itch.io upload tool. Uncommitted edits never ship. Each upload is named after its commit.

## One-time setup

1. Install butler. Download it from <https://itch.io/docs/butler/installing.html> and put it on your `PATH`.
2. Create an API key at <https://itch.io/user/settings/api-keys> and set `BUTLER_API_KEY` in `.env`. Running `butler login` in a real terminal works too.
3. Create the project at <https://itch.io/game/new>. Set the kind of project to HTML and save it as a draft.
4. Set `ITCH_TARGET` in `.env` to `user/game`, the two parts of the page address `user.itch.io/game`.
5. Run `npm run itch` for the first upload.
6. On the project edit page, mark the `html5` upload as "This file will be played in the browser".
7. Set the viewport to 1280 by 720 and turn on the fullscreen button.
8. Set visibility to public, or to restricted with a password for test players, and save.

## New versions

Commit, then run `npm run itch`. Butler uploads only the changed files. Page settings stay as they are. itch.io checks an HTML5 upload only after butler exits, like its 1000 entry limit, so the script then waits up to 10 minutes. It ends only when `butler status` shows the new version completed and itch.io serves that build's page. Otherwise it fails and names what itch.io shows.

## Desktop installers

The factory builds each channel's game bundle once. It uploads the bundle as `game-dist.tar.gz` to a draft release named `desktop-<channel>-<short sha>`, then dispatches `.github/workflows/desktop.yml` on `main` with the inputs `sha`, `channel` and `tag`. The channel is `main` or `dev`.

The workflow checks out the given commit and runs `desktop/scripts/ci-pack.sh <channel> <tag> <platform>` on a Mac runner and a Windows runner. The script unpacks the bundle into `game/dist`, builds `desktop/` and packs the installer. CI never builds the game, so the installer holds the same files as the web build and its error stacks map to game source. GitHub reads the workflow from `main`, while the script and the `desktop/` config come from the dispatched commit, so a change to either lands on `main` and `dev` together.

The Mac installer is `ROAM-mac.dmg`. It is universal and ad-hoc signed. The script runs `codesign --verify --deep --strict` on the app and fails the run when it does not pass. Without the ad-hoc signature, Apple Silicon reports a downloaded app as damaged. The ad-hoc signature is not a Developer ID. A player still opens the app with right click and Open on first launch.

The Windows installer is `ROAM-windows.exe`. It is not signed, so Windows SmartScreen warns on first launch.

The app version is the game version, such as `2.155.47+f70e2f3d2`, so the installed app names its build. `npm run build` in `game/` and `node desktop/scripts/game-version.mjs` print the same value. It needs the full git history, so the checkout uses `fetch-depth: 0`. The Mac bundle version takes the string as it is. The Windows file version becomes `2.155.47.0`, since only the numbers before the first plus count.

`desktop/scripts/game-version.mjs` imports the game's version module by file URL, since Node rejects a Windows drive-letter path as a bare specifier. `desktop/electron-builder.yml` names the GitHub publish target, since electron-builder fails on update info without one. `desktop/src/packaging.test.ts` pins both. A fix to either must reach `main` with the next Ship or hotfix, because the workflow runs the dispatched commit's script and config.

The dev channel packs as `ROAM Dev` with the app id `com.roam.game.dev` and its own app name. It installs next to the release app and keeps its own save folder.

Both installers upload to the draft. When both pass, a last job deletes `game-dist.tar.gz` from the draft. The factory then publishes the draft. A failed run leaves the draft unpublished.

To pack by hand on a Mac, build `game/` and run `npm run pack:mac` in `desktop/`. The result is `desktop/release/ROAM-mac.dmg`.

## Home page

The bare domain of `FACTORY_PUBLIC_URL` serves a home page that links the itch.io page first, then the dev build, the installers and the builds in testing. It reads only the factory's state. An old link to the domain lands there.

## Notes

- Saves live in the browser storage of the itch.io game domain, so players keep them across versions. The Help entry of the Menu shows the version as `x.y.z+commit`, where the commit matches the upload name.
- The debug console with cheats opens in every build.
- itch.io rejects an HTML5 upload with more than 1000 entries, and it shows the error only on the game page. It counts folders as entries too: the refused build had 1010 files in 49 folders, and itch reported 1059. `npm run build` fails when `dist` has more than 1000 files and folders together, so a release can never ship over the limit.
- Models and sounds ship as one pack file per folder, which keeps the build near 460 files. [Rendering and UI](architecture/render.md) says how the game reads them.
