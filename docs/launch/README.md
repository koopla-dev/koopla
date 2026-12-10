# Launching v0.1

What the v0.1 launch needs after its prep PR (BORG-419) merges, in order. The steps marked **owner** need the owner's accounts or name; agents never push `v*` tags.

| File                                           | What it is                                                   |
| ---------------------------------------------- | ------------------------------------------------------------ |
| [`launch-post.md`](launch-post.md)             | The launch post, a draft for the owner to publish            |
| [`show-hn.md`](show-hn.md)                     | The Show HN title, URL and text, a draft for the owner       |
| [`good-first-issues.md`](good-first-issues.md) | Seven issues to create on GitHub once the prep PR has merged |

## 1. koopla.dev

Merging to `main` deploys the site to GitHub Pages ([ADR-0027 §11](../adr/0027-site-package-astro-tokens-demo-and-lighthouse.md#11-deploy-github-pages-from-main)). Pages is on, with "GitHub Actions" as its source.

1. **Owner:** at the registrar, remove the parking records for `koopla.dev` and `www`, then add:

   | Type    | Host  | Value                  |
   | ------- | ----- | ---------------------- |
   | `A`     | `@`   | `185.199.108.153`      |
   | `A`     | `@`   | `185.199.109.153`      |
   | `A`     | `@`   | `185.199.110.153`      |
   | `A`     | `@`   | `185.199.111.153`      |
   | `AAAA`  | `@`   | `2606:50c0:8000::153`  |
   | `AAAA`  | `@`   | `2606:50c0:8001::153`  |
   | `AAAA`  | `@`   | `2606:50c0:8002::153`  |
   | `AAAA`  | `@`   | `2606:50c0:8003::153`  |
   | `CNAME` | `www` | `koopla-dev.github.io` |

2. **Owner, recommended:** verify `koopla.dev` for the `koopla-dev` organisation (the organisation's Settings › Pages › Add a domain), which adds one `TXT` record. Then no other account can serve a Pages site on the domain.
3. Once `dig +short koopla.dev` returns the four addresses, set the custom domain: `gh api -X PUT repos/koopla-dev/koopla/pages -f cname=koopla.dev`. When the certificate is issued, turn on HTTPS: `gh api -X PUT repos/koopla-dev/koopla/pages -F https_enforced=true`.
4. Check `https://koopla.dev`, `/docs/`, `/spec/`, `/changelog/` and `/install.sh`, then set the repository's Website: `gh repo edit koopla-dev/koopla --homepage https://koopla.dev`.

## 2. The release

1. **Owner:** push `v0.1.0-rc.1` on the prep PR's merge commit. It runs `publish` for real for the first time without moving `latest` ([ADR-0029 §2](../adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md)), and uses the notes in `site/src/content/releases/0.1.0.md`.
2. **Owner:** GHCR packages start private. Make `ghcr.io/koopla-dev/hub` public once, under the organisation's Packages, and re-run the `verify` job.
3. **Owner:** when the rc's `verify` jobs pass, push `v0.1.0`. The changelog shows the date in `0.1.0.md`: if it isn't the tag's day, an agent changes it in a PR first, and the tag goes on that merge commit.
4. When `v0.1.0`'s `verify` jobs pass, an agent opens `BORG-419: README and docs after v0.1.0` with the post-release changes in [`design/specs/readme.md`](../../design/specs/readme.md) §2.3 and §5: delete the README's `> [!NOTE]` pre-release note, tick **v0.1** in the Roadmap, swap the static `release · unreleased` badge for the live one, and remove the "Until the first release" notes in the docs' Quickstart and Self-hosting pages. They wait for the release because until then the image and packages don't exist and the live badge reads "no releases found" in red.
5. QA runs the README's commands on a clean machine against the release: `docker run …`, `docker logs koopla-hub`, `curl … | sh`, `koopla-hub`, `npm install --save-dev koopla`, `npx koopla init`, `npx koopla pair --hub http://localhost:7400`.

## 3. Going public

1. Create the issues in `good-first-issues.md` with their labels, then delete the file.
2. **Owner:** publish the launch post in [Discussions › Announcements](https://github.com/koopla-dev/koopla/discussions/categories/announcements) and link it from the `v0.1.0` release, then post Show HN.
3. **Owner:** find someone outside the team to install v0.1.0 from the website and connect two apps without help. That is BORG-419's "Done when".
