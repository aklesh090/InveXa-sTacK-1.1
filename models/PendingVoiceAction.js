const mongoose = require('mongoose');

const pendingVoiceActionSchema = new mongoose.Schema({
    pendingActionId: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    idempotencyKey: {
        type: String,
        required: true,
        unique: true
    },
    userId: {
        type: String,
        required: true,
        index: true
    },
    userEmail: {
        type: String,
        required: true
    },
    userRole: {
        type: String,
        required: true
    },
    storeCode: {
        type: String,
        required: true,
        index: true
    },
    storeDbName: {
        type: String,
        required: true
    },
    turnId: {
        type: String,
        required: true
    },
    requestId: {
        type: String,
        default: ''
    },
    action: {
        type: String,
        required: true,
        enum: ['adjust_stock', 'record_sale', 'create_product', 'delete_product', 'reorder_email', 'voice_call']
    },
    badge: {
        type: String,
        default: 'Confirmation Required'
    },
    danger: {
        type: Boolean,
        default: false
    },
    title: {
        type: String,
        required: true
    },
    summary: {
        type: String,
        required: true
    },
    details: {
        type: [[String]],
        default: []
    },
    payload: {
        type: mongoose.Schema.Types.Mixed,
        required: true
    },
    requiresManualPhrase: {
        type: Boolean,
        default: false
    },
    expectedConfirmationText: {
        type: String,
        default: ''
    },
    status: {
        type: String,
        enum: ['pending', 'executing', 'executed', 'cancelled', 'expired', 'failed'],
        default: 'pending',
        index: true
    },
    expiresAt: {
        type: Date,
        required: true,
        index: true
    },
    executedAt: {
        type: Date,
        default: null
    },
    executionResult: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    error: {
        type: String,
        default: ''
    }
}, {
    timestamps: true
});

module.exports = mongoose.model('PendingVoiceAction', pendingVoiceActionSchema);
