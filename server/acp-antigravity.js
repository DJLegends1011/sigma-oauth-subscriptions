// Image turns for the Antigravity subscription, through `agy acp` (Agent Client Protocol).
//
// `agy --print` takes text only (its stream-json input refuses image blocks), while
// `agy acp` advertises promptCapabilities.image. The Antigravity Terms (§6) allow wrapping
// the unmodified CLI through ACP. This runner keeps the print driver's isolation: the same
// custom chat agent (`--agent`, verified in the log), sandbox, scrubbed environment, a
// stop on any non-inert tool, watchdogs, and deletion of the session afterwards. agy keeps
// its own Google sign-in; nothing here reads or sends a token.

import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import {
    CHAT_AGENT_NAME, MIN_ISOLATION_VERSION, buildChatAgentMd, agyLaunchSpec, agyVersion, isolationSupport,
    buildAgyEnv, chatWorkspace, ensureChatAgent, lastUpstreamFailure,
} from './subscriptions-reference/gemini/agy.js';
import { IS_WINDOWS, envInt, envFlag } from './subscriptions-reference/common/platform.js';
import { runtimeDir } from './subscriptions-reference/common/runtime.js';
import { onAbort, abortError } from './subscriptions-reference/common/abort.js';

// Tools the isolated agent still has and that reach nothing (same list as the print driver).
const INERT_TOOLS = ['list_resources', 'read_resource', 'manage_task', 'finish'];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function acpFailure(message, { httpStatus, refusal = false } = {}) {
    const err = new Error(message);
    if (httpStatus) err.httpStatus = httpStatus;
    if (refusal) err.refusal = true;
    return err;
}

/** Whether agy's ACP log shows the custom agent loading: 'loaded' | 'fallback' | 'unknown'. */
export function acpAgentState(logText, agentName = CHAT_AGENT_NAME) {
    const text = String(logText ?? '');
    const escaped = agentName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`Agent "${escaped}" not found`).test(text) || /cascade trajectory \(agentScript=false\)/.test(text)) return 'fallback';
    if (/cascade trajectory \(agentScript=true\)/.test(text)) return 'loaded';
    return 'unknown';
}

/** An ACP tool call is inert when it names one of the tools that reach nothing. */
export function isInertToolCall(update) {
    const names = [update?.title, update?.kind, update?.rawInput?.name, update?._meta?.toolName, update?._meta?.antigravity?.toolName]
        .filter(v => typeof v === 'string').map(v => v.toLowerCase());
    return names.some(name => INERT_TOOLS.some(tool => name === tool || name.includes(tool) || name.includes(tool.replace('_', ' '))));
}

function killTree(proc) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    if (IS_WINDOWS && proc.pid) {
        const taskkill = join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'taskkill.exe');
        execFile(taskkill, ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, (err) => {
            if (err) { try { proc.kill(); } catch { /* already gone */ } }
        });
        return;
    }
    try { proc.kill('SIGTERM'); } catch { /* already gone */ }
    const hard = setTimeout(() => { if (proc.exitCode === null && proc.signalCode === null) { try { proc.kill('SIGKILL'); } catch { /* gone */ } } }, 3000);
    hard.unref?.();
}

function deleteConversation(id) {
    if (!id || !UUID.test(id)) return;
    const data = process.env.AGY_DATA_DIR || join(homedir(), '.gemini', 'antigravity-cli');
    for (const suffix of ['.pb', '.db', '.db-wal', '.db-shm', '.db-journal']) {
        try { rmSync(join(data, 'conversations', id + suffix), { force: true }); } catch { /* ignore */ }
    }
    try { rmSync(join(data, 'brain', id), { recursive: true, force: true }); } catch { /* ignore */ }
}

let runCounter = 0;

/**
 * One isolated ACP turn. Same contract as runAgy, but `blocks` are ACP content blocks
 * (text and image) instead of a stdin prompt.
 * @returns {Promise<{ usage: object|null, response: string, status: string|null }>}
 */
export async function runAgyAcp({
    blocks, agentSections, model, effort, onText, onReasoning, signal,
    timeoutMs = envInt('ST_SUBSCRIPTIONS_AGY_TIMEOUT_MS', 10 * 60 * 1000),
    firstOutputMs = envInt('ST_SUBSCRIPTIONS_AGY_FIRST_OUTPUT_MS', 240 * 1000),
    idleMs = envInt('ST_SUBSCRIPTIONS_AGY_IDLE_MS', 120 * 1000),
    agentCheckMs = 3000,
}) {
    const launch = agyLaunchSpec();
    if (!launch) throw acpFailure('Antigravity CLI (agy) not found.', { httpStatus: 400 });
    if (signal?.aborted) throw abortError();
    const support = isolationSupport(await agyVersion(launch));
    if (support.ok === false) throw acpFailure(support.message, { httpStatus: 400 });
    if (signal?.aborted) throw abortError();

    const cwd = chatWorkspace();
    ensureChatAgent(cwd);
    let agentName = CHAT_AGENT_NAME;
    let tempAgentDir = null;
    if (Array.isArray(agentSections) && agentSections.some(s => s && typeof s.content === 'string' && s.content.trim())) {
        // Same naming as the print driver, so its stale-agent sweep also clears ours.
        agentName = `${CHAT_AGENT_NAME}-${process.pid}-${Date.now()}-acp${++runCounter}`;
        tempAgentDir = join(cwd, '.agents', 'agents', agentName);
        try {
            mkdirSync(tempAgentDir, { recursive: true });
            writeFileSync(join(tempAgentDir, 'agent.md'), buildChatAgentMd({ name: agentName, sections: agentSections }));
        } catch (err) {
            throw acpFailure(`cannot write the isolated agy chat agent (${tempAgentDir}): ${err.message}`, { httpStatus: 500 });
        }
    }
    const logFile = join(runtimeDir('gemini-logs'), `agy-acp-${process.pid}-${Date.now()}-${++runCounter}.log`);
    const args = [...launch.args, 'acp', '--agent', agentName, '--log-file', logFile];
    if (envFlag('ST_SUBSCRIPTIONS_AGY_SANDBOX', true)) args.push('--sandbox');

    return new Promise((resolve, reject) => {
        let proc;
        try {
            proc = spawn(launch.command, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd, windowsHide: true, shell: false, env: buildAgyEnv() });
        } catch (err) {
            if (tempAgentDir) { try { rmSync(tempAgentDir, { recursive: true, force: true }); } catch { /* ignore */ } }
            reject(acpFailure(`failed to start agy (${launch.path}): ${err.message}`, { httpStatus: 500 }));
            return;
        }
        let nextId = 0;
        const pending = new Map();
        let sessionId = null;
        let response = '';
        let textStarted = false;
        let settled = false;
        let failed = false;
        let terminated = false;
        let stderr = '';
        const readLog = () => { try { return readFileSync(logFile, 'utf8'); } catch { return null; } };

        const finish = (err, value) => {
            if (settled) return;
            settled = true;
            if (watchdog) clearTimeout(watchdog);
            clearTimeout(deadline);
            offAbort();
            for (const { reject: r } of pending.values()) r(acpFailure('agy acp closed'));
            pending.clear();
            if (err) reject(err); else resolve(value);
            terminate();
        };
        const fail = (err) => { failed = true; finish(err); };
        const write = (msg) => { try { proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`); } catch { /* reported via close */ } };
        const call = (method, params) => new Promise((res, rej) => {
            const id = ++nextId;
            pending.set(id, { resolve: res, reject: rej });
            write({ id, method, params });
        });
        const terminate = () => {
            if (terminated) return;
            terminated = true;
            // Close the session so agy stops the turn, then make sure the process tree is gone.
            if (sessionId) write({ id: ++nextId, method: 'session/close', params: { sessionId } });
            try { proc.stdin.end(); } catch { /* ignore */ }
            setTimeout(() => killTree(proc), 1500).unref?.();
        };

        let watchdog = null;
        const arm = () => {
            if (settled) return;
            if (watchdog) clearTimeout(watchdog);
            const ms = textStarted ? idleMs : firstOutputMs;
            watchdog = setTimeout(() => {
                const upstream = lastUpstreamFailure(readLog());
                const what = textStarted ? `agy stopped streaming for ${Math.round(ms / 1000)}s mid-reply` : `agy produced no reply within ${Math.round(ms / 1000)}s`;
                fail(acpFailure(`${what}${upstream ? `; last upstream error: HTTP ${upstream.code} ${upstream.status}` : ''}`,
                    { httpStatus: !textStarted && upstream?.code >= 400 ? upstream.code : 504 }));
            }, ms);
            watchdog.unref?.();
        };
        const deadline = setTimeout(() => fail(acpFailure(`agy did not finish within ${Math.round(timeoutMs / 1000)}s`, { httpStatus: 504 })), timeoutMs);
        deadline.unref?.();
        const offAbort = onAbort(signal, () => finish(abortError()));

        proc.on('error', (err) => fail(acpFailure(`failed to start agy (${launch.path}): ${err.message}`, { httpStatus: 500 })));
        proc.stderr.on('data', (d) => { stderr = (stderr + String(d)).slice(-4000); });
        proc.stdin.on('error', () => { /* EPIPE when agy exits early; reported via close */ });

        const onUpdate = (update) => {
            const kind = update?.sessionUpdate;
            if (kind === 'agent_message_chunk') {
                const text = update.content?.type === 'text' ? update.content.text : '';
                if (!text) return;
                textStarted = true;
                arm();
                response += text;
                if (onText(text)) finish(null, { usage: null, response, status: 'STOPPED' });
            } else if (kind === 'agent_thought_chunk') {
                const text = update.content?.type === 'text' ? update.content.text : '';
                if (text) { arm(); onReasoning?.(text); }
            } else if (kind === 'tool_call' || kind === 'tool_call_update') {
                if (isInertToolCall(update)) { arm(); return; }
                if (kind === 'tool_call_update') return; // the start of this call was already judged
                fail(acpFailure(`Gemini tried to use a tool (${update.title || update.kind || 'unknown'}) in a roleplay chat; the reply was stopped. Tools are disabled for roleplay.`, { httpStatus: 502 }));
            } else {
                arm();
            }
        };

        createInterface({ input: proc.stdout }).on('line', (line) => {
            if (settled) return;
            const trimmed = line.trim();
            if (!trimmed.startsWith('{')) return;
            let msg;
            try { msg = JSON.parse(trimmed); } catch { return; }
            if (msg.method && msg.id != null) {
                // The agent asking the client for something (a permission, a file) means a real tool: refuse and stop.
                write({ id: msg.id, error: { code: -32601, message: 'not supported by this client' } });
                fail(acpFailure(`agy asked for ${msg.method} during a roleplay reply; the reply was stopped. Tools are disabled for roleplay.`, { httpStatus: 502 }));
                return;
            }
            if (msg.method === 'session/update') { onUpdate(msg.params?.update); return; }
            if (msg.id != null && pending.has(msg.id)) {
                const { resolve: res, reject: rej } = pending.get(msg.id);
                pending.delete(msg.id);
                if (msg.error) rej(acpFailure(`agy: ${msg.error.message || JSON.stringify(msg.error)}`, { httpStatus: /auth/i.test(msg.error.message || '') ? 401 : 502 }));
                else res(msg.result);
            }
        });

        proc.on('close', (code, sig) => {
            if (!settled) fail(acpFailure(`agy acp exited with ${code ?? sig}${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : ''}`, { httpStatus: 502 }));
            if (tempAgentDir) { try { rmSync(tempAgentDir, { recursive: true, force: true }); } catch { /* still locked */ } }
            deleteConversation(sessionId);
            try {
                if (failed && existsSync(logFile)) renameSync(logFile, join(runtimeDir('gemini-logs'), 'agy-last-failure.log'));
                else rmSync(logFile, { force: true });
            } catch { /* still locked or already gone */ }
        });

        (async () => {
            arm();
            const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
            if (init?.agentCapabilities?.promptCapabilities?.image !== true) {
                throw acpFailure('This agy build does not accept images over ACP; run `agy update`.', { httpStatus: 400 });
            }
            const session = await call('session/new', { cwd, mcpServers: [] });
            sessionId = session?.sessionId || null;
            // Nothing is sent to the model until the log confirms the isolated agent (or at least doesn't refute it).
            let state = acpAgentState(readLog(), agentName);
            for (const until = Date.now() + agentCheckMs; state === 'unknown' && Date.now() < until && !settled;) {
                await new Promise(r => setTimeout(r, 100));
                state = acpAgentState(readLog(), agentName);
            }
            if (state === 'fallback') {
                throw acpFailure(`agy did not load the isolated chat agent (${agentName}) and fell back to its full coding agent; the turn was stopped before anything was sent. Check that agy is ${MIN_ISOLATION_VERSION}+ (\`agy update\`).`, { httpStatus: 500 });
            }
            if (model) await call('session/set_model', { sessionId, modelId: model });
            if (effort) await call('session/set_config_option', { sessionId, configId: 'thought_level', value: effort });
            if (settled) return;
            const result = await call('session/prompt', { sessionId, prompt: blocks });
            const stop = result?.stopReason;
            if (stop === 'refusal') throw acpFailure('Gemini returned no reply (blocked by a safety filter or refused). Reword, regenerate, or go back a message.', { httpStatus: 422, refusal: true });
            if (stop === 'cancelled') throw abortError();
            if (!response) throw acpFailure('agy ended without a reply', { httpStatus: 502 });
            const u = result?.usage;
            finish(null, {
                response,
                status: stop === 'max_tokens' ? 'MAX_TOKENS' : 'SUCCESS',
                usage: u ? { input_tokens: u.inputTokens || 0, output_tokens: u.outputTokens || 0, cache_read_tokens: u.cachedReadTokens || 0, thinking_tokens: u.thoughtTokens || 0, total_tokens: u.totalTokens || 0 } : null,
            });
        })().catch(err => (err?.name === 'AbortError' ? finish(err) : fail(err)));
    });
}
