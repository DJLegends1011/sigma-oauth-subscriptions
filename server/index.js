// OAuth Subscriptions (Claude Code CLI, Codex CLI & Antigravity CLI), the server half:
// Registers three native connection kinds in Project Sigma:
//   1. "claude-subscription"      -> Claude Subscription (Claude Code CLI)
//   2. "codex-subscription"       -> ChatGPT / Codex Subscription (Codex CLI)
//   3. "antigravity-subscription" -> Antigravity Subscription (Antigravity CLI)

import {
    chatClaudeCli,
    streamClaudeCli,
    listClaudeCliModels,
    claudeStatus,
} from './claude-cli.js';
import {
    chatCodexCli,
    streamCodexCli,
    listCodexCliModels,
    codexStatus,
} from './codex-cli.js';
import {
    chatAgyCli,
    streamAgyCli,
    listAgyCliModels,
    agyStatus,
    agyError,
} from './antigravity-cli.js';

export function register(router, ctx) {
    const { LlmError } = ctx.llm.kit;

    const dbByProfile = new Map();
    let lastDb = null;

    ctx.hooks.add('llm.request', (req, facts) => {
        if (facts?.db) {
            lastDb = facts.db;
            if (facts.profileId) dbByProfile.set(facts.profileId, facts.db);
        }
        return req;
    });

    function readSettings(profile) {
        const db = (profile?.id && dbByProfile.get(profile.id)) || lastDb;
        const defaults = {
            claudeUseResume: true,
            claudeIdentityMode: false,
            claudeFastMode: false,
            codexReasoningSummary: 'auto',
            codexVerbosity: 'medium',
        };
        if (!db) return defaults;
        try {
            return {
                claudeUseResume: ctx.setting(db, 'claudeUseResume') !== false,
                claudeIdentityMode: ctx.setting(db, 'claudeIdentityMode') === true,
                claudeFastMode: ctx.setting(db, 'claudeFastMode') === true,
                codexReasoningSummary: String(ctx.setting(db, 'codexReasoningSummary') || 'auto'),
                codexVerbosity: String(ctx.setting(db, 'codexVerbosity') || 'medium'),
            };
        } catch {
            return defaults;
        }
    }

    // listModels has no db in Sigma's adapter contract. Bind the asking account
    // through our own authenticated route before the page opens its model picker.
    function rememberModelContext(db) {
        const profiles = ctx.stores?.llmProfiles?.listProfiles(db) || [];
        for (const profile of profiles) {
            // A model picker for a new draft can inherit any stored profile ID.
            dbByProfile.set(profile.id, db);
        }
    }

    ctx.events?.on((records, { db }) => {
        if (records.some(record => record.entity === 'llmProfile')) rememberModelContext(db);
    });

    router.get('/model-context', (req, res) => {
        rememberModelContext(req.db);
        res.json({ ok: true });
    });

    router.get('/status', async (_req, res) => {
        rememberModelContext(_req.db);
        try {
            const [claude, codex, antigravity] = await Promise.all([
                claudeStatus(),
                codexStatus(),
                agyStatus(),
            ]);
            res.json({ claude, codex, antigravity });
        } catch (err) {
            res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
        }
    });

    ctx.llm.registerAdapter({
        kind: 'claude-subscription',
        displayName: 'Claude Subscription (Claude Code CLI)',
        defaultBaseUrl: 'cli://claude-code',
        requiresBaseUrl: false,
        capabilities: {
            streaming: true,
            json: false,
            reasoning: true,
            vision: true,
        },
        paramTable: {
            maxTokens: 'max_tokens',
            stop: 'stop',
            reasoning: 'reasoning',
        },
        async chat(profile, req, signal) {
            return chatClaudeCli(profile, req, readSettings(profile), signal, LlmError);
        },
        async *chatStream(profile, req, signal) {
            yield* streamClaudeCli(profile, req, readSettings(profile), signal, LlmError);
        },
        async listModels() {
            return listClaudeCliModels();
        },
    });

    ctx.llm.registerAdapter({
        kind: 'codex-subscription',
        displayName: 'ChatGPT / Codex Subscription (Codex CLI)',
        defaultBaseUrl: 'cli://codex-app-server',
        requiresBaseUrl: false,
        capabilities: {
            streaming: true,
            json: false,
            reasoning: true,
            vision: true,
        },
        paramTable: {
            stop: 'stop',
            reasoning: 'reasoning',
        },
        async chat(profile, req, signal) {
            return chatCodexCli(profile, req, readSettings(profile), signal, LlmError);
        },
        async *chatStream(profile, req, signal) {
            yield* streamCodexCli(profile, req, readSettings(profile), signal, LlmError);
        },
        async listModels() {
            return listCodexCliModels();
        },
    });

    ctx.llm.registerAdapter({
        kind: 'antigravity-subscription',
        displayName: 'Antigravity Subscription (Antigravity CLI)',
        defaultBaseUrl: 'cli://antigravity',
        requiresBaseUrl: false,
        // Text turns run `agy --print`, picture turns `agy acp`; neither has sampler or output-limit flags.
        capabilities: {
            streaming: true,
            json: false,
            reasoning: true,
            vision: true,
        },
        paramTable: {
            stop: 'stop',
            reasoning: 'reasoning',
        },
        async chat(profile, req, signal) {
            return chatAgyCli(profile, req, signal, LlmError);
        },
        async *chatStream(profile, req, signal) {
            yield* streamAgyCli(profile, req, signal, LlmError);
        },
        async listModels(_profile, signal) {
            try {
                return await listAgyCliModels(signal);
            } catch (err) {
                if (signal?.aborted || err?.name === 'AbortError') throw err;
                if (err?.name === 'TimeoutError') throw new LlmError('timeout', 'Antigravity model discovery timed out');
                throw agyError(err?.message || err, LlmError, err?.status);
            }
        },
    });
}
