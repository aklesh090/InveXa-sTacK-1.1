const mongoose = require('mongoose');

const voiceAuditLogSchema = new mongoose.Schema({
    event: {
        type: String,
        required: true,
        enum: [
            'action_proposed',
            'confirmation_accepted',
            'confirmation_cancelled',
            'confirmation_expired',
            'duplicate_blocked',
            'access_denied',
            'execution_started',
            'execution_succeeded',
            'execution_failed'
        ],
        index: true
    },
    requestId: {
        type: String,
        default: ''
    },
    turnId: {
        type: String,
        default: ''
    },
    pendingActionId: {
        type: String,
        default: '',
        index: true
    },
    userId: {
        type: String,
        required: true
    },
    userEmail: {
        type: String,
        default: ''
    },
    userRole: {
        type: String,
        default: ''
    },
    storeCode: {
        type: String,
        required: true,
        index: true
    },
    action: {
        type: String,
        default: ''
    },
    recordIds: {
        type: [String],
        default: []
    },
    status: {
        type: String,
        default: ''
    },
    summary: {
        type: String,
        default: ''
    }
}, {
    timestamps: true
});

module.exports = mongoose.model('VoiceAuditLog', voiceAuditLogSchema);
