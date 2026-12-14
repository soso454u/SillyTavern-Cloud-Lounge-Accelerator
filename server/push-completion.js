import { supportsPushRequest } from '../modules/push-protocol.js';

export const bridgeKey = Symbol.for('cloudmoon.push.1.19.1.v1');

function validPart(part) {
    return part && !part.tool_calls && !part.function_call && !part.refusal
        && (part.content == null || typeof part.content === 'string')
        && (!part.role || part.role === 'assistant');
}

function completeJson(json) {
    const choice = json?.choices?.[0];
    return !json?.error && Array.isArray(json?.choices) && json.choices.length === 1 && choice?.finish_reason === 'stop'
        && validPart(choice.message) && Boolean(choice.message.content?.trim()) && choice.message.content.trim() !== '...';
}

// Bound memory to one SSE event. Keep only enough reply text to reject empty placeholders.
function inspectStream(body, fail, ended) {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '', text = '', stopped = false, done = false;
    function parse(event) {
        if (event.length > 65536) throw Error();
        const lines = event.split(/\r?\n/).filter(line => line && !line.startsWith(':'));
        if (!lines.length) return;
        if (done || lines.some(line => !line.startsWith('data:'))) throw Error();
        const data = lines.map(line => line.slice(5).trimStart()).join('\n');
        if (data === '[DONE]') {
            if (!stopped) throw Error();
            done = true;
            return;
        }
        const json = JSON.parse(data);
        if (json.error || !Array.isArray(json.choices)) throw Error();
        if (!json.choices.length && json.usage) return;
        const choice = json.choices[0];
        if (stopped || json.choices.length !== 1 || choice.index !== 0 || !validPart(choice.delta)
            || (choice.finish_reason != null && choice.finish_reason !== 'stop')) throw Error();
        if (text.length < 4) text += (choice.delta.content ?? '').trim().slice(0, 4);
        stopped = choice.finish_reason === 'stop';
    }
    function read(chunk) {
        try {
            buffer += decoder.decode(chunk, { stream: true });
            const events = buffer.split(/\r?\n\r?\n/);
            buffer = events.pop();
            if (buffer.length > 65536) throw Error();
            for (const event of events) parse(event);
        } catch {
            body.off('data', read);
            fail();
        }
    }
    body.once('error', fail);
    body.once('close', () => { if (!body.readableEnded) fail(); });
    body.once('end', () => {
        try {
            if (done && text && text !== '...' && !(buffer + decoder.decode()).trim()) ended();
            else fail();
        } catch { fail(); }
    });
    body.on('data', read);
}

export function observeCompletion(request, response, signal, upstream, json, notify) {
    const data = request.body;
    if (!supportsPushRequest(data) || !upstream.ok || upstream.status !== 200
        || signal.aborted || response.destroyed || request.aborted) return;
    let verified = false, finished = false, closed = false;
    const fail = () => { closed = true; };
    const confirm = () => {
        if (closed || !verified || !finished || signal.aborted || response.statusCode !== 200) return;
        closed = true;
        setImmediate(() => Promise.resolve().then(notify).catch(() => console.warn('[CloudMoon] 后台推送处理失败')));
    };
    response.once('error', fail);
    response.once('close', () => { if (!finished) fail(); });
    response.once('finish', () => { finished = true; confirm(); });
    if (data.stream) {
        if (!upstream.body || !response.socket) return;
        inspectStream(upstream.body, fail, () => { verified = true; confirm(); });
    } else verified = completeJson(json);
}
