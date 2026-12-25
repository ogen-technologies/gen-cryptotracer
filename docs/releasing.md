# Preparing a GitHub release

The [public repository](https://github.com/ogen-technologies/gen-cryptotracer) distributes the source code for a local application. The console runs on the user's computer with Fastify, the workers and a database. Keep it on loopback.

| Download | Contents | Availability |
| --- | --- | --- |
| [Source ZIP from main](https://github.com/ogen-technologies/gen-cryptotracer/archive/refs/heads/main.zip) | Committed sources, documentation and `START.html` | Available from **Code → Download ZIP** |
| `gen-cryptotracer-v<version>.zip` | The tagged sources, `START.html` and the generated `demo.html` | Attached under **Assets** when the release is published |
| `demo.html` and `SHA256SUMS` | Standalone offline demo and checksums for both downloads | Attached to the same published release |

Keep the source ZIP usable on its own. GitHub also provides automatic source archives for tags. Those archives contain only committed files. [GitHub source archives](https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives)

## Validate a clean commit

1. Check that the release version is consistent across the workspace manifests, lockfile, both READMEs, Dockerfile, Compose image and [release notes](release-notes.md). Use a new tag for each version.
2. Review tracked files and the Git author details before publication. Keep private projects, provider credentials, notes, exports and development logs outside Git. The package script checks common private filenames. Review file contents separately.
3. In a clean checkout with Git, Node.js and the [test prerequisites](../CONTRIBUTING.md#verify-a-change), run the commands below.

```sh
npm ci
docker compose config --quiet
npm test
npm run release:prepare
cd dist/release
sha256sum --check SHA256SUMS
unzip -tq gen-cryptotracer-*.zip
```

On macOS use `shasum -a 256 -c SHA256SUMS`. The ZIP contains the committed files from `git archive` and the generated `demo.html`. The separate demo is the same file.

Extract the ZIP to an empty directory. Open `START.html` and `demo.html` offline and check both languages. In a disposable Docker environment, verify a fresh start, create a synthetic project, stop and restart, then check that the project remains available. The launcher intentionally reuses the same volume names across downloads.

## Review and publish

- Check the destination using `git remote -v`. Confirm that the publishing remote points to `ogen-technologies/gen-cryptotracer`. Review branch and tag protections, Actions permissions and private vulnerability reporting.
- Once the reviewed commit is on GitHub, create a fresh annotated tag matching the package version on that commit. Publish only that tag. Existing release tags must keep their original targets.
- The [CI workflow](../.github/workflows/ci.yml) runs tests and checks the package on pull requests, pushes to main and version tags. On a matching version tag, the release job receives the tested files and uses [GitHub CLI](https://cli.github.com/manual/gh_release_create) to create a draft. Only that job receives write access to repository contents.
- Check the target commit, both languages, ZIP, demo and checksums in the draft. Use **Publish release** after review. Verify the downloads while signed out before adding any direct release links to a README or the HTML guide.
