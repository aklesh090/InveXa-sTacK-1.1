const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
    email: {
        type: String,
        required: [true, 'Email is required'],
        unique: true,
        lowercase: true,
        trim: true,
        match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email']
    },
    password: {
        type: String,
        required: true,
        minlength: [6, 'Password must be at least 6 characters']
    },
    fullName: {
        type: String,
        required: [true, 'Full name is required'],
        trim: true
    },
    role: {
        type: String,
        enum: ['owner', 'admin', 'manager', 'staff'],
        default: 'staff'
    },
    storeCode: {
        type: String,
        required: [true, 'Store code is required'],
        lowercase: true,
        trim: true
    },
    isEmailVerified: {
        type: Boolean,
        default: false
    },
    emailOTP: {
        type: String,
        default: null
    },
    otpExpiry: {
        type: Date,
        default: null
    },
    resetPasswordOTP: {
        type: String,
        default: null
    },
    resetPasswordExpiry: {
        type: Date,
        default: null
    },
    lastLogin: {
        type: Date
    }
}, {
    timestamps: true
});

// Hash password before saving
userSchema.pre('save', async function (next) {
    if (!this.isModified('password')) return next();
    this.password = await bcrypt.hash(this.password, 12);
    next();
});

// Compare password method
userSchema.methods.comparePassword = async function (candidatePassword) {
    return bcrypt.compare(candidatePassword, this.password);
};

function createOTPCode() {
    return {
        code: Math.floor(100000 + Math.random() * 900000).toString(),
        expiry: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
    };
}

function isValidOTP(storedOtp, storedExpiry, candidateOtp) {
    if (!storedOtp || !storedExpiry || !candidateOtp) return false;
    if (new Date() > storedExpiry) return false;
    return storedOtp === String(candidateOtp).trim();
}

// Generate 6-digit OTP
userSchema.methods.generateOTP = function () {
    const { code, expiry } = createOTPCode();
    this.emailOTP = code;
    this.otpExpiry = expiry;
    return code;
};

// Verify OTP
userSchema.methods.verifyOTP = function (otp) {
    return isValidOTP(this.emailOTP, this.otpExpiry, otp);
};

// Generate 6-digit password reset OTP
userSchema.methods.generateResetOTP = function () {
    const { code, expiry } = createOTPCode();
    this.resetPasswordOTP = code;
    this.resetPasswordExpiry = expiry;
    return code;
};

// Verify password reset OTP
userSchema.methods.verifyResetOTP = function (otp) {
    return isValidOTP(this.resetPasswordOTP, this.resetPasswordExpiry, otp);
};

module.exports = mongoose.model('User', userSchema);
