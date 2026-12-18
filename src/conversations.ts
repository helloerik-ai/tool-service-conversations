import type { JsonValue } from '@helloerik-ai/tool-service-runtime';
import { ToolExecutionError, type ToolContext, type ToolHandler } from './app.js';

const MAX_ID_LENGTH = 200;
const MAX_TITLE_LENGTH = 100;
const MAX_TEXT_LENGTH = 32_000;
const MAX_CONVERSATIONS = 50;
const MAX_RUN_TEXT_LENGTH = 100_000;
const MAX_RUN_ERROR_LENGTH = 1_000;
const MAX_STARTED_BY_LENGTH = 254;
const RUN_STATUSES = new Set(['running', 'completed', 'failed', 'interrupted']);
const LOWERCASE_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

type ConversationMetadata = Record<string, JsonValue> & {
    id: string;
    title: string | null;
    shared: boolean;
};

function invalidApiResponse(outcome: 'not-started' | 'unknown'): ToolExecutionError {
    return new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', outcome, 502);
}

function record(value: unknown, outcome: 'not-started' | 'unknown' = 'not-started'): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw invalidApiResponse(outcome);
    }
    return value as Record<string, unknown>;
}

function identifier(value: unknown, name: string): string {
    if (typeof value !== 'string' || value.length < 1 || value.length > MAX_ID_LENGTH || /[/?#]/u.test(value)) {
        throw new ToolExecutionError('invalid_arguments', `A valid ${name} is required.`, 'not-started', 400);
    }
    return value;
}

function exactArguments(argumentsValue: Record<string, JsonValue>, required: string[]): void {
    const keys = Object.keys(argumentsValue).sort();
    if (keys.length !== required.length || !required.slice().sort().every((key, index) => keys[index] === key)) {
        throw new ToolExecutionError('invalid_arguments', 'The tool arguments are invalid.', 'not-started', 400);
    }
}

function boundedText(value: unknown, name: string, maximum: number): string {
    if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
        throw new ToolExecutionError('invalid_arguments', `A valid ${name} is required.`, 'not-started', 400);
    }
    return value;
}

function booleanValue(value: unknown, name: string): boolean {
    if (typeof value !== 'boolean') {
        throw new ToolExecutionError('invalid_arguments', `A valid ${name} is required.`, 'not-started', 400);
    }
    return value;
}

function currentConversationId(context: ToolContext): string {
    const value = context.invocation.conversationId;
    if (!value) {
        throw new ToolExecutionError(
            'current_conversation_required',
            'This tool can only be used from a conversation.',
            'not-started',
            400,
        );
    }
    return identifier(value, 'current conversation');
}

function responseIdentifier(value: unknown, outcome: 'not-started' | 'unknown'): string {
    if (typeof value !== 'string' || value.length < 1 || value.length > MAX_ID_LENGTH || /[/?#]/u.test(value)) {
        throw invalidApiResponse(outcome);
    }
    return value;
}

function responseLowercaseUuid(value: unknown, outcome: 'not-started' | 'unknown'): string {
    if (typeof value !== 'string' || !LOWERCASE_UUID.test(value)) throw invalidApiResponse(outcome);
    return value;
}

function responseString(
    value: unknown,
    maximum: number,
    outcome: 'not-started' | 'unknown' = 'not-started',
): string {
    if (typeof value !== 'string' || value.length < 1 || value.length > maximum) {
        throw invalidApiResponse(outcome);
    }
    return value;
}

function projectMetadata(
    value: unknown,
    outcome: 'not-started' | 'unknown' = 'not-started',
): ConversationMetadata {
    const metadata = record(value, outcome);
    const id = responseIdentifier(metadata.id, outcome);
    if (typeof metadata.shared !== 'boolean') {
        throw invalidApiResponse(outcome);
    }
    const title = metadata.title === null || metadata.title === undefined
        ? null
        : typeof metadata.title === 'string'
            ? metadata.title.slice(0, MAX_TITLE_LENGTH)
            : (() => { throw invalidApiResponse(outcome); })();
    return { id, title, shared: metadata.shared };
}

async function metadata(context: ToolContext, conversationId: string): Promise<ConversationMetadata> {
    return projectMetadata(await context.erik.request({
        method: 'GET',
        path: `/api/conversations/${encodeURIComponent(conversationId)}/metadata`,
    }));
}

async function allowedTarget(argumentsValue: Record<string, JsonValue>, context: ToolContext): Promise<{
    current: ConversationMetadata;
    target: ConversationMetadata;
}> {
    const currentId = currentConversationId(context);
    const targetId = identifier(argumentsValue.conversationId, 'conversation id');
    if (targetId === currentId) {
        throw new ToolExecutionError('current_conversation_not_allowed', 'Choose another conversation.', 'not-started', 400);
    }
    const current = await metadata(context, currentId);
    const target = await metadata(context, targetId);
    if (current.shared && !target.shared) {
        throw new ToolExecutionError(
            'target_not_allowed',
            'That conversation cannot be used from this conversation.',
            'not-started',
            403,
        );
    }
    return { current, target };
}

function mutationResult(metadataValue: ConversationMetadata): JsonValue {
    return { conversation: metadataValue };
}

export const listConversations: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, []);
    const currentId = currentConversationId(context);
    const current = await metadata(context, currentId);
    const value = await context.erik.request({ method: 'GET', path: '/api/conversations' });
    if (!Array.isArray(value)) throw invalidApiResponse('not-started');
    const visible = value
        .filter(item => {
            const candidate = record(item);
            const id = responseIdentifier(candidate.id, 'not-started');
            if (typeof candidate.shared !== 'boolean') throw invalidApiResponse('not-started');
            return id !== currentId && (!current.shared || candidate.shared);
        })
        .map(value => projectMetadata(value));
    return {
        conversations: visible.slice(0, MAX_CONVERSATIONS),
        truncated: visible.length > MAX_CONVERSATIONS,
    };
};

export const createConversation: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, []);
    const current = await metadata(context, currentConversationId(context));
    const created = projectMetadata(await context.erik.request({
        method: 'POST',
        path: '/api/conversations',
        body: { shared: current.shared },
    }), 'unknown');
    const conversationId = responseLowercaseUuid(created.id, 'unknown');
    const result = mutationResult(created);
    return {
        $erik: {
            version: 1,
            modelResult: result,
            clientAction: { type: 'open_conversation', conversationId },
        },
    };
};

export const getConversation: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['conversationId']);
    const { target } = await allowedTarget(argumentsValue, context);
    return mutationResult(target);
};

export const renameConversation: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['conversationId', 'title']);
    const title = boundedText(argumentsValue.title, 'title', MAX_TITLE_LENGTH);
    const { target } = await allowedTarget(argumentsValue, context);
    const response = record(await context.erik.request({
        method: 'PATCH',
        path: `/api/conversations/${encodeURIComponent(target.id)}`,
        body: { title },
    }), 'unknown');
    if (response.updated !== true) throw invalidApiResponse('unknown');
    let renamed: ConversationMetadata;
    try { renamed = await metadata(context, target.id); }
    catch {
        throw new ToolExecutionError(
            'outcome_unknown',
            'The conversation was renamed but its updated metadata could not be read.',
            'unknown',
            502,
        );
    }
    return mutationResult(renamed);
};

export const setConversationSharing: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['conversationId', 'shared']);
    const shared = booleanValue(argumentsValue.shared, 'shared value');
    const { current, target } = await allowedTarget(argumentsValue, context);
    if (current.shared && !shared) {
        throw new ToolExecutionError(
            'target_not_allowed',
            'A shared conversation cannot make another conversation private.',
            'not-started',
            403,
        );
    }
    const updated = projectMetadata(await context.erik.request({
        method: 'POST',
        path: `/api/conversations/${encodeURIComponent(target.id)}/share`,
        body: { shared },
    }), 'unknown');
    return mutationResult(updated);
};

export const startConversationRun: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['conversationId', 'text']);
    const text = boundedText(argumentsValue.text, 'text', MAX_TEXT_LENGTH);
    const { target } = await allowedTarget(argumentsValue, context);
    const response = record(await context.erik.request({
        method: 'POST',
        path: `/api/conversations/${encodeURIComponent(target.id)}/runs`,
        body: { text },
    }), 'unknown');
    const runId = responseIdentifier(response.id, 'unknown');
    return { conversationId: target.id, runId };
};

export const getConversationRun: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['conversationId', 'runId']);
    const runId = identifier(argumentsValue.runId, 'run id');
    const { target } = await allowedTarget(argumentsValue, context);
    const response = record(await context.erik.request({
        method: 'GET',
        path: `/api/conversations/${encodeURIComponent(target.id)}/runs/${encodeURIComponent(runId)}`,
    }));
    const responseId = responseIdentifier(response.id, 'not-started');
    const responseConversationId = responseIdentifier(response.conversationId, 'not-started');
    if (responseId !== runId || responseConversationId !== target.id) throw invalidApiResponse('not-started');
    const status = responseString(response.status, 50);
    if (!RUN_STATUSES.has(status)) throw invalidApiResponse('not-started');
    const phase = responseString(response.phase, 100);
    const startedAt = responseString(response.startedAt, 100);
    const result: Record<string, JsonValue> = {
        id: responseId,
        conversationId: responseConversationId,
        status,
        phase,
        startedAt,
    };
    if (response.text !== undefined) {
        if (typeof response.text !== 'string' || response.text.length > MAX_RUN_TEXT_LENGTH) {
            throw invalidApiResponse('not-started');
        }
        result.text = response.text;
    }
    if (response.error !== undefined) {
        if (typeof response.error !== 'string') throw invalidApiResponse('not-started');
        result.error = response.error.slice(0, MAX_RUN_ERROR_LENGTH);
    }
    if (response.startedBy !== undefined) {
        result.startedBy = responseString(response.startedBy, MAX_STARTED_BY_LENGTH);
    }
    if (response.textTruncated !== undefined) {
        if (response.textTruncated !== true) throw invalidApiResponse('not-started');
        result.textTruncated = true;
    }
    return result;
};

export const abortConversation: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['conversationId']);
    const { target } = await allowedTarget(argumentsValue, context);
    const response = record(await context.erik.request({
        method: 'POST',
        path: `/api/conversations/${encodeURIComponent(target.id)}/abort`,
    }), 'unknown');
    if (typeof response.interrupted !== 'boolean'
        || typeof response.elapsedMs !== 'number' || !Number.isFinite(response.elapsedMs) || response.elapsedMs < 0) {
        throw invalidApiResponse('unknown');
    }
    return { conversationId: target.id, aborted: response.interrupted };
};

export const conversationTools = {
    list_conversations: listConversations,
    create_conversation: createConversation,
    get_conversation: getConversation,
    rename_conversation: renameConversation,
    set_conversation_sharing: setConversationSharing,
    start_conversation_run: startConversationRun,
    get_conversation_run: getConversationRun,
    abort_conversation: abortConversation,
} satisfies Record<string, ToolHandler>;
