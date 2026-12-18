import { parseToolServiceManifest, type JsonValue, type ToolServiceApiGrant } from '@helloerik-ai/tool-service-runtime';

const emptyInput = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
} satisfies Record<string, JsonValue>;

const conversationIdInput = {
    type: 'object',
    properties: {
        conversationId: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[^/?#]+$' },
    },
    required: ['conversationId'],
    additionalProperties: false,
} satisfies Record<string, JsonValue>;

const conversationSchema = {
    type: 'object',
    properties: {
        id: { type: 'string', minLength: 1, maxLength: 200 },
        title: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }] },
        shared: { type: 'boolean' },
    },
    required: ['id', 'title', 'shared'],
    additionalProperties: false,
} satisfies Record<string, JsonValue>;

const conversationOutput = {
    type: 'object',
    properties: { conversation: conversationSchema },
    required: ['conversation'],
    additionalProperties: false,
} satisfies Record<string, JsonValue>;

const createConversationOutput = {
    type: 'object',
    properties: {
        $erik: {
            type: 'object',
            properties: {
                version: { const: 1 },
                modelResult: conversationOutput,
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
} satisfies Record<string, JsonValue>;

const metadataGrant = { method: 'GET', path: '/api/conversations/{conversationId}/metadata' } as const;
const grants = (...values: ToolServiceApiGrant[]): ToolServiceApiGrant[] => values;

export const manifest = parseToolServiceManifest({
    version: 1,
    service: {
        id: 'conversation-tools',
        name: 'Conversation tools',
        description: 'Operate other Erik conversations without exposing their history.',
    },
    tools: [
        {
            name: 'list_conversations',
            title: 'List conversations',
            description: 'Lists up to 50 conversations allowed from the current conversation audience.',
            inputSchema: emptyInput,
            outputSchema: {
                type: 'object',
                properties: {
                    conversations: { type: 'array', maxItems: 50, items: conversationSchema },
                    truncated: { type: 'boolean' },
                },
                required: ['conversations', 'truncated'],
                additionalProperties: false,
            },
            api: grants(metadataGrant, { method: 'GET', path: '/api/conversations' }),
        },
        {
            name: 'create_conversation',
            title: 'Create conversation',
            description: 'Creates a conversation with the current conversation sharing setting.',
            inputSchema: emptyInput,
            outputSchema: createConversationOutput,
            api: grants(metadataGrant, { method: 'POST', path: '/api/conversations' }),
        },
        {
            name: 'get_conversation',
            title: 'Get conversation',
            description: 'Gets bounded metadata for another conversation without reading its history.',
            inputSchema: conversationIdInput,
            outputSchema: conversationOutput,
            api: grants(metadataGrant),
        },
        {
            name: 'rename_conversation',
            title: 'Rename conversation',
            description: 'Changes the title of another allowed conversation.',
            inputSchema: {
                type: 'object',
                properties: {
                    conversationId: conversationIdInput.properties.conversationId,
                    title: { type: 'string', minLength: 1, maxLength: 100 },
                },
                required: ['conversationId', 'title'],
                additionalProperties: false,
            },
            outputSchema: conversationOutput,
            api: grants(metadataGrant, { method: 'PATCH', path: '/api/conversations/{conversationId}' }),
        },
        {
            name: 'set_conversation_sharing',
            title: 'Set conversation sharing',
            description: 'Makes another allowed conversation private or shared.',
            inputSchema: {
                type: 'object',
                properties: {
                    conversationId: conversationIdInput.properties.conversationId,
                    shared: { type: 'boolean' },
                },
                required: ['conversationId', 'shared'],
                additionalProperties: false,
            },
            outputSchema: conversationOutput,
            api: grants(metadataGrant, { method: 'POST', path: '/api/conversations/{conversationId}/share' }),
        },
        {
            name: 'start_conversation_run',
            title: 'Start conversation run',
            description: 'Starts one background run in another allowed conversation with recursive delegation available.',
            inputSchema: {
                type: 'object',
                properties: {
                    conversationId: conversationIdInput.properties.conversationId,
                    text: { type: 'string', minLength: 1, maxLength: 32_000 },
                },
                required: ['conversationId', 'text'],
                additionalProperties: false,
            },
            outputSchema: {
                type: 'object',
                properties: {
                    conversationId: { type: 'string', minLength: 1, maxLength: 200 },
                    runId: { type: 'string', minLength: 1, maxLength: 200 },
                },
                required: ['conversationId', 'runId'],
                additionalProperties: false,
            },
            api: grants(metadataGrant, { method: 'POST', path: '/api/conversations/{conversationId}/runs' }),
        },
        {
            name: 'get_conversation_run',
            title: 'Get conversation run',
            description: 'Polls bounded status for a run in another allowed conversation.',
            inputSchema: {
                type: 'object',
                properties: {
                    conversationId: conversationIdInput.properties.conversationId,
                    runId: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[^/?#]+$' },
                },
                required: ['conversationId', 'runId'],
                additionalProperties: false,
            },
            outputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string', minLength: 1, maxLength: 200 },
                    conversationId: { type: 'string', minLength: 1, maxLength: 200 },
                    status: { type: 'string', enum: ['running', 'completed', 'failed', 'interrupted'] },
                    phase: { type: 'string', minLength: 1, maxLength: 100 },
                    startedAt: { type: 'string', minLength: 1, maxLength: 100 },
                    text: { type: 'string', maxLength: 100_000 },
                    error: { type: 'string', maxLength: 1_000 },
                    startedBy: { type: 'string', minLength: 1, maxLength: 254 },
                    textTruncated: { type: 'boolean', const: true },
                },
                required: ['id', 'conversationId', 'status', 'phase', 'startedAt'],
                additionalProperties: false,
            },
            api: grants(metadataGrant, {
                method: 'GET',
                path: '/api/conversations/{conversationId}/runs/{runId}',
            }),
        },
        {
            name: 'abort_conversation',
            title: 'Abort conversation',
            description: 'Aborts the active run in another allowed conversation.',
            inputSchema: conversationIdInput,
            outputSchema: {
                type: 'object',
                properties: {
                    conversationId: { type: 'string', minLength: 1, maxLength: 200 },
                    aborted: { type: 'boolean' },
                },
                required: ['conversationId', 'aborted'],
                additionalProperties: false,
            },
            api: grants(metadataGrant, { method: 'POST', path: '/api/conversations/{conversationId}/abort' }),
        },
    ],
});
