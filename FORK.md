# stanley50z/t3code fork

`sz/main` is upstream `pingdotgg/t3code` `main` plus a short series of patch commits. Fork `main` mirrors upstream.

## Patch policy

- When the user proposes a feature or bug fix, first search upstream `pingdotgg/t3code` issues and PRs, open and closed, and report what you find before writing code. The results decide which rule below applies.
- If the corresponding fix is already merged upstream, fetch and rebase `sz/main` onto the newest `upstream/main`, preserving unrelated fork changes and dropping duplicate patches. Use the merged fix through that rebase instead of implementing or cherry-picking it separately.
- A wanted feature or fix available in an unmerged upstream PR is pulled in as is, as one squashed commit with a `Fork-Upstream-PR: <number>` trailer, with no own patch alongside it. When upstream merges that PR, drop the patch during the rebase.
- A feature or fix with no upstream PR is implemented here, with a `Fork-Tracking:` trailer naming the related upstream issues or discussions.
- Every patch commit has a `Fork-Verify:` trailer listing the tests that check it.
- The fork carries the smallest change it can. When merged upstream work does everything a patch does (its own PR, another PR, or the same behavior built another way), drop the patch without asking. When upstream covers only part, keep just the part upstream lacks. Decide coverage by comparing the patch's diff with current upstream `main`, and state the verdict; never leave it to the user.
- When a pulled PR closes without merging, keep the patch, add a `Fork-Upstream-PR-State: closed` trailer and report why it closed. Do not ask whether to keep it.
- An open upstream PR counts as a swap candidate for an own implementation only if it does everything the patch does. Ignore partial ones.

`git log --format='%h %s%n%(trailers)' upstream/main..sz/main` lists the patches.

## Sync

Every change to `sz/main` (a rebase, a new or refreshed patch, any fork commit) must finish with the branch pushed to `origin` and a fresh Windows installer built from that source, with a clickable installer link in the final reply. Do it right away without asking. Verify the artifact exists before linking it; a source-only change is incomplete. Installing it stays manual.

A T3 scheduled task (Monday, Wednesday and Friday at 05:00) rebuilds `sz/main` on the latest upstream `main`. It drops patches that merged upstream work fully covers, refreshes pulled PRs that gained commits, reports open upstream PRs that fully cover our own patches, and runs each patch's `Fork-Verify` tests before force-pushing. It then builds the Windows installer as below, logging to `release/desktop-build.log`; installing it stays manual.

Uncommitted changes never stop a sync, and the user is not asked about them. Commit them first as their own patch, with the usual trailers and a message that says what they do, push, then sync as usual. The thread that made the changes says what they are for.

Sync reports link every upstream issue, PR and discussion they mention, and say what each one is about. When an issue or PR is closed, report why: merged, closed by a maintainer (quote the reason), or converted to a discussion (link the discussion and track that instead).

## Known test failures

These tests also fail on clean upstream on this Windows PC, so they don't block a sync. Each sync updates this list before pushing, without asking: add a failure once clean upstream fails with the same test name and error, and remove a listed test once it passes. Fold the edit into the commit that added this section.

- `apps/desktop/src/shell/DesktopShellEnvironment.test.ts`: any test failing with `PlatformError: NotFound: FileSystem.makeTempDirectoryScoped (undefined\temp/)`. The tests swap out `process.env`, which leaves Windows without a temp folder.
- `apps/server/src/os-jank.test.ts`, "falls back to existing CLI dirs when probes return no PATH": the received PATH has a temp path without its drive letter.
- `apps/server/src/provider/ProviderRegistry.test.ts`, "re-probes when settings change the codex binaryPath": `Test timed out in 120000ms`.
- `apps/server/src/provider/ProviderRegistry.test.ts`, "rebuilds only instances missing their CLI when a refresh finds a new login-shell PATH": `expected '/usr/bin' to equal '/opt/late:/usr/bin'`. The refresh reads the real Windows registry PATH.
- `apps/desktop/src/window/DesktopWindow.test.ts`, "isolates preview guests and passes them the primary-paste setting (enabled: false)": the received preload path uses `\` and the expected one `/`.
- `apps/mobile/src/features/threads/checkout-new-task-branch.test.ts`, "reuses an existing worktree without switching the project checkout": `expected 'Failure' to be 'Success'`.
- `evals/mcp-tool-use/run.test.ts`, "fleet case worlds survive decoding and reach the product-backed runner": `Test timed out in 5000ms`.

## Desktop build (Windows)

```sh
export PATH="$HOME/AppData/Local/vite-plus/bin:$HOME/.cargo/bin:$PATH"
set -a; . ./.env.desktop-build; set +a   # gitignored public T3 Connect config
export T3CODE_DESKTOP_VERSION=$(gh release list -R pingdotgg/t3code --limit 30 --exclude-drafts --json tagName -q '[.[].tagName | select(contains("-nightly."))][0] | ltrimstr("v")')
vp run dist:desktop:win:x64
```

Always build with the newest published upstream nightly release version, never a hand-picked one. The version picks the product name, so a stable or preview build installs `T3 Code (Beta).exe` beside the nightly's `T3 Code (Nightly).exe`; switching channels makes the installer drop the old shortcuts and breaks the user's taskbar pin. Over SSH the app installs the upstream runtime archive named by its own version on the remote host (`~/.t3/runtime/versions/<version>`), so an unpublished version fails with a curl 404 and remote hosts only ever run genuine upstream runtimes.

The installer lands in `release/`. It ships no update feed, so the installed app never replaces itself with upstream. Quit T3 Code before running it.
