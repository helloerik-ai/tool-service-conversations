import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOOL_SERVICE_HEADERS, toolServiceInvocationPath, type ToolServiceApiGrant } from '@helloerik-ai/tool-service-runtime';
import { createToolServiceApp } from '../src/app.js';
import { conversationTools } from '../src/conversations.js';
import { manifest } from '../src/manifest.js';
import { claimResponse, invocationHeaders, withServer } from './harness.js';

interface ApiCall {
    method: string;
    path: string;
    body?: unknown;
}

const currentPrivate = { id: 'current', title: 'Current', shared: false, history: ['secret'] };
const currentShared = { ...currentPrivate, shared: true };
const targetPrivate = { id: 'target', title: 'Target', shared: false, history: ['secret'], metrics: { cost: 9 } };
const targetShared = { ...targetPrivate, shared: true };
const createdId = '123e4567-e89b-42d3-a456-426614174000';

function toolGrants(toolName: string): ToolServiceApiGrant[] {
    const tool = manifest.tools.find(candidate => candidate.name === toolName);
    assert.ok(tool);
    return tool.api;
}

function service(fetcher: typeof fetch) {
    return createToolServiceApp({
        apiUrl: 'http://127.0.0.1:3001',
        buildCommit: 'development',
        manifest,
        registration: () => undefined,
        tools: conversationTools,
        fetcher,
    });
}

async function invoke(
    toolName: string,
    argumentsValue: Record<string, unknown>,
    responder: (call: ApiCall) => Response | Promise<Response>,
    options: { conversationId?: string | null; invocationId?: string } = {},
): Promise<{ response: Response; calls: ApiCall[] }> {
    const calls: ApiCall[] = [];
    const fetcher: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        if (url.pathname === '/api/tool-service/invocation/claim') {
            return claimResponse(toolGrants(toolName), init, {
                conversationId: options.conversationId === undefined ? 'current' : options.conversationId,
            });
        }
        const call: ApiCall = {
            method: init?.method ?? 'GET',
            path: url.pathname,
            ...(typeof init?.body === 'string' && { body: JSON.parse(init.body) }),
        };
        calls.push(call);
        return responder(call);
    };
    let response!: Response;
    await withServer(service(fetcher), async origin => {
        response = await fetch(`${origin}${toolServiceInvocationPath(toolName)}`, {
            method: 'POST',
            headers: invocationHeaders({
                [TOOL_SERVICE_HEADERS.tool]: toolName,
                ...(options.invocationId && { [TOOL_SERVICE_HEADERS.invocation]: options.invocationId }),
            }),
            body: JSON.stringify(argumentsValue),
        });
    });
    return { response, calls };
}

function successfulResponder(): (call: ApiCall) => Response {
    let renamed = false;
    return call => {
        if (call.path === '/api/conversations') {
            if (call.method === 'POST') {
                return Response.json({
                    id: createdId,
                    title: null,
                    shared: false,
                    clientAction: { type: 'unsafe', url: 'drop', title: 'drop', actionId: 'drop' },
                    $erik: { unsafe: true },
                });
            }
            return Response.json([currentPrivate, targetShared]);
        }
        if (call.path === '/api/conversations/current/metadata') return Response.json(currentPrivate);
        if (call.path === '/api/conversations/target/metadata') {
            return Response.json(renamed ? { ...targetShared, title: 'Renamed', history: ['drop'] } : targetShared);
        }
        if (call.path === '/api/conversations/target' && call.method === 'PATCH') {
            renamed = true;
            return Response.json({ updated: true });
        }
        if (call.path === '/api/conversations/target/share') return Response.json({ ...targetShared, shared: false, secret: 'drop' });
        if (call.path === '/api/conversations/target/runs' && call.method === 'POST') {
            return Response.json({
                id: 'run-1',
                conversationId: 'target',
                status: 'running',
                phase: 'starting',
                startedAt: '2026-12-17T10:00:00.000Z',
                history: ['drop'],
                toolDetails: { secret: true },
            });
        }
        if (call.path === '/api/conversations/target/runs/run-1') {
            return Response.json({
                id: 'run-1',
                conversationId: 'target',
                status: 'running',
                phase: 'model',
                startedAt: '2026-12-17T10:00:00.000Z',
                history: ['drop'],
                metrics: { tokens: 10 },
            });
        }
        if (call.path === '/api/conversations/target/abort') {
            return Response.json({ interrupted: true, elapsedMs: 17 });
        }
        throw new Error(`Unexpected route: ${call.method} ${call.path}`);
    };
}

test('manifest exposes exactly eight tools with tight model arguments and route grants', () => {
    assert.deepEqual(manifest.tools.map(tool => tool.name), [
        'list_conversations',
        'create_conversation',
        'get_conversation',
        'rename_conversation',
        'set_conversation_sharing',
        'start_conversation_run',
        'get_conversation_run',
        'abort_conversation',
    ]);
    for (const tool of manifest.tools) {
        assert.equal(tool.inputSchema.additionalProperties, false);
        for (const forbidden of [
            'actorId', 'organizationId', 'currentConversationId', 'requestId', 'excludedToolServiceIds',
        ]) {
            assert.equal((tool.inputSchema.properties as Record<string, unknown>)[forbidden], undefined);
        }
    }
    assert.deepEqual(manifest.tools.map(tool => [tool.name, tool.api]), [
        ['list_conversations', [
            { method: 'GET', path: '/api/conversations' },
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
        ]],
        ['create_conversation', [
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
            { method: 'POST', path: '/api/conversations' },
        ]],
        ['get_conversation', [{ method: 'GET', path: '/api/conversations/{conversationId}/metadata' }]],
        ['rename_conversation', [
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
            { method: 'PATCH', path: '/api/conversations/{conversationId}' },
        ]],
        ['set_conversation_sharing', [
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
            { method: 'POST', path: '/api/conversations/{conversationId}/share' },
        ]],
        ['start_conversation_run', [
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
            { method: 'POST', path: '/api/conversations/{conversationId}/runs' },
        ]],
        ['get_conversation_run', [
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
            { method: 'GET', path: '/api/conversations/{conversationId}/runs/{runId}' },
        ]],
        ['abort_conversation', [
            { method: 'GET', path: '/api/conversations/{conversationId}/metadata' },
            { method: 'POST', path: '/api/conversations/{conversationId}/abort' },
        ]],
    ]);
    const getRun = manifest.tools.find(tool => tool.name === 'get_conversation_run');
    assert.ok(getRun?.outputSchema);
    const outputProperties = getRun.outputSchema.properties as Record<string, unknown>;
    assert.deepEqual(outputProperties.startedBy, { type: 'string', minLength: 1, maxLength: 254 });
    assert.deepEqual(outputProperties.textTruncated, { type: 'boolean', const: true });

    const create = manifest.tools.find(tool => tool.name === 'create_conversation');
    assert.ok(create?.outputSchema);
    assert.deepEqual(create.outputSchema, {
        type: 'object',
        properties: {
            $erik: {
                type: 'object',
                properties: {
                    version: { const: 1 },
                    modelResult: {
                        type: 'object',
                        properties: {
                            conversation: {
                                type: 'object',
                                properties: {
                                    id: { type: 'string', minLength: 1, maxLength: 200 },
                                    title: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }] },
                                    shared: { type: 'boolean' },
                                },
                                required: ['id', 'title', 'shared'],
                                additionalProperties: false,
                            },
                        },
                        required: ['conversation'],
                        additionalProperties: false,
                    },
                    clientAction: {
                        type: 'object',
                        properties: {
                            type: { const: 'open_conversation' },
                            conversationId: {
                                type: 'string',
                                pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',
                            },
                        },
                        required: ['type', 'conversationId'],
                        additionalProperties: false,
                    },
                },
                required: ['version', 'modelResult', 'clientAction'],
                additionalProperties: false,
            },
        },
        required: ['$erik'],
        additionalProperties: false,
    });
});

test('all eight tools use exact route sequences and return only projected fields', async () => {
    const cases: Array<{
        tool: string;
        argumentsValue: Record<string, unknown>;
        paths: string[];
        result: unknown;
    }> = [
        {
            tool: 'list_conversations', argumentsValue: {},
            paths: ['/api/conversations/current/metadata', '/api/conversations'],
            result: { conversations: [{ id: 'target', title: 'Target', shared: true }], truncated: false },
        },
        {
            tool: 'create_conversation', argumentsValue: {},
            paths: ['/api/conversations/current/metadata', '/api/conversations'],
            result: {
                $erik: {
                    version: 1,
                    modelResult: { conversation: { id: createdId, title: null, shared: false } },
                    clientAction: { type: 'open_conversation', conversationId: createdId },
                },
            },
        },
        {
            tool: 'get_conversation', argumentsValue: { conversationId: 'target' },
            paths: ['/api/conversations/current/metadata', '/api/conversations/target/metadata'],
            result: { conversation: { id: 'target', title: 'Target', shared: true } },
        },
        {
            tool: 'rename_conversation', argumentsValue: { conversationId: 'target', title: 'Renamed' },
            paths: [
                '/api/conversations/current/metadata',
                '/api/conversations/target/metadata',
                '/api/conversations/target',
                '/api/conversations/target/metadata',
            ],
            result: { conversation: { id: 'target', title: 'Renamed', shared: true } },
        },
        {
            tool: 'set_conversation_sharing', argumentsValue: { conversationId: 'target', shared: false },
            paths: ['/api/conversations/current/metadata', '/api/conversations/target/metadata', '/api/conversations/target/share'],
            result: { conversation: { id: 'target', title: 'Target', shared: false } },
        },
        {
            tool: 'start_conversation_run', argumentsValue: { conversationId: 'target', text: 'Do this' },
            paths: ['/api/conversations/current/metadata', '/api/conversations/target/metadata', '/api/conversations/target/runs'],
            result: { conversationId: 'target', runId: 'run-1' },
        },
        {
            tool: 'get_conversation_run', argumentsValue: { conversationId: 'target', runId: 'run-1' },
            paths: ['/api/conversations/current/metadata', '/api/conversations/target/metadata', '/api/conversations/target/runs/run-1'],
            result: {
                id: 'run-1',
                conversationId: 'target',
                status: 'running',
                phase: 'model',
                startedAt: '2026-12-17T10:00:00.000Z',
            },
        },
        {
            tool: 'abort_conversation', argumentsValue: { conversationId: 'target' },
            paths: ['/api/conversations/current/metadata', '/api/conversations/target/metadata', '/api/conversations/target/abort'],
            result: { conversationId: 'target', aborted: true },
        },
    ];
    for (const item of cases) {
        const { response, calls } = await invoke(item.tool, item.argumentsValue, successfulResponder());
        assert.equal(response.status, 200, item.tool);
        assert.deepEqual((await response.json() as { result: unknown }).result, item.result, item.tool);
        assert.deepEqual(calls.map(call => call.path), item.paths, item.tool);
    }
});

test('creation and run start omit service-controlled lineage and replay fields', async () => {
    const created = await invoke('create_conversation', {}, successfulResponder(), { invocationId: 'create-invocation' });
    assert.deepEqual(created.calls[1], {
        method: 'POST',
        path: '/api/conversations',
        body: { shared: false },
    });
    const started = await invoke(
        'start_conversation_run',
        { conversationId: 'target', text: 'Do this' },
        successfulResponder(),
        { invocationId: 'run-invocation' },
    );
    assert.deepEqual(started.calls[2], {
        method: 'POST',
        path: '/api/conversations/target/runs',
        body: { text: 'Do this' },
    });
});

test('create treats a non-lowercase-UUID upstream id as unknown after one dispatch', async () => {
    for (const id of ['not-a-uuid', '123E4567-E89B-42D3-A456-426614174000']) {
        let creates = 0;
        const { response, calls } = await invoke('create_conversation', {}, call => {
            if (call.path === '/api/conversations/current/metadata') return Response.json(currentPrivate);
            creates += 1;
            return Response.json({ id, title: null, shared: false });
        });
        const text = await response.text();
        assert.equal(response.status, 502);
        assert.equal(creates, 1);
        assert.deepEqual(calls.map(call => call.path), [
            '/api/conversations/current/metadata',
            '/api/conversations',
        ]);
        assert.match(text, /invalid_api_response/);
        assert.match(text, /"outcome":"unknown"/);
        assert.doesNotMatch(text, /open_conversation/);
    }
});

test('requires claimed current conversation and refuses the current conversation without API activity', async () => {
    const absent = await invoke('list_conversations', {}, successfulResponder(), { conversationId: null });
    assert.equal(absent.response.status, 400);
    assert.deepEqual(absent.calls, []);
    assert.match(await absent.response.text(), /current_conversation_required/);

    const currentTarget = await invoke('get_conversation', { conversationId: 'current' }, successfulResponder());
    assert.equal(currentTarget.response.status, 400);
    assert.deepEqual(currentTarget.calls, []);
    assert.match(await currentTarget.response.text(), /current_conversation_not_allowed/);
});

test('shared conversations refuse private targets after both metadata reads', async () => {
    const { response, calls } = await invoke('rename_conversation', {
        conversationId: 'target', title: 'No',
    }, call => {
        if (call.path.endsWith('/current/metadata')) return Response.json(currentShared);
        if (call.path.endsWith('/target/metadata')) return Response.json(targetPrivate);
        throw new Error('Mutation must not dispatch');
    });
    assert.equal(response.status, 403);
    assert.deepEqual(calls.map(call => call.path), [
        '/api/conversations/current/metadata',
        '/api/conversations/target/metadata',
    ]);
    assert.match(await response.text(), /target_not_allowed/);
});

test('shared current conversation refuses unsharing a shared target before mutation', async () => {
    const { response, calls } = await invoke(
        'set_conversation_sharing',
        { conversationId: 'target', shared: false },
        call => {
            if (call.path.endsWith('/current/metadata')) return Response.json(currentShared);
            if (call.path.endsWith('/target/metadata')) return Response.json(targetShared);
            throw new Error('Unshare mutation must not dispatch');
        },
    );
    assert.equal(response.status, 403);
    assert.deepEqual(calls.map(call => call.path), [
        '/api/conversations/current/metadata',
        '/api/conversations/target/metadata',
    ]);
    assert.match(await response.text(), /target_not_allowed/);
});

test('private current conversations allow both private and shared API-visible targets', async () => {
    for (const target of [targetPrivate, targetShared]) {
        const { response, calls } = await invoke('get_conversation', { conversationId: 'target' }, call => {
            if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
            return Response.json(target);
        });
        assert.equal(response.status, 200);
        assert.equal(calls.length, 2);
    }
});

test('upstream 401, 403, and 404 refusals expose no upstream body or target details', async () => {
    for (const status of [401, 403, 404]) {
        const { response } = await invoke('get_conversation', { conversationId: 'target' }, call => {
            if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
            return Response.json({ secret: 'UPSTREAM_PRIVATE_DETAIL' }, { status });
        });
        const text = await response.text();
        assert.equal(response.status, status);
        assert.doesNotMatch(text, /UPSTREAM_PRIVATE_DETAIL|target/);
        assert.match(text, /api_refused/);
        assert.match(text, /"outcome":"not-started"/);
    }
});

test('list reads current metadata, accepts a bare array, bounds projection, and drops extras', async () => {
    const conversations = [currentPrivate, ...Array.from({ length: 51 }, (_, index) => ({
        id: `other-${index}`,
        title: `Title ${index}`,
        shared: index % 2 === 0,
        history: ['drop'],
        secret: 'drop',
    }))];
    const { response, calls } = await invoke('list_conversations', {}, call => {
        if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
        return Response.json(conversations);
    });
    const value = await response.json() as { result: { conversations: unknown[]; truncated: boolean } };
    assert.equal(value.result.conversations.length, 50);
    assert.equal(value.result.truncated, true);
    assert.deepEqual(value.result.conversations[0], { id: 'other-0', title: 'Title 0', shared: true });
    assert.doesNotMatch(JSON.stringify(value), /history|secret/);
    assert.deepEqual(calls.map(call => call.path), [
        '/api/conversations/current/metadata',
        '/api/conversations',
    ]);
});

test('shared list filters private conversations and stops if current metadata is refused', async () => {
    const listed = await invoke('list_conversations', {}, call => {
        if (call.path.endsWith('/current/metadata')) return Response.json(currentShared);
        return Response.json([
            currentShared,
            targetPrivate,
            { id: 'hidden-private', title: { private: 'must not project' }, shared: false },
            targetShared,
            { id: 'other-shared', title: 'Other', shared: true, history: ['drop'] },
        ]);
    });
    assert.deepEqual((await listed.response.json() as { result: unknown }).result, {
        conversations: [
            { id: 'target', title: 'Target', shared: true },
            { id: 'other-shared', title: 'Other', shared: true },
        ],
        truncated: false,
    });

    const refused = await invoke('list_conversations', {}, call => {
        assert.equal(call.path, '/api/conversations/current/metadata');
        return Response.json({ private: 'drop' }, { status: 403 });
    });
    assert.equal(refused.response.status, 403);
    assert.deepEqual(refused.calls.map(call => call.path), ['/api/conversations/current/metadata']);
});

test('argument bounds and forbidden identity arguments are refused before delegated API activity', async () => {
    const cases = [
        ['rename_conversation', { conversationId: 'target', title: 'x'.repeat(101) }],
        ['start_conversation_run', { conversationId: 'target', text: 'x'.repeat(32_001) }],
        ['get_conversation', { conversationId: 'target', actorId: 'someone-else' }],
        ['get_conversation_run', { conversationId: 'target', runId: 'bad/id' }],
    ] as const;
    for (const [tool, argumentsValue] of cases) {
        const { response, calls } = await invoke(tool, argumentsValue, successfulResponder());
        assert.equal(response.status, 400, tool);
        assert.deepEqual(calls, [], tool);
    }
});

test('mutations never redispatch after an unknown outcome', async () => {
    const cases = [
        ['create_conversation', {}, '/api/conversations'],
        ['rename_conversation', { conversationId: 'target', title: 'Renamed' }, '/api/conversations/target'],
        ['set_conversation_sharing', { conversationId: 'target', shared: true }, '/api/conversations/target/share'],
        ['start_conversation_run', { conversationId: 'target', text: 'Do this' }, '/api/conversations/target/runs'],
        ['abort_conversation', { conversationId: 'target' }, '/api/conversations/target/abort'],
    ] as const;
    for (const [tool, argumentsValue, mutationPath] of cases) {
        let mutations = 0;
        const { response, calls } = await invoke(tool, argumentsValue, call => {
            if (call.path === '/api/conversations/current/metadata') return Response.json(currentPrivate);
            if (call.path === '/api/conversations/target/metadata') return Response.json(targetShared);
            if (call.path === mutationPath) {
                mutations += 1;
                throw new Error('connection lost after dispatch');
            }
            throw new Error(`Unexpected route ${call.path}`);
        });
        assert.equal(response.status, 502, tool);
        assert.equal(mutations, 1, tool);
        assert.equal(calls.at(-1)?.path, mutationPath, tool);
        assert.match(await response.text(), /"outcome":"unknown"/, tool);
    }
});

test('malformed mutation success responses remain unknown after one dispatch', async () => {
    for (const [tool, argumentsValue, mutationPath] of [
        ['create_conversation', {}, '/api/conversations'],
        ['rename_conversation', { conversationId: 'target', title: 'Renamed' }, '/api/conversations/target'],
        ['set_conversation_sharing', { conversationId: 'target', shared: true }, '/api/conversations/target/share'],
        ['start_conversation_run', { conversationId: 'target', text: 'Do this' }, '/api/conversations/target/runs'],
        ['abort_conversation', { conversationId: 'target' }, '/api/conversations/target/abort'],
    ] as const) {
        let mutations = 0;
        const { response, calls } = await invoke(tool, argumentsValue, call => {
            if (call.path === '/api/conversations/current/metadata') return Response.json(currentPrivate);
            if (call.path === '/api/conversations/target/metadata') return Response.json(targetShared);
            if (call.path === mutationPath) {
                mutations += 1;
                return Response.json({ privateUpstreamDetail: 'drop' });
            }
            throw new Error(`Unexpected route ${call.path}`);
        });
        const text = await response.text();
        assert.equal(response.status, 502, tool);
        assert.equal(mutations, 1, tool);
        assert.equal(calls.at(-1)?.path, mutationPath, tool);
        assert.match(text, /"outcome":"unknown"/, tool);
        assert.doesNotMatch(text, /privateUpstreamDetail/, tool);
    }
});

test('rename reads metadata only after confirmed update and keeps refresh failure unknown', async () => {
    let targetReads = 0;
    let patches = 0;
    const { response, calls } = await invoke(
        'rename_conversation',
        { conversationId: 'target', title: 'Renamed' },
        call => {
            if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
            if (call.path.endsWith('/target/metadata')) {
                targetReads += 1;
                return targetReads === 1
                    ? Response.json(targetShared)
                    : Response.json({ private: 'drop' }, { status: 404 });
            }
            patches += 1;
            return Response.json({ updated: true });
        },
    );
    assert.equal(response.status, 502);
    assert.equal(patches, 1);
    assert.equal(targetReads, 2);
    assert.deepEqual(calls.map(call => call.path), [
        '/api/conversations/current/metadata',
        '/api/conversations/target/metadata',
        '/api/conversations/target',
        '/api/conversations/target/metadata',
    ]);
    assert.match(await response.text(), /"outcome":"unknown"/);
});

test('run polling is repeatable and returns the bounded ClientRun projection', async () => {
    let polls = 0;
    const responder = (call: ApiCall): Response => {
        if (call.path === '/api/conversations/current/metadata') return Response.json(currentPrivate);
        if (call.path === '/api/conversations/target/metadata') return Response.json(targetShared);
        polls += 1;
        return Response.json({
            id: 'run-1',
            conversationId: 'target',
            status: polls === 1 ? 'running' : 'completed',
            phase: polls === 1 ? 'model' : 'done',
            startedAt: '2026-12-17T10:00:00.000Z',
            ...(polls === 2 && {
                text: 'Final answer',
                error: '',
                startedBy: 'actor-1',
            }),
            history: ['drop'],
            metrics: { cost: 1 },
        });
    };
    const first = await invoke('get_conversation_run', { conversationId: 'target', runId: 'run-1' }, responder);
    const second = await invoke('get_conversation_run', { conversationId: 'target', runId: 'run-1' }, responder);
    assert.equal(polls, 2);
    assert.deepEqual((await first.response.json() as { result: unknown }).result, {
        id: 'run-1',
        conversationId: 'target',
        status: 'running',
        phase: 'model',
        startedAt: '2026-12-17T10:00:00.000Z',
    });
    assert.deepEqual((await second.response.json() as { result: unknown }).result, {
        id: 'run-1',
        conversationId: 'target',
        status: 'completed',
        phase: 'done',
        startedAt: '2026-12-17T10:00:00.000Z',
        text: 'Final answer',
        error: '',
        startedBy: 'actor-1',
    });
});

test('poll returns API-supplied final text and truncation within bounds and drops extras', async () => {
    const { response } = await invoke(
        'get_conversation_run',
        { conversationId: 'target', runId: 'run-1' },
        call => {
            if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
            if (call.path.endsWith('/target/metadata')) return Response.json(targetShared);
            return Response.json({
                id: 'run-1',
                conversationId: 'target',
                status: 'completed',
                phase: 'done',
                startedAt: '2026-12-17T10:00:00.000Z',
                text: 'x'.repeat(100_000),
                error: 'e'.repeat(1_001),
                startedBy: 's'.repeat(254),
                textTruncated: true,
                history: ['drop'],
                toolDetails: { secret: true },
                metrics: { cost: 1 },
            });
        },
    );
    const result = (await response.json() as { result: Record<string, unknown> }).result;
    assert.equal((result.text as string).length, 100_000);
    assert.equal((result.error as string).length, 1_000);
    assert.equal((result.startedBy as string).length, 254);
    assert.equal(result.textTruncated, true);
    assert.equal(result.phase, 'done');
    assert.doesNotMatch(JSON.stringify(result), /history|toolDetails|metrics|secret/);
});

test('poll refuses startedBy beyond the API projection bound', async () => {
    const { response } = await invoke(
        'get_conversation_run',
        { conversationId: 'target', runId: 'run-1' },
        call => {
            if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
            if (call.path.endsWith('/target/metadata')) return Response.json(targetShared);
            return Response.json({
                id: 'run-1',
                conversationId: 'target',
                status: 'completed',
                phase: 'done',
                startedAt: '2026-12-17T10:00:00.000Z',
                startedBy: 's'.repeat(255),
            });
        },
    );
    assert.equal(response.status, 502);
    assert.match(await response.text(), /invalid_api_response/);
});

test('abort returns the API interrupted value, including false', async () => {
    const { response } = await invoke('abort_conversation', { conversationId: 'target' }, call => {
        if (call.path.endsWith('/current/metadata')) return Response.json(currentPrivate);
        if (call.path.endsWith('/target/metadata')) return Response.json(targetShared);
        return Response.json({ interrupted: false, elapsedMs: 4 });
    });
    assert.deepEqual((await response.json() as { result: unknown }).result, {
        conversationId: 'target',
        aborted: false,
    });
});
