// Only the native chat/completions route with the standard OpenAI wire format.
export function supportsPushRequest(body) {
    return ['openai', 'custom', 'openrouter'].includes(body?.chat_completion_source)
        && ['normal', 'swipe', 'regenerate', 'continue'].includes(body.type ?? 'normal')
        && !body.dryRun && !body.json_schema && (body.n == null || body.n === 1)
        && Array.isArray(body.messages) && typeof body.stream === 'boolean';
}
