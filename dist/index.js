#!/usr/bin/env node
"use strict";
// ──────────────────────────────────────────────────────────────────────────────
// Covidence MCP Server — Claude-in-Chrome edition
//
// Supports two transports:
//   stdio  — for Claude Desktop (default, no config needed)
//   http   — for claude.ai web / remote hosting; set PORT env var to enable
//
// Tools:
//   covidence_login              — record login state, return navigation steps
//   covidence_set_criteria       — store inclusion/exclusion criteria for a review
//   covidence_screen             — run a full screening session (returns a prompt
//                                  Claude uses to drive Chrome)
//   covidence_log_vote           — record a vote in the session log
//   covidence_get_session_log    — return votes cast so far this session
//   covidence_nav                — get navigation instructions for any action
// ──────────────────────────────────────────────────────────────────────────────
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const sse_js_1 = require("@modelcontextprotocol/sdk/server/sse.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const zod_1 = require("zod");
const covidence_js_1 = require("./covidence.js");
const state = new covidence_js_1.CovicenceState();
// ── Tool definitions ──────────────────────────────────────────────────────────
const TOOLS = [
    {
        name: 'covidence_login',
        description: 'Start a Covidence session. Returns step-by-step instructions for Claude to ' +
            'navigate the login page using Chrome tools. The user\'s password is never ' +
            'passed through this server.',
        inputSchema: {
            type: 'object',
            properties: {
                email: { type: 'string', description: 'Covidence account email' },
            },
            required: ['email'],
        },
    },
    {
        name: 'covidence_set_criteria',
        description: 'Store inclusion/exclusion criteria for a specific review. ' +
            'Claude will apply these automatically during screening sessions.',
        inputSchema: {
            type: 'object',
            properties: {
                review_id: { type: 'string', description: 'Covidence review ID' },
                criteria: {
                    type: 'string',
                    description: 'Full inclusion/exclusion criteria as plain text. ' +
                        'Example: "Include: RCTs in adults with type 2 diabetes. ' +
                        'Exclude: animal studies, reviews, non-English."',
                },
            },
            required: ['review_id', 'criteria'],
        },
    },
    {
        name: 'covidence_screen',
        description: 'Run a screening session. Returns a complete prompt for Claude to use ' +
            'when navigating Covidence in Chrome — covering navigation, reading abstracts, ' +
            'applying criteria, and casting votes. Claude executes this using Chrome tools.',
        inputSchema: {
            type: 'object',
            properties: {
                review_id: { type: 'string', description: 'Covidence review ID' },
                batch_size: {
                    type: 'number',
                    description: 'Number of studies to screen in this batch (default 20)',
                    default: 20,
                },
                criteria_override: {
                    type: 'string',
                    description: 'Optional: override stored criteria for this session only',
                },
            },
            required: ['review_id'],
        },
    },
    {
        name: 'covidence_log_vote',
        description: 'Record a vote in the session log after Claude has cast it in Chrome. ' +
            'Used to track progress across a session.',
        inputSchema: {
            type: 'object',
            properties: {
                study_id: { type: 'string', description: 'Citation/study ID' },
                decision: {
                    type: 'string',
                    enum: ['yes', 'no', 'maybe'],
                    description: 'The vote cast',
                },
            },
            required: ['study_id', 'decision'],
        },
    },
    {
        name: 'covidence_get_session_log',
        description: 'Return a summary of all votes cast in the current session.',
        inputSchema: {
            type: 'object',
            properties: {
                clear: {
                    type: 'boolean',
                    description: 'If true, clears the log after returning it',
                    default: false,
                },
            },
            required: [],
        },
    },
    {
        name: 'covidence_nav',
        description: 'Get plain-English navigation instructions for a specific Covidence action. ' +
            'Claude uses these instructions to drive Chrome tools. ' +
            'Actions: login, list_reviews, go_to_screening, read_study, read_batch, ' +
            'cast_vote, get_progress.',
        inputSchema: {
            type: 'object',
            properties: {
                action: {
                    type: 'string',
                    enum: [
                        'login',
                        'list_reviews',
                        'go_to_screening',
                        'read_study',
                        'read_batch',
                        'cast_vote',
                        'get_progress',
                    ],
                },
                review_id: { type: 'string', description: 'Required for review-specific actions' },
                decision: {
                    type: 'string',
                    enum: ['yes', 'no', 'maybe'],
                    description: 'Required for cast_vote',
                },
                batch_size: {
                    type: 'number',
                    description: 'Required for read_batch (default 20)',
                    default: 20,
                },
            },
            required: ['action'],
        },
    },
];
// ── Request handlers ──────────────────────────────────────────────────────────
const server = new index_js_1.Server({ name: 'covidence-mcp', version: '2.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const a = (args ?? {});
    try {
        switch (name) {
            // ── Login ───────────────────────────────────────────────────────────────
            case 'covidence_login': {
                const email = zod_1.z.string().email().parse(a.email);
                state.markLoggedIn(email);
                const instructions = covidence_js_1.NAV.login(email);
                return {
                    content: [{
                            type: 'text',
                            text: `Session started for ${email}.\n\n` +
                                `**Navigation instructions for Chrome:**\n${instructions}\n\n` +
                                `After logging in, call covidence_set_criteria to store your ` +
                                `inclusion/exclusion criteria, then covidence_screen to start screening.`,
                        }],
                };
            }
            // ── Set criteria ────────────────────────────────────────────────────────
            case 'covidence_set_criteria': {
                const reviewId = zod_1.z.string().parse(a.review_id);
                const criteria = zod_1.z.string().min(10).parse(a.criteria);
                state.setCriteria(reviewId, criteria);
                return {
                    content: [{
                            type: 'text',
                            text: `Criteria saved for review ${reviewId}.\n\n` +
                                `Stored:\n${criteria}\n\n` +
                                `Call covidence_screen to start a screening session.`,
                        }],
                };
            }
            // ── Screen ──────────────────────────────────────────────────────────────
            case 'covidence_screen': {
                const reviewId = zod_1.z.string().parse(a.review_id);
                const batchSize = zod_1.z.number().int().min(1).max(100).default(20).parse(a.batch_size ?? 20);
                const override = a.criteria_override ? zod_1.z.string().parse(a.criteria_override) : null;
                const criteria = override ?? state.getCriteria(reviewId);
                if (!criteria) {
                    return {
                        content: [{
                                type: 'text',
                                text: `No criteria found for review ${reviewId}. ` +
                                    `Call covidence_set_criteria first, or pass criteria_override in this call.`,
                            }],
                    };
                }
                const prompt = (0, covidence_js_1.buildScreeningPrompt)(reviewId, criteria, batchSize);
                return {
                    content: [{
                            type: 'text',
                            text: `**Screening session ready.** Use the following instructions to drive Chrome:\n\n` +
                                `---\n${prompt}\n---\n\n` +
                                `After voting on each study, call covidence_log_vote to record it in the session log.`,
                        }],
                };
            }
            // ── Log vote ────────────────────────────────────────────────────────────
            case 'covidence_log_vote': {
                const studyId = zod_1.z.string().parse(a.study_id);
                const decision = zod_1.z.enum(['yes', 'no', 'maybe']).parse(a.decision);
                state.logVote(studyId, decision);
                const counts = state.getVoteCount();
                return {
                    content: [{
                            type: 'text',
                            text: `Logged: study ${studyId} → ${decision}\n` +
                                `Session totals: ${counts.yes} yes / ${counts.no} no / ${counts.maybe} maybe ` +
                                `(${counts.total} total)`,
                        }],
                };
            }
            // ── Session log ─────────────────────────────────────────────────────────
            case 'covidence_get_session_log': {
                const clear = zod_1.z.boolean().default(false).parse(a.clear ?? false);
                const log = state.getVoteLog();
                const counts = state.getVoteCount();
                if (clear)
                    state.clearVoteLog();
                if (log.length === 0) {
                    return { content: [{ type: 'text', text: 'No votes recorded in this session yet.' }] };
                }
                const rows = log
                    .map((v) => `  ${v.ts.slice(0, 19)}  [${v.decision.padEnd(5)}]  study ${v.studyId}`)
                    .join('\n');
                return {
                    content: [{
                            type: 'text',
                            text: `Session vote log (${log.length} votes):\n\n${rows}\n\n` +
                                `Totals: ${counts.yes} yes / ${counts.no} no / ${counts.maybe} maybe` +
                                (clear ? '\n\n(Log cleared)' : ''),
                        }],
                };
            }
            // ── Nav instructions ────────────────────────────────────────────────────
            case 'covidence_nav': {
                const action = zod_1.z.enum([
                    'login', 'list_reviews', 'go_to_screening',
                    'read_study', 'read_batch', 'cast_vote', 'get_progress',
                ]).parse(a.action);
                const reviewId = a.review_id ? zod_1.z.string().parse(a.review_id) : undefined;
                const decision = a.decision ? zod_1.z.enum(['yes', 'no', 'maybe']).parse(a.decision) : undefined;
                const batchSize = a.batch_size ? zod_1.z.number().parse(a.batch_size) : 20;
                let instructions;
                switch (action) {
                    case 'login':
                        instructions = covidence_js_1.NAV.login(state.email ?? '[email]');
                        break;
                    case 'list_reviews':
                        instructions = covidence_js_1.NAV.listReviews();
                        break;
                    case 'go_to_screening':
                        if (!reviewId)
                            throw new Error('review_id required for go_to_screening');
                        instructions = covidence_js_1.NAV.goToScreening(reviewId);
                        break;
                    case 'read_study':
                        instructions = covidence_js_1.NAV.readNextStudy();
                        break;
                    case 'read_batch':
                        instructions = covidence_js_1.NAV.readStudyBatch(batchSize);
                        break;
                    case 'cast_vote':
                        if (!decision)
                            throw new Error('decision required for cast_vote');
                        instructions = covidence_js_1.NAV.castVote(decision);
                        break;
                    case 'get_progress':
                        if (!reviewId)
                            throw new Error('review_id required for get_progress');
                        instructions = covidence_js_1.NAV.getProgress(reviewId);
                        break;
                    default:
                        throw new Error(`Unknown action: ${action}`);
                }
                return {
                    content: [{ type: 'text', text: instructions }],
                };
            }
            default:
                throw new types_js_1.McpError(types_js_1.ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
        }
    }
    catch (err) {
        if (err instanceof types_js_1.McpError)
            throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw new types_js_1.McpError(types_js_1.ErrorCode.InternalError, msg);
    }
});
// ── Start ─────────────────────────────────────────────────────────────────────
async function startStdio() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
}
async function startHttp(port) {
    // Keep one SSEServerTransport per active connection
    const transports = new Map();
    const httpServer = http_1.default.createServer(async (req, res) => {
        const url = new URL(req.url ?? '/', `http://localhost:${port}`);
        // CORS — allow requests from Anthropic's cloud infrastructure
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }
        // Health check
        if (url.pathname === '/health' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'ok', server: 'covidence-mcp', version: '2.0.0' }));
            return;
        }
        // SSE endpoint — Claude connects here to receive server-sent events
        if (url.pathname === '/sse' && req.method === 'GET') {
            const transport = new sse_js_1.SSEServerTransport('/messages', res);
            transports.set(transport.sessionId, transport);
            transport.onclose = () => transports.delete(transport.sessionId);
            await server.connect(transport);
            return;
        }
        // Message endpoint — Claude posts tool calls here
        if (url.pathname === '/messages' && req.method === 'POST') {
            const sessionId = url.searchParams.get('sessionId');
            const transport = sessionId ? transports.get(sessionId) : undefined;
            if (!transport) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Unknown session. Connect via /sse first.' }));
                return;
            }
            // Collect body then hand off to transport
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', async () => {
                const body = Buffer.concat(chunks).toString();
                const reqWithBody = Object.assign(req, { body });
                await transport.handlePostMessage(reqWithBody, res);
            });
            return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
    });
    httpServer.listen(port, () => {
        console.error(`covidence-mcp HTTP server running on port ${port}`);
        console.error(`SSE endpoint: http://localhost:${port}/sse`);
        console.error(`Share the public URL (e.g. via Railway/Render) with your teammates.`);
    });
}
async function main() {
    const port = process.env.PORT ? parseInt(process.env.PORT, 10) : null;
    if (port) {
        await startHttp(port);
    }
    else {
        await startStdio();
    }
}
main().catch((err) => {
    console.error('Fatal:', err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map