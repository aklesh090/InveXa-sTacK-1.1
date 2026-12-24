const https = require('https');
const { sendEmail } = require('./mailer');

async function sendReorderRequestEmail({ Product, Supplier, ReorderLog, productId, quantity, notes, storeName }) {
    const product = await Product.findById(productId);
    if (!product) {
        const err = new Error('Product not found');
        err.statusCode = 404;
        throw err;
    }

    const supplier = await Supplier.findOne({ name: product.supplier });
    if (!supplier) {
        const err = new Error(`Supplier "${product.supplier}" not found.`);
        err.statusCode = 404;
        throw err;
    }
    if (!supplier.email) {
        const err = new Error(`Supplier "${supplier.name}" has no email.`);
        err.statusCode = 400;
        throw err;
    }

    const reorderQty = quantity || Math.max(product.maxStock - product.currentStock, product.minimumStock * 2);

    const emailSubject = `Reorder Request - InveXa sTacK`;
    const emailBody = `
Dear ${supplier.name},

We would like to place a reorder for the following item:

Product:         ${product.name}
Quantity:        ${reorderQty} units
Current Stock:   ${product.currentStock} units
Reorder Level:   ${product.minimumStock} units
Batch Number:    ${product.batchNumber || 'N/A'}

${notes ? `Additional Notes: ${notes}\n` : ''}Please confirm availability and expected delivery time.

Regards,
${storeName || 'InveXa sTacK'} Inventory System
    `.trim();

    const reorderLog = new ReorderLog({
        productId: product._id,
        productName: product.name,
        supplierId: supplier._id,
        supplierName: supplier.name,
        supplierEmail: supplier.email,
        reorderQuantity: reorderQty,
        currentStock: product.currentStock,
        reorderLevel: product.minimumStock,
        emailStatus: 'pending',
        notes: notes || ''
    });

    try {
        const mailOptions = {
            to: supplier.email,
            subject: emailSubject,
            text: emailBody
        };
        if (process.env.MANAGER_EMAIL) mailOptions.cc = process.env.MANAGER_EMAIL;
        await sendEmail(mailOptions);

        reorderLog.emailStatus = 'sent';
        await reorderLog.save();

        return {
            success: true,
            message: `Reorder email sent to ${supplier.name} (${supplier.email})`,
            reorderLog
        };
    } catch (emailErr) {
        reorderLog.emailStatus = 'failed';
        reorderLog.emailError = emailErr.message;
        await reorderLog.save();
        emailErr.reorderLog = reorderLog;
        throw emailErr;
    }
}

function triggerBlandCall({ supplierPhone, supplierName, productName, reorderQty, webhookUrl }) {
    return new Promise((resolve, reject) => {
        const blandApiKey = process.env.BLAND_API_KEY || '';
        if (!blandApiKey || blandApiKey === 'your_bland_ai_api_key_here') {
            return resolve({ call_id: 'demo_' + Date.now(), status: 'demo_queued' });
        }

        const body = JSON.stringify({
            phone_number: supplierPhone,
            task: `You are the automated procurement assistant for InveXa sTacK inventory management system.
You are calling ${supplierName} to place a reorder request.

We need ${reorderQty} units of "${productName}".

Instructions:
1. Greet them politely and introduce yourself.
2. Ask if they can fulfill an order for ${reorderQty} units of "${productName}".
3. If they say YES for the full quantity — confirm the order and say: "An email has also been sent to you with the full order details. Please check your inbox for verification."
4. If they can only provide a PARTIAL amount — ask them how many units they DO have. Accept whatever partial amount they offer. Confirm the partial order and say: "An email has been sent with the order details. Please reply to confirm the partial quantity of [X] units."
5. If they CANNOT fulfill at all — thank them, apologize for the inconvenience, and say you will explore other suppliers.
6. Always be polite, professional, and concise. End the call with a friendly goodbye.`,
            extract_data: [
                {
                    name: 'fulfillment_status',
                    description: 'Did the supplier accept? Fully_Accepted = full qty, Partially_Accepted = partial qty, Denied = cannot fulfill',
                    type: 'string',
                    enum: ['Fully_Accepted', 'Partially_Accepted', 'Denied']
                },
                {
                    name: 'final_quantity',
                    description: `The number of units the supplier agreed to provide. If full order accepted this is ${reorderQty}. If partial, it is the number they confirmed.`,
                    type: 'number'
                },
                {
                    name: 'delivery_timeline',
                    description: 'When the supplier said they will deliver the goods, if mentioned.',
                    type: 'string'
                }
            ],
            voice: 'mason',
            model: 'enhanced',
            max_duration: 3,
            wait_for_greeting: true,
            record: true,
            voicemail_message: `Hello, this is the automated procurement assistant from InveXa sTacK calling regarding a reorder for ${reorderQty} units of ${productName}. We have also sent an email with full details. Please call us back or reply to confirm. Thank you!`,
            voicemail_action: 'leave_message',
            webhook: webhookUrl
        });

        const options = {
            hostname: 'api.bland.ai',
            path: '/v1/calls',
            method: 'POST',
            headers: {
                Authorization: blandApiKey,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        };

        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch {
                    reject(new Error('Invalid response from Bland AI: ' + data));
                }
            });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

async function sendVoiceCallAndEmail({ Product, Supplier, ReorderLog, productId, quantity, notes, storeName }) {
    const product = await Product.findById(productId);
    if (!product) {
        const err = new Error('Product not found');
        err.statusCode = 404;
        throw err;
    }

    const supplier = await Supplier.findOne({ name: product.supplier });
    if (!supplier) {
        const err = new Error(`Supplier "${product.supplier}" not found in database.`);
        err.statusCode = 404;
        throw err;
    }
    if (!supplier.phone) {
        const err = new Error(`Supplier "${supplier.name}" has no phone number. Please add one in Suppliers settings.`);
        err.statusCode = 400;
        throw err;
    }

    const reorderQty = quantity || Math.max(product.maxStock - product.currentStock, product.minimumStock * 2);
    const publicUrl = (process.env.PUBLIC_URL || 'http://localhost:5000').replace(/\/$/, '');
    const webhookUrl = `${publicUrl}/api/voice-call/webhook`;

    const reorderLog = new ReorderLog({
        productId: product._id,
        productName: product.name,
        supplierId: supplier._id,
        supplierName: supplier.name,
        supplierEmail: supplier.email || '',
        supplierPhone: supplier.phone,
        reorderQuantity: reorderQty,
        currentStock: product.currentStock,
        reorderLevel: product.minimumStock,
        emailStatus: 'pending',
        callStatus: 'queued',
        notes: notes || ''
    });
    await reorderLog.save();

    const emailBody = `
Dear ${supplier.name},

This is an automated confirmation from the InveXa sTacK Inventory System.

Our AI voice assistant has just called you regarding a reorder.
Below are the full details of the request for your records:

──────────────────────────────────────
  Product:         ${product.name}
  Requested Qty:   ${reorderQty} units
  Current Stock:   ${product.currentStock} units
  Reorder Level:   ${product.minimumStock} units
  Batch Number:    ${product.batchNumber || 'N/A'}
──────────────────────────────────────

${notes ? `Additional Notes: ${notes}\n` : ''}

Please reply to this email or call us back to confirm the order and expected delivery time.

Regards,
${storeName || 'InveXa sTacK'} — Automated Inventory System
    `.trim();

    const sendEmailPromise = supplier.email
        ? sendEmail({
            to: supplier.email,
            subject: `Reorder Request – InveXa sTacK (${storeName || 'InveXa sTacK'})`,
            text: emailBody,
            ...(process.env.MANAGER_EMAIL ? { cc: process.env.MANAGER_EMAIL } : {})
        })
        : Promise.reject(new Error('Supplier has no email address'));

    const [callResult, emailResult] = await Promise.allSettled([
        triggerBlandCall({
            supplierPhone: supplier.phone,
            supplierName: supplier.name,
            productName: product.name,
            reorderQty,
            webhookUrl
        }),
        sendEmailPromise
    ]);

    if (callResult.status === 'fulfilled') {
        reorderLog.callId = callResult.value.call_id || '';
        reorderLog.callStatus = callResult.value.call_id ? 'queued' : 'failed';
    } else {
        reorderLog.callStatus = 'failed';
    }

    if (emailResult.status === 'fulfilled') {
        reorderLog.emailStatus = 'sent';
    } else {
        reorderLog.emailStatus = 'failed';
        reorderLog.emailError = emailResult.reason?.message || 'Unknown error';
    }

    await reorderLog.save();

    const isDemo = reorderLog.callId && reorderLog.callId.startsWith('demo_');
    const callMessage = isDemo
        ? 'DEMO MODE: Call simulated (add BLAND_API_KEY to .env for live calls)'
        : reorderLog.callStatus === 'queued'
            ? `AI voice call dispatched to ${supplier.name} (${supplier.phone})`
            : 'Call dispatch failed — check BLAND_API_KEY in .env';
    const emailMessage = reorderLog.emailStatus === 'sent'
        ? `Confirmation email sent to ${supplier.email}`
        : `Email failed: ${reorderLog.emailError || 'unknown error'}`;

    return {
        success: true,
        message: `${callMessage}\n${emailMessage}`,
        callStatus: reorderLog.callStatus,
        emailStatus: reorderLog.emailStatus,
        isDemo,
        reorderLog
    };
}

module.exports = {
    sendReorderRequestEmail,
    sendVoiceCallAndEmail,
    triggerBlandCall
};
