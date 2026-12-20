require('dotenv').config();
const mongoose = require('mongoose');
const fs = require('fs');
const csv = require('csv-parser');
const path = require('path');

const User = require('./models/User');
const Store = require('./models/Store');
const ProductSchema = require('./models/Product').schema;
const CategorySchema = require('./models/Category').schema;
const SupplierSchema = require('./models/Supplier').schema;
const SaleSchema = require('./models/Sale').schema;

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/grocery_inventory';
const DATA_DIR = path.join(__dirname, 'Instacart Data');

async function streamCsv(filename, processRow) {
    return new Promise((resolve, reject) => {
        fs.createReadStream(path.join(DATA_DIR, filename))
            .pipe(csv())
            .on('data', processRow)
            .on('end', resolve)
            .on('error', reject);
    });
}

async function seedData() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI);
        console.log('✅ Connected to MongoDB');

        const storeName = "Instacart Demo Store";
        const email = "instacart@invexa.com";
        const password = "password123";
        
        let user = await User.findOne({ email });
        let store;
        
        if (user) {
            store = await Store.findOne({ storeCode: user.storeCode });
            console.log('Demo user already exists. Cleaning up their store data...');
        } else {
            const storeCode = Store.generateStoreCode(storeName);
            store = new Store({
                storeName, storeCode, ownerEmail: email,
                dbName: `store_${storeCode.replace(/-/g, '_')}`,
                inviteCode: Store.generateInviteCode(),
                staffInviteCode: Store.generateInviteCode(),
                managerInviteCode: Store.generateInviteCode(),
                adminInviteCode: Store.generateInviteCode()
            });
            await store.save();
            user = new User({
                email, password, fullName: "Instacart Demo",
                role: 'owner', storeCode: store.storeCode, isEmailVerified: true
            });
            await user.save();
            console.log('✅ Created new Instacart demo store and user.');
        }

        const dbName = store.dbName;
        const storeDb = mongoose.connection.useDb(dbName, { useCache: true });

        const Product = storeDb.model('Product', ProductSchema);
        const Category = storeDb.model('Category', CategorySchema);
        const Supplier = storeDb.model('Supplier', SupplierSchema);
        const Sale = storeDb.model('Sale', SaleSchema);

        console.log('Clearing existing store data...');
        await Promise.all([Product.deleteMany({}), Category.deleteMany({}), Supplier.deleteMany({}), Sale.deleteMany({})]);
        console.log('✅ Cleared.');

        // 1. Categories (Departments)
        console.log('Reading departments.csv...');
        const deptMap = {}; // id -> name
        await streamCsv('departments.csv', (row) => {
            deptMap[row.department_id] = row.department;
        });
        
        const categories = Object.values(deptMap).map(name => ({ name, description: `Instacart ${name}` }));
        await Category.insertMany(categories);
        console.log(`✅ Inserted ${categories.length} categories.`);

        // 2. Generic Suppliers
        const supplierDocs = await Supplier.insertMany([
            { name: 'Instacart Wholesale', contact: 'John Doe', phone: '555-0100', email: 'john@instacart.com', reliability: 95 },
            { name: 'Local Farmers', contact: 'Jane Smith', phone: '555-0200', email: 'jane@farmers.com', reliability: 88 }
        ]);

        // 3. Products (Take first 200)
        console.log('Reading products.csv...');
        const productsData = [];
        const productInstacartToMongoId = {}; // instacart_product_id -> product details
        const MAX_PRODUCTS = 200;
        
        await streamCsv('products.csv', (row) => {
            if (productsData.length >= MAX_PRODUCTS) return; 
            
            // Generate random prices in Rupees (e.g. ₹40 to ₹440)
            const costPrice = Math.floor(Math.random() * 400) + 40;
            const sellingPrice = Math.floor(costPrice * (1.1 + Math.random() * 0.4));
            const supplier = supplierDocs[Math.floor(Math.random() * supplierDocs.length)].name;
            const category = deptMap[row.department_id] || 'Other';
            
            const futureDate = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

            productsData.push({
                instacart_id: row.product_id,
                name: row.product_name,
                category: category,
                supplier: supplier,
                costPrice,
                sellingPrice,
                currentStock: Math.floor(Math.random() * 200) + 50,
                minimumStock: 20,
                maxStock: 300,
                salesVelocity: Math.floor(Math.random() * 20) + 5,
                location: `Aisle ${row.aisle_id}`,
                batchNumber: `INSTA-${row.product_id}`,
                expiryDate: futureDate(Math.floor(Math.random() * 180) + 30)
            });
        });

        const insertedProducts = await Product.insertMany(productsData);
        insertedProducts.forEach((p, idx) => {
            const instacartId = productsData[idx].instacart_id;
            productInstacartToMongoId[instacartId] = {
                _id: p._id,
                name: p.name,
                sellingPrice: p.sellingPrice
            };
        });
        console.log(`✅ Inserted ${insertedProducts.length} products.`);

        // 4. Orders & Items
        console.log('Reading order_products__train.csv... (Linking products to orders)');
        const orderItemsMap = {}; 
        let mappedOrdersCount = 0;
        const MAX_ORDERS = 10000;
        
        await streamCsv('order_products__train.csv', (row) => {
            if (mappedOrdersCount >= MAX_ORDERS) return;
            
            const product = productInstacartToMongoId[row.product_id];
            if (product) {
                const orderId = row.order_id;
                if (!orderItemsMap[orderId]) {
                    orderItemsMap[orderId] = [];
                    mappedOrdersCount++;
                }
                
                const qty = Math.floor(Math.random() * 3) + 1;
                const subtotal = qty * product.sellingPrice;
                
                orderItemsMap[orderId].push({
                    productId: product._id,
                    productName: product.name,
                    quantity: qty,
                    price: product.sellingPrice,
                    subtotal: subtotal
                });
            }
        });
        console.log(`✅ Mapped ${Object.keys(orderItemsMap).length} unique orders.`);

        // 5. Finalize Sales
        console.log('Reading orders.csv... (Synthesizing dates and creating sales)');
        const sales = [];
        const today = new Date();
        
        await streamCsv('orders.csv', (row) => {
            const orderId = row.order_id;
            if (orderItemsMap[orderId]) {
                const items = orderItemsMap[orderId];
                const totalAmount = items.reduce((sum, item) => sum + item.subtotal, 0);
                
                // Date synthesis logic
                const daysAgo = parseInt(orderId) % 180;
                const hourOfDay = parseInt(row.order_hour_of_day) || 12;
                
                const transactionDate = new Date(today.getTime() - daysAgo * 24 * 60 * 60 * 1000);
                transactionDate.setHours(hourOfDay, Math.floor(Math.random() * 60), 0, 0);
                
                sales.push({
                    saleDate: transactionDate,
                    items: items,
                    totalAmount: parseFloat(totalAmount.toFixed(2)),
                    transactions: 1,
                    notes: `Instacart Order #${orderId}`
                });
                
                delete orderItemsMap[orderId]; // Free memory
            }
        });
        
        console.log(`Inserting ${sales.length} historical sales records into the database...`);
        const batchSize = 500;
        for (let i = 0; i < sales.length; i += batchSize) {
            await Sale.insertMany(sales.slice(i, i + batchSize));
        }

        console.log('\n=======================================');
        console.log('🎉 Instacart Data Seeding Complete!');
        console.log('=======================================');
        console.log(`Email:    ${email}`);
        console.log(`Password: ${password}`);
        console.log(`Store:    ${store.storeName} (${store.storeCode})`);
        console.log('=======================================');

        process.exit(0);
    } catch (err) {
        console.error('❌ Error generating data:', err);
        process.exit(1);
    }
}

seedData();
