const express = require('express');
const router = express.Router();
const { roleCheck } = require('../middleware/storeDb');

// GET /api/stock-adjustments
router.get('/', roleCheck('admin', 'owner'), async (req, res) => {
    try {
        const StockAdjustment = req.models.StockAdjustment;
        const { productId, limit = 50 } = req.query;
        let query = {};
        if (productId) query.productId = productId;

        const adjustments = await StockAdjustment.find(query)
            .sort({ createdAt: -1 })
            .limit(parseInt(limit))
            .lean();

        res.json(adjustments);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
