const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'invexa-stack-secret-2026';

// Pre-load schemas once at startup rather than on every HTTP request
const MODEL_SCHEMAS = {
    Product: require('../models/Product').schema,
    Category: require('../models/Category').schema,
    Supplier: require('../models/Supplier').schema,
    Sale: require('../models/Sale').schema,
    StockAdjustment: require('../models/StockAdjustment').schema,
    ReorderLog: require('../models/ReorderLog').schema,
    PendingVoiceAction: require('../models/PendingVoiceAction').schema,
    VoiceAuditLog: require('../models/VoiceAuditLog').schema
};

// Cache for database connections and bound Mongoose models per store
const dbConnections = {};
const dbModelsCache = {};

/**
 * Middleware that reads storeCode from JWT and switches
 * all Mongoose models to the store-specific database.
 */
function storeDb(req, res, next) {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) {
            return res.status(401).json({ error: 'Authentication required' });
        }

        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded.storeCode || !decoded.storeDbName) {
            return res.status(401).json({ error: 'Invalid token — missing store info' });
        }

        req.user = decoded;

        const dbName = decoded.storeDbName;
        if (!dbConnections[dbName]) {
            dbConnections[dbName] = mongoose.connection.useDb(dbName, { useCache: true });
        }
        req.storeDb = dbConnections[dbName];

        if (!dbModelsCache[dbName]) {
            const models = {};
            for (const [name, schema] of Object.entries(MODEL_SCHEMAS)) {
                try {
                    models[name] = req.storeDb.model(name);
                } catch {
                    models[name] = req.storeDb.model(name, schema);
                }
            }
            dbModelsCache[dbName] = models;
        }
        req.models = dbModelsCache[dbName];

        next();
    } catch (err) {
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
            return res.status(401).json({ error: 'Invalid or expired token' });
        }
        return res.status(500).json({ error: 'Auth middleware error: ' + err.message });
    }
}

/**
 * Simple auth middleware (no store switching) for routes
 * that only need to verify the user is logged in.
 */
function authOnly(req, res, next) {
    try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) {
            return res.status(401).json({ error: 'Authentication required' });
        }
        req.user = jwt.verify(token, JWT_SECRET);
        next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
}

/**
 * Role-based access control middleware.
 * Usage: roleCheck('owner', 'admin')
 */
function roleCheck(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({ error: 'Insufficient permissions' });
        }
        next();
    };
}

module.exports = { storeDb, authOnly, roleCheck };
