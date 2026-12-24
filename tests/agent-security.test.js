const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const User = require('../models/User');
const Store = require('../models/Store');
const ProductSchema = require('../models/Product').schema;
const PendingVoiceActionSchema = require('../models/PendingVoiceAction').schema;
const VoiceAuditLogSchema = require('../models/VoiceAuditLog').schema;
const { storeDb } = require('../middleware/storeDb');
const invexaAgent = require('../routes/invexaAgent');

const JWT_SECRET = process.env.JWT_SECRET || 'invexa-stack-secret-2026';

let server;
let baseUrl;
let storeA;
let storeB;
let ownerA;
let staffA;
let ownerB;
let tokenOwnerA;
let tokenStaffA;
let tokenOwnerB;
let productA;

function signUser(user, store) {
    return jwt.sign({
        userId: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        storeCode: store.storeCode,
        storeName: store.storeName,
        storeDbName: store.dbName
    }, JWT_SECRET, { expiresIn: '1h' });
}

test.before(async () => {
    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });

    const suffix = crypto.randomBytes(3).toString('hex');
    storeA = await Store.create({
        storeName: `Audit Store A ${suffix}`,
        storeCode: `audit-a-${suffix}`,
        ownerEmail: `ownera-${suffix}@example.com`,
        dbName: `store_test_audit_a_${suffix}`,
        inviteCode: `AA${suffix.toUpperCase()}`,
        staffInviteCode: `SA${suffix.toUpperCase()}`,
        managerInviteCode: `MA${suffix.toUpperCase()}`,
        adminInviteCode: `DA${suffix.toUpperCase()}`
    });
    storeB = await Store.create({
        storeName: `Audit Store B ${suffix}`,
        storeCode: `audit-b-${suffix}`,
        ownerEmail: `ownerb-${suffix}@example.com`,
        dbName: `store_test_audit_b_${suffix}`,
        inviteCode: `BB${suffix.toUpperCase()}`,
        staffInviteCode: `SB${suffix.toUpperCase()}`,
        managerInviteCode: `MB${suffix.toUpperCase()}`,
        adminInviteCode: `DB${suffix.toUpperCase()}`
    });

    ownerA = await User.create({
        email: `ownera-${suffix}@example.com`,
        password: 'password123',
        fullName: 'Owner A',
        role: 'owner',
        storeCode: storeA.storeCode,
        isEmailVerified: true
    });
    staffA = await User.create({
        email: `staffa-${suffix}@example.com`,
        password: 'password123',
        fullName: 'Staff A',
        role: 'staff',
        storeCode: storeA.storeCode,
        isEmailVerified: true
    });
    ownerB = await User.create({
        email: `ownerb-${suffix}@example.com`,
        password: 'password123',
        fullName: 'Owner B',
        role: 'owner',
        storeCode: storeB.storeCode,
        isEmailVerified: true
    });

    const dbA = mongoose.connection.useDb(storeA.dbName, { useCache: true });
    const ProductA = dbA.model('Product', ProductSchema);
    productA = await ProductA.create({
        name: 'Test Oats Pack',
        category: 'Groceries',
        currentStock: 40,
        minimumStock: 10,
        maxStock: 100,
        costPrice: 50,
        sellingPrice: 80,
        supplier: 'FreshHarvest Foods',
        expiryDate: new Date(Date.now() + 60 * 86400000),
        batchNumber: 'TST-001',
        location: 'A1'
    });

    tokenOwnerA = signUser(ownerA, storeA);
    tokenStaffA = signUser(staffA, storeA);
    tokenOwnerB = signUser(ownerB, storeB);

    const app = express();
    app.use(express.json());
    app.use('/api/invexa-agent', storeDb, invexaAgent.router);
    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${server.address().port}/api/invexa-agent`;
});

test.after(async () => {
    if (server) server.close();
    if (storeA) await mongoose.connection.client.db(storeA.dbName).dropDatabase().catch(() => {});
    if (storeB) await mongoose.connection.client.db(storeB.dbName).dropDatabase().catch(() => {});
    const ids = [ownerA?._id, staffA?._id, ownerB?._id].filter(Boolean);
    if (ids.length) await User.deleteMany({ _id: { $in: ids } });
    const sids = [storeA?._id, storeB?._id].filter(Boolean);
    if (sids.length) await Store.deleteMany({ _id: { $in: sids } });
    await mongoose.disconnect();
});

test('Confirmation executes stored server payload once, blocks duplicates & cross-store access, and audits events', async () => {
    const dbA = mongoose.connection.useDb(storeA.dbName, { useCache: true });
    const PendingA = dbA.model('PendingVoiceAction', PendingVoiceActionSchema);
    const ProductA = dbA.model('Product', ProductSchema);
    const AuditA = dbA.model('VoiceAuditLog', VoiceAuditLogSchema);

    const actionId = crypto.randomUUID();
    await PendingA.create({
        pendingActionId: actionId,
        idempotencyKey: crypto.randomUUID(),
        userId: String(ownerA._id),
        userEmail: ownerA.email,
        userRole: 'owner',
        storeCode: storeA.storeCode,
        storeDbName: storeA.dbName,
        turnId: 'turn-1',
        action: 'adjust_stock',
        title: 'Increase Stock — Test Oats Pack',
        summary: 'Confirm increase of 15 units',
        payload: {
            productId: String(productA._id),
            productName: 'Test Oats Pack',
            adjustmentType: 'increase',
            quantity: 15,
            reason: 'recount'
        },
        status: 'pending',
        expiresAt: new Date(Date.now() + 60000)
    });

    // Cross-store user cannot confirm Store A action
    const crossRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerB}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: actionId, turnId: 'turn-1' })
    });
    assert.equal(crossRes.status, 404);

    // Different user in same store cannot confirm Owner A's pending action
    const otherUserRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenStaffA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: actionId, turnId: 'turn-1' })
    });
    assert.equal(otherUserRes.status, 403);

    // Turn mismatch rejected
    const badTurn = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: actionId, turnId: 'wrong-turn' })
    });
    assert.equal(badTurn.status, 409);

    // Even if browser attempts to pass tampered payload, server executes stored payload (quantity=15 -> 40+15=55)
    const okRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            pendingActionId: actionId,
            turnId: 'turn-1',
            payload: { quantity: 99999 }
        })
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.newStock, 55);

    const updatedProd = await ProductA.findById(productA._id).lean();
    assert.equal(updatedProd.currentStock, 55);

    // Repeated confirmation (double-click / retry) is blocked with 409 and does NOT re-execute
    const dupRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: actionId, turnId: 'turn-1' })
    });
    assert.equal(dupRes.status, 409);
    const afterDupProd = await ProductA.findById(productA._id).lean();
    assert.equal(afterDupProd.currentStock, 55);

    const logs = await AuditA.find({ pendingActionId: actionId }).lean();
    const events = logs.map(l => l.event);
    assert.ok(events.includes('confirmation_accepted'));
    assert.ok(events.includes('execution_succeeded'));
    assert.ok(events.includes('duplicate_blocked'));
});

test('Expired confirmation is rejected and cancel never executes', async () => {
    const dbA = mongoose.connection.useDb(storeA.dbName, { useCache: true });
    const PendingA = dbA.model('PendingVoiceAction', PendingVoiceActionSchema);
    const ProductA = dbA.model('Product', ProductSchema);

    const expiredId = crypto.randomUUID();
    await PendingA.create({
        pendingActionId: expiredId,
        idempotencyKey: crypto.randomUUID(),
        userId: String(ownerA._id),
        userEmail: ownerA.email,
        userRole: 'owner',
        storeCode: storeA.storeCode,
        storeDbName: storeA.dbName,
        turnId: 'turn-exp',
        action: 'adjust_stock',
        title: 'Expired adjust',
        summary: 'Expired adjust',
        payload: { productId: String(productA._id), productName: 'Test Oats Pack', adjustmentType: 'increase', quantity: 10 },
        status: 'pending',
        expiresAt: new Date(Date.now() - 5000)
    });

    const expRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: expiredId, turnId: 'turn-exp' })
    });
    assert.equal(expRes.status, 410);

    const cancelId = crypto.randomUUID();
    await PendingA.create({
        pendingActionId: cancelId,
        idempotencyKey: crypto.randomUUID(),
        userId: String(ownerA._id),
        userEmail: ownerA.email,
        userRole: 'owner',
        storeCode: storeA.storeCode,
        storeDbName: storeA.dbName,
        turnId: 'turn-can',
        action: 'adjust_stock',
        title: 'Cancel adjust',
        summary: 'Cancel adjust',
        payload: { productId: String(productA._id), productName: 'Test Oats Pack', adjustmentType: 'increase', quantity: 20 },
        status: 'pending',
        expiresAt: new Date(Date.now() + 60000)
    });

    const canRes = await fetch(`${baseUrl}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: cancelId })
    });
    assert.equal(canRes.status, 200);

    const prod = await ProductA.findById(productA._id).lean();
    assert.equal(prod.currentStock, 55);
});

test('delete_product requires deliberate manual phrase and blocks vague confirmation', async () => {
    const dbA = mongoose.connection.useDb(storeA.dbName, { useCache: true });
    const PendingA = dbA.model('PendingVoiceAction', PendingVoiceActionSchema);
    const ProductA = dbA.model('Product', ProductSchema);

    const delId = crypto.randomUUID();
    await PendingA.create({
        pendingActionId: delId,
        idempotencyKey: crypto.randomUUID(),
        userId: String(ownerA._id),
        userEmail: ownerA.email,
        userRole: 'owner',
        storeCode: storeA.storeCode,
        storeDbName: storeA.dbName,
        turnId: 'turn-del',
        action: 'delete_product',
        danger: true,
        title: 'Delete Product — Test Oats Pack',
        summary: 'Delete Test Oats Pack',
        payload: { productId: String(productA._id), productName: 'Test Oats Pack' },
        requiresManualPhrase: true,
        expectedConfirmationText: 'Test Oats Pack',
        status: 'pending',
        expiresAt: new Date(Date.now() + 60000)
    });

    // Missing or wrong manual phrase fails with 400 and preserves product
    const badDel = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: delId, turnId: 'turn-del', manualPhrase: 'yes' })
    });
    assert.equal(badDel.status, 400);
    assert.ok(await ProductA.findById(productA._id));

    // Exact phrase deletes product
    const okDel = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: delId, turnId: 'turn-del', manualPhrase: 'Test Oats Pack' })
    });
    assert.equal(okDel.status, 200);
    assert.equal(await ProductA.findById(productA._id), null);
});

test('Audit endpoint enforces RBAC (staff denied, owner allowed) and tenant tamper rejected', async () => {
    const staffAudit = await fetch(`${baseUrl}/audit`, {
        headers: { Authorization: `Bearer ${tokenStaffA}` }
    });
    assert.equal(staffAudit.status, 403);

    const ownerAudit = await fetch(`${baseUrl}/audit`, {
        headers: { Authorization: `Bearer ${tokenOwnerA}` }
    });
    assert.equal(ownerAudit.status, 200);
    const rows = await ownerAudit.json();
    assert.ok(Array.isArray(rows) && rows.length >= 3);

    // Tampered JWT claiming Store B DB with Store A user is rejected
    const forgedToken = jwt.sign({
        userId: ownerA._id,
        email: ownerA.email,
        fullName: ownerA.fullName,
        role: 'owner',
        storeCode: storeA.storeCode,
        storeName: storeA.storeName,
        storeDbName: storeB.dbName
    }, JWT_SECRET, { expiresIn: '1h' });

    const tamperedRes = await fetch(`${baseUrl}/health`, {
        headers: { Authorization: `Bearer ${forgedToken}` }
    });
    assert.equal(tamperedRes.status, 403);
});

test('Reorder overrideQuantity validates range and rejects non-reorder actions', async () => {
    const dbA = mongoose.connection.useDb(storeA.dbName, { useCache: true });
    const PendingA = dbA.model('PendingVoiceAction', PendingVoiceActionSchema);

    const adjId = crypto.randomUUID();
    await PendingA.create({
        pendingActionId: adjId,
        idempotencyKey: crypto.randomUUID(),
        userId: String(ownerA._id),
        userEmail: ownerA.email,
        userRole: 'owner',
        storeCode: storeA.storeCode,
        storeDbName: storeA.dbName,
        turnId: 'turn-ov-adj',
        action: 'adjust_stock',
        title: 'Adjust stock',
        summary: 'Adjust stock',
        payload: { productId: String(new mongoose.Types.ObjectId()), quantity: 10 },
        status: 'pending',
        expiresAt: new Date(Date.now() + 60000)
    });

    const badActionRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: adjId, turnId: 'turn-ov-adj', overrideQuantity: 25 })
    });
    assert.equal(badActionRes.status, 400);

    const reorderId = crypto.randomUUID();
    await PendingA.create({
        pendingActionId: reorderId,
        idempotencyKey: crypto.randomUUID(),
        userId: String(ownerA._id),
        userEmail: ownerA.email,
        userRole: 'owner',
        storeCode: storeA.storeCode,
        storeDbName: storeA.dbName,
        turnId: 'turn-ov-re',
        action: 'reorder_email',
        title: 'Reorder stock',
        summary: 'Reorder 20 units',
        payload: { productId: String(new mongoose.Types.ObjectId()), productName: 'Test Item', quantity: 20 },
        status: 'pending',
        expiresAt: new Date(Date.now() + 60000)
    });

    const zeroQtyRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: reorderId, turnId: 'turn-ov-re', overrideQuantity: 0 })
    });
    assert.equal(zeroQtyRes.status, 400);

    const negQtyRes = await fetch(`${baseUrl}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenOwnerA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingActionId: reorderId, turnId: 'turn-ov-re', overrideQuantity: -5 })
    });
    assert.equal(negQtyRes.status, 400);
});
