const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const User = require('../models/User');
const Store = require('../models/Store');
const { sendReorderRequestEmail, sendVoiceCallAndEmail } = require('../utils/procurement');

const PYTHON_PORT = process.env.INVEXA_PYTHON_PORT || 5055;
const PYTHON_BASE = `http://127.0.0.1:${PYTHON_PORT}`;
const CONFIRM_TTL_MS = Math.max(30, parseInt(process.env.INVEXA_CONFIRM_TTL_SECONDS || '120', 10)) * 1000;
const PYTHON_TIMEOUT_MS = Math.max(5000, parseInt(process.env.INVEXA_PYTHON_TIMEOUT_MS || '35000', 10));

// Shared loopback secret generated once per Node process (or provided by env)
const INTERNAL_SECRET = process.env.INVEXA_INTERNAL_SECRET || crypto.randomBytes(32).toString('hex');

const ACTION_ROLES = {
    adjust_stock: ['admin', 'owner'],
    create_product: ['admin', 'owner'],
    delete_product: ['admin', 'owner'],
    reorder_email: ['manager', 'admin', 'owner'],
    voice_call: ['manager', 'admin', 'owner'],
    record_sale: ['staff', 'manager', 'admin', 'owner']
};

let pythonProc = null;
let startPromise = null;
let workerRestartCount = 0;
let consecutiveCrashCount = 0;
let lastStartFailureAt = 0;

function resolvePythonExecutable() {
    const venvWin = path.join(__dirname, '..', 'python_agent', '.venv', 'Scripts', 'python.exe');
    const venvUnix = path.join(__dirname, '..', 'python_agent', '.venv', 'bin', 'python');
    if (fs.existsSync(venvWin)) return venvWin;
    if (fs.existsSync(venvUnix)) return venvUnix;
    return process.platform === 'win32' ? 'python' : 'python3';
}

function logEvent(level, event, fields = {}) {
    if (process.env.NODE_ENV === 'test' && process.env.INVEXA_DEBUG_LOGS !== 'true') return;
    const entry = {
        ts: new Date().toISOString(),
        component: 'node.invexaAgent',
        level,
        event,
        ...fields
    };
    const line = JSON.stringify(entry);
    if (level === 'error') console.error(line);
    else console.log(line);
}

async function fetchPythonHealth(endpoint = '/health/ready') {
    try {
        const res = await fetch(`${PYTHON_BASE}${endpoint}`, {
            headers: { 'X-Internal-Secret': INTERNAL_SECRET },
            signal: AbortSignal.timeout(2000)
        });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, data };
    } catch {
        return { ok: false, status: 0, data: {} };
    }
}

async function ensurePythonAgentRunning() {
    const ready = await fetchPythonHealth('/health/ready');
    if (ready.ok) return true;

    // If process is alive on /health/live while warming up, wait briefly before spawning
    const live = await fetchPythonHealth('/health/live');
    if (live.ok) {
        for (let i = 0; i < 20; i++) {
            await new Promise(r => setTimeout(r, 300));
            const r2 = await fetchPythonHealth('/health/ready');
            if (r2.ok) return true;
        }
    }

    if (startPromise) return startPromise;

    // Bounded crash-backoff so broken Python never enters an infinite restart loop
    const now = Date.now();
    if (consecutiveCrashCount >= 3 && now - lastStartFailureAt < 30000) {
        throw new Error('InveXa Python service is temporarily unavailable after repeated startup failures.');
    }

    startPromise = (async () => {
        const scriptPath = path.join(__dirname, '..', 'python_agent', 'app.py');
        if (!fs.existsSync(scriptPath)) {
            throw new Error('python_agent/app.py not found');
        }

        const pythonBin = resolvePythonExecutable();
        logEvent('info', 'python_worker_starting', { port: PYTHON_PORT });

        pythonProc = spawn(pythonBin, [scriptPath], {
            cwd: path.join(__dirname, '..'),
            env: {
                ...process.env,
                PYTHONIOENCODING: 'utf-8',
                INVEXA_PYTHON_PORT: String(PYTHON_PORT),
                INVEXA_INTERNAL_SECRET: INTERNAL_SECRET
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        pythonProc.stdout.on('data', (d) => {
            const msg = d.toString().trim();
            if (msg) logEvent('info', 'python_stdout', { msg: msg.slice(0, 300) });
        });
        pythonProc.stderr.on('data', (d) => {
            const msg = d.toString().trim();
            if (msg && !msg.includes('INFO:')) logEvent('warn', 'python_stderr', { msg: msg.slice(0, 300) });
        });
        pythonProc.on('exit', (code) => {
            logEvent('warn', 'python_worker_exited', { code });
            pythonProc = null;
            if (code !== 0 && code !== null) {
                consecutiveCrashCount += 1;
                lastStartFailureAt = Date.now();
            }
        });

        const stopChild = () => {
            if (pythonProc && !pythonProc.killed) {
                try { pythonProc.kill(); } catch { }
            }
        };
        process.once('exit', stopChild);
        process.once('SIGINT', stopChild);
        process.once('SIGTERM', stopChild);

        for (let i = 0; i < 45; i++) {
            await new Promise(r => setTimeout(r, 400));
            const r = await fetchPythonHealth('/health/ready');
            if (r.ok) {
                workerRestartCount += 1;
                consecutiveCrashCount = 0;
                logEvent('info', 'python_worker_ready', { port: PYTHON_PORT, workerRestartCount });
                return true;
            }
        }
        consecutiveCrashCount += 1;
        lastStartFailureAt = Date.now();
        throw new Error('Timed out waiting for InveXa Python AI service readiness');
    })().finally(() => {
        startPromise = null;
    });

    return startPromise;
}

// Short-TTL tenant verification cache (avoids 2 Atlas queries on every /transcribe, /tts, /chat burst;
// /confirm always bypasses cache to verify live user/store state before mutating data).
const TENANT_CACHE_TTL_MS = 30000;
const tenantVerifyCache = new Map();

// ─── Server-side Tenant & Role Verification Middleware ────────────────────────
async function verifyTenantContext(req, res, next) {
    try {
        const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());
        req.requestId = requestId;
        res.setHeader('X-Request-Id', requestId);

        if (!req.user?.userId || !req.user?.storeCode || !req.user?.storeDbName) {
            return res.status(401).json({ error: 'Invalid authentication context' });
        }

        const cacheKey = `${req.user.userId}:${req.user.storeCode}:${req.user.storeDbName}`;
        const bypassCache = req.path === '/confirm' || process.env.NODE_ENV === 'test';
        const cached = !bypassCache ? tenantVerifyCache.get(cacheKey) : null;
        if (cached && cached.expiresAt > Date.now()) {
            req.verifiedUser = cached.verifiedUser;
            return next();
        }

        const [user, store] = await Promise.all([
            User.findById(req.user.userId).select('email fullName role storeCode isEmailVerified').lean(),
            Store.findOne({ storeCode: req.user.storeCode, isActive: true }).select('storeName storeCode dbName').lean()
        ]);

        if (!user || !store) {
            tenantVerifyCache.delete(cacheKey);
            return res.status(403).json({ error: 'Store or user access is no longer active' });
        }
        if (user.storeCode !== store.storeCode || store.dbName !== req.user.storeDbName) {
            tenantVerifyCache.delete(cacheKey);
            return res.status(403).json({ error: 'Store tenant mismatch' });
        }

        const verifiedUser = {
            userId: String(user._id),
            email: user.email,
            fullName: user.fullName,
            role: String(user.role || 'staff').toLowerCase(),
            storeCode: store.storeCode,
            storeName: store.storeName,
            storeDbName: store.dbName
        };

        if (!bypassCache) {
            if (tenantVerifyCache.size >= 500) {
                const oldestKey = tenantVerifyCache.keys().next().value;
                tenantVerifyCache.delete(oldestKey);
            }
            tenantVerifyCache.set(cacheKey, { verifiedUser, expiresAt: Date.now() + TENANT_CACHE_TTL_MS });
        }

        req.verifiedUser = verifiedUser;
        next();
    } catch (err) {
        return res.status(500).json({ error: 'Tenant verification failed' });
    }
}

router.use(verifyTenantContext);

async function writeAudit(req, fields) {
    try {
        const VoiceAuditLog = req.models.VoiceAuditLog;
        if (!VoiceAuditLog) return;
        await VoiceAuditLog.create({
            requestId: req.requestId || '',
            userId: req.verifiedUser.userId,
            userEmail: req.verifiedUser.email,
            userRole: req.verifiedUser.role,
            storeCode: req.verifiedUser.storeCode,
            ...fields
        });
    } catch (err) {
        logEvent('error', 'audit_write_failed', { requestId: req.requestId, err: err.message });
    }
}

// GET /api/invexa-agent/health
router.get('/health', async (req, res) => {
    try {
        const ready = await fetchPythonHealth('/health/ready');
        res.json({
            ok: ready.ok,
            port: PYTHON_PORT,
            pythonReady: ready.ok,
            details: ready.data
        });
    } catch (err) {
        res.status(500).json({ ok: false, error: 'Health check failed' });
    }
});

// GET /api/invexa-agent/diagnostics
router.get('/diagnostics', async (req, res) => {
    try {
        const ready = await fetchPythonHealth('/health/ready');
        let pyMetrics = {};
        if (ready.ok) {
            const mRes = await fetch(`${PYTHON_BASE}/metrics`, {
                headers: { 'X-Internal-Secret': INTERNAL_SECRET },
                signal: AbortSignal.timeout(2000)
            }).catch(() => null);
            if (mRes && mRes.ok) pyMetrics = await mRes.json().catch(() => ({}));
        }
        const pendingCount = await req.models.PendingVoiceAction.countDocuments({
            storeCode: req.verifiedUser.storeCode,
            status: 'pending',
            expiresAt: { $gt: new Date() }
        });
        res.json({
            status: ready.ok ? 'ready' : 'degraded',
            workerRestartCount,
            pendingConfirmations: pendingCount,
            python: ready.data,
            metrics: pyMetrics
        });
    } catch (err) {
        res.status(500).json({ status: 'error', error: 'Diagnostics unavailable' });
    }
});

// GET /api/invexa-agent/audit
router.get('/audit', async (req, res) => {
    if (!['admin', 'owner'].includes(req.verifiedUser.role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
    }
    try {
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10)));
        const logs = await req.models.VoiceAuditLog.find({ storeCode: req.verifiedUser.storeCode })
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();
        res.json(logs);
    } catch (err) {
        res.status(500).json({ error: 'Failed to load audit logs' });
    }
});

// POST /api/invexa-agent/chat
router.post('/chat', async (req, res) => {
    const startMs = Date.now();
    try {
        await ensurePythonAgentRunning();
        const { message, geminiApiKey, history, turnId, uiContext } = req.body || {};
        if (!message || !String(message).trim()) {
            return res.status(400).json({ error: 'Message is required' });
        }
        const cleanMessage = String(message).trim().slice(0, 1500);
        const safeTurnId = String(turnId || crypto.randomUUID()).slice(0, 64);

        const sanitizeCards = (list) => Array.isArray(list)
            ? list.slice(0, 100).map((c) => ({
                cardNumber: Number.isFinite(Number(c?.cardNumber)) ? parseInt(c.cardNumber, 10) : 0,
                productId: String(c?.productId || '').slice(0, 64),
                productName: String(c?.productName || '').slice(0, 140),
                suggestedQuantity: Number.isFinite(Number(c?.suggestedQuantity)) ? parseInt(c.suggestedQuantity, 10) : 0
            })).filter((c) => c.cardNumber >= 1 && (c.productId || c.productName))
            : [];

        const safeUiContext = uiContext && typeof uiContext === 'object' ? {
            activeSection: String(uiContext.activeSection || 'dashboard').slice(0, 32),
            alerts: sanitizeCards(uiContext.alerts),
            reorder: sanitizeCards(uiContext.reorder)
        } : null;

        const pyRes = await fetch(`${PYTHON_BASE}/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Internal-Secret': INTERNAL_SECRET,
                'X-Request-Id': req.requestId
            },
            body: JSON.stringify({
                message: cleanMessage,
                turnId: safeTurnId,
                storeDbName: req.verifiedUser.storeDbName,
                storeName: req.verifiedUser.storeName,
                userRole: req.verifiedUser.role,
                userName: req.verifiedUser.fullName,
                geminiApiKey: geminiApiKey || process.env.GEMINI_API_KEY || '',
                history: Array.isArray(history) ? history.slice(-8) : [],
                uiContext: safeUiContext
            }),
            signal: AbortSignal.timeout(PYTHON_TIMEOUT_MS)
        });

        const data = await pyRes.json().catch(() => ({}));
        if (!pyRes.ok) {
            return res.status(pyRes.status).json({ error: data.detail || data.error || 'Agent error' });
        }

        // Convert any server-proposed mutation into an action-bound PendingVoiceAction
        let clientConfirmation = null;
        if (data.pendingConfirmation) {
            const conf = data.pendingConfirmation;
            const allowedRoles = ACTION_ROLES[conf.action] || [];
            if (!allowedRoles.includes(req.verifiedUser.role)) {
                await writeAudit(req, {
                    turnId: safeTurnId,
                    event: 'access_denied',
                    action: conf.action,
                    status: 'blocked',
                    summary: `Role ${req.verifiedUser.role} denied proposal ${conf.action}`
                });
                return res.status(403).json({
                    error: `Permission denied: your role (${req.verifiedUser.role}) cannot execute ${conf.action}.`
                });
            }

            const pendingActionId = crypto.randomUUID();
            const idempotencyKey = crypto.randomUUID();
            const expiresAt = new Date(Date.now() + CONFIRM_TTL_MS);
            const requiresManualPhrase = conf.action === 'delete_product';
            const expectedConfirmationText = requiresManualPhrase ? (conf.payload?.productName || 'DELETE') : '';

            await req.models.PendingVoiceAction.create({
                pendingActionId,
                idempotencyKey,
                userId: req.verifiedUser.userId,
                userEmail: req.verifiedUser.email,
                userRole: req.verifiedUser.role,
                storeCode: req.verifiedUser.storeCode,
                storeDbName: req.verifiedUser.storeDbName,
                turnId: safeTurnId,
                requestId: req.requestId,
                action: conf.action,
                badge: conf.badge || 'Confirmation Required',
                danger: Boolean(conf.danger),
                title: conf.title,
                summary: conf.summary,
                details: Array.isArray(conf.details) ? conf.details : [],
                payload: conf.payload,
                requiresManualPhrase,
                expectedConfirmationText,
                status: 'pending',
                expiresAt
            });

            await writeAudit(req, {
                turnId: safeTurnId,
                pendingActionId,
                event: 'action_proposed',
                action: conf.action,
                recordIds: conf.payload?.productId ? [String(conf.payload.productId)] : [],
                status: 'pending',
                summary: conf.summary
            });

            const isReorderAction = ['reorder_email', 'voice_call'].includes(conf.action);
            // Never send the raw execution payload back to the browser as authority
            clientConfirmation = {
                pendingActionId,
                turnId: safeTurnId,
                action: conf.action,
                badge: conf.badge,
                danger: Boolean(conf.danger),
                title: conf.title,
                summary: conf.summary,
                details: conf.details,
                requiresManualPhrase,
                expectedConfirmationText,
                editableQuantity: isReorderAction && Number.isFinite(Number(conf.payload?.quantity))
                    ? parseInt(conf.payload.quantity, 10)
                    : null,
                expiresAt: expiresAt.toISOString()
            };
        }

        logEvent('info', 'chat_complete', {
            requestId: req.requestId,
            turnId: safeTurnId,
            storeCode: req.verifiedUser.storeCode,
            toolsUsed: data.toolsUsed || [],
            hasPending: Boolean(clientConfirmation),
            durationMs: Date.now() - startMs
        });

        res.json({
            reply: data.reply,
            needsApiKey: Boolean(data.needsApiKey),
            uiActions: Array.isArray(data.uiActions) ? data.uiActions : [],
            pendingConfirmation: clientConfirmation,
            toolsUsed: Array.isArray(data.toolsUsed) ? data.toolsUsed : [],
            turnId: safeTurnId,
            timings: data.timings || {}
        });
    } catch (err) {
        logEvent('error', 'chat_failed', { requestId: req.requestId, err: err.message });
        const status = err.name === 'TimeoutError' ? 504 : 500;
        res.status(status).json({ error: err.name === 'TimeoutError' ? 'AI agent timed out. Please try again.' : err.message });
    }
});

// POST /api/invexa-agent/confirm — Execute stored server-side pending action
router.post('/confirm', async (req, res) => {
    const startMs = Date.now();
    const { pendingActionId, turnId, manualPhrase, overrideQuantity } = req.body || {};
    if (!pendingActionId) {
        return res.status(400).json({ error: 'pendingActionId is required' });
    }

    const PendingVoiceAction = req.models.PendingVoiceAction;
    const now = new Date();

    try {
        // Atomic claim prevents double-clicks, duplicate voice confirms, and cross-user/store access
        const claimed = await PendingVoiceAction.findOneAndUpdate(
            {
                pendingActionId: String(pendingActionId),
                userId: req.verifiedUser.userId,
                storeCode: req.verifiedUser.storeCode,
                status: 'pending',
                expiresAt: { $gt: now }
            },
            { $set: { status: 'executing' } },
            { new: true }
        );

        if (!claimed) {
            const existing = await PendingVoiceAction.findOne({ pendingActionId: String(pendingActionId) }).lean();
            if (!existing) {
                return res.status(404).json({ error: 'Pending action not found' });
            }
            if (existing.userId !== req.verifiedUser.userId || existing.storeCode !== req.verifiedUser.storeCode) {
                await writeAudit(req, {
                    pendingActionId: String(pendingActionId),
                    event: 'access_denied',
                    action: existing.action,
                    status: 'blocked',
                    summary: 'Cross-user or cross-store confirmation attempt blocked'
                });
                return res.status(403).json({ error: 'You cannot confirm another user or store action' });
            }
            if (existing.status === 'pending' && new Date(existing.expiresAt) <= now) {
                await PendingVoiceAction.updateOne({ _id: existing._id, status: 'pending' }, { $set: { status: 'expired' } });
                await writeAudit(req, {
                    pendingActionId: existing.pendingActionId,
                    turnId: existing.turnId,
                    event: 'confirmation_expired',
                    action: existing.action,
                    status: 'expired',
                    summary: 'Confirmation expired before approval'
                });
                return res.status(410).json({ error: 'Confirmation expired. Please issue the command again.' });
            }

            await writeAudit(req, {
                pendingActionId: existing.pendingActionId,
                turnId: existing.turnId,
                event: 'duplicate_blocked',
                action: existing.action,
                status: existing.status,
                summary: `Duplicate or stale confirmation blocked (status=${existing.status})`
            });
            return res.status(409).json({
                error: `Action was already ${existing.status}.`,
                status: existing.status,
                result: existing.executionResult || null
            });
        }

        if (turnId && claimed.turnId !== String(turnId)) {
            await PendingVoiceAction.updateOne({ _id: claimed._id }, { $set: { status: 'pending' } });
            return res.status(409).json({ error: 'Turn mismatch for pending confirmation' });
        }

        // Re-check live user role at execution time
        const allowedRoles = ACTION_ROLES[claimed.action] || [];
        if (!allowedRoles.includes(req.verifiedUser.role)) {
            await PendingVoiceAction.updateOne({ _id: claimed._id }, { $set: { status: 'cancelled', error: 'Role changed / unauthorized' } });
            await writeAudit(req, {
                pendingActionId: claimed.pendingActionId,
                turnId: claimed.turnId,
                event: 'access_denied',
                action: claimed.action,
                status: 'blocked',
                summary: `Role ${req.verifiedUser.role} not permitted to confirm ${claimed.action}`
            });
            return res.status(403).json({ error: 'Insufficient permissions for this action' });
        }

        // Require deliberate manual confirmation phrase for destructive delete_product
        if (claimed.requiresManualPhrase) {
            const entered = String(manualPhrase || '').trim().toLowerCase();
            const expectedName = String(claimed.expectedConfirmationText || '').trim().toLowerCase();
            if (!entered || (entered !== 'delete' && entered !== expectedName)) {
                await PendingVoiceAction.updateOne({ _id: claimed._id }, { $set: { status: 'pending' } });
                return res.status(400).json({
                    error: `Manual confirmation required: type "${claimed.expectedConfirmationText}" or "DELETE" to delete this product.`
                });
            }
        }

        // Allow user-adjusted quantity ONLY for reorder actions (default suggested quantity remains stored server-side)
        if (overrideQuantity !== undefined && overrideQuantity !== null) {
            if (!['reorder_email', 'voice_call'].includes(claimed.action)) {
                await PendingVoiceAction.updateOne({ _id: claimed._id }, { $set: { status: 'pending' } });
                return res.status(400).json({ error: 'Quantity override is only allowed for reorder confirmations.' });
            }
            const parsedOverride = Number(overrideQuantity);
            if (!Number.isInteger(parsedOverride) || parsedOverride < 1 || parsedOverride > 100000) {
                await PendingVoiceAction.updateOne({ _id: claimed._id }, { $set: { status: 'pending' } });
                return res.status(400).json({ error: 'Order quantity must be a whole number between 1 and 100,000.' });
            }
            claimed.payload = { ...(claimed.payload || {}), quantity: parsedOverride };
        }

        await writeAudit(req, {
            pendingActionId: claimed.pendingActionId,
            turnId: claimed.turnId,
            event: 'confirmation_accepted',
            action: claimed.action,
            status: 'executing',
            summary: claimed.summary
        });

        await writeAudit(req, {
            pendingActionId: claimed.pendingActionId,
            turnId: claimed.turnId,
            event: 'execution_started',
            action: claimed.action,
            status: 'executing',
            summary: `Executing ${claimed.action}`
        });

        // Execute purely from the server-stored validated payload
        const outcome = await executeServerPayload(req, claimed);

        await PendingVoiceAction.updateOne(
            { _id: claimed._id },
            {
                $set: {
                    status: 'executed',
                    executedAt: new Date(),
                    executionResult: outcome.data || null
                }
            }
        );

        await writeAudit(req, {
            pendingActionId: claimed.pendingActionId,
            turnId: claimed.turnId,
            event: 'execution_succeeded',
            action: claimed.action,
            recordIds: outcome.recordIds || [],
            status: 'executed',
            summary: outcome.reply
        });

        logEvent('info', 'action_executed', {
            requestId: req.requestId,
            pendingActionId: claimed.pendingActionId,
            action: claimed.action,
            storeCode: req.verifiedUser.storeCode,
            durationMs: Date.now() - startMs
        });

        res.json({
            success: true,
            pendingActionId: claimed.pendingActionId,
            action: claimed.action,
            reply: outcome.reply,
            ...outcome.data
        });
    } catch (err) {
        await PendingVoiceAction.updateOne(
            { pendingActionId: String(pendingActionId), status: 'executing' },
            { $set: { status: 'failed', error: err.message } }
        ).catch(() => {});

        await writeAudit(req, {
            pendingActionId: String(pendingActionId),
            event: 'execution_failed',
            status: 'failed',
            summary: err.message
        });

        const status = err.statusCode || 500;
        res.status(status).json({ error: err.message });
    }
});

// POST /api/invexa-agent/cancel
router.post('/cancel', async (req, res) => {
    const { pendingActionId } = req.body || {};
    if (!pendingActionId) {
        return res.status(400).json({ error: 'pendingActionId is required' });
    }

    const updated = await req.models.PendingVoiceAction.findOneAndUpdate(
        {
            pendingActionId: String(pendingActionId),
            userId: req.verifiedUser.userId,
            storeCode: req.verifiedUser.storeCode,
            status: 'pending'
        },
        { $set: { status: 'cancelled' } },
        { new: true }
    );

    if (!updated) {
        return res.status(404).json({ error: 'No active pending action found to cancel' });
    }

    await writeAudit(req, {
        pendingActionId: updated.pendingActionId,
        turnId: updated.turnId,
        event: 'confirmation_cancelled',
        action: updated.action,
        status: 'cancelled',
        summary: `Cancelled ${updated.action}`
    });

    res.json({ success: true, pendingActionId: updated.pendingActionId, status: 'cancelled' });
});

async function executeServerPayload(req, actionDoc) {
    const { Product, StockAdjustment, Sale, Supplier, ReorderLog } = req.models;
    const p = actionDoc.payload || {};

    switch (actionDoc.action) {
        case 'adjust_stock': {
            const product = await Product.findById(p.productId);
            if (!product) {
                const err = new Error('Target product no longer exists');
                err.statusCode = 404;
                throw err;
            }
            const qty = parseInt(p.quantity, 10);
            const oldStock = product.currentStock;
            let newStock;
            if (p.adjustmentType === 'increase') {
                newStock = oldStock + qty;
                product.lastRestocked = new Date();
            } else if (p.adjustmentType === 'decrease') {
                newStock = Math.max(0, oldStock - qty);
            } else if (p.adjustmentType === 'set') {
                newStock = qty;
                if (qty > oldStock) product.lastRestocked = new Date();
            } else {
                const err = new Error('Invalid adjustmentType');
                err.statusCode = 400;
                throw err;
            }

            product.currentStock = newStock;
            await product.save();

            const adjustment = await StockAdjustment.create({
                productId: product._id,
                productName: product.name,
                oldStock,
                newStock,
                adjustmentType: p.adjustmentType,
                quantity: qty,
                reason: p.reason || 'recount',
                notes: 'Executed via InveXa Voice Agent',
                user: req.verifiedUser.fullName
            });

            return {
                reply: `Stock updated for ${product.name}. New stock is ${newStock} units.`,
                recordIds: [String(product._id), String(adjustment._id)],
                data: { productName: product.name, oldStock, newStock, product, adjustment }
            };
        }

        case 'record_sale': {
            const rawItems = Array.isArray(p.items) ? p.items : [];
            if (rawItems.length === 0) {
                const err = new Error('Sale has no items');
                err.statusCode = 400;
                throw err;
            }

            const resolved = [];
            for (const item of rawItems) {
                const product = await Product.findById(item.productId);
                if (!product) {
                    const err = new Error(`Product not found: ${item.productId}`);
                    err.statusCode = 404;
                    throw err;
                }
                const qty = parseInt(item.quantity, 10);
                if (!qty || qty <= 0) {
                    const err = new Error(`Invalid sale quantity for ${product.name}`);
                    err.statusCode = 400;
                    throw err;
                }
                if (product.currentStock < qty) {
                    const err = new Error(`Insufficient stock for "${product.name}". Available: ${product.currentStock}, requested: ${qty}`);
                    err.statusCode = 409;
                    throw err;
                }
                resolved.push({ product, qty, price: Number(product.sellingPrice) });
            }

            let totalAmount = 0;
            const saleItems = [];
            for (const { product, qty, price } of resolved) {
                product.currentStock -= qty;
                product.salesVelocity = Math.max(1, Math.round(product.salesVelocity * 0.9 + qty * 0.1));
                await product.save();
                const subtotal = parseFloat((qty * price).toFixed(2));
                totalAmount += subtotal;
                saleItems.push({
                    productId: product._id,
                    productName: product.name,
                    quantity: qty,
                    price,
                    subtotal
                });
            }

            const sale = await Sale.create({
                saleDate: new Date(),
                items: saleItems,
                totalAmount: parseFloat(totalAmount.toFixed(2)),
                notes: p.notes || 'Recorded via InveXa Voice Agent'
            });

            return {
                reply: `Sale recorded for ₹${sale.totalAmount.toFixed(2)}.`,
                recordIds: [String(sale._id), ...saleItems.map(i => String(i.productId))],
                data: { sale }
            };
        }

        case 'create_product': {
            const product = await Product.create({
                ...p,
                lastRestocked: new Date()
            });
            return {
                reply: `Added ${product.name} to inventory with ${product.currentStock} units.`,
                recordIds: [String(product._id)],
                data: { product }
            };
        }

        case 'delete_product': {
            const deleted = await Product.findByIdAndDelete(p.productId);
            if (!deleted) {
                const err = new Error('Product already deleted or not found');
                err.statusCode = 404;
                throw err;
            }
            return {
                reply: `Deleted ${deleted.name} from inventory.`,
                recordIds: [String(deleted._id)],
                data: { productName: deleted.name, deletedProductId: String(deleted._id) }
            };
        }

        case 'reorder_email': {
            const result = await sendReorderRequestEmail({
                Product,
                Supplier,
                ReorderLog,
                productId: p.productId,
                quantity: p.quantity,
                notes: p.notes,
                storeName: req.verifiedUser.storeName
            });
            return {
                reply: `Reorder email sent for ${p.quantity} units of ${p.productName}.`,
                recordIds: [String(p.productId), String(result.reorderLog._id)],
                data: result
            };
        }

        case 'voice_call': {
            const result = await sendVoiceCallAndEmail({
                Product,
                Supplier,
                ReorderLog,
                productId: p.productId,
                quantity: p.quantity,
                notes: p.notes,
                storeName: req.verifiedUser.storeName
            });
            return {
                reply: `AI supplier call and email dispatched for ${p.productName}.`,
                recordIds: [String(p.productId), String(result.reorderLog._id)],
                data: result
            };
        }

        default: {
            const err = new Error(`Unsupported action: ${actionDoc.action}`);
            err.statusCode = 400;
            throw err;
        }
    }
}

// POST /api/invexa-agent/transcribe
router.post('/transcribe', express.json({ limit: '15mb' }), async (req, res) => {
    try {
        await ensurePythonAgentRunning();
        const { audioBase64, mimeType, promptHint } = req.body || {};
        if (!audioBase64 || typeof audioBase64 !== 'string') {
            return res.status(400).json({ error: 'audioBase64 is required' });
        }

        const buffer = Buffer.from(audioBase64, 'base64');
        if (buffer.length > 10 * 1024 * 1024) {
            return res.status(413).json({ error: 'Audio payload exceeds 10 MB limit' });
        }

        const ext = (mimeType || '').includes('mp4') ? '.mp4'
            : (mimeType || '').includes('ogg') ? '.ogg'
            : (mimeType || '').includes('mpeg') || (mimeType || '').includes('mp3') ? '.mp3'
            : (mimeType || '').includes('wav') ? '.wav' : '.webm';

        const form = new FormData();
        form.append('audio', new Blob([buffer], { type: mimeType || 'audio/wav' }), `speech${ext}`);
        if (promptHint) form.append('prompt_hint', String(promptHint).slice(0, 600));

        const pyRes = await fetch(`${PYTHON_BASE}/transcribe`, {
            method: 'POST',
            headers: {
                'X-Internal-Secret': INTERNAL_SECRET,
                'X-Request-Id': req.requestId
            },
            body: form,
            signal: AbortSignal.timeout(PYTHON_TIMEOUT_MS)
        });

        const data = await pyRes.json().catch(() => ({}));
        if (!pyRes.ok) {
            return res.status(pyRes.status).json({ error: data.detail || data.error || 'Transcription failed' });
        }
        res.json(data);
    } catch (err) {
        const status = err.name === 'TimeoutError' ? 504 : 500;
        res.status(status).json({ error: err.name === 'TimeoutError' ? 'Transcription timed out' : err.message });
    }
});

// POST /api/invexa-agent/tts
router.post('/tts', async (req, res) => {
    try {
        await ensurePythonAgentRunning();
        const { text, voice } = req.body || {};
        if (!text || !String(text).trim()) {
            return res.status(400).json({ error: 'Text is required' });
        }

        const pyRes = await fetch(`${PYTHON_BASE}/tts`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Internal-Secret': INTERNAL_SECRET,
                'X-Request-Id': req.requestId
            },
            body: JSON.stringify({
                text: String(text).slice(0, 1500),
                voice: voice ? String(voice) : undefined
            }),
            signal: AbortSignal.timeout(15000)
        });

        if (!pyRes.ok) {
            const errData = await pyRes.json().catch(() => ({}));
            return res.status(pyRes.status).json({ error: errData.detail || 'TTS generation failed' });
        }
        const audioBuf = Buffer.from(await pyRes.arrayBuffer());
        res.setHeader('Content-Type', 'audio/mpeg');
        res.send(audioBuf);
    } catch (err) {
        const status = err.name === 'TimeoutError' ? 504 : 500;
        res.status(status).json({ error: err.name === 'TimeoutError' ? 'TTS timed out' : err.message });
    }
});

// POST /api/invexa-agent/forecast/lightgbm
router.post('/forecast/lightgbm', async (req, res) => {
    try {
        await ensurePythonAgentRunning();
        const { periods, dailySeries } = req.body || {};
        const safePeriods = Math.max(1, Math.min(365, parseInt(periods || 30, 10) || 30));
        const safeSeries = Array.isArray(dailySeries)
            ? dailySeries.slice(-365).map((d) => ({
                date: String(d?.date || '').slice(0, 10),
                totalSales: Math.max(0, Number(d?.totalSales) || 0)
            })).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date))
            : [];

        const pyRes = await fetch(`${PYTHON_BASE}/forecast/lightgbm`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Internal-Secret': INTERNAL_SECRET,
                'X-Request-Id': req.requestId
            },
            body: JSON.stringify({
                storeDbName: req.verifiedUser.storeDbName,
                periods: safePeriods,
                dailySeries: safeSeries
            }),
            signal: AbortSignal.timeout(PYTHON_TIMEOUT_MS)
        });

        const data = await pyRes.json().catch(() => ({}));
        if (!pyRes.ok) {
            return res.status(pyRes.status).json({ error: data.detail || data.error || 'LightGBM forecast failed' });
        }
        res.json(data);
    } catch (err) {
        const status = err.name === 'TimeoutError' ? 504 : 500;
        res.status(status).json({ error: err.name === 'TimeoutError' ? 'LightGBM forecast timed out' : err.message });
    }
});

module.exports = { router, ensurePythonAgentRunning, INTERNAL_SECRET };
