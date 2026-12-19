# Releasing

A release is a GitHub release whose asset is `rederive-lh-<version>.zip`: the
built `dist\` files, which users extract into `<plugins directory>\rederive-lh\dist\`.

1. **Version.** Pick it by semver: a new capability bumps the minor, fixes only
   bump the patch. Set it in both places (`tests\build.test.ts` fails when they
   differ):

   ```bash
   npm version 0.3.0 --no-git-tag-version --ignore-scripts
   ```

   and `"version"` in `src\manifest.json`. Then commit and push.
2. **CI green.** Wait for the CI run of that exact commit to pass on Windows,
   macOS and Linux:

   ```bash
   gh run watch --exit-status
   ```

   On a failure, `gh run view --log-failed` prints the failing step.
3. **Zip.** `npm run package` refuses a dirty working tree, builds, and writes
   `release\rederive-lh-<version>.zip`, printing the commit it came from. Build
   the zip after the last commit, never before.
4. **Release.** Tag the same commit, with notes on what changed for users and
   the install steps (copy them from the previous release), plus "updating"
   when users must do anything beyond replacing `dist\`:

   ```bash
   gh release create v0.3.0 release/rederive-lh-0.3.0.zip --target main --title v0.3.0 --notes-file <notes.md>
   ```

   Without `gh`, use the browser: `releases/new?tag=v0.3.0&target=main&title=v0.3.0`
   on the repo fills the form, and the user attaches the zip.
5. **Verify.** `releases/latest` resolves to the new tag, and the downloaded zip
   has the same SHA-256 as `release\`'s.

**Catalog updates.** Rederive is listed in LearnHarness's community plugin catalog
(`https://learnharness.ai/community-plugins.json`), pinned to the release zip's
SHA-256. Since LearnHarness 0.9.0 users update with **Update now** or the opt-in
**Automatic updates**, but only while `dist\` is exactly what the catalog
installed. Otherwise the settings page says "Modified locally", or "Installed
manually" with no catalog record; those users reinstall once from Browse, as the
README's Updating section explains. Browse offers Install only when the plugin's
folder doesn't exist, or when it has a catalog record and no `dist\`. A plugin
can't ask how it was installed.

To list a new version, the hourly catalog check (when the maintainers have it
enabled) needs the highest newer stable release of the already reviewed plugin:
the same repo, owner and plugin ID, a tag `vX.Y.Z` matching the manifest, and
exactly one uploaded zip. Listing is not guaranteed and has no deadline. Never
replace or delete a listed release's tag or zip: that stops automatic listing.

Copies on 0.3.0 to 0.3.2 have the old self-updater (0.3.3 removes it), which reads
`releases/latest`, so keep the `vX.Y.Z` tag and the
`rederive-lh-<version>.zip` asset name for them. Those updaters also refuse a
release whose `minAppVersion` is higher than the running copy's. Since 0.4.0
`minAppVersion` is 0.9.0, so copies on 0.3.0 to 0.3.2 refuse it and must
reinstall from Browse; the release notes must say so first. A release whose
backend fails to activate also breaks the old updater: those users must replace
`dist\` by hand. That is what step 2's CI run guards.
