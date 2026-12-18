# Conversation Tool Service Instructions

This repository is `tool-service-conversations`, an independently deployed Node 24.15 TypeScript service with service id `conversation-tools`. Keep it small and framework-free. It operates Erik conversations through delegated Erik API routes and is not a connector.

## Capability Boundary

1. Keep exactly the eight tools declared in [`src/manifest.ts`](src/manifest.ts): `list_conversations`, `create_conversation`, `get_conversation`, `rename_conversation`, `set_conversation_sharing`, `start_conversation_run`, `get_conversation_run`, and `abort_conversation`.
2. Keep capability behavior in [`src/conversations.ts`](src/conversations.ts) and update its handler map and [`src/manifest.ts`](src/manifest.ts) together.
3. Do not add hierarchy, archive, suspend, foreground turns, profile or model updates, direct storage, provider connections, connector setup, credentials, catalogues, browser routes, MCP, or another transport.
4. Keep product authorization, organization membership, actor-visible conversation selection, scoped storage, registry storage, accepted manifest revisions, and ordinary route behavior in erik-api. A manifest API route is only a ceiling on delegated authority.
5. Keep manifest parsing, invocation parsing, claim, registration, route-pattern matching, and result-envelope validation in the exact Git-pinned `@helloerik-ai/tool-service-runtime`.
6. Keep clean/build metadata, retained manifest generation, descriptor validation, artifacts, secret scanning, Dev deployment, and Dev rollback in the exact Git-pinned `@helloerik-ai/tool-service-deployment` CLI.
7. Keep both package pins at their reviewed full Git commits unless a separate task reviews an update. Never use a branch, tag, workspace link, local path, or floating range.

## Conversation Rules

1. Derive the current conversation only from the claimed invocation context. Refuse every tool when that context has no conversation.
2. Never accept actor id, organization id, current conversation id, invocation id, request id, exclusion ids, lineage, or model selection as model arguments.
3. `list_conversations` must read current metadata before the bare conversation array. Exclude the current conversation, and when current is shared filter every private entry before projection.
4. Read current and target metadata before every target operation. A shared current conversation must refuse a private target and refuse changing a shared target to private before mutation. A private current conversation may use API-visible actor-owned private targets and same-organization shared targets.
5. Create conversations with the current conversation's sharing flag. Do not send `requestId`; erik-api derives a namespaced request id from the authenticated invocation principal and preserves exact invocation replay.
6. Start runs with only the submitted `text`. Erik API derives authenticated lineage, retains conversation tools for recursive delegation, and delivers terminal child-run reports; this service sends no request id, exclusion, lineage, or model fields and does not deliver reports.
7. Return only bounded projected fields. Conversation titles are at most 100 characters and submitted turn text at most 32,000. Polling returns ClientRun status only from `running`, `completed`, `failed`, or `interrupted`, with required nonempty phase and string start time, plus bounded optional API-supplied final text up to 100,000 characters, error, `startedBy` up to 254 characters, and `textTruncated` only as literal `true`. Never return raw upstream objects, history, tool details, metrics, authorization data, credentials, or secrets.
8. Treat run polling as repeatable. Dispatch each mutation at most once; never redispatch after an unknown result.

## Security Boundaries

1. Parse the exact invocation route, method, content type, runtime headers, bounded streamed body, and tool arguments before claim. Atomically claim before reading capability state, performing work, or calling Erik.
2. Derive actor, organization, current conversation, manifest revision, deadline, and API route grants only from the claimed invocation. They are never trusted inbound identity headers.
3. Use only `DelegatedErikApiClient` in [`src/erik-api.ts`](src/erik-api.ts) for Erik calls. Do not use direct `fetch` from capability code.
4. Propagate `context.invocation.signal` through the generic client to all Erik I/O.
5. Report `not-started` only when no effect was dispatched or Erik returned a known refusal. After dispatch, transport failure, cancellation, timeout, server failure, or an unreadable success response is `unknown`.
6. Never log the registration secret, invocation credential, authorization headers, request bodies, environment values, private API responses, or thrown error details. Return only bounded safe errors.
7. Keep [`.env.example`](.env.example) and descriptors in [`environments/`](environments/) free of setting values and secrets. `serviceId` must match the parsed manifest.
8. Dev and Production descriptors stay blocked until operators confirm provisioning and the exact positive accepted manifest revision. Never invent a runner, deployment revision, or provisioning evidence.
9. Build provenance comes only from clean Git metadata. Production startup refuses missing, dirty, or development provenance.

## Verification

Preserve the baseline HTTP contract tests in [`test/contract.test.ts`](test/contract.test.ts). Capability tests in [`test/conversations.test.ts`](test/conversations.test.ts) must cover every tool, missing current context, current-target refusal, shared-to-private and shared-current unshare refusal, private-to-private and private-to-shared success, upstream refusal safety, bounded projections, exact route sequences and request bodies, API-derived namespaced replay behavior, uncertain mutations, and repeatable polling.

For every access or data guard, deliberately weaken it and confirm a focused test fails, then restore it.

Before handover:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
```

Create an artifact only from a clean task commit with `n exec 24.15.0 pnpm artifact`. Dev deployment and rollback use only `pnpm deploy:dev` and `pnpm rollback:dev`; never bypass a descriptor block, target identity, lock, digest, immutable release, public evidence, or restoration check.

Production deployment is outside the CLI. It uses only a clean `main` equal to `origin/main` through the configured Velumi GitHub source. Never upload a local archive or deploy Production from a task branch.
