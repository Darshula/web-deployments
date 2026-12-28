# Web Deployments

A manifest-driven GitHub Releases-to-Vercel hosting assembler. Use the `static` adapter for HTML sites and the `dynamic` adapter for Node.js, Flask, Streamlit, or another HTTP server that can run in a Linux container. Both types support custom hostnames and mount paths. See the [architecture guide](docs/architecture.md) for the adapter contract and build lifecycle.

## Features

- Fetches the most recent **published non-prerelease** GitHub release (`latest`) or a pinned tag per project.
- Selects one ZIP release asset using a filename glob, verifies its SHA-256 when GitHub provides a digest, and extracts its files beneath an isolated namespace.
- Supports multiple hostnames and/or mount paths for each source project.
- Generates Vercel host-conditional rewrites and trailing-slash redirects from the *same* YAML manifest used by the downloader.
- Aborts deployment if a release is missing, the ZIP is invalid, the required HTML entrypoint is missing, or any project fails; Vercel keeps the previous successful deployment.
- Publishes a per-deployment JSON manifest at `/__meta/releases.json` containing exact GitHub release tags and assets.
- Supports Vercel Deploy Hooks for static-only projects and Vercel Services bundles for mixed deployments.
- Static requests are served from files. Dynamic requests invoke the configured application container.

## Requirements

- Node.js 22 or later, npm, GitHub repository with published ZIP release assets, and one Vercel project.
- Static ZIPs include an HTML entrypoint relative to the ZIP root (`index.html` by default). Dynamic ZIPs include the app source or executable and any inputs needed by its build command.
- Projects have correct URLs when hosted under any configured subpath. As agreed, this project does not rewrite HTML/CSS/JS asset URLs.
- Domains must be attached to the *same* Vercel project in **Settings > Domains** and their DNS must point at Vercel.

## Static quick start

The checked-in manifest serves the portfolio at `https://tanmay.pfolio.dev/` and the game at `https://tanmay.pfolio.dev/OpenGLGameEngine/`. Both entries use the latest published GitHub release.

1. Push this hosting repository, including `package-lock.json`, to the branch that Vercel will use for production.
2. Import the **hosting repository** into one Vercel project. Use the repository root and Node.js 22 or newer. The checked-in `vercel.ts` sets the Other framework, `npm ci --include=dev`, `npm run build`, and the `public` output directory.
3. In that project's **Settings > Domains**, assign `tanmay.pfolio.dev` to production and use the DNS target shown for that domain. Deploy or promote the hosting repository's production build. If the hostname returns `DEPLOYMENT_NOT_FOUND`, check the domain's project and production deployment assignment. [Vercel deployment error reference](https://vercel.com/docs/errors/deployment_not_found)
4. Open `/__meta/releases.json` on the production hostname to confirm both release tags. Check that `/` shows the portfolio, `/OpenGLGameEngine` redirects to `/OpenGLGameEngine/`, and the game runs from that mount.

Run `npm ci`, `npm run check`, and `npm run build` locally to reproduce the release assembly. Vercel's local dev server skips host-conditioned rules, so verify the domain assignment and hostname routing against the production URL.

### Example manifest

```yaml
projects:
  - id: opengl-engine
    type: static
    source:
      provider: github
      repository: Darshula/OpenGLGameEngine
      release: latest
      asset: '*-webgl.zip'
    hosting:
      - domain: tanmay.pfolio.dev
        path: /OpenGLGameEngine/
    entrypoint: index.html
    spa: false

  - id: portfolio
    type: static
    source:
      provider: github
      repository: Darshula/darshula.github.io
      release: latest
      asset: 'darshula.github.io-*.zip'
    hosting:
      - domain: tanmay.pfolio.dev
        path: /
      - domain: portfolio.pfolio.dev
        path: /
    entrypoint: index.html
    spa: false
```

Use only a **hostname** (no `https://`, wildcard, or port) and a **mount path** beginning and ending in `/`. The mount path can be `/`. Omitted `type` and `source.provider` fields default to `static` and `github` respectively. Use a single `hosting` object or a list of destinations.

Run `npm run validate` to inspect configured public URLs, and `npm run routes` to print generated rewrites. For a subpath mount, `/game` redirects to `/game/`, then `/game/` serves the site's entrypoint and `/game/assets/...` serves the corresponding archive files. More-specific mount paths are ordered ahead of shorter ones. Rules match the configured `host` header, so a Vercel preview URL *will not* match your custom-domain rules. Test through the configured custom hostname on production, or temporarily add a hostname for preview validation.

The manifest deliberately rejects exact duplicate hostname+mount combinations. Prefix overlap is supported: `/apps/` and `/apps/demo/` may be owned by different sites.

## Dynamic hosting with Vercel Services

Add a `dynamic` project alongside your static entries. Put the app files at the ZIP root so they are available in the container's `/app` working directory.

```yaml
projects:
  - id: dashboard
    type: dynamic
    source: { repository: YOUR_USERNAME/dashboard, asset: 'dashboard-*.zip' }
    hosting: { domain: dashboard.example.com, path: / }
    image: node:22-slim
    build: [npm, ci, --omit=dev]
    command: [node, server.mjs]
```

- `image` supplies the language runtime and system dependencies. `build` is an optional command run during the container image build. `command` starts the HTTP server. Both commands are argument arrays, so arguments with spaces stay intact. For shell syntax, make the shell explicit, for example `[sh, -c, 'exec node server.mjs --port "$PORT"']`. Node apps using `npm ci` must include `package-lock.json`.
- Listen on `0.0.0.0:80` by default. The container defaults `PORT` to `80`. If you override `PORT` in Vercel, configure your command to listen on that port. Vercel forwards the original URL, including the mount prefix. An app hosted at `/dashboard/` must serve that prefix and generate matching asset URLs. [Vercel Services routing](https://vercel.com/docs/services/routing)
- For Flask, use `image: python:3.12-slim`, `build: [pip, install, -r, requirements.txt]`, and `command: [gunicorn, --bind, '0.0.0.0:80', 'app:app']`. Include Flask and Gunicorn in the requirements file.
- For Streamlit, use the same Python image and dependency install with Streamlit in the requirements file. Use `command: [streamlit, run, app.py, --server.address=0.0.0.0, --server.port=80, --server.headless=true]`. For a mount like `/dashboard/`, add `--server.baseUrlPath=dashboard`. WebSocket connections are subject to function duration limits, and local session state can be lost when a container is replaced. [Vercel container and WebSocket behavior](https://vercel.com/kb/guide/docker-on-vercel-vs-render)

Build the Services bundle and deploy that directory to your Vercel project. Use the project's production domains for host-based routing, and clear any dashboard build or output overrides from the static-only setup.

```sh
npm run build:services
npx vercel@latest link --cwd vercel-bundle
npx vercel@latest deploy --cwd vercel-bundle --prod
```

For subsequent releases, rebuild the bundle before deploying. In CI, target the same project with `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, and a Vercel token. A static Git-based Deploy Hook does not upload the generated bundle. The bundle contains application source and release metadata, so keep secrets out of release ZIPs and build arguments. Set runtime secrets in Vercel. Only build releases, commands and base images you trust. [Vercel Services](https://vercel.com/docs/services) · [Vercel CLI deploy](https://vercel.com/docs/cli/deploy)

## Automatic new-release deployments for static-only projects

1. From the central Vercel project's **Settings > Git > Deploy Hooks**, create one Deploy Hook for `main`.
2. In each **source** project's GitHub repository, add a GitHub Actions secret named `VERCEL_DEPLOY_HOOK`, containing the hook URL. Treat it as a password: anyone with it can trigger rebuilds.
3. In the GitHub Actions job that **publishes** the release ZIP, insert the step in [`examples/release-publisher-step.yml`](examples/release-publisher-step.yml) **after** the successful `gh release create` command. This is a snippet to paste into each release workflow, not a standalone workflow.
4. A successful release triggers a fresh deployment. At build time the central assembler fetches the latest version of **every listed project**. Visitors receive new files when the deployment succeeds.

**Why in the publishing workflow?** GitHub Actions releases created using `GITHUB_TOKEN` do not normally trigger a second `release: published` GitHub Actions workflow. A step in the publisher avoids this event restriction.

No polling is used, and no central GitHub token is required for public releases. Optionally set `GITHUB_TOKEN` in Vercel's environment variables to a read-only token for higher GitHub API limits. For private release assets, also set `GITHUB_PRIVATE_ASSETS=true`; the downloader will use authenticated GitHub asset API URLs. Use least-privilege tokens.

**Updates are not instantaneous:** the hook runs after publication; the site changes only after Vercel finishes downloading, building, and promoting the deployment. A single release triggers a rebuild of the entire collection.

## Validation and security

- Every new release is resolved afresh during each build; failures abort the build, preserving the previously deployed production version.
- Each archive is limited to 100 MiB compressed and 500 MiB decompressed, with a 200 MiB per-file limit and at most 12,000 ZIP entries. Limits are defined in source code and can be raised for larger trusted sites.
- Extraction rejects absolute paths, `..`, backslashes, Unix symbolic links, control characters, and duplicate entries. It verifies known SHA-256 digests from GitHub's release API.
- The central repository should list **only trusted** source repositories and artifacts.
- Each build emits `/__meta/releases.json` so published versions can be audited.
- The last successful Vercel deployment stays available when a later deployment fails. Vercel's dashboard allows rolling back an *entire* deployment.

### Deliberate constraints

- **ZIP releases:** static projects need an HTML entrypoint. Dynamic projects run as HTTP containers and build dependencies when Vercel builds the image.
- **No SPA fallback routing in v1:** static files and explicitly generated HTML paths work. Client-only routes that need `index.html` fallback must be pre-rendered or handled with a later routing enhancement. The optional `spa` field accepts only `false`.
- **GitHub latest release:** GitHub determines `latest`, excluding drafts/prereleases, which is not guaranteed to equal the highest semantic version. Specify a tag to pin a release.
- **No shared download cache:** rebuilding fetches all artifacts again. This provides deterministic full assembly at small-project scale.
- **Concurrent updates:** multiple release hooks may start overlapping deployments. Vercel deployment promotion and hook scheduling do not provide a strict monotonic-release guarantee. For strict ordering, put a serialized GitHub Actions coordinator or deployment state check in front of the hook. This repository intentionally does *not* claim such a guarantee.
- **No automatic domain registration:** new hostnames must be added to the same Vercel project manually.
- **Vercel preview URLs:** hostname-conditioned rules target only the configured domains, so arbitrary preview hostnames do not automatically route.
- **Route count and output-size limits:** keep within the current limits of your Vercel account; this design is meant for a modest portfolio and demo collection.

## Developer commands

| Command | Action |
| --- | --- |
| `npm install` | Install packages and create `package-lock.json` |
| `npm run validate` | Validate the manifest and summarize routes |
| `npm run routes` | Show Vercel routing rules |
| `npm run build` | Download static releases and assemble `public/` |
| `npm run build:services` | Assemble static and dynamic releases into `vercel-bundle/` for Vercel Services |
| `npm test` | Run unit/integration tests with mocked GitHub requests |
| `npm run typecheck` | Type-check all TypeScript sources |
| `npm run check` | Type-check, test, and validate configuration |

## Reference

- [Vercel programmatic configuration](https://vercel.com/docs/project-configuration/vercel-ts)
- [Vercel host-conditioned rewrites](https://vercel.com/docs/routing/rewrites)
- [Vercel Deploy Hooks](https://vercel.com/docs/deploy-hooks)
- [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
