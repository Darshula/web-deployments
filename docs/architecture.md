# Deployment architecture

GitHub supplies release artifacts. A deployment adapter prepares each artifact for hosting. The Vercel integration publishes static files or container build contexts and maps public URLs to it.

```mermaid
flowchart LR
    A[Manifest] --> B[Adapter registry]
    B --> C[Deployment plan]
    C --> D[Vercel routing config]
    C --> E[Build orchestrator]
    F[GitHub Releases] --> G[Artifact download and verification]
    G --> E
    E --> H[Adapter preparation and validation]
    H --> I[Vercel files or Services bundle]
    I --> J[Published deployment]
    D --> J
```

## Configuration and planning

[Configuration](../src/config.ts) parses YAML and uses Zod to validate the shared fields `id`, `type`, `source`, and `hosting`. Omitted types default to `static`, and omitted source providers default to `github`. A single hosting destination is normalized to a list. IDs and hostname-plus-mount pairs must be unique. Hostnames are lowercased, and nested mounts on the same host are allowed.

The [registry factory](../src/adapters/index.ts) registers `static` and `dynamic`. A registry rejects duplicate adapter registrations and reports unknown types with a list of registered ones. Each adapter receives the remaining project keys and validates them with its options schema. Static options use a strict schema that catches misspelled keys. Adapter errors identify the project. The registry binds each adapter's validated options to the resulting deployment plan so callers can work with different plans without handling adapter-specific types.

## Build lifecycle

1. Load the manifest and compute Vercel routes from deployment plans. This catches conflicts before downloading any artifacts. Vercel evaluates the same plans in [vercel.ts](../vercel.ts), so this step needs neither GitHub access nor prepared files.
2. Resolve each GitHub release by latest or pinned tag, select one matching asset, and download it with bounded size and time. Verify the byte count and the SHA-256 digest when available. Private asset requests send credentials only to the GitHub API.
3. Invoke each registered adapter with the verified artifact and a new project-specific staging directory. Validate the prepared output before handing it to the Vercel integration, which installs static content under `__sites/<project-id>/` and container contexts under `apps/<project-id>/` in the Services bundle.
4. Write `__meta/releases.json` with the resolved release tags, assets, digests, and file counts. Replace the local output directory only after all projects have succeeded. Publication uses a local lock and retains a backup during the replacement. Temporary files are cleaned up after failures. If restoring a backup fails, the error reports where it is saved.
5. Vercel publishes the successful build. Static-only deployments can use a Deploy Hook. Mixed deployments build a Services bundle before uploading it through the Vercel CLI. The previous production deployment remains available if a build fails.

## Adapter contract

The [adapter interface and registry](../src/deployment.ts) use generics for options and preparation results. Implement an adapter by defining a unique `type`, a Zod `options` schema, and three operations.

- `describe(project, options)` checks adapter-specific compatibility with shared settings and returns a deterministic output description. It runs during manifest loading, before any artifacts are downloaded.
- `prepare({ artifact, directory }, options)` writes the prepared application under the supplied directory and returns a file count plus any adapter-specific validation data.
- `validateOutput(context, output, prepared)` checks that the files fulfill the description. The registry returns the validated output description and file count to the orchestrator.

The output contract distinguishes a static directory with an entry file from a container build context with a Dockerfile. Hosting destinations come from the shared project config. Adapters receive a dedicated working directory and should keep all writes inside it. Adapters are trusted build-time code. The staging directory is a filesystem convention and does not isolate code running in the build process.

Register a new implementation in [the registry factory](../src/adapters/index.ts), or use a custom registry with `parseManifest` or `loadManifest` in tests. The orchestrator invokes the same lifecycle for each registered type. An adapter whose output requires a new kind of hosting capability will also need an output contract and a provider integration that can publish it.

## Static adapter and Vercel

The [static adapter](../src/adapters/static.ts) requires a ZIP asset with an HTML entrypoint, defaulting to `index.html`. It uses the bounded ZIP extractor, which rejects unsafe paths, duplicate entries, and symlinks, and preserves nested assets such as CSS, JavaScript, and WebAssembly. Preparation does not execute the artifact or change its internal URLs. `spa: true` is rejected because a blanket fallback could capture missing assets and overlap other mounts.

The [Vercel integration](../src/routes.ts) translates the directory output and hosting destinations into host-conditioned rewrites and trailing-slash redirects, with more-specific mounts first. A single integration module is sufficient for the supported workflow. A general hosting-provider interface can wait until there is a second publishing model to accommodate. [Vercel programmatic configuration](https://vercel.com/docs/project-configuration/vercel-ts) · [Vercel rewrites](https://vercel.com/docs/routing/rewrites)

## Dynamic adapter and Vercel Services

The [dynamic adapter](../src/adapters/dynamic.ts) unpacks a verified release into a container build context. It generates a Dockerfile from the validated base image, optional build command, and startup command. Command arguments are serialized as Docker exec-form arrays. Assembly never runs these commands. Vercel runs the build command while building the image and the startup command when it starts a container.

The Vercel Services integration generates a `vercel.json` with one container service for each dynamic project and one file service for static sites and release metadata. Dynamic routes preserve the original request path. Static routes select the corresponding files inside the file service. Application source stays in its container context outside the public file service.

Services discover their build contexts before building, so the CLI uploads a preassembled bundle. The existing static Git workflow can still assemble `public/` during a Vercel build. Both paths fetch releases afresh and stage outputs before replacing a prior build. Release promotion order depends on the deployment workflow. See [Vercel Services routing](https://vercel.com/docs/services/routing) for the service selection rules.
