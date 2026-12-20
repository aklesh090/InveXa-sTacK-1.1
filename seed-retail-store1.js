require('dotenv').config();
const mongoose = require('mongoose');
const fs = require('fs');
const csv = require('csv-parser');
const path = require('path');

const Store = require('./models/Store');
const ProductSchema = require('./models/Product').schema;
const CategorySchema = require('./models/Category').schema;
const SupplierSchema = require('./models/Supplier').schema;
const SaleSchema = require('./models/Sale').schema;
const StockAdjustmentSchema = require('./models/StockAdjustment').schema;
const ReorderLogSchema = require('./models/ReorderLog').schema;

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/grocery_inventory';
const CSV_PATH = path.join(__dirname, 'retail_store_inventory.csv');
const TARGET_STORE_ID = 'S001';

const CATEGORY_SUPPLIERS = {
    Groceries: { name: 'FreshHarvest Foods', contact: 'Rohan Mehta', phone: '+91-9820112233', email: 'orders@freshharvest.example.com', reliability: 95, avgLeadTime: 2, onTimeDelivery: 94 },
    Electronics: { name: 'Apex Electronics Supply', contact: 'Ananya Verma', phone: '+91-9820445566', email: 'supply@apexelectronics.example.com', reliability: 92, avgLeadTime: 4, onTimeDelivery: 91 },
    Clothing: { name: 'UrbanStyle Apparel Co.', contact: 'Kabir Nair', phone: '+91-9820778899', email: 'wholesale@urbanstyle.example.com', reliability: 90, avgLeadTime: 5, onTimeDelivery: 89 },
    Furniture: { name: 'TimberCraft Living', contact: 'Meera Kapoor', phone: '+91-9820334455', email: 'dispatch@timbercraft.example.com', reliability: 88, avgLeadTime: 7, onTimeDelivery: 87 },
    Toys: { name: 'PlayWorld Distributors', contact: 'Vikram Shah', phone: '+91-9820667788', email: 'orders@playworld.example.com', reliability: 93, avgLeadTime: 3, onTimeDelivery: 92 }
};

function readStore1Rows() {
    return new Promise((resolve, reject) => {
        const rows = [];
        fs.createReadStream(CSV_PATH)
            .pipe(csv())
            .on('data', (row) => {
                if (row['Store ID'] === TARGET_STORE_ID) {
                    rows.push(row);
                }
            })
            .on('end', () => resolve(rows))
            .on('error', reject);
    });
}

async function seedRetailStore1() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI);
        console.log('Connected to MongoDB');

        // Use target store code from CLI arg if provided, otherwise pick the latest active store
        const requestedStoreCode = process.argv[2];
        const store = requestedStoreCode
            ? await Store.findOne({ storeCode: requestedStoreCode })
            : await Store.findOne({ isActive: true }).sort({ createdAt: -1 });

        if (!store) {
            throw new Error('No target store found in MongoDB. Register/create a store first.');
        }

        console.log(`Target store: ${store.storeName} (${store.storeCode}) -> DB: ${store.dbName}`);
        const storeDb = mongoose.connection.useDb(store.dbName, { useCache: true });

        const Product = storeDb.model('Product', ProductSchema);
        const Category = storeDb.model('Category', CategorySchema);
        const Supplier = storeDb.model('Supplier', SupplierSchema);
        const Sale = storeDb.model('Sale', SaleSchema);
        const StockAdjustment = storeDb.model('StockAdjustment', StockAdjustmentSchema);
        const ReorderLog = storeDb.model('ReorderLog', ReorderLogSchema);

        console.log(`Reading ${TARGET_STORE_ID} rows from retail_store_inventory.csv...`);
        const rows = await readStore1Rows();
        if (rows.length === 0) {
            throw new Error(`No rows found for Store ID ${TARGET_STORE_ID}`);
        }

        // Find max date in CSV to shift all dates so the latest date lands on today
        let maxCsvDateStr = rows[0].Date;
        for (const r of rows) {
            if (r.Date > maxCsvDateStr) maxCsvDateStr = r.Date;
        }
        const maxCsvMs = new Date(`${maxCsvDateStr}T12:00:00Z`).getTime();
        const todayNoonMs = new Date().setUTCHours(12, 0, 0, 0);
        const shiftMs = todayNoonMs - maxCsvMs;

        // Clear existing store-level records
        console.log('Clearing existing store records...');
        await Promise.all([
            Product.deleteMany({}),
            Category.deleteMany({}),
            Supplier.deleteMany({}),
            Sale.deleteMany({}),
            StockAdjustment.deleteMany({}),
            ReorderLog.deleteMany({})
        ]);

        // 1. Insert all unique categories from S001
        const categoryNames = [...new Set(rows.map(r => r.Category.trim()))].sort();
        await Category.insertMany(
            categoryNames.map(name => ({
                name,
                description: `${name} inventory imported from retail_store_inventory (${TARGET_STORE_ID})`
            }))
        );
        console.log(`Inserted ${categoryNames.length} categories: ${categoryNames.join(', ')}`);

        // 2. Insert suppliers for each category
        const supplierDocs = categoryNames.map(cat => CATEGORY_SUPPLIERS[cat] || {
            name: `${cat} Wholesale`,
            contact: 'Procurement Desk',
            phone: '+91-9820000000',
            email: `${cat.toLowerCase().replace(/[^a-z0-9]/g, '')}@supplier.example.com`,
            reliability: 90,
            avgLeadTime: 3,
            onTimeDelivery: 90
        });
        await Supplier.insertMany(supplierDocs);
        console.log(`Inserted ${supplierDocs.length} suppliers.`);

        // 3. Aggregate per (Product ID, Category) to build clean products
        const productAgg = new Map();
        for (const r of rows) {
            const pid = r['Product ID'].trim();
            const category = r.Category.trim();
            const key = `${pid}::${category}`;
            const sold = Math.max(0, parseInt(r['Units Sold'], 10) || 0);
            const inv = Math.max(0, parseInt(r['Inventory Level'], 10) || 0);
            const ordered = Math.max(0, parseInt(r['Units Ordered'], 10) || 0);
            const price = Math.max(0, parseFloat(r.Price) || 0);
            const discount = Math.max(0, parseFloat(r.Discount) || 0);

            if (!productAgg.has(key)) {
                productAgg.set(key, {
                    key,
                    pid,
                    category,
                    latestDate: r.Date,
                    latestInv: inv,
                    latestOrdered: ordered,
                    latestPrice: price,
                    latestDiscount: discount,
                    latestRegion: r.Region.trim(),
                    totalSold: sold,
                    rowCount: 1
                });
            } else {
                const entry = productAgg.get(key);
                entry.totalSold += sold;
                entry.rowCount += 1;
                if (r.Date >= entry.latestDate) {
                    entry.latestDate = r.Date;
                    entry.latestInv = inv;
                    entry.latestOrdered = ordered;
                    entry.latestPrice = price;
                    entry.latestDiscount = discount;
                    entry.latestRegion = r.Region.trim();
                }
            }
        }

        const now = new Date();
        const productsToInsert = [];
        const productKeysOrder = [...productAgg.keys()].sort();

        for (let i = 0; i < productKeysOrder.length; i++) {
            const item = productAgg.get(productKeysOrder[i]);
            const avgDailySold = Math.max(1, Math.round(item.totalSold / item.rowCount));
            const sellingPrice = parseFloat((item.latestPrice * (1 - item.latestDiscount / 100)).toFixed(2));
            const costPrice = parseFloat((sellingPrice * 0.72).toFixed(2));
            const minimumStock = Math.max(20, Math.round(avgDailySold * 0.6));
            const maxStock = Math.max(item.latestInv + 100, minimumStock * 4, 400);
            const supplierName = (CATEGORY_SUPPLIERS[item.category] || { name: `${item.category} Wholesale` }).name;

            // Give Groceries shorter shelf life (15–105 days) and non-perishables longer shelf life (180–540 days)
            const expiryDays = item.category === 'Groceries'
                ? 15 + ((i * 17) % 90)
                : 180 + ((i * 29) % 360);
            const expiryDate = new Date(now.getTime() + expiryDays * 24 * 60 * 60 * 1000);

            productsToInsert.push({
                name: `${item.category} ${item.pid}`,
                category: item.category,
                currentStock: item.latestInv,
                minimumStock,
                maxStock,
                costPrice,
                sellingPrice,
                supplier: supplierName,
                expiryDate,
                batchNumber: `${TARGET_STORE_ID}-${item.pid}-${item.category.slice(0, 3).toUpperCase()}`,
                lastRestocked: new Date(new Date(`${item.latestDate}T12:00:00Z`).getTime() + shiftMs),
                salesVelocity: avgDailySold,
                location: `${item.latestRegion} - ${item.category} Aisle`,
                barcode: `890${TARGET_STORE_ID.replace(/\D/g, '')}${String(i + 1).padStart(5, '0')}`
            });
        }

        const insertedProducts = await Product.insertMany(productsToInsert);
        const productByKey = new Map();
        insertedProducts.forEach((doc, idx) => {
            productByKey.set(productKeysOrder[idx], doc);
        });
        console.log(`Inserted ${insertedProducts.length} products.`);

        // 4. Group S001 rows by CSV Date -> shifted daily Sale documents
        const salesByDate = new Map();
        for (const r of rows) {
            const unitsSold = parseInt(r['Units Sold'], 10) || 0;
            if (unitsSold <= 0) continue;

            const key = `${r['Product ID'].trim()}::${r.Category.trim()}`;
            const product = productByKey.get(key);
            if (!product) continue;

            const price = parseFloat(r.Price) || product.sellingPrice;
            const discount = parseFloat(r.Discount) || 0;
            const effectivePrice = parseFloat((price * (1 - discount / 100)).toFixed(2));
            const subtotal = parseFloat((unitsSold * effectivePrice).toFixed(2));

            if (!salesByDate.has(r.Date)) {
                salesByDate.set(r.Date, {
                    items: [],
                    totalAmount: 0
                });
            }
            const dayBucket = salesByDate.get(r.Date);
            dayBucket.items.push({
                productId: product._id,
                productName: product.name,
                quantity: unitsSold,
                price: effectivePrice,
                subtotal
            });
            dayBucket.totalAmount = parseFloat((dayBucket.totalAmount + subtotal).toFixed(2));
        }

        const sortedCsvDates = [...salesByDate.keys()].sort();
        const salesDocs = sortedCsvDates.map(csvDate => {
            const bucket = salesByDate.get(csvDate);
            const shiftedDate = new Date(new Date(`${csvDate}T12:00:00Z`).getTime() + shiftMs);
            return {
                saleDate: shiftedDate,
                items: bucket.items,
                totalAmount: bucket.totalAmount,
                transactions: bucket.items.length,
                notes: `${TARGET_STORE_ID} daily sales (shifted from ${csvDate})`
            };
        });

        const batchSize = 200;
        for (let i = 0; i < salesDocs.length; i += batchSize) {
            await Sale.insertMany(salesDocs.slice(i, i + batchSize));
        }

        const firstShifted = salesDocs[0]?.saleDate.toISOString().split('T')[0];
        const lastShifted = salesDocs[salesDocs.length - 1]?.saleDate.toISOString().split('T')[0];
        console.log(`Inserted ${salesDocs.length} daily sales documents (${firstShifted} to ${lastShifted}).`);
        console.log('Store 1 retail_store_inventory import complete!');

        await mongoose.disconnect();
        process.exit(0);
    } catch (err) {
        console.error('Seed failed:', err);
        process.exit(1);
    }
}

seedRetailStore1();
