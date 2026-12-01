// Antigravity CLI (`agy`) Subscription adapter for Project Sigma.
// Runs the unmodified `agy` headless in an isolated temp dir with a custom chat agent
// (see isolated-antigravity.js and subscriptions-reference/gemini/agy.js). The CLI owns
// its Google sign-in: this extension never reads, refreshes or sends the Antigravity
// OAuth token, as the Antigravity Terms (§6) require.

import { execFileSync } from 'node:child_process';
import { resolveAgyBinary } from './agy-executable.js';
export { resolveAgyBinary } from './agy-executable.js';
import { streamIsolatedAgy, isolatedAgyModels, isolatedAgyStatus } from './isolated-antigravity.js';

export function detectAgyVersion() {
    const bin = resolveAgyBinary();
    if (!bin) return null;
    try {
        const out = execFileSync(bin.command, [...bin.args, '--version'], {
            encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
            env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, windowsHide: true,
        }).trim();
        return out.match(/^(?:Antigravity(?: CLI)?[ /v]*)?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/im)?.[1] || null;
    } catch { return null; }
}

export function agyError(value, LlmError, status = null) {
    if (typeof value === 'string') { try { const parsed = JSON.parse(value); value = parsed.error || parsed; } catch {} }
    status = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
    const detail = typeof value === 'string' ? value : JSON.stringify(value);
    const message = `Antigravity${status ? ` HTTP ${status}` : ''}: ${detail || 'unknown failure'}`;
    const kind = status === 429 || /RESOURCE_EXHAUSTED|quota.{0,30}(?:exhaust|exceed|reached)|\b429\b/i.test(message) ? 'quota'
        : status === 401 || status === 403 || /UNAUTHENTICATED|oauth|authentication|invalid.grant/i.test(message) ? 'auth' : 'upstream';
    const error = new LlmError(kind, message.slice(0, 2000), { status: status || (kind === 'quota' ? 429 : kind === 'auth' ? 401 : 502), retryable: false });
    if (value && typeof value === 'object') error.code = value.error_code || value.code || value.status || value.type;
    return error;
}

export async function listAgyCliModels(signal) {
    return isolatedAgyModels(signal);
}

export async function* streamAgyCli(profile, req, signal, LlmError) {
    try {
        signal?.throwIfAborted();
        yield* streamIsolatedAgy(profile, req, signal, LlmError);
    } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError' || err?.kind) throw err;
        if (err?.name === 'TimeoutError') throw new LlmError('timeout', 'Antigravity request timed out', { retryable: false });
        throw agyError(err?.message || err, LlmError, err?.status);
    }
}

export async function chatAgyCli(profile, req, signal, LlmError) {
    let content = '';
    let reasoning = '';
    let finishReason = 'stop';
    let usage;
    for await (const part of streamAgyCli(profile, req, signal, LlmError)) {
        if (part.text) content += part.text;
        if (part.reasoning) reasoning += part.reasoning;
        if (part.done) {
            finishReason = part.done.finishReason ?? finishReason;
            usage = part.done.usage ?? usage;
        }
    }
    return {
        content,
        ...(reasoning ? { reasoning } : {}),
        finishReason,
        ...(usage ? { usage } : {}),
    };
}

export async function agyStatus() {
    return isolatedAgyStatus();
}
