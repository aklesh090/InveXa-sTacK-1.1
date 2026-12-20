const nodemailer = require('nodemailer');

/**
 * Create a fresh Gmail SMTP transporter using current environment variables.
 */
function createTransporter() {
    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;

    if (!user || !pass) {
        throw new Error('Email credentials (EMAIL_USER / EMAIL_PASS) are not configured.');
    }

    return nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        requireTLS: true,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        auth: { user, pass },
        tls: { rejectUnauthorized: false }
    });
}

/**
 * Send an email via the configured SMTP transporter and verify acceptance.
 */
async function sendEmail(mailOptions) {
    const transporter = createTransporter();
    const info = await transporter.sendMail({
        ...mailOptions,
        from: mailOptions.from || process.env.EMAIL_FROM || process.env.EMAIL_USER
    });

    if (Array.isArray(info.rejected) && info.rejected.length > 0) {
        throw new Error(`Email rejected by SMTP server for: ${info.rejected.join(', ')}`);
    }

    return info;
}

module.exports = { createTransporter, sendEmail };
