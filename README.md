# Erik Conversation Tools

`tool-service-conversations` is an independently deployed Node 24.15 TypeScript service with service id `conversation-tools`. It lets an Erik agent list, create, inspect, rename, share, run, poll, and abort conversations through delegated Erik API authority. It is not a connector and has no provider setup, credentials, catalogue, browser route, direct storage, or MCP transport.

The service publishes `/health` and `/.well-known/erik-tool-service.json`, registers against one environment-fixed Erik API, and accepts invocations at `/erik/tool-service/tools/<tool>`. The registration secret is used only for registration. Every tool invocation uses a separate short-lived credential that is atomically claimed before capability work.

## Tools

The reviewed manifest in [`src/manifest.ts`](src/manifest.ts) exposes exactly these tools:

1. `list_conversations` reads current metadata, lists up to 50 API-visible conversations, excludes the current conversation, and excludes private conversations when the current conversation is shared.
2. `create_conversation` creates a conversation with the current conversation's `shared` setting, returns its bounded metadata to the model, and asks the client to open it.
3. `get_conversation` returns bounded metadata for another conversation.
4. `rename_conversation` changes another conversation's title.
5. `set_conversation_sharing` changes another conversation's sharing setting.
6. `start_conversation_run` starts a run in another conversation with conversation tools retained for recursive delegation.
7. `get_conversation_run` polls a bounded run snapshot and is safe to repeat.
8. `abort_conversation` aborts the active run in another conversation and reports whether the API interrupted one.

The implementation in [`src/conversations.ts`](src/conversations.ts) accepts only model-controlled target ids, titles, text, and sharing choices. Actor id, organization id, current conversation id, invocation id, request id, excluded service ids, lineage, and model selection come from trusted code or the claimed invocation and are never model arguments.

## Audience Rules

Every tool requires a current conversation in the claimed invocation context. The service never accepts that identity from arguments.

1. Listing first reads current metadata. The current conversation is omitted, and a shared current conversation also omits every private entry before projection.
2. Target operations read current and target metadata before performing the requested operation.
3. A shared current conversation cannot target a private conversation or make a shared target private.
4. A private current conversation may target API-visible actor-owned private conversations and same-organization shared conversations. The Erik API remains responsible for visibility and organization scoping.
5. Creation reads current metadata and inherits its sharing setting.

Tool responses contain only bounded conversation id, title, sharing flag, run identity/status/phase/start time, optional API-supplied final text/error/starter/truncation, list truncation, or abort confirmation. Titles are limited to 100 characters, submitted turn text to 32,000 characters, returned final text to 100,000 characters, returned run errors to 1,000 characters, and `startedBy` to 254 characters. `textTruncated` is omitted unless the API supplies literal `true`. Raw upstream objects, history, tool details, metrics, and secrets are never returned.

## API Contract

[`src/erik-api.ts`](src/erik-api.ts) is the only Erik API client. It checks every method and canonical path against both the reviewed manifest grants and the claimed grants before network activity, sends only the invocation credential, refuses redirects, propagates cancellation and deadline, and bounds responses.

The capability uses these existing Erik routes:

1. `GET /api/conversations`, returning a bare conversation array
2. `POST /api/conversations` with `{ shared }`
3. `GET /api/conversations/{id}/metadata`
4. `PATCH /api/conversations/{id}` with `{ title }`, returning `{ updated: true }`; successful rename then refreshes target metadata
5. `POST /api/conversations/{id}/share` with `{ shared }`
6. `POST /api/conversations/{id}/runs` with `{ text }`, returning a snapshot id in `id`; erik-api derives authenticated lineage and automatically delivers the terminal child-run report
7. `GET /api/conversations/{id}/runs/{runId}`, returning the ClientRun projected by the polling tool
8. `POST /api/conversations/{id}/abort`, returning `{ interrupted, elapsedMs }`

Mutations are dispatched once. Create and run-start do not send a model-controlled or raw invocation request id. Run-start also sends no exclusion, lineage, or model fields. Delegated erik-api derives a namespaced request id and child lineage from the authenticated invocation principal, so an exact replay of the same invocation converges while request ids cannot collide across principals or capabilities. Erik API, not this service, delivers the report when a child run terminates. A transport failure, cancellation, timeout, unreadable success response, or server failure after dispatch produces an `unknown` outcome and is not retried. Polling run status is a repeatable read.

## Architecture

[`src/app.ts`](src/app.ts) owns the generic HTTP sequence: strict route, method, media type, bounded streaming read, runtime argument parsing, atomic claim, exact reviewed-versus-claimed grant validation, tool dispatch, cancellation handling, and bounded safe serialization. It refuses startup unless manifest tools and handlers match exactly.

[`src/registration.ts`](src/registration.ts) retains readiness only after strict registration succeeds. `/health` is `503 starting` before the first success and then reports generated Git commit plus Erik's accepted manifest revision and digest. A later heartbeat failure does not erase the last successful readiness evidence.

[`test/harness.ts`](test/harness.ts) supports the preserved baseline HTTP contract tests. [`test/conversations.test.ts`](test/conversations.test.ts) covers every tool, audience rules, exact route sequences, API refusals, projections, bounds, derived bodies, uncertain outcomes, and repeatable polling.

## Dependencies

[`package.json`](package.json) pins both shared packages to reviewed full Git commits:

1. `@helloerik-ai/tool-service-runtime`: `519efb0057bdc03b9ea5358482cf86f208c4fbbc`
2. `@helloerik-ai/tool-service-deployment`: `cc59deb1fa74f4a44ce541b68f97ae3de4aee2f5`

Never substitute a branch, tag, workspace link, local path, or floating range without a separate reviewed update.

## Local Development

Node 24.15.0 and pnpm 10.17.1 are required:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
cp .env.example .env
```

Fill the settings named in [`.env.example`](.env.example) locally without committing values, then run `n exec 24.15.0 pnpm dev`.

`pnpm build` delegates cleanup, clean-Git provenance, and retained exact manifest generation to the pinned deployment CLI. Dirty local builds report `development`. Dev and Production builds refuse dirty or missing Git provenance. The generated `dist/tool-service-manifest.json` is the exact manifest served by the compiled source and retained in artifacts.

## Environments

The descriptors in [`environments/`](environments/) bind `conversation-tools` to fixed API and service origins and contain setting names only. Local pairs with `http://127.0.0.1:3001`; Dev pairs with `https://api-dev.helloerik.ai` and `https://conversation-tools-dev.helloerik.ai`; Production pairs with `https://api.helloerik.ai` and `https://conversation-tools.helloerik.ai`.

Both nonlocal descriptors remain explicitly blocked. No runner, deployed revision, provisioning state, or accepted manifest revision has been inferred. Provisioning, DNS, target markers, private settings, registry installation, deployment, and rollback are platform actions outside implementation and local verification.

[`deploy/pod.yaml`](deploy/pod.yaml) defines the prospective Dev pod identity, non-root Node container, private `/run/tool-service/runtime.env`, `HOST=0.0.0.0`, loopback-only host publishing, and immutable repository-built release mount. It does not prove that a pod or route exists.

Production deployment, when separately authorized and provisioned, uses only a clean `main` equal to `origin/main` through the configured Velumi GitHub source. Never upload an artifact, deploy a task branch, change live configuration from repository scripts, or use the Dev CLI for Production.
