const API_BASE = '/api';

class GroceryInventorySystem {
    constructor() {
        this.products = [];
        this.categories = [];
        this.suppliers = [];
        this.salesData = [];
        this.stockAdjustments = [];
        this.currentEditingId = null;
        this.currentEditingType = null;
        this.charts = {};
        this.barcodeCallback = null;
        this.saleItems = [];
        this.soldData = [];
        this.isConnected = false;

        this.init();
    }

 
    async api(path, options = {}) {
        try {
            const token = localStorage.getItem('invexa_token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = 'Bearer ' + token;
            const res = await fetch(API_BASE + path, {
                headers,
                ...options,
                body: options.body ? JSON.stringify(options.body) : undefined
            });
            if (res.status === 401) {
                localStorage.removeItem('invexa_token');
                localStorage.removeItem('invexa_user');
                window.location.href = '/login.html';
                throw new Error('Session expired. Redirecting to login...');
            }
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
            return data;
        } catch (err) {
            if (err.message.includes('Failed to fetch') || err.message.includes('NetworkError')) {
                this.updateConnectionStatus(false);
                throw new Error('Cannot connect to server. Make sure: node server.js is running on port 5000.');
            }
            throw err;
        }
    }

    async loadAllData() {
        try {
            const userData = JSON.parse(localStorage.getItem('invexa_user') || '{}');
            const role = (userData.role || 'staff').toLowerCase();
            const requests = [this.api('/products'), this.api('/sales/summary?days=7')];
            let categoryIndex = -1;
            let supplierIndex = -1;

            if (role !== 'staff') {
                categoryIndex = 1;
                supplierIndex = 2;
                requests.splice(1, 0, this.api('/categories'));
                requests.splice(2, 0, this.api('/suppliers'));
            }

            const results = await Promise.all(requests);
            this.products = results[0];
            if (role !== 'staff') {
                this.categories = results[categoryIndex];
                this.suppliers = results[supplierIndex];
                this.salesData = results[3].map(s => ({ date: s.date, totalSales: s.totalSales, transactions: s.transactions, topProduct: s.topProduct || '' }));
            } else {
                this.categories = [];
                this.suppliers = [];
                this.salesData = results[1].map(s => ({ date: s.date, totalSales: s.totalSales, transactions: s.transactions, topProduct: s.topProduct || '' }));
            }
            this.updateConnectionStatus(true);
        } catch (err) {
            this.showNotification('' + err.message, 'error');
            this.updateConnectionStatus(false);
        }
    }

    updateConnectionStatus(connected) {
        this.isConnected = connected;
        const dot = document.getElementById('connectionDot');
        const label = document.getElementById('connectionLabel');
        if (dot && label) {
            dot.style.background = connected ? '#22c55e' : '#ef4444';
            label.textContent = connected ? 'Live' : 'Offline';
        }
    }

    // All data is loaded from MongoDB API in loadAllData() — no static fallback
    initializeData() {
        // Empty - populated from API
    }

    async init() {
        this.setupEventListeners();
        this.showSection('dashboard');
        this.showNotification('Connecting to server...', 'info');
        await this.loadAllData();
        this.populateDropdowns();
        this.renderDashboard();
        this.renderAllTables();
        this.createCharts();
        // FIX: S4 - Restore last-used prediction model from localStorage (remapping retired 'exponential' to 'lightgbm')
        const savedModel = localStorage.getItem('invexa_forecast_model');
        const el = document.getElementById('forecastModel');
        if (el) {
            el.value = ['lightgbm', 'linear', 'sarima'].includes(savedModel) ? savedModel : 'lightgbm';
        }
        // FIX: Task 5 - Low stock login alert (non-blocking, delayed)
        setTimeout(() => this.checkLowStockAlert(), 800);
    }

    setupEventListeners() {
        // Navigation - Fixed to prevent default and properly handle section switching
        document.querySelectorAll('.nav-link').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const section = link.getAttribute('data-section');
                this.showSection(section);
                this.updateActiveNavLink(link);
            });
        });

        // Modal buttons - Fixed to ensure proper functionality
        const addProductBtn = document.getElementById('addProductBtn');
        if (addProductBtn) {
            addProductBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.showProductModal();
            });
        }

        const addCategoryBtn = document.getElementById('addCategoryBtn');
        if (addCategoryBtn) {
            addCategoryBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.showCategoryModal();
            });
        }

        const addSupplierBtn = document.getElementById('addSupplierBtn');
        if (addSupplierBtn) {
            addSupplierBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.showSupplierModal();
            });
        }

        const recordSaleBtn = document.getElementById('recordSaleBtn');
        if (recordSaleBtn) {
            recordSaleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.showSaleModal();
            });
        }

        const stockAdjustBtn = document.getElementById('stockAdjustBtn');
        if (stockAdjustBtn) {
            stockAdjustBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.showStockAdjustModal();
            });
        }

        const exportDataBtn = document.getElementById('exportDataBtn');
        if (exportDataBtn) {
            exportDataBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.exportData();
            });
        }

        const runPredictionsBtn = document.getElementById('runPredictionsBtn');
        if (runPredictionsBtn) {
            runPredictionsBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.runAdvancedAnalytics();
            });
        }

        const exportPredictionsBtn = document.getElementById('exportPredictionsBtn');
        if (exportPredictionsBtn) {
            exportPredictionsBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.exportAnalytics();
            });
        }

        // Analytics tabs
        document.querySelectorAll('.tab-btn').forEach(tab => {
            tab.addEventListener('click', (e) => {
                e.preventDefault();
                this.switchAnalyticsTab(e.target.dataset.tab);
            });
        });

        // Modal close buttons
        document.querySelectorAll('.modal-close').forEach(button => {
            button.addEventListener('click', (e) => {
                e.preventDefault();
                this.closeAllModals();
            });
        });

        document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
            backdrop.addEventListener('click', (e) => {
                e.preventDefault();
                this.closeAllModals();
            });
        });

        // Form submissions
        const productForm = document.getElementById('productForm');
        if (productForm) {
            productForm.addEventListener('submit', (e) => this.handleProductSubmit(e));
        }

        const categoryForm = document.getElementById('categoryForm');
        if (categoryForm) {
            categoryForm.addEventListener('submit', (e) => this.handleCategorySubmit(e));
        }

        const supplierForm = document.getElementById('supplierForm');
        if (supplierForm) {
            supplierForm.addEventListener('submit', (e) => this.handleSupplierSubmit(e));
        }

        const saleForm = document.getElementById('saleForm');
        if (saleForm) {
            saleForm.addEventListener('submit', (e) => this.handleSaleSubmit(e));
        }

        const stockAdjustForm = document.getElementById('stockAdjustForm');
        if (stockAdjustForm) {
            stockAdjustForm.addEventListener('submit', (e) => this.handleStockAdjustSubmit(e));
        }

        // Search and filters
        const productSearch = document.getElementById('productSearch');
        if (productSearch) {
            productSearch.addEventListener('input', (e) => this.filterProducts());
        }

        const categoryFilter = document.getElementById('categoryFilter');
        if (categoryFilter) {
            categoryFilter.addEventListener('change', (e) => this.filterProducts());
        }

        const stockFilter = document.getElementById('stockFilter');
        if (stockFilter) {
            stockFilter.addEventListener('change', (e) => this.filterProducts());
        }

        const expiryWindowFilter = document.getElementById('expiryWindowFilter');
        if (expiryWindowFilter) {
            expiryWindowFilter.addEventListener('change', () => this.renderExpiryTracking());
        }

        // Barcode scanning
        const scanBarcodeBtn = document.getElementById('scanBarcodeBtn');
        if (scanBarcodeBtn) {
            scanBarcodeBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.startBarcodeScanner('productBarcode');
            });
        }

        // Product barcode field: Enter key triggers Open Food Facts lookup
        const productBarcodeField = document.getElementById('productBarcode');
        if (productBarcodeField) {
            productBarcodeField.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); this.lookupProductBarcode(productBarcodeField.value.trim()); }
            });
        }
        // Restore saved Gemini API key
        const savedGeminiKey = localStorage.getItem('gemini_api_key');
        if (savedGeminiKey) { const gf = document.getElementById('geminiApiKey'); if (gf) gf.value = savedGeminiKey; }

        // Sale form enhancements
        const addSaleItemBtn = document.getElementById('addSaleItemBtn');
        if (addSaleItemBtn) {
            addSaleItemBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.addSaleItem();
            });
        }

        // Keyboard +/- shortcuts for sale modal
        document.addEventListener('keydown', (e) => {
            const saleModal = document.getElementById('saleModal');
            if (!saleModal || saleModal.classList.contains('hidden')) return;
            // Don't trigger when typing in an input, select, or textarea
            const tag = (document.activeElement || {}).tagName;
            if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
            if (e.key === '+' || e.key === '=') { e.preventDefault(); this.addSaleItem(); }
            if (e.key === '-' || e.key === '_') { e.preventDefault(); this.removeLastSaleItem(); }
        });

        // Stock adjustment product selection
        const adjustProduct = document.getElementById('adjustProduct');
        if (adjustProduct) {
            adjustProduct.addEventListener('change', (e) => this.updateStockDisplay(e.target.value));
        }

        // Initialize sale form listeners
        this.attachSaleItemListeners();
    }

    showSection(sectionName) {
        // Hide all sections
        document.querySelectorAll('.section').forEach(section => {
            section.classList.remove('active');
        });

        // Show target section
        const targetSection = document.getElementById(sectionName);
        if (targetSection) {
            targetSection.classList.add('active');

            // Refresh section-specific content
            switch (sectionName) {
                case 'dashboard':
                    this.renderDashboard();
                    setTimeout(() => this.createCharts(), 100);
                    break;
                case 'products':
                    this.renderProductsTable();
                    break;
                case 'alerts':
                    this.renderAlerts();
                    break;
                case 'categories':
                    this.renderCategoriesTable();
                    break;
                case 'suppliers':
                    this.renderSuppliersTable();
                    break;
                case 'expiry':
                    this.renderExpiryTracking();
                    break;
                case 'valuation':
                    this.renderValuation();
                    break;
                case 'reorder':
                    this.renderReorderSuggestions();
                    break;
                case 'salesprofit':
                    this.initSalesProfitHub();
                    break;
                case 'prediction':
                    // Prediction charts are created when "Run AI Predictions" is clicked
                    break;
                case 'intelligence':
                    if (typeof window.initIntelligence === 'function') {
                        // Reset initialised flag so it always fetches fresh data
                        window.iaInitialized = false;
                        setTimeout(() => window.initIntelligence(), 100);
                    }
                    break;
            }
        }
    }

    updateActiveNavLink(activeLink) {
        document.querySelectorAll('.nav-link').forEach(link => {
            link.classList.remove('active');
        });
        if (activeLink) {
            activeLink.classList.add('active');
        }
    }

    populateDropdowns() {
        // Populate category dropdowns
        const categorySelects = ['productCategory', 'categoryFilter'];
        categorySelects.forEach(selectId => {
            const select = document.getElementById(selectId);
            if (select) {
                const currentValue = select.value;
                const isFilter = selectId.includes('Filter');
                select.innerHTML = isFilter ? '<option value="">All Categories</option>' : '<option value="">Select Category</option>';

                this.categories.forEach(category => {
                    const option = document.createElement('option');
                    option.value = category.name;
                    option.textContent = category.name;
                    select.appendChild(option);
                });

                if (currentValue) {
                    select.value = currentValue;
                }
            }
        });

        // Populate supplier dropdown
        const supplierSelect = document.getElementById('productSupplier');
        if (supplierSelect) {
            const currentValue = supplierSelect.value;
            supplierSelect.innerHTML = '<option value="">Select Supplier</option>';
            this.suppliers.forEach(supplier => {
                const option = document.createElement('option');
                option.value = supplier.name;
                option.textContent = supplier.name;
                supplierSelect.appendChild(option);
            });
            if (currentValue) {
                supplierSelect.value = currentValue;
            }
        }

        // Populate sale product dropdowns
        this.populateSaleProductDropdowns();

        // Populate stock adjustment product dropdown
        const adjustProductSelect = document.getElementById('adjustProduct');
        if (adjustProductSelect) {
            const currentValue = adjustProductSelect.value;
            adjustProductSelect.innerHTML = '<option value="">Select Product</option>';
            this.products.forEach(product => {
                const option = document.createElement('option');
                option.value = product.id;
                option.textContent = `${product.name} (Current: ${product.currentStock})`;
                adjustProductSelect.appendChild(option);
            });
            if (currentValue) {
                adjustProductSelect.value = currentValue;
            }
        }
    }

    populateSaleProductDropdowns() {
        const saleProductSelects = document.querySelectorAll('.sale-product');
        saleProductSelects.forEach(select => {
            const currentValue = select.value;
            select.innerHTML = '<option value="">Select Product</option>';
            this.products.forEach(product => {
                if (product.currentStock > 0) {
                    const option = document.createElement('option');
                    option.value = product._id || product.id;
                    option.textContent = `${product.name} (Stock: ${product.currentStock})`;
                    option.dataset.price = product.sellingPrice;
                    option.dataset.barcode = product.barcode;
                    select.appendChild(option);
                }
            });
            if (currentValue) {
                select.value = currentValue;
            }
        });
    }

    renderDashboard() {
        const totalProducts = this.products.length;
        const totalValue = this.products.reduce((sum, product) =>
            sum + (product.currentStock * product.costPrice), 0);
        const lowStockCount = this.products.filter(product =>
            product.currentStock <= product.minimumStock).length;
        const expiringCount = this.getExpiringProducts(30).length;

        const totalProductsEl = document.getElementById('totalProducts');
        const totalValueEl = document.getElementById('totalValue');
        const lowStockCountEl = document.getElementById('lowStockCount');
        const expiringCountEl = document.getElementById('expiringCount');

        if (totalProductsEl) totalProductsEl.textContent = totalProducts;
        if (totalValueEl) totalValueEl.textContent = `₹${totalValue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
        if (lowStockCountEl) lowStockCountEl.textContent = lowStockCount;
        if (expiringCountEl) expiringCountEl.textContent = expiringCount;

        // FIX: Task 1 - Update "last updated" footer
        const kpiTs = document.getElementById('kpiLastUpdated');
        if (kpiTs) kpiTs.textContent = 'Last updated: ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

        // FIX: S2 - Needs Attention Banner
        this.renderNeedsAttentionBanner(lowStockCount, expiringCount);

        // Render sales calendar heatmap
        try { this.renderSalesCalendar(); } catch (e) { }
    }

    // S2: Needs Attention micro-widget
    renderNeedsAttentionBanner(lowStockCount, expiringCount) {
        const banner = document.getElementById('needsAttentionBanner');
        if (!banner) return;
        const reorderCount = this.products.filter(p => p.currentStock <= p.minimumStock && p.currentStock > 0).length;
        if (lowStockCount === 0 && expiringCount === 0 && reorderCount === 0) { banner.style.display = 'none'; return; }
        let pills = '<div style="font-size:0.82rem;font-weight:700;color:var(--color-text);margin-right:8px;"><i class="fas fa-bell" style="margin-right:6px;color:#d97706;"></i>Needs Attention</div>';
        if (lowStockCount > 0) pills += `<span class="attention-pill attention-pill--low" onclick="app.showSection('alerts')"><i class="fas fa-exclamation-triangle"></i> ${lowStockCount} Low Stock</span>`;
        if (expiringCount > 0) pills += `<span class="attention-pill attention-pill--expiry" onclick="app.showSection('expiry')"><i class="fas fa-calendar-times"></i> ${expiringCount} Expiring Soon</span>`;
        if (reorderCount > 0) pills += `<span class="attention-pill attention-pill--reorder" onclick="app.showSection('reorder')"><i class="fas fa-sync-alt"></i> ${reorderCount} Pending Reorder</span>`;
        banner.innerHTML = pills;
        banner.style.display = 'flex';
    }

    // Returns Chart.js color tokens matching the current theme
    getChartColors() {
        const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
        return {
            textColor: isDark ? 'rgba(240,236,228,0.85)' : 'rgba(26,26,46,0.85)',
            gridColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)',
            doughnutBorder: isDark ? '#12121a' : '#ffffff',
        };
    }

    // Apply Chart.js global defaults for the current theme
    applyChartDefaults() {
        const c = this.getChartColors();
        if (typeof Chart !== 'undefined') {
            Chart.defaults.color = c.textColor;
            Chart.defaults.borderColor = c.gridColor;
            Chart.defaults.scale = Chart.defaults.scale || {};
            Chart.defaults.plugins = Chart.defaults.plugins || {};
        }
    }

    createCharts() {
        this.applyChartDefaults();
        this.createSalesChart();
        this.createCategoryChart();
    }

    createSalesChart() {
        const ctx = document.getElementById('salesChart');
        if (!ctx) return;

        if (this.charts.sales) {
            this.charts.sales.destroy();
        }

        const chartColors = this.getChartColors();
        this.charts.sales = new Chart(ctx, {
            type: 'line',
            data: {
                labels: this.salesData.map(data => {
                    const date = new Date(data.date);
                    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                }),
                datasets: [{
                    label: 'Daily Sales (₹)',
                    data: this.salesData.map(data => data.totalSales),
                    borderColor: '#0066FF',
                    backgroundColor: 'rgba(0, 102, 255, 0.1)',
                    tension: 0.4,
                    fill: true
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        display: false
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        grid: { color: chartColors.gridColor },
                        ticks: {
                            color: chartColors.textColor,
                            callback: function (value) {
                                return '₹' + value.toLocaleString('en-IN');
                            }
                        }
                    },
                    x: {
                        grid: { color: chartColors.gridColor },
                        ticks: { color: chartColors.textColor }
                    }
                }
            }
        });
    }

    createCategoryChart() {
        const ctx = document.getElementById('categoryChart');
        if (!ctx) return;

        if (this.charts.category) {
            this.charts.category.destroy();
        }

        const colors = ['#1FB8CD', '#FFC185', '#B4413C', '#ECEBD5', '#5D878F', '#DB4545', '#D2BA4C', '#964325'];
        const catChartColors = this.getChartColors();

        this.charts.category = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: this.categories.map(cat => cat.name),
                datasets: [{
                    data: this.categories.map(cat => cat.totalProducts),
                    backgroundColor: colors,
                    borderWidth: 2,
                    borderColor: catChartColors.doughnutBorder
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: { color: catChartColors.textColor }
                    }
                }
            }
        });
    }

    createSalesReportChart() {
        const ctx = document.getElementById('salesReportChart');
        if (!ctx) return;

        if (this.charts.salesReport) {
            this.charts.salesReport.destroy();
        }

        const reportChartColors = this.getChartColors();
        this.charts.salesReport = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: this.salesData.map(data => {
                    const date = new Date(data.date);
                    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                }),
                datasets: [{
                    label: 'Sales (₹)',
                    data: this.salesData.map(data => data.totalSales),
                    backgroundColor: '#0066FF'
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { labels: { color: reportChartColors.textColor } }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        grid: { color: reportChartColors.gridColor },
                        ticks: {
                            color: reportChartColors.textColor,
                            callback: function (value) {
                                return '₹' + value.toLocaleString('en-IN');
                            }
                        }
                    },
                    x: {
                        grid: { color: reportChartColors.gridColor },
                        ticks: { color: reportChartColors.textColor }
                    }
                }
            }
        });
    }

    createProfitChart() {
        const ctx = document.getElementById('profitChart');
        if (!ctx) return;

        if (this.charts.profit) {
            this.charts.profit.destroy();
        }

        const profitData = this.categories.map(cat => ({
            category: cat.name,
            profit: cat.totalValue * (cat.avgMargin / 100)
        }));

        this.charts.profit = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: profitData.map(data => data.category),
                datasets: [{
                    label: 'Profit by Category ($)',
                    data: profitData.map(data => data.profit),
                    backgroundColor: ['#1FB8CD', '#FFC185', '#B4413C', '#ECEBD5', '#5D878F', '#DB4545', '#D2BA4C', '#964325']
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            callback: function (value) {
                                return '₹' + value.toLocaleString('en-IN');
                            }
                        }
                    }
                }
            }
        });
    }

    renderAllTables() {
        this.renderProductsTable();
        this.renderCategoriesTable();
        this.renderSuppliersTable();
    }

    renderProductsTable() {
        const tableBody = document.getElementById('productsTableBody');
        if (!tableBody) return;

        let filteredProducts = [...this.products];

        // Apply filters
        const searchTerm = document.getElementById('productSearch')?.value.toLowerCase() || '';
        const categoryFilter = document.getElementById('categoryFilter')?.value || '';
        const stockFilter = document.getElementById('stockFilter')?.value || '';

        if (searchTerm) {
            filteredProducts = filteredProducts.filter(product =>
                product.name.toLowerCase().includes(searchTerm) ||
                product.category.toLowerCase().includes(searchTerm) ||
                product.supplier.toLowerCase().includes(searchTerm) ||
                (product.barcode && product.barcode.includes(searchTerm))
            );
        }

        if (categoryFilter) {
            filteredProducts = filteredProducts.filter(product => product.category === categoryFilter);
        }

        if (stockFilter) {
            filteredProducts = filteredProducts.filter(product => {
                const status = this.getStockStatus(product);
                return status === stockFilter;
            });
        }

        if (filteredProducts.length === 0) {
            tableBody.innerHTML = `
                <tr>
                    <td colspan="10" style="text-align: center; padding: 2rem; color: var(--color-text-secondary);">
                        No products found matching your criteria.
                    </td>
                </tr>
            `;
            return;
        }

        tableBody.innerHTML = filteredProducts.map(product => {
            const status = this.getStockStatus(product);
            const statusClass = `status-indicator--${status}`;
            const statusText = this.getStockStatusText(status);
            const margin = ((product.sellingPrice - product.costPrice) / product.costPrice * 100).toFixed(1);

            return `
                <tr>
                    <td>
                        <div>
                            <strong>${this.escapeHtml(product.name)}</strong>
                            <div style="font-size: 0.8em; color: var(--color-text-secondary);">
                                Batch: ${product.batchNumber} | Barcode: ${product.barcode}
                            </div>
                        </div>
                    </td>
                    <td>${this.escapeHtml(product.category)}</td>
                    <td>
                        <div>${product.currentStock} / ${product.maxStock}</div>
                        <div style="font-size: 0.8em; color: var(--color-text-secondary);">
                            Min: ${product.minimumStock}
                        </div>
                    </td>
                    <td>₹${product.costPrice.toFixed(2)}</td>
                    <td>
                        <div>₹${product.sellingPrice.toFixed(2)}</div>
                        <div style="font-size: 0.8em; color: var(--color-success);">
                            +${margin}% margin
                        </div>
                    </td>
                    <td>${this.escapeHtml(product.supplier)}</td>
                    <td>
                        <div>${product.expiryDate ? new Date(product.expiryDate).toLocaleDateString() : 'N/A'}</div>
                        <div style="font-size: 0.8em; color: var(--color-text-secondary);">
                            ${(() => { const d = this.getDaysUntilExpiry(product.expiryDate); return d === null ? 'No date' : `${d} days`; })()}
                        </div>
                    </td>
                    <td>${this.escapeHtml(product.location)}</td>
                    <td>
                        <span class="status-indicator ${statusClass}">
                            ${statusText}
                        </span>
                    </td>
                    <td>
                        <div class="table-actions">
                            <button class="btn-icon btn-icon--edit" onclick="app.editProduct('${product._id || product.id}')" title="Edit">
                                <i class="fas fa-edit"></i>
                            </button>
                            <button class="btn-icon btn-icon--delete" onclick="app.deleteProduct('${product._id || product.id}')" title="Delete">
                                <i class="fas fa-trash"></i>
                            </button>
                            ${product.currentStock <= product.minimumStock * 2 ? `<button class="btn-icon" style="color:#0066FF;" onclick="app.reorderProduct('${product._id || product.id}')" title="Reorder from Supplier">
                                <i class="fas fa-truck-loading"></i>
                            </button>` : ''}
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
    }

    renderCategoriesTable() {
        const tableBody = document.getElementById('categoriesTableBody');
        if (!tableBody) return;

        this.updateCategoryStatistics();

        tableBody.innerHTML = this.categories.map(category => `
            <tr>
                <td>
                    <strong>${this.escapeHtml(category.name)}</strong>
                </td>
                <td>${category.totalProducts}</td>
                <td>₹${(category.totalValue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                <td>${category.avgMargin.toFixed(1)}%</td>
                <td>
                    <div class="table-actions">
                        <button class="btn-icon btn-icon--edit" onclick="app.editCategory('${category._id || category.id}')" title="Edit">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button class="btn-icon btn-icon--delete" onclick="app.deleteCategory('${category._id || category.id}')" title="Delete">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `).join('');
    }

    renderSuppliersTable() {
        const tableBody = document.getElementById('suppliersTableBody');
        if (!tableBody) return;

        tableBody.innerHTML = this.suppliers.map(supplier => {
            // FIX: Task 3c — Build payment info row only if at least one field is non-empty
            const hasPaymentInfo = (supplier.bankAccountNumber || supplier.ifscCode || supplier.upiId || supplier.paymentNotes);
            let paymentHtml = '';
            if (hasPaymentInfo) {
                let details = [];
                if (supplier.bankAccountNumber) details.push(`<span><i class="fas fa-university" style="margin-right:4px;opacity:0.5;"></i>A/C: ${this.escapeHtml(supplier.bankAccountNumber)}</span>`);
                if (supplier.ifscCode) details.push(`<span>IFSC: ${this.escapeHtml(supplier.ifscCode)}</span>`);
                if (supplier.upiId) details.push(`<span>UPI: ${this.escapeHtml(supplier.upiId)}</span>`);
                if (supplier.paymentNotes) details.push(`<span style="opacity:0.7;font-style:italic;">${this.escapeHtml(supplier.paymentNotes)}</span>`);
                paymentHtml = `<div style="font-size:0.75rem;color:var(--color-text-secondary);margin-top:4px;display:flex;flex-wrap:wrap;gap:6px 12px;">${details.join('')}</div>`;
            }
            // FIX: S1 — UPI Pay button if upiId exists
            const upiBtn = supplier.upiId ? `<button class="btn-icon" style="color:#22c55e;" onclick="window.open('mailto:${supplier.email}?subject=Payment%20Request&body=Please%20pay%20via%20UPI%20ID:%20${encodeURIComponent(supplier.upiId)}','_blank')" title="Pay via UPI"><i class="fas fa-paper-plane"></i></button>` : '';
            return `
            <tr>
                <td>
                    <div>
                        <a href="#" onclick="event.preventDefault();app.showSupplierTracking('${supplier._id || supplier.id}','${this.escapeHtml(supplier.name).replace(/'/g, "\\'")}')"
                           style="color:var(--color-text);text-decoration:none;font-weight:600;display:flex;align-items:center;gap:6px;"
                           title="Click to view interaction history">
                            ${this.escapeHtml(supplier.name)}
                            <i class="fas fa-history" style="font-size:0.75rem;color:#7c3aed;opacity:0.7;"></i>
                        </a>
                        ${paymentHtml}
                    </div>
                </td>
                <td>
                    <div>${this.escapeHtml(supplier.contact)}</div>
                    <div style="font-size: 0.8em; color: var(--color-text-secondary);">
                        ${supplier.email}
                    </div>
                </td>
                <td>${supplier.phone}</td>
                <td>
                    <div class="flex items-center gap-8">
                        <span class="status-indicator ${supplier.reliability >= 90 ? 'status-indicator--high' : supplier.reliability >= 80 ? 'status-indicator--medium' : 'status-indicator--low'}">
                            ${supplier.reliability}%
                        </span>
                    </div>
                    <div style="font-size: 0.8em; color: var(--color-text-secondary);">
                        ${supplier.onTimeDelivery}% on-time
                    </div>
                </td>
                <td>${supplier.avgLeadTime} days</td>
                <td>
                    <div class="table-actions">
                        ${upiBtn}
                        <button class="btn-icon" style="color:#7c3aed;" onclick="app.showSupplierTracking('${supplier._id || supplier.id}','${this.escapeHtml(supplier.name).replace(/'/g, "\\'")}')"
                            title="View order & call history">
                            <i class="fas fa-history"></i>
                        </button>
                        <button class="btn-icon btn-icon--edit" onclick="app.editSupplier('${supplier._id || supplier.id}')" title="Edit">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button class="btn-icon btn-icon--delete" onclick="app.deleteSupplier('${supplier._id || supplier.id}')" title="Delete">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `}).join('');
    }

    // ─── Supplier Tracking Modal ─────────────────────────────────────────────
    async showSupplierTracking(supplierId, supplierName) {
        const modal = document.getElementById('supplierTrackingModal');
        const titleEl = document.getElementById('supplierTrackingTitle');
        const subtitleEl = document.getElementById('supplierTrackingSubtitle');
        const statsEl = document.getElementById('supplierTrackingStats');
        const loadingEl = document.getElementById('supplierTrackingLoading');
        const emptyEl = document.getElementById('supplierTrackingEmpty');
        const tableEl = document.getElementById('supplierTrackingTable');
        const bodyEl = document.getElementById('supplierTrackingBody');

        titleEl.textContent = `${supplierName} — Order History`;
        subtitleEl.textContent = 'Loading interaction records...';
        statsEl.innerHTML = '';
        loadingEl.style.display = 'block';
        emptyEl.style.display = 'none';
        tableEl.style.display = 'none';
        modal.classList.remove('hidden');

        try {
            const logs = await this.api(`/reorder/supplier/${supplierId}`);

            loadingEl.style.display = 'none';

            if (!logs || logs.length === 0) {
                emptyEl.style.display = 'block';
                subtitleEl.textContent = 'No interactions recorded yet.';
                return;
            }

            // ── Summary stats ────────────────────────────────────────────
            const totalOrders = logs.length;
            const calls = logs.filter(l => l.callStatus && l.callStatus !== 'not_initiated').length;
            const emails = logs.filter(l => l.emailStatus === 'sent').length;
            const delivered = logs.filter(l => l.orderStatus === 'delivered').length;
            const totalRequested = logs.reduce((s, l) => s + (l.reorderQuantity || 0), 0);
            const totalDelivered = logs.reduce((s, l) => s + (l.finalQuantityAgreed || 0), 0);
            const fillRate = totalRequested > 0 ? Math.round((totalDelivered / totalRequested) * 100) : 0;

            statsEl.innerHTML = [
                { label: 'Total Orders', value: totalOrders, icon: 'fa-box', color: '#0066FF' },
                { label: 'AI Calls Made', value: calls, icon: 'fa-phone', color: '#7c3aed' },
                { label: 'Emails Sent', value: emails, icon: 'fa-envelope', color: '#f59e0b' },
                { label: 'Delivered', value: delivered, icon: 'fa-check-circle', color: '#22c55e' },
                { label: 'Fill Rate', value: `${fillRate}%`, icon: 'fa-percent', color: fillRate >= 80 ? '#22c55e' : '#ef4444' }
            ].map(s => `
                <div style="display:flex;align-items:center;gap:10px;padding:8px 16px;background:rgba(${s.color === '#0066FF' ? '0,102,255' : s.color === '#7c3aed' ? '124,58,237' : s.color === '#f59e0b' ? '245,158,11' : s.color === '#22c55e' ? '34,197,94' : '239,68,68'},0.08);border-radius:10px;border:1px solid rgba(${s.color === '#0066FF' ? '0,102,255' : s.color === '#7c3aed' ? '124,58,237' : s.color === '#f59e0b' ? '245,158,11' : s.color === '#22c55e' ? '34,197,94' : '239,68,68'},0.15);">
                    <i class="fas ${s.icon}" style="color:${s.color};font-size:1rem;"></i>
                    <div>
                        <div style="font-size:1.1rem;font-weight:700;color:${s.color};line-height:1.1;">${s.value}</div>
                        <div style="font-size:0.72rem;color:var(--color-text-secondary);">${s.label}</div>
                    </div>
                </div>`).join('');

            subtitleEl.textContent = `${totalOrders} records · ${calls} AI calls · ${emails} emails · Fill rate ${fillRate}%`;

            // ── Table rows ───────────────────────────────────────────────
            const fsBadge = (fs) => {
                const map = {
                    fully_accepted: { label: '✅ Full', color: '#22c55e', bg: 'rgba(34,197,94,0.1)' },
                    partially_accepted: { label: '⚡ Partial', color: '#f59e0b', bg: 'rgba(245,158,11,0.1)' },
                    denied: { label: '❌ Denied', color: '#ef4444', bg: 'rgba(239,68,68,0.1)' },
                    pending: { label: '⏳ Pending', color: '#0066FF', bg: 'rgba(0,102,255,0.1)' },
                    unknown: { label: '❓ Unknown', color: '#9ca3af', bg: 'rgba(156,163,175,0.1)' }
                };
                const b = map[fs] || map.unknown;
                return `<span style="background:${b.bg};color:${b.color};border:1px solid ${b.color}33;padding:2px 8px;border-radius:20px;font-size:0.75rem;font-weight:600;">${b.label}</span>`;
            };
            const osBadge = (os) => {
                const map = {
                    pending: ['#9ca3af', 'rgba(156,163,175,0.08)', 'Pending'],
                    confirmed: ['#0066FF', 'rgba(0,102,255,0.1)', 'Confirmed'],
                    shipped: ['#f59e0b', 'rgba(245,158,11,0.1)', 'Shipped'],
                    delivered: ['#22c55e', 'rgba(34,197,94,0.1)', 'Delivered'],
                    cancelled: ['#ef4444', 'rgba(239,68,68,0.1)', 'Cancelled']
                };
                const [c, bg, label] = map[os] || map.pending;
                return `<span style="background:${bg};color:${c};border:1px solid ${c}33;padding:2px 8px;border-radius:20px;font-size:0.75rem;font-weight:600;">${label}</span>`;
            };

            bodyEl.innerHTML = logs.map((log, idx) => {
                const date = new Date(log.createdAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                const contactMethod = log.callStatus && log.callStatus !== 'not_initiated'
                    ? `<span style="color:#7c3aed;font-weight:600;"><i class="fas fa-phone"></i> AI Voice</span>${log.emailStatus === 'sent' ? '<br><span style="color:#f59e0b;font-size:0.78rem;"><i class="fas fa-envelope"></i> Email</span>' : ''}`
                    : log.emailStatus === 'sent'
                        ? `<span style="color:#f59e0b;font-weight:600;"><i class="fas fa-envelope"></i> Email Only</span>`
                        : '<span style="color:var(--color-text-secondary);font-size:0.78rem;">—</span>';

                const transcript = (log.callTranscript || '').trim();
                const transcriptHtml = transcript
                    ? `<details style="margin-top:6px;">
                          <summary style="cursor:pointer;font-size:0.75rem;color:#7c3aed;font-weight:600;">📝 View Transcript</summary>
                          <div class="transcript-box">${this.escapeHtml(transcript)}</div>
                       </details>`
                    : '';

                const markDeliverBtn = (log.orderStatus !== 'delivered' && log.orderStatus !== 'cancelled')
                    ? `<button class="btn-icon" style="color:#22c55e;" title="Mark as Delivered"
                            onclick="app.markOrderDelivered('${log._id}',${log.reorderQuantity},${idx})">
                          <i class="fas fa-truck-loading"></i>
                       </button>`
                    : '';

                const deliveredVal = log.finalQuantityAgreed !== null && log.finalQuantityAgreed !== undefined ? log.finalQuantityAgreed : '';
                const deliveredDisplay = deliveredVal !== ''
                    ? `<span class="editable-qty" onclick="app.startEditDelivered(this,'${log._id}')" title="Click to edit delivered quantity" style="cursor:pointer;text-decoration:underline dotted;">${deliveredVal}</span><br><small style="color:var(--color-text-secondary);">units <i class="fas fa-pen" style="font-size:0.6rem;color:var(--color-primary);"></i></small>`
                    : `<button class="btn-icon" style="color:var(--color-primary);font-size:0.78rem;" onclick="app.startEditDelivered(this,'${log._id}')" title="Enter delivered quantity"><i class="fas fa-plus-circle"></i> Add</button>`;

                return `<tr>
                    <td style="white-space:nowrap;font-size:0.82rem;">${date}</td>
                    <td><strong>${this.escapeHtml(log.productName)}</strong></td>
                    <td>${contactMethod}${transcriptHtml}</td>
                    <td style="text-align:center;">${log.reorderQuantity}<br><small style="color:var(--color-text-secondary);">units</small></td>
                    <td style="text-align:center;" id="delcell-${log._id}">${deliveredDisplay}</td>
                    <td>${fsBadge(log.fulfillmentStatus || 'pending')}</td>
                    <td>${osBadge(log.orderStatus || 'pending')}</td>
                    <td>${markDeliverBtn}</td>
                </tr>`;
            }).join('');

            tableEl.style.display = 'table';
        } catch (err) {
            loadingEl.style.display = 'none';
            subtitleEl.textContent = 'Failed to load history.';
            console.error('[SupplierTracking]', err);
        }
    }

    closeSupplierTracking() {
        document.getElementById('supplierTrackingModal').classList.add('hidden');
    }

    // Inline edit for delivered quantity cell
    startEditDelivered(el, logId) {
        const cell = document.getElementById(`delcell-${logId}`);
        if (!cell || cell.querySelector('input')) return; // already editing
        const currentVal = cell.querySelector('.editable-qty')?.textContent || '';
        cell.innerHTML = `
            <div style="display:flex;align-items:center;gap:4px;">
                <input type="number" id="delinput-${logId}" value="${currentVal}" min="0"
                    style="width:64px;padding:4px 6px;border:1.5px solid var(--color-primary);border-radius:6px;font-size:0.85rem;background:var(--color-surface);color:var(--color-text);"
                    onkeydown="if(event.key==='Enter')app.saveDelivered('${logId}');if(event.key==='Escape')app.cancelEditDelivered('${logId}','${currentVal}')">
                <button class="btn-icon" style="color:#22c55e;" onclick="app.saveDelivered('${logId}')" title="Save"><i class="fas fa-check"></i></button>
                <button class="btn-icon" style="color:var(--color-text-secondary);" onclick="app.cancelEditDelivered('${logId}','${currentVal}')" title="Cancel"><i class="fas fa-times"></i></button>
            </div>`;
        document.getElementById(`delinput-${logId}`)?.focus();
    }

    cancelEditDelivered(logId, originalVal) {
        const cell = document.getElementById(`delcell-${logId}`);
        if (!cell) return;
        if (originalVal !== '') {
            cell.innerHTML = `<span class="editable-qty" onclick="app.startEditDelivered(this,'${logId}')" title="Click to edit" style="cursor:pointer;text-decoration:underline dotted;">${originalVal}</span><br><small style="color:var(--color-text-secondary);">units <i class="fas fa-pen" style="font-size:0.6rem;color:var(--color-primary);"></i></small>`;
        } else {
            cell.innerHTML = `<button class="btn-icon" style="color:var(--color-primary);font-size:0.78rem;" onclick="app.startEditDelivered(this,'${logId}')" title="Enter delivered quantity"><i class="fas fa-plus-circle"></i> Add</button>`;
        }
    }

    async saveDelivered(logId) {
        const input = document.getElementById(`delinput-${logId}`);
        if (!input) return;
        const qty = parseInt(input.value, 10);
        if (isNaN(qty) || qty < 0) { this.showNotification('Please enter a valid quantity.', 'error'); return; }
        input.disabled = true;
        try {
            await this.api(`/reorder/${logId}/deliver`, { method: 'PATCH', body: { quantityReceived: qty, deliveryNotes: '' } });
            this.showNotification(`Delivery quantity saved: ${qty} units.`, 'success');
            const cell = document.getElementById(`delcell-${logId}`);
            if (cell) cell.innerHTML = `<span class="editable-qty" onclick="app.startEditDelivered(this,'${logId}')" title="Click to edit" style="cursor:pointer;text-decoration:underline dotted;">${qty}</span><br><small style="color:var(--color-text-secondary);">units <i class="fas fa-pen" style="font-size:0.6rem;color:var(--color-primary);"></i></small>`;
        } catch (err) {
            this.showNotification('Failed to save: ' + err.message, 'error');
            if (input) input.disabled = false;
        }
    }

    async markOrderDelivered(logId, originalQty, rowIdx) {
        const qtyInput = prompt(`How many units were actually delivered? (Requested: ${originalQty})`, originalQty);
        if (qtyInput === null) return;
        const qty = parseInt(qtyInput, 10);
        if (isNaN(qty) || qty < 0) { this.showNotification('Please enter a valid quantity.', 'error'); return; }
        try {
            await this.api(`/reorder/${logId}/deliver`, { method: 'PATCH', body: { quantityReceived: qty, deliveryNotes: '' } });
            this.showNotification(`Order marked as delivered. ${qty} units received.`, 'success');
            const rows = document.querySelectorAll('#supplierTrackingBody tr');
            if (rows[rowIdx]) rows[rowIdx].cells[6].innerHTML = '<span style="background:rgba(34,197,94,0.1);color:#22c55e;border:1px solid #22c55e33;padding:2px 8px;border-radius:20px;font-size:0.75rem;font-weight:600;">Delivered</span>';
            if (rows[rowIdx]) rows[rowIdx].cells[7].innerHTML = '';
            const delCell = document.getElementById(`delcell-${logId}`);
            if (delCell) delCell.innerHTML = `<span class="editable-qty" onclick="app.startEditDelivered(this,'${logId}')" title="Click to edit" style="cursor:pointer;text-decoration:underline dotted;">${qty}</span><br><small style="color:var(--color-text-secondary);">units <i class="fas fa-pen" style="font-size:0.6rem;color:var(--color-primary);"></i></small>`;
        } catch (err) {
            this.showNotification('Failed to update: ' + err.message, 'error');
        }
    }

    getAlertCards() {
        return this.products
            .filter(product => product.currentStock <= product.minimumStock)
            .map((product, index) => {
                const deficit = product.minimumStock - product.currentStock;
                const suggestedQuantity = Math.max(deficit * 2, product.minimumStock);
                return {
                    cardNumber: index + 1,
                    product,
                    suggestedQuantity
                };
            });
    }

    getReorderCards() {
        return this.generateReorderSuggestions().map((suggestion, index) => ({
            cardNumber: index + 1,
            product: suggestion.product,
            suggestedQuantity: suggestion.suggestedQuantity,
            reason: suggestion.reason,
            priority: suggestion.priority
        }));
    }

    getVoiceCardContext() {
        const activeEl = document.querySelector('.section.active');
        return {
            activeSection: activeEl ? activeEl.id : 'dashboard',
            alerts: this.getAlertCards().slice(0, 100).map(c => ({
                cardNumber: c.cardNumber,
                productId: String(c.product._id || c.product.id),
                productName: c.product.name,
                suggestedQuantity: c.suggestedQuantity
            })),
            reorder: this.getReorderCards().slice(0, 100).map(c => ({
                cardNumber: c.cardNumber,
                productId: String(c.product._id || c.product.id),
                productName: c.product.name,
                suggestedQuantity: c.suggestedQuantity,
                priority: c.priority
            }))
        };
    }

    renderAlerts() {
        const alertsList = document.getElementById('alertsList');
        if (!alertsList) return;

        const alertCards = this.getAlertCards();

        if (alertCards.length === 0) {
            alertsList.innerHTML = `
                <div class="placeholder-content">
                    <i class="fas fa-check-circle" style="color: var(--color-success);"></i>
                    <p>No low stock alerts! All products are adequately stocked.</p>
                </div>
            `;
            return;
        }

        alertsList.innerHTML = alertCards.map(({ cardNumber, product, suggestedQuantity }) => {
            const pid = product._id || product.id;
            return `
            <div class="alert-item" data-card-number="${cardNumber}" data-product-id="${pid}">
                <div class="alert-content">
                    <div class="alert-card-header">
                        <span class="card-index-badge card-index-badge--alert" title="Say 'Order card ${cardNumber} in low stock alerts'">Card #${cardNumber}</span>
                        <h4>${this.escapeHtml(product.name)}</h4>
                    </div>
                    <p>Current stock: <strong style="color:#ef4444;">${product.currentStock}</strong> | Minimum required: ${product.minimumStock}</p>
                    <p style="color: var(--color-text-secondary); font-size: 0.9em;">
                        Supplier: ${product.supplier} | Location: ${product.location} | Suggested order: ${suggestedQuantity} units
                    </p>
                </div>
                <div class="alert-actions" style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button class="btn btn--primary btn--sm" onclick="app.openReorderConfirmModal('${pid}', ${suggestedQuantity}, 'email')">
                        <i class="fas fa-envelope"></i> Reorder (Email)
                    </button>
                    <button class="btn btn--sm" style="background:#10b981;color:#fff;border:none;border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:600;" onclick="app.markOrderReceived('${pid}', '${product.name.replace(/'/g, "\\'")}', ${suggestedQuantity})">
                        <i class="fas fa-check-double"></i> Mark Received
                    </button>
                </div>
            </div>`;
        }).join('');
    }

    renderReorderSuggestions() {
        const reorderList = document.getElementById('reorderList');
        if (!reorderList) return;

        const reorderCards = this.getReorderCards();

        if (reorderCards.length === 0) {
            reorderList.innerHTML = `
                <div class="placeholder-content">
                    <i class="fas fa-sync-alt"></i>
                    <p>No reorder suggestions at this time. All products are well-stocked.</p>
                </div>
            `;
            return;
        }

        reorderList.innerHTML = reorderCards.map(suggestion => {
            const pid = suggestion.product._id || suggestion.product.id;
            return `
            <div class="reorder-item" data-card-number="${suggestion.cardNumber}" data-product-id="${pid}">
                <div class="reorder-card-header">
                    <span class="card-index-badge" title="Say 'Order card ${suggestion.cardNumber} in auto reordering'">Card #${suggestion.cardNumber}</span>
                    <span class="status-indicator status-indicator--${suggestion.priority}">${suggestion.priority.toUpperCase()}</span>
                </div>
                <h4>${this.escapeHtml(suggestion.product.name)}</h4>
                <div class="reorder-details">
                    <p><strong>Current Stock:</strong> ${suggestion.product.currentStock}</p>
                    <p><strong>Suggested Order:</strong> ${suggestion.suggestedQuantity} units</p>
                    <p><strong>Reason:</strong> ${suggestion.reason}</p>
                    <p><strong>Priority:</strong> <span class="status-indicator status-indicator--${suggestion.priority}">${suggestion.priority.toUpperCase()}</span></p>
                    <p><strong>Supplier:</strong> ${suggestion.product.supplier}</p>
                    <p><strong>Est. Lead Time:</strong> ${this.getSupplierLeadTime(suggestion.product.supplier)} days</p>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                    <button class="btn btn--primary btn--sm" onclick="app.openReorderConfirmModal('${pid}', ${suggestion.suggestedQuantity}, 'email')" title="Send reorder email only">
                        <i class="fas fa-envelope"></i>  Email Order
                    </button>
                    <button class="btn btn--sm btn--call" onclick="app.callAndEmailSupplier('${pid}', ${suggestion.suggestedQuantity})" title="AI voice call supplier + send confirmation email">
                        <i class="fas fa-phone"></i>  Call + Email
                    </button>
                    <button class="btn btn--sm" style="background:#10b981;color:#fff;border:none;border-radius:8px;padding:8px 16px;cursor:pointer;font-weight:600;" onclick="app.markOrderReceived('${pid}', '${suggestion.product.name.replace(/'/g, "\\'")}', ${suggestion.suggestedQuantity})">
                        <i class="fas fa-check-double"></i> Mark Received
                    </button>
                </div>
            </div>`;
        }).join('');
    }

    renderExpiryTracking() {
        const expiryList = document.getElementById('expiryList');
        if (!expiryList) return;

        const filterVal = document.getElementById('expiryWindowFilter')?.value || '30';
        const expiringProducts = this.getExpiringProducts(filterVal);

        if (expiringProducts.length === 0) {
            const label = filterVal === 'expired' ? 'expired products' : `products expiring within ${filterVal} days`;
            expiryList.innerHTML = `
                <div class="placeholder-content">
                    <i class="fas fa-calendar-check" style="color: var(--color-success);"></i>
                    <p>No ${label}.</p>
                </div>
            `;
            return;
        }

        expiryList.innerHTML = expiringProducts.map(product => {
            const daysUntilExpiry = this.getDaysUntilExpiry(product.expiryDate);
            const isExpired = daysUntilExpiry < 0;
            const isCritical = daysUntilExpiry <= 7 && daysUntilExpiry >= 0;
            const itemClass = isExpired || isCritical ? 'critical' : 'warning';
            const remainingLabel = isExpired
                ? `(Expired ${Math.abs(daysUntilExpiry)} days ago)`
                : (daysUntilExpiry === 0 ? '(Expires today)' : `(${daysUntilExpiry} days remaining)`);

            return `
                <div class="expiry-item ${itemClass}">
                    <h4>${this.escapeHtml(product.name)}</h4>
                    <p class="expiry-date">
                        Expires: ${new Date(product.expiryDate).toLocaleDateString()}
                        <span style="color: ${isExpired || isCritical ? 'var(--color-error)' : 'var(--color-warning)'};">
                            ${remainingLabel}
                        </span>
                    </p>
                    <p style="font-size: 0.9em; color: var(--color-text-secondary);">
                        Category: ${this.escapeHtml(product.category || '')} | Stock: ${product.currentStock} | Batch: ${this.escapeHtml(product.batchNumber || 'N/A')} | Location: ${this.escapeHtml(product.location || 'N/A')}
                    </p>
                    ${isExpired || isCritical ? `
                        <div style="margin-top: 12px;">
                            <button class="btn btn--secondary btn--sm" onclick="app.markForDisposal('${product._id || product.id}')">
                                Mark for Disposal
                            </button>
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');
    }

    renderValuation() {
        const valuationSummary = document.getElementById('valuationSummary');
        if (!valuationSummary) return;

        const totalCostValue = this.products.reduce((sum, product) =>
            sum + (product.currentStock * product.costPrice), 0);
        const totalSellingValue = this.products.reduce((sum, product) =>
            sum + (product.currentStock * product.sellingPrice), 0);
        const totalProfit = totalSellingValue - totalCostValue;
        const avgMargin = totalCostValue > 0 ? (totalProfit / totalCostValue * 100) : 0;

        // Calculate EARNED profit from actual sales
        const earnedProfit = this.salesData.reduce((sum, day) => {
            return sum + (day.totalSales || 0);
        }, 0);
        // Estimate cost from sold items (use avg margin)
        const estimatedCostOfSold = avgMargin > 0 ? earnedProfit / (1 + avgMargin / 100) : earnedProfit * 0.7;
        const actualEarnedProfit = earnedProfit - estimatedCostOfSold;

        valuationSummary.innerHTML = `
            <div class="valuation-card">
                <h3>Cost Value</h3>
                <p class="value">₹${totalCostValue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
                <small style="color:var(--color-text-secondary);">Total cost of current inventory</small>
            </div>
            <div class="valuation-card">
                <h3>Selling Value</h3>
                <p class="value">₹${totalSellingValue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
                <small style="color:var(--color-text-secondary);">Market value if all sold</small>
            </div>
            <div class="valuation-card">
                <h3>Potential Profit</h3>
                <p class="value" style="color:#10b981;">₹${totalProfit.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
                <small style="color:var(--color-text-secondary);">Selling value minus cost</small>
            </div>
            <div class="valuation-card" style="border-left:4px solid #8b5cf6;">
                <h3> Earned Profit</h3>
                <p class="value" style="color:#8b5cf6;font-size:1.6rem;">₹${actualEarnedProfit.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
                <small style="color:var(--color-text-secondary);">From ₹${earnedProfit.toLocaleString('en-IN')} in sales revenue</small>
            </div>
            <div class="valuation-card">
                <h3>Average Margin</h3>
                <p class="value">${avgMargin.toFixed(1)}%</p>
                <small style="color:var(--color-text-secondary);">Profit margin percentage</small>
            </div>
        `;
    }

    // Modal handlers
    showProductModal(product = null) {
        this.currentEditingType = 'product';
        const modal = document.getElementById('productModal');
        const form = document.getElementById('productForm');
        const title = document.getElementById('productModalTitle');

        if (product) {
            title.textContent = 'Edit Product';
            this.currentEditingId = product._id || product.id;

            // Populate form fields
            Object.keys(product).forEach(key => {
                const field = document.getElementById(key) || document.querySelector(`[name="${key}"]`);
                if (field) {
                    field.value = product[key];
                }
            });
        } else {
            title.textContent = 'Add Product';
            this.currentEditingId = null;
            form.reset();

            // Set default expiry date (30 days from now)
            const defaultExpiry = new Date();
            defaultExpiry.setDate(defaultExpiry.getDate() + 30);
            document.getElementById('expiryDate').value = defaultExpiry.toISOString().split('T')[0];

            // Generate default barcode
            document.getElementById('productBarcode').value = this.generateBarcode();
        }

        this.populateDropdowns();
        modal.classList.remove('hidden');
    }

    showSaleModal() {
        const modal = document.getElementById('saleModal');
        this.saleItems = [];
        this.resetSaleForm();
        this.populateDropdowns();
        modal.classList.remove('hidden');
        // Clear barcode lookup state
        const barcodeInput = document.getElementById('saleBarcodeInput');
        const resultEl = document.getElementById('barcodeLookupResult');
        if (barcodeInput) {
            barcodeInput.value = '';
            // Enter key triggers lookup
            barcodeInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); this.lookupSaleBarcode(); } };
        }
        if (resultEl) resultEl.innerHTML = '';
    }

    showStockAdjustModal() {
        const modal = document.getElementById('stockAdjustModal');
        const form = document.getElementById('stockAdjustForm');

        form.reset();
        this.populateDropdowns();
        modal.classList.remove('hidden');
    }

    showCategoryModal(category = null) {
        this.currentEditingType = 'category';
        const modal = document.getElementById('categoryModal');
        const form = document.getElementById('categoryForm');
        const title = document.getElementById('categoryModalTitle');

        if (category) {
            title.textContent = 'Edit Category';
            this.currentEditingId = category._id || category.id;
            document.getElementById('categoryName').value = category.name;
        } else {
            title.textContent = 'Add Category';
            this.currentEditingId = null;
            form.reset();
        }

        modal.classList.remove('hidden');
    }

    showSupplierModal(supplier = null) {
        this.currentEditingType = 'supplier';
        const modal = document.getElementById('supplierModal');
        const form = document.getElementById('supplierForm');
        const title = document.getElementById('supplierModalTitle');

        if (supplier) {
            title.textContent = 'Edit Supplier';
            this.currentEditingId = supplier._id || supplier.id;

            Object.keys(supplier).forEach(key => {
                const field = document.getElementById(`supplier${key.charAt(0).toUpperCase() + key.slice(1)}`) ||
                    document.querySelector(`[name="${key}"]`);
                if (field) {
                    field.value = supplier[key];
                }
            });
        } else {
            title.textContent = 'Add Supplier';
            this.currentEditingId = null;
            form.reset();
        }

        modal.classList.remove('hidden');
    }

    closeAllModals() {
        document.querySelectorAll('.modal').forEach(modal => {
            modal.classList.add('hidden');
        });
        this.currentEditingId = null;
        this.currentEditingType = null;
        this.stopBarcodeScanner();
    }

    // Form submission handlers (API-connected)
    async handleProductSubmit(e) {
        e.preventDefault();
        const formData = new FormData(e.target);
        const productData = {};
        for (let [key, value] of formData.entries()) {
            if (['currentStock', 'minimumStock', 'maxStock', 'salesVelocity'].includes(key)) {
                productData[key] = parseInt(value);
            } else if (['costPrice', 'sellingPrice'].includes(key)) {
                productData[key] = parseFloat(value);
            } else {
                productData[key] = value.trim();
            }
        }
        if (!this.validateProductData(productData)) return;
        try {
            if (this.currentEditingId) {
                await this.api(`/products/${this.currentEditingId}`, { method: 'PUT', body: productData });
                this.showNotification(`Product "${productData.name}" updated successfully!`, 'success');
            } else {
                await this.api('/products', { method: 'POST', body: productData });
                this.showNotification(`New product "${productData.name}" added to inventory!`, 'success');
            }
            this.closeAllModals();
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Product save failed: ' + err.message, 'error');
        }
    }

    async handleSaleSubmit(e) {
        e.preventDefault();
        const items = [];
        let hasStockError = false;
        // FIX: Task 2c — Inline stock validation per row
        document.querySelectorAll('.sale-item').forEach(item => {
            const productSelect = item.querySelector('.sale-product');
            const quantityInput = item.querySelector('.sale-quantity');
            const priceInput = item.querySelector('.sale-price');
            // Clear previous errors
            const prevErr = item.querySelector('.sale-row-error');
            if (prevErr) prevErr.remove();
            if (productSelect && quantityInput && priceInput) {
                const productId = productSelect.value;
                const quantity = parseInt(quantityInput.value);
                const price = parseFloat(priceInput.value);
                if (productId && quantity > 0 && price > 0) {
                    // FIX: Validate quantity against available stock
                    const product = this.products.find(p => (p._id || p.id) == productId);
                    if (product && quantity > product.currentStock) {
                        hasStockError = true;
                        const errEl = document.createElement('small');
                        errEl.className = 'sale-row-error';
                        errEl.textContent = `Exceeds stock! Available: ${product.currentStock} units`;
                        quantityInput.parentElement.appendChild(errEl);
                    } else {
                        items.push({ productId, quantity, price });
                    }
                }
            }
        });
        if (hasStockError) { this.showNotification('Some items exceed available stock. Please fix the errors.', 'warning'); return; }
        if (items.length === 0) { this.showNotification('Please add at least one valid item.', 'warning'); return; }
        try {
            const sale = await this.api('/sales', { method: 'POST', body: { items } });
            this.showNotification(`Sale recorded: ₹${sale.totalAmount.toFixed(2)} (${items.length} item${items.length > 1 ? 's' : ''})`, 'success');
            this.closeAllModals();
            // Show invoice/receipt
            this.showInvoice(sale);
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Sale recording failed: ' + err.message, 'error');
        }
    }

    async handleStockAdjustSubmit(e) {
        e.preventDefault();
        const formData = new FormData(e.target);
        const productId = formData.get('product');
        const adjustmentType = formData.get('type');
        const quantity = parseInt(formData.get('quantity'));
        const reason = formData.get('reason');
        const notes = formData.get('notes');
        if (!productId) { alert('Please select a product.'); return; }
        try {
            const result = await this.api(`/products/${productId}/stock`, {
                method: 'PATCH',
                body: { adjustmentType, quantity, reason: reason || 'Manual adjustment', notes: notes || '' }
            });
            this.showNotification(`Stock adjusted for ${result.product.name}: ${result.adjustment.oldStock} → ${result.adjustment.newStock}`, 'success');
            this.closeAllModals();
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Error: ' + err.message, 'error');
        }
    }

    async handleCategorySubmit(e) {
        e.preventDefault();
        const formData = new FormData(e.target);
        const categoryName = formData.get('name').trim();
        if (!categoryName) { alert('Please enter a category name.'); return; }
        try {
            if (this.currentEditingId) {
                await this.api(`/categories/${this.currentEditingId}`, { method: 'PUT', body: { name: categoryName } });
                this.showNotification(`Category renamed to "${categoryName}"`, 'success');
            } else {
                await this.api('/categories', { method: 'POST', body: { name: categoryName } });
                this.showNotification(`New category "${categoryName}" created!`, 'success');
            }
            this.closeAllModals();
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Error: ' + err.message, 'error');
        }
    }

    async handleSupplierSubmit(e) {
        e.preventDefault();
        const formData = new FormData(e.target);
        const supplierData = {};
        for (let [key, value] of formData.entries()) {
            supplierData[key] = ['avgLeadTime', 'reliability'].includes(key) ? parseInt(value) : value.trim();
        }
        try {
            if (this.currentEditingId) {
                await this.api(`/suppliers/${this.currentEditingId}`, { method: 'PUT', body: supplierData });
                this.showNotification(`Supplier "${supplierData.name}" updated!`, 'success');
            } else {
                await this.api('/suppliers', { method: 'POST', body: supplierData });
                this.showNotification(`Supplier "${supplierData.name}" added!`, 'success');
            }
            this.closeAllModals();
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Error: ' + err.message, 'error');
        }
    }

    // Enhanced sale form management
    resetSaleForm() {
        const saleItemsContainer = document.getElementById('saleItems');
        if (saleItemsContainer) {
            saleItemsContainer.innerHTML = this.createSaleItemHTML(0);
            this.attachSaleItemListeners();
            this.updateSaleTotal();
        }
    }

    addSaleItem() {
        const saleItemsContainer = document.getElementById('saleItems');
        if (saleItemsContainer) {
            const itemIndex = saleItemsContainer.children.length;
            const newItemHTML = this.createSaleItemHTML(itemIndex);
            saleItemsContainer.insertAdjacentHTML('beforeend', newItemHTML);
            this.populateSaleProductDropdowns();
            this.attachSaleItemListeners();
        }
    }

    createSaleItemHTML(index) {
        return `
            <div class="sale-item">
                ${index > 0 ? '<button type="button" class="remove-item" onclick="app.removeSaleItem(this)"><i class="fas fa-times"></i></button>' : ''}
                <div class="form-grid">
                    <div class="form-group">
                        <label class="form-label">Product</label>
                        <div style="display: flex; gap: 8px;">
                            <select name="product" class="form-control sale-product" required>
                                <option value="">Select Product</option>
                            </select>
                            <button type="button" class="btn btn--secondary scan-product-btn">
                                <i class="fas fa-camera"></i>
                            </button>
                        </div>
                    </div>
                    
                    <div class="form-group">
                        <label class="form-label">Quantity</label>
                        <input type="number" name="quantity" class="form-control sale-quantity" min="1" required>
                    </div>
                    
                    <div class="form-group">
                        <label class="form-label">Price per Unit (₹)</label>
                        <input type="number" name="price" class="form-control sale-price" step="0.01" min="0" required>
                    </div>
                    
                    <div class="form-group">
                        <label class="form-label">Subtotal (₹)</label>
                        <input type="text" class="form-control sale-subtotal" readonly>
                    </div>
                </div>
            </div>
        `;
    }

    attachSaleItemListeners() {
        // Product selection change
        document.querySelectorAll('.sale-product').forEach(select => {
            // FIX: Save current value BEFORE cloneNode (cloneNode loses runtime .value on selects)
            const savedValue = select.value;
            const newSelect = select.cloneNode(true);
            select.parentNode.replaceChild(newSelect, select);
            // Restore the saved selection
            if (savedValue) newSelect.value = savedValue;

            newSelect.addEventListener('change', (e) => {
                const productId = e.target.value;
                const saleItem = e.target.closest('.sale-item');
                const priceField = saleItem.querySelector('.sale-price');
                const quantityField = saleItem.querySelector('.sale-quantity');
                const hint = saleItem.querySelector('.sale-stock-hint');

                if (productId) {
                    const product = this.products.find(p => (p._id || p.id) == productId);
                    if (product) {
                        priceField.value = (product.sellingPrice || product.sell || 0).toFixed(2);
                        if (!quantityField.value || quantityField.value == '0') quantityField.value = 1;
                        if (hint) hint.textContent = `Available: ${product.currentStock ?? 0} units`;
                        quantityField.max = product.currentStock ?? 9999;
                        this.updateSaleItemSubtotal(saleItem);
                    }
                } else {
                    if (hint) hint.textContent = '';
                }
            });
        });

        // Quantity and price changes
        document.querySelectorAll('.sale-quantity, .sale-price').forEach(input => {
            // FIX: Save current value BEFORE cloneNode
            const savedValue = input.value;
            const newInput = input.cloneNode(true);
            input.parentNode.replaceChild(newInput, input);
            if (savedValue) newInput.value = savedValue;

            newInput.addEventListener('input', (e) => {
                const saleItem = e.target.closest('.sale-item');
                this.updateSaleItemSubtotal(saleItem);
            });
        });

        // Barcode scanning for products
        document.querySelectorAll('.scan-product-btn').forEach(btn => {
            const newBtn = btn.cloneNode(true);
            btn.parentNode.replaceChild(newBtn, btn);

            newBtn.addEventListener('click', (e) => {
                e.preventDefault();
                const saleItem = e.target.closest('.sale-item');
                const productSelect = saleItem.querySelector('.sale-product');
                this.startBarcodeScanner(null, (barcode) => {
                    const product = this.products.find(p => p.barcode === barcode);
                    if (product) {
                        productSelect.value = product._id || product.id;
                        productSelect.dispatchEvent(new Event('change'));
                        this.showNotification(`Product found: ${product.name}`, 'success');
                    } else {
                        this.showNotification('No product found with barcode: ' + barcode, 'warning');
                    }
                });
            });
        });
    }

    removeSaleItem(button) {
        button.closest('.sale-item').remove();
        this.updateSaleTotal();
    }

    // FIX: Task 2a — Remove last sale item row (minimum 1 row always)
    removeLastSaleItem() {
        const container = document.getElementById('saleItems');
        if (!container) return;
        const items = container.querySelectorAll('.sale-item');
        if (items.length > 1) {
            items[items.length - 1].remove();
            this.updateSaleTotal();
        } else {
            this.showNotification('Cannot remove the last item row.', 'info');
        }
    }

    updateSaleItemSubtotal(saleItem) {
        const quantityInput = saleItem.querySelector('.sale-quantity');
        const priceInput = saleItem.querySelector('.sale-price');
        const subtotalInput = saleItem.querySelector('.sale-subtotal');

        if (quantityInput && priceInput && subtotalInput) {
            const quantity = parseFloat(quantityInput.value) || 0;
            const price = parseFloat(priceInput.value) || 0;
            const subtotal = quantity * price;

            subtotalInput.value = `${subtotal.toFixed(2)}`;
            this.updateSaleTotal();
        }
    }

    updateSaleTotal() {
        let total = 0;
        document.querySelectorAll('.sale-item').forEach(item => {
            const quantityInput = item.querySelector('.sale-quantity');
            const priceInput = item.querySelector('.sale-price');

            if (quantityInput && priceInput) {
                const quantity = parseFloat(quantityInput.value) || 0;
                const price = parseFloat(priceInput.value) || 0;
                total += quantity * price;
            }
        });

        const totalElement = document.getElementById('saleTotal');
        if (totalElement) {
            totalElement.textContent = total.toFixed(2);
        }
    }

    updateStockDisplay(productId) {
        const product = this.products.find(p => p.id === parseInt(productId));
        const display = document.getElementById('currentStockDisplay');

        if (product && display) {
            display.value = `${product.currentStock} units`;
        }
    }

    // Barcode scanning functionality
    startBarcodeScanner(inputFieldId, callback = null) {
        this.barcodeCallback = callback || ((barcode) => {
            const field = document.getElementById(inputFieldId);
            if (field) {
                field.value = barcode;
                // If it's the product barcode field, run Open Food Facts lookup
                if (inputFieldId === 'productBarcode') {
                    this.lookupProductBarcode(barcode);
                }
                this.showNotification('Barcode scanned: ' + barcode, 'success');
            }
        });
        this._scannerSource = inputFieldId; // track context

        const modal = document.getElementById('barcodeScanModal');
        modal.classList.remove('hidden');

        // Wire Enter key on manual input every time modal opens
        const manualIn = document.getElementById('manualBarcodeInput');
        if (manualIn) {
            manualIn.value = '';
            manualIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); this.submitManualBarcode(); } };
            setTimeout(() => manualIn.focus(), 100);
        }

        if (typeof Quagga === 'undefined') {
            this.showNotification('Camera scanner unavailable - enter the barcode manually below', 'info');
            return;
        }

        Quagga.init({
            inputStream: {
                name: "Live",
                type: "LiveStream",
                target: document.querySelector('#barcode-scanner'),
                constraints: { width: 640, height: 480, facingMode: "environment" }
            },
            decoder: {
                readers: ["code_128_reader", "ean_reader", "ean_8_reader", "code_39_reader",
                    "code_39_vin_reader", "codabar_reader", "upc_reader", "upc_e_reader", "i2of5_reader"]
            }
        }, (err) => {
            if (err) {
                console.error('QuaggaJS init error:', err);
                this.showNotification('Camera not available - type the barcode manually below', 'info');
                return;
            }
            Quagga.start();
        });

        Quagga.onDetected((data) => {
            const barcode = data.codeResult.code;
            this.stopBarcodeScanner();
            // Only hide the scan modal, NOT all modals (so sale modal stays open)
            document.getElementById('barcodeScanModal').classList.add('hidden');
            this.barcodeCallback(barcode);
        });
    }

    stopBarcodeScanner() {
        if (typeof Quagga !== 'undefined') {
            try { Quagga.stop(); } catch (e) { }
        }
    }

    submitManualBarcode() {
        const input = document.getElementById('manualBarcodeInput');
        if (!input || !input.value.trim()) {
            this.showNotification('Please enter a barcode number', 'error');
            return;
        }
        const barcode = input.value.trim();
        this.stopBarcodeScanner();
        // Only close the scan modal, not all modals (keeps sale/product modal open)
        document.getElementById('barcodeScanModal').classList.add('hidden');
        if (this.barcodeCallback) {
            this.barcodeCallback(barcode);
        }
        input.value = '';
    }

    // Look up product name/brand from Open Food Facts (free, no API key needed)
    async lookupProductBarcode(barcode) {
        if (!barcode) return;
        try {
            this.showNotification('Looking up product info...', 'info');
            const res = await fetch(`https://world.openfoodfacts.org/api/v0/product/${barcode}.json`);
            const data = await res.json();
            if (data.status === 1 && data.product) {
                const p = data.product;
                const name = p.product_name || p.generic_name || '';
                const brand = p.brands || '';
                const fullName = [brand, name].filter(Boolean).join(' - ');
                if (fullName) {
                    const nameField = document.getElementById('productName');
                    if (nameField && !nameField.value) nameField.value = fullName;
                    this.showNotification(`Product found: ${fullName}`, 'success');
                } else {
                    this.showNotification('Barcode saved — no name found in database', 'info');
                }
            } else {
                this.showNotification('Barcode saved — product not in Open Food Facts database', 'info');
            }
        } catch (err) {
            console.warn('Open Food Facts lookup failed:', err);
            this.showNotification('Barcode saved (product lookup unavailable)', 'info');
        }
    }

    generateBarcode() {
        const timestamp = Date.now().toString();
        const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        return '890' + timestamp.slice(-7) + random;
    }

    // â"€â"€ Gemini AI Business Strategy â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€
    async callGemini(apiKey, prompt, { temperature = 0.7, maxOutputTokens = 2048 } = {}) {
        const models = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];
        let lastError = null;

        for (const model of models) {
            const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: { temperature, maxOutputTokens }
                })
            });

            const data = await resp.json().catch(() => ({}));
            if (resp.ok) {
                return data.candidates?.[0]?.content?.parts?.[0]?.text || 'No response generated.';
            }

            const msg = data.error?.message || `API error ${resp.status}`;
            lastError = new Error(msg);
            const isModelIssue = resp.status === 404 || /no longer available|not found|not supported/i.test(msg);
            if (!isModelIssue) throw lastError;
        }

        throw lastError || new Error('Gemini API request failed.');
    }

    async generateAIStrategy() {
        const keyInput = document.getElementById('geminiApiKey');
        const agentKeyInput = document.getElementById('invexaKeyInput');
        const output = document.getElementById('aiStrategyOutput');
        const btn = document.getElementById('aiStrategyBtn');

        const savedKey = localStorage.getItem('gemini_api_key') || '';
        const candidateKey = (keyInput && keyInput.value.trim())
            || (agentKeyInput && agentKeyInput.value.trim())
            || savedKey;
        if (keyInput && !keyInput.value && candidateKey) keyInput.value = candidateKey;
        const apiKey = candidateKey;

        if (!apiKey) {
            if (output) output.innerHTML = '<div style="color:#ef4444;padding:12px;border-radius:8px;background:rgba(239,68,68,0.08);"><i class="fas fa-key"></i> Please paste your free Gemini API key. Get one free (no credit card) at <a href="https://ai.google.dev" target="_blank" style="color:#4285F4;">ai.google.dev</a>.</div>';
            return;
        }
        if (!this.products || this.products.length === 0) {
            if (output) output.innerHTML = '<div style="color:#f59e0b;padding:12px;"><i class="fas fa-exclamation-triangle"></i> Run <strong>Advanced Analytics</strong> first to load inventory data.</div>';
            return;
        }
        // FIX: Task 4b - If realSalesTimeSeries is missing, auto-run analytics first
        if (!this.realSalesTimeSeries || this.realSalesTimeSeries.length === 0) {
            if (output) output.innerHTML = '<div style="text-align:center;padding:18px;color:var(--color-text-secondary);"><i class="fas fa-sync fa-spin"></i> Loading sales data first...</div>';
            try { await this.runAdvancedAnalytics(); } catch (e) { /* ignore */ }
        }

        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Analysing...'; }
        if (output) output.innerHTML = '<div style="text-align:center;padding:24px;color:var(--color-text-secondary);"><i class="fas fa-brain fa-spin" style="font-size:1.5rem;"></i><br><br>Gemini is analysing your store data...</div>';

        try {
            const products = this.products || [];
            const ts = this.realSalesTimeSeries || [];
            const totalRevenue = ts.reduce((s, d) => s + (d.totalSales || 0), 0);
            const recentRev = ts.slice(-7).reduce((s, d) => s + (d.totalSales || 0), 0);
            const prevRev = ts.slice(-14, -7).reduce((s, d) => s + (d.totalSales || 0), 0);
            const trendPct = prevRev > 0 ? ((recentRev - prevRev) / prevRev * 100).toFixed(1) : '0';
            const topByRev = [...products].sort((a, b) => (b.sellingPrice * (b.salesVelocity || 0)) - (a.sellingPrice * (a.salesVelocity || 0))).slice(0, 8);
            const dailyRate = p => Math.max(0, (Number(p.salesVelocity) || 0) / 7);
            const stockOutRisk = products.filter(p => {
                const r = dailyRate(p);
                return r > 0 && (p.currentStock / r) <= 7 && p.currentStock > 0;
            }).slice(0, 5);
            const overstocked = products.filter(p => {
                const r = dailyRate(p);
                return r > 0 && (p.currentStock / r) > 60;
            }).slice(0, 5);
            const lowMargin = products.filter(p => (p.costPrice || 0) > 0 && p.sellingPrice > 0 && ((p.sellingPrice - p.costPrice) / p.sellingPrice * 100) < 15).slice(0, 5);
            const nearExpiry = products.filter(p => { if (!p.expiryDate) return false; const d = (new Date(p.expiryDate) - new Date()) / 86400000; return d > 0 && d <= 30; }).slice(0, 5);
            const f = n => 'Rs.' + Math.round(n || 0).toLocaleString('en-IN');

            const prompt = `You are an expert retail business consultant for Indian retail stores. Analyse this real inventory data and create a practical business strategy.

STORE DATA:
- Products: ${products.length} | Revenue (${ts.length}d): ${f(totalRevenue)} | Week-on-Week Trend: ${trendPct}% ${parseFloat(trendPct) >= 0 ? '(growing)' : '(declining)'}

TOP REVENUE DRIVERS:
${topByRev.map(p => `- ${p.name}: ${f(p.sellingPrice)}/unit, rate: ${dailyRate(p).toFixed(1)}/day, stock: ${p.currentStock}`).join('\n')}

URGENT REORDER (stockout risk): ${stockOutRisk.length > 0 ? stockOutRisk.map(p => p.name + ' (' + (p.currentStock / dailyRate(p)).toFixed(1) + 'd left)').join(', ') : 'None'}
OVERSTOCKED (capital tied up): ${overstocked.length > 0 ? overstocked.map(p => p.name + ' (' + Math.round(p.currentStock / dailyRate(p)) + 'd supply)').join(', ') : 'None'}
LOW MARGIN (<15%): ${lowMargin.length > 0 ? lowMargin.map(p => p.name + ' (' + ((p.sellingPrice - p.costPrice) / p.sellingPrice * 100).toFixed(0) + '%)').join(', ') : 'None'}
NEAR EXPIRY (30d): ${nearExpiry.length > 0 ? nearExpiry.map(p => p.name).join(', ') : 'None'}

Generate a business strategy with these sections:
**1. Executive Summary**
**2. Top 3 Immediate Actions** (with specific expected impact)
**3. Pricing Strategy** (which products to reprice and suggested price range)
**4. Inventory Actions** (reorder, reduce, clearance)
**5. 30-Day Revenue Growth Plan**
**6. Risk Alerts**

Use the actual product names. Be specific and concise for a small retail owner.`;

            const text = await this.callGemini(apiKey, prompt, { temperature: 0.7, maxOutputTokens: 2048 });

            // ── Section config: icon, accent color, title keyword match ──
            const sectionMeta = [
                { key: 'executive', icon: 'fa-bullseye', color: '#0066FF', label: 'Executive Summary' },
                { key: 'immediate', icon: 'fa-bolt', color: '#f59e0b', label: 'Top Immediate Actions' },
                { key: 'pricing', icon: 'fa-tag', color: '#7c3aed', label: 'Pricing Strategy' },
                { key: 'inventory', icon: 'fa-boxes', color: '#10b981', label: 'Inventory Actions' },
                { key: '30', icon: 'fa-chart-line', color: '#22c55e', label: '30-Day Revenue Growth Plan' },
                { key: 'risk', icon: 'fa-exclamation-triangle', color: '#ef4444', label: 'Risk Alerts' }
            ];

            // Split on numbered headings like "**1. ..."" or "## 1. ..."
            const rawSections = text.split(/(?=(?:\*\*|##\s*)\d+\.)/g).filter(s => s.trim());

            const renderSection = (rawText, meta) => {
                // Strip the heading line itself from the body
                const lines = rawText.split('\n');
                const bodyLines = [];
                let headingDone = false;
                for (const line of lines) {
                    const isHeading = /^(?:\*\*|##)\s*\d+\./.test(line.trim());
                    if (isHeading && !headingDone) { headingDone = true; continue; }
                    bodyLines.push(line);
                }
                // Render body: bold, bullets, paragraphs
                let body = bodyLines.join('\n')
                    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                    .replace(/^[\*\-] (.+)$/gm, `<li style="margin:5px 0 5px 4px;line-height:1.6;">$1</li>`)
                    .replace(/^(\d+)\. (.+)$/gm, `<li style="margin:5px 0 5px 4px;line-height:1.6;"><span style="color:${meta.color};font-weight:700;">$1.</span> $2</li>`)
                    .replace(/(<li[^>]*>.*?<\/li>\n?)+/gs, m => `<ul style="margin:8px 0 8px 12px;padding:0;list-style:none;">${m}</ul>`)
                    .replace(/\n{2,}/g, '</p><p style="margin:8px 0;color:var(--color-text);">')
                    .replace(/\n/g, ' ')
                    .trim();
                if (body && !body.startsWith('<')) body = `<p style="margin:8px 0;color:var(--color-text);">${body}</p>`;
                return `
                <div style="border-radius:12px;border:1px solid var(--color-border);overflow:hidden;margin-bottom:12px;">
                    <div style="display:flex;align-items:center;gap:10px;padding:12px 16px;background:rgba(${meta.color === '#0066FF' ? '0,102,255' : meta.color === '#f59e0b' ? '245,158,11' : meta.color === '#7c3aed' ? '124,58,237' : meta.color === '#10b981' ? '16,185,129' : meta.color === '#22c55e' ? '34,197,94' : '239,68,68'},0.07);border-bottom:1px solid var(--color-border);">
                        <i class="fas ${meta.icon}" style="color:${meta.color};font-size:1rem;"></i>
                        <span style="font-weight:700;font-size:0.9rem;color:var(--color-text);">${meta.label}</span>
                    </div>
                    <div style="padding:14px 16px;font-size:0.875rem;line-height:1.7;background:var(--color-surface);">${body || '<p style="color:var(--color-text-secondary);">No details provided.</p>'}</div>
                </div>`;
            };

            let sectionsHtml = '';
            if (rawSections.length >= 2) {
                rawSections.forEach((sec, i) => {
                    const meta = sectionMeta[i] || { icon: 'fa-info-circle', color: 'var(--color-primary)', label: `Section ${i + 1}` };
                    sectionsHtml += renderSection(sec, meta);
                });
            } else {
                // Fallback: simple clean text render if AI didn't use numbered sections
                sectionsHtml = `<div style="font-size:0.875rem;line-height:1.75;color:var(--color-text);">${text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                    .replace(/^[\*\-] (.+)$/gm, '<li style="margin:4px 0;">$1</li>')
                    .replace(/(<li.*?<\/li>\n?)+/gs, m => `<ul style="margin:8px 0 8px 16px;">${m}</ul>`)
                    .replace(/\n{2,}/g, '</p><p style="margin:8px 0;">')
                    .replace(/\n/g, '<br>')
                    }</div>`;
            }

            if (output) output.innerHTML = `
                <div style="margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                    <div style="display:flex;align-items:center;gap:8px;">
                        <i class="fas fa-robot" style="color:#4285F4;font-size:1.1rem;"></i>
                        <strong style="color:#4285F4;">Gemini AI Business Plan</strong>
                    </div>
                    <span style="font-size:0.72rem;color:var(--color-text-secondary);">${new Date().toLocaleString('en-IN')}</span>
                </div>
                ${sectionsHtml}`;
            localStorage.setItem('gemini_api_key', apiKey);

        } catch (err) {
            console.error('Gemini error:', err);
            if (output) output.innerHTML = '<div style="color:#ef4444;padding:12px;border-radius:8px;background:rgba(239,68,68,0.08);"><i class="fas fa-exclamation-triangle"></i> Error: ' + err.message + '<br><small>Check that your API key is correct and has quota remaining.</small></div>';
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-sparkles"></i> Generate AI Plan'; }
        }
    }

    // â"€â"€ Barcode lookup directly inside the Sale modal â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€
    lookupSaleBarcode() {
        const input = document.getElementById('saleBarcodeInput');
        const resultEl = document.getElementById('barcodeLookupResult');
        if (!input) return;
        const barcode = input.value.trim();
        if (!barcode) {
            if (resultEl) resultEl.innerHTML = '<span style="color:#ef4444;">Please enter a barcode number.</span>';
            return;
        }

        // Search live products by barcode
        const product = this.products.find(p => p.barcode === barcode);
        if (!product) {
            if (resultEl) resultEl.innerHTML = `<span style="color:#ef4444;">âŒ No product found with barcode <strong>${barcode}</strong>. Check barcode or add product first.</span>`;
            return;
        }

        // Check stock
        const stock = product.currentStock ?? 0;
        if (stock <= 0) {
            if (resultEl) resultEl.innerHTML = `<span style="color:#f59e0b;">⚠️  <strong>${product.name}</strong> is out of stock (0 units). Cannot record sale.</span>`;
            return;
        }

        // Fill the first sale item
        const firstItem = document.querySelector('#saleItems .sale-item');
        if (firstItem) {
            const select = firstItem.querySelector('.sale-product');
            const priceInput = firstItem.querySelector('.sale-price');
            const qtyInput = firstItem.querySelector('.sale-quantity');
            const hint = firstItem.querySelector('.sale-stock-hint');

            if (select) {
                // Set the product by id
                const pid = product._id || product.id;
                select.value = pid;
                // Trigger change to populate price via existing listener
                select.dispatchEvent(new Event('change'));
            }
            if (priceInput && !priceInput.value) {
                priceInput.value = product.sellingPrice || '';
            }
            if (qtyInput && !qtyInput.value) {
                qtyInput.value = 1;
                qtyInput.max = stock;
            }
            if (hint) {
                hint.textContent = `Available stock: ${stock} units`;
            }
            this.updateSaleItemSubtotal(firstItem);
        }

        if (resultEl) {
            resultEl.innerHTML = `<span style="color:#10b981;">✅ Found: <strong>${product.name}</strong> | Price: ₹${product.sellingPrice} | Stock: ${stock} units</span>`;
        }
        input.value = '';
        this.showNotification(`Product found: ${product.name} (${stock} units in stock)`, 'success');
    }

    scanSaleBarcode() {
        this.startBarcodeScanner(null, (barcode) => {
            const input = document.getElementById('saleBarcodeInput');
            if (input) {
                input.value = barcode;
                this.lookupSaleBarcode();
            }
        });
    }

    // Utility functions
    validateProductData(data) {
        if (!data.name || !data.category || !data.supplier) {
            alert('Please fill in all required fields.');
            return false;
        }

        if (data.currentStock < 0 || data.minimumStock < 0 || data.maxStock < 0) {
            alert('Stock values cannot be negative.');
            return false;
        }

        if (data.costPrice < 0 || data.sellingPrice < 0) {
            alert('Prices cannot be negative.');
            return false;
        }

        if (data.sellingPrice < data.costPrice) {
            if (!confirm('Selling price is lower than cost price. This will result in a loss. Continue?')) {
                return false;
            }
        }

        // Check for duplicate barcode
        if (data.barcode) {
            const existingProduct = this.products.find(p =>
                p.barcode === data.barcode && p.id !== this.currentEditingId
            );
            if (existingProduct) {
                alert('A product with this barcode already exists.');
                return false;
            }
        }

        return true;
    }

    getNextId(collection) {
        const items = this[collection];
        return items.length > 0 ? Math.max(...items.map(item => item.id)) + 1 : 1;
    }

    getStockStatus(product) {
        if (product.currentStock <= product.minimumStock) return 'low';
        if (product.currentStock <= product.minimumStock * 1.5) return 'medium';
        return 'high';
    }

    getStockStatusText(status) {
        const statusMap = {
            'low': 'Low Stock',
            'medium': 'Medium',
            'high': 'In Stock'
        };
        return statusMap[status] || 'Unknown';
    }

    getDaysUntilExpiry(expiryDate) {
        if (!expiryDate) return null;
        const expiry = new Date(expiryDate);
        if (Number.isNaN(expiry.getTime())) return null;
        const today = new Date();
        const diffTime = expiry - today;
        return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    }

    getExpiringProducts(windowOverride = null) {
        const rawWindow = windowOverride !== null && windowOverride !== undefined
            ? String(windowOverride)
            : (document.getElementById('expiryWindowFilter')?.value || '30');
        const onlyExpired = rawWindow === 'expired';
        const maxDays = onlyExpired ? -1 : Math.max(1, parseInt(rawWindow, 10) || 30);

        return this.products.filter(product => {
            const daysUntilExpiry = this.getDaysUntilExpiry(product.expiryDate);
            if (daysUntilExpiry === null) return false;
            return onlyExpired ? daysUntilExpiry < 0 : daysUntilExpiry <= maxDays;
        }).sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate));
    }

    updateCategoryStatistics() {
        this.categories.forEach(category => {
            const categoryProducts = this.products.filter(p => p.category === category.name);
            category.totalProducts = categoryProducts.length;
            category.totalValue = categoryProducts.reduce((sum, p) => sum + (p.currentStock * p.costPrice), 0);

            if (categoryProducts.length > 0) {
                const totalMargin = categoryProducts.reduce((sum, p) => {
                    const margin = ((p.sellingPrice - p.costPrice) / p.costPrice) * 100;
                    return sum + margin;
                }, 0);
                category.avgMargin = totalMargin / categoryProducts.length;
            } else {
                category.avgMargin = 0;
            }
        });
    }

    generateReorderSuggestions() {
        const suggestions = [];

        this.products.forEach(product => {
            const daysOfStock = product.salesVelocity > 0 ? product.currentStock / product.salesVelocity : 999;
            const supplier = this.suppliers.find(s => s.name === product.supplier);
            const leadTime = supplier ? supplier.avgLeadTime : 3;

            let suggestion = null;

            if (product.currentStock <= product.minimumStock) {
                suggestion = {
                    product: product,
                    suggestedQuantity: product.maxStock - product.currentStock,
                    reason: 'Below minimum stock level',
                    priority: 'high'
                };
            } else if (daysOfStock <= leadTime + 2) {
                suggestion = {
                    product: product,
                    suggestedQuantity: Math.ceil(product.salesVelocity * (leadTime + 7)) - product.currentStock,
                    reason: `Stock will run out in ${Math.ceil(daysOfStock)} days`,
                    priority: 'medium'
                };
            } else if (daysOfStock <= leadTime + 7) {
                suggestion = {
                    product: product,
                    suggestedQuantity: Math.ceil(product.salesVelocity * (leadTime + 14)) - product.currentStock,
                    reason: 'Proactive restocking recommended',
                    priority: 'low'
                };
            }

            if (suggestion && suggestion.suggestedQuantity > 0) {
                suggestions.push(suggestion);
            }
        });

        return suggestions.sort((a, b) => {
            const priorityOrder = { high: 3, medium: 2, low: 1 };
            return priorityOrder[b.priority] - priorityOrder[a.priority];
        });
    }

    getSupplierLeadTime(supplierName) {
        const supplier = this.suppliers.find(s => s.name === supplierName);
        return supplier ? supplier.avgLeadTime : 3;
    }

    filterProducts() {
        this.renderProductsTable();
    }

    async refreshAllData() {
        try {
            await this.loadAllData();
            this.populateDropdowns();
            this.renderAllTables();
            this.renderDashboard();
            this.updateCategoryStatistics();
            // Re-populate sale product dropdowns for the sale modal
            try { this.populateSaleProductDropdowns(); } catch (e) { }

            // Safely re-render charts only if their section is visible
            const activeSection = document.querySelector('.section.active');
            if (activeSection) {
                const sectionId = activeSection.id;
                if (sectionId === 'dashboard') {
                    setTimeout(() => {
                        try { this.createCharts(); } catch (e) { console.warn('Chart refresh skipped:', e); }
                    }, 150);
                } else if (sectionId === 'products') {
                    this.renderProductsTable();
                } else if (sectionId === 'alerts') {
                    this.renderAlerts();
                } else if (sectionId === 'categories') {
                    this.renderCategoriesTable();
                } else if (sectionId === 'suppliers') {
                    this.renderSuppliersTable();
                } else if (sectionId === 'reorder') {
                    this.renderReorderSuggestions();
                } else if (sectionId === 'expiry') {
                    this.renderExpiryTracking();
                } else if (sectionId === 'valuation') {
                    this.renderValuation();
                } else if (sectionId === 'salesprofit') {
                    try { this.initSalesProfitHub(); } catch (e) { }
                }
            }
            console.log('Data refreshed from server');
        } catch (err) {
            console.error('Refresh failed:', err);
        }
    }

    // CRUD operations (API-connected)
    editProduct(id) {
        const product = this.products.find(p => (p._id || p.id) == id || p.id == id);
        if (product) this.showProductModal(product);
    }

    async deleteProduct(id) {
        const product = this.products.find(p => (p._id || p.id) == id);
        if (!confirm(`Are you sure you want to delete "${product ? product.name : 'this product'}"?`)) return;
        try {
            await this.api(`/products/${id}`, { method: 'DELETE' });
            this.showNotification(`Product "${product ? product.name : ''}" deleted from inventory`, 'success');
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Delete failed: ' + err.message, 'error');
        }
    }

    editCategory(id) {
        const category = this.categories.find(c => (c._id || c.id) == id);
        if (category) this.showCategoryModal(category);
    }

    async deleteCategory(id) {
        const category = this.categories.find(c => (c._id || c.id) == id);
        if (!category) return;
        if (!confirm(`Delete category "${category.name}"?`)) return;
        try {
            await this.api(`/categories/${id}`, { method: 'DELETE' });
            this.showNotification(`Category "${category.name}" deleted`, 'success');
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Delete failed: ' + err.message, 'error');
        }
    }

    editSupplier(id) {
        const supplier = this.suppliers.find(s => (s._id || s.id) == id);
        if (supplier) this.showSupplierModal(supplier);
    }

    async deleteSupplier(id) {
        const supplier = this.suppliers.find(s => (s._id || s.id) == id);
        if (!supplier) return;
        if (!confirm(`Delete supplier "${supplier.name}"?`)) return;
        try {
            await this.api(`/suppliers/${id}`, { method: 'DELETE' });
            this.showNotification(`Supplier "${supplier.name}" removed`, 'success');
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Delete failed: ' + err.message, 'error');
        }
    }

    reorderProduct(id) {
        const product = this.products.find(p => (p._id || p.id) == id);
        if (!product) { this.showNotification('Product not found', 'error'); return; }
        const suggestedQty = Math.max(1, Math.max((product.maxStock || 0) - (product.currentStock || 0), (product.minimumStock || 5) * 2));
        this.openReorderConfirmModal(id, suggestedQty, 'email');
    }

    openReorderConfirmModal(productId, suggestedQuantity, mode = 'email') {
        const product = this.products.find(p => (p._id || p.id) == productId);
        if (!product) { this.showNotification('Product not found', 'error'); return; }

        const modal = document.getElementById('reorderConfirmModal');
        if (!modal) {
            const fallbackQty = Math.max(1, parseInt(suggestedQuantity, 10) || 1);
            if (mode === 'call_email') return this._dispatchCallAndEmail(productId, fallbackQty, '');
            return this.executeReorder(productId, fallbackQty);
        }

        this._bindReorderConfirmModal();

        const current = Math.max(0, Number(product.currentStock) || 0);
        const minStock = Math.max(0, Number(product.minimumStock) || 0);
        const maxStock = Math.max(current, Number(product.maxStock) || minStock * 3 || 100);
        const defaultQty = Math.max(1, parseInt(suggestedQuantity, 10) || Math.max(1, maxStock - current));
        const fillToMax = Math.max(1, maxStock - current);
        const leadTime = this.getSupplierLeadTime(product.supplier);

        this._pendingReorderContext = {
            productId: product._id || product.id,
            product,
            suggestedQty: defaultQty,
            fillToMax,
            mode
        };

        const badgeEl = document.getElementById('reorderConfirmBadge');
        const titleEl = document.getElementById('reorderConfirmTitle');
        const submitBtn = document.getElementById('reorderConfirmSubmitBtn');
        if (mode === 'call_email') {
            if (badgeEl) { badgeEl.textContent = 'AI Voice Call + Email'; badgeEl.className = 'chart-badge chart-badge--warn'; }
            if (titleEl) titleEl.textContent = 'Confirm AI Call & Email Order';
            if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-phone"></i> Confirm Call &amp; Email';
        } else {
            if (badgeEl) { badgeEl.textContent = 'Email Reorder'; badgeEl.className = 'chart-badge'; }
            if (titleEl) titleEl.textContent = 'Confirm Stock Reorder';
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Confirm &amp; Send Order';
            }
        }
        if (submitBtn) submitBtn.disabled = false;

        document.getElementById('reorderConfirmProductName').textContent = product.name;
        document.getElementById('reorderConfirmMeta').textContent = `Supplier: ${product.supplier || 'Default'} · Est. Lead Time: ${leadTime} days`;
        document.getElementById('reorderConfirmCurrent').textContent = `${current} u`;
        document.getElementById('reorderConfirmMin').textContent = `${minStock} u`;
        document.getElementById('reorderConfirmMax').textContent = `${maxStock} u`;
        document.getElementById('reorderConfirmSuggested').textContent = `${defaultQty} u`;

        const qtyInput = document.getElementById('reorderConfirmQty');
        qtyInput.value = String(defaultQty);
        document.getElementById('reorderConfirmNotes').value = mode === 'call_email'
            ? 'AI auto-reorder initiated from InveXa sTacK dashboard'
            : 'Auto reorder from inventory system';

        const btnSug = document.getElementById('reorderPresetSuggested');
        const btnMax = document.getElementById('reorderPresetMax');
        if (btnSug) btnSug.textContent = `Suggested (${defaultQty})`;
        if (btnMax) btnMax.textContent = `Fill to Max (${fillToMax})`;

        this._updateReorderModalCost();
        modal.classList.remove('hidden');
        setTimeout(() => { qtyInput.focus(); qtyInput.select(); }, 40);
    }

    _bindReorderConfirmModal() {
        const form = document.getElementById('reorderConfirmForm');
        if (!form || form.dataset.bound === '1') return;
        form.dataset.bound = '1';

        const qtyInput = document.getElementById('reorderConfirmQty');
        const adjustQty = (nextVal) => {
            qtyInput.value = String(Math.max(1, Math.min(100000, Math.round(nextVal))));
            this._updateReorderModalCost();
        };

        qtyInput.addEventListener('input', () => this._updateReorderModalCost());
        document.getElementById('reorderQtyMinusBtn')?.addEventListener('click', () => adjustQty((parseInt(qtyInput.value, 10) || 1) - 10));
        document.getElementById('reorderQtyPlusBtn')?.addEventListener('click', () => adjustQty((parseInt(qtyInput.value, 10) || 0) + 10));
        document.getElementById('reorderPresetSuggested')?.addEventListener('click', () => adjustQty(this._pendingReorderContext?.suggestedQty || 1));
        document.getElementById('reorderPresetPlus50')?.addEventListener('click', () => adjustQty(Math.ceil((this._pendingReorderContext?.suggestedQty || 1) * 1.5)));
        document.getElementById('reorderPresetMax')?.addEventListener('click', () => adjustQty(this._pendingReorderContext?.fillToMax || 1));

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            this._submitConfirmedReorder();
        });
    }

    _updateReorderModalCost() {
        const costEl = document.getElementById('reorderEstCost');
        const qtyInput = document.getElementById('reorderConfirmQty');
        if (!costEl || !qtyInput) return;
        const qty = Math.max(0, parseInt(qtyInput.value, 10) || 0);
        const unitCost = Number(this._pendingReorderContext?.product?.costPrice) || 0;
        costEl.textContent = unitCost > 0 ? `Est. Cost: ${this._formatINR(qty * unitCost)}` : '';
    }

    async _submitConfirmedReorder() {
        const ctx = this._pendingReorderContext;
        if (!ctx) return;

        const qtyInput = document.getElementById('reorderConfirmQty');
        const notesInput = document.getElementById('reorderConfirmNotes');
        const submitBtn = document.getElementById('reorderConfirmSubmitBtn');
        const qty = parseInt(qtyInput?.value, 10);
        if (!Number.isFinite(qty) || qty < 1) {
            this.showNotification('Please enter a valid quantity (at least 1 unit).', 'error');
            qtyInput?.focus();
            return;
        }
        const notes = (notesInput?.value || '').trim();
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Processing...';
        }

        document.getElementById('reorderConfirmModal')?.classList.add('hidden');
        this._pendingReorderContext = null;

        if (ctx.mode === 'call_email') {
            await this._dispatchCallAndEmail(ctx.productId, qty, notes);
        } else {
            await this.executeReorder(ctx.productId, qty, notes);
        }
    }

    async executeReorder(productId, quantity, notes = 'Auto reorder from inventory system') {
        try {
            this.showNotification(`Sending reorder email for ${quantity} units...`, 'info');
            const result = await this.api('/reorder', {
                method: 'POST',
                body: { productId, quantity, notes }
            });
            this.showNotification(`${result.message}`, 'success');
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Reorder failed: ' + err.message, 'error');
        }
    }

    async callAndEmailSupplier(productId, suggestedQty) {
        this.openReorderConfirmModal(productId, suggestedQty, 'call_email');
    }

    async _dispatchCallAndEmail(productId, quantity, notes = 'AI auto-reorder initiated from InveXa sTacK dashboard') {
        const product = this.products.find(p => (p._id || p.id) == productId);
        if (!product) { this.showNotification('Product not found', 'error'); return; }

        try {
            this.showNotification(`📞 Dispatching AI voice call (${quantity} units) to supplier...`, 'info');
            const result = await this.api('/voice-call', {
                method: 'POST',
                body: {
                    productId: product._id || product.id,
                    quantity,
                    notes: notes || 'AI auto-reorder initiated from InveXa sTacK dashboard'
                }
            });

            // Show a detailed success modal
            const isDemo = result.isDemo;
            const callIcon = result.callStatus === 'queued' ? '📞' : '⚠️';
            const emailIcon = result.emailStatus === 'sent' ? '📧' : '⚠️';

            const lines = result.message.split('\n');
            const callLine = lines[0] || '';
            const emailLine = lines[1] || '';

            this.showVoiceCallResultBanner({
                productName: product.name,
                supplierName: product.supplier,
                quantity,
                callLine,
                emailLine,
                isDemo
            });

            await this.refreshAllData();
        } catch (err) {
            if (err.message.includes('no phone number')) {
                this.showNotification(`❌ ${err.message}`, 'error');
            } else {
                this.showNotification('Call dispatch failed: ' + err.message, 'error');
            }
        }
    }

    showVoiceCallResultBanner({ productName, supplierName, quantity, callLine, emailLine, isDemo }) {
        // Remove any previous banner
        const old = document.getElementById('voiceCallResultBanner');
        if (old) old.remove();

        const banner = document.createElement('div');
        banner.id = 'voiceCallResultBanner';
        banner.style.cssText = `
            position:fixed; bottom:24px; right:24px; z-index:9999;
            background:linear-gradient(135deg,#1e1b4b,#312e81);
            border:1px solid rgba(139,92,246,0.5);
            border-radius:16px; padding:20px 24px; max-width:420px;
            box-shadow:0 20px 60px rgba(0,0,0,0.5);
            animation:slideInUp 0.4s cubic-bezier(0.34,1.56,0.64,1);
            font-family:inherit;
        `;

        banner.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
                <div style="width:40px;height:40px;border-radius:50%;background:rgba(139,92,246,0.3);display:flex;align-items:center;justify-content:center;font-size:1.3rem;">📞</div>
                <div>
                    <div style="font-weight:700;color:#e2e8f0;font-size:1rem;">AI Reorder Dispatched</div>
                    <div style="font-size:0.78rem;color:#a78bfa;">${productName} → ${supplierName}</div>
                </div>
                <button onclick="document.getElementById('voiceCallResultBanner').remove()" style="margin-left:auto;background:none;border:none;color:#6b7280;font-size:1.2rem;cursor:pointer;padding:4px;">✕</button>
            </div>
            <div style="background:rgba(0,0,0,0.3);border-radius:10px;padding:12px;margin-bottom:12px;font-size:0.85rem;color:#c4b5fd;">
                <div style="margin-bottom:6px;"><span style="font-size:1rem;">📦</span> <strong style="color:#e2e8f0;">${quantity} units</strong> requested</div>
                <div style="margin-bottom:6px;">${callLine}</div>
                <div>${emailLine}</div>
            </div>
            ${isDemo ? `<div style="background:rgba(251,191,36,0.15);border:1px solid rgba(251,191,36,0.3);border-radius:8px;padding:8px 12px;font-size:0.78rem;color:#fbbf24;">
                ⚠️ <strong>Demo Mode:</strong> Add your <code style="background:rgba(0,0,0,0.4);padding:1px 5px;border-radius:4px;">BLAND_API_KEY</code> in .env to enable live calls
            </div>` : `<div style="font-size:0.78rem;color:#6b7280;">The AI agent will negotiate the order. Results will be logged in Reorder History once the call completes.</div>`}
        `;

        document.body.appendChild(banner);

        // Inject animation keyframe if not already present
        if (!document.getElementById('voiceCallAnimStyle')) {
            const style = document.createElement('style');
            style.id = 'voiceCallAnimStyle';
            style.textContent = `@keyframes slideInUp { from { opacity:0; transform:translateY(30px); } to { opacity:1; transform:translateY(0); } }`;
            document.head.appendChild(style);
        }

        // Auto-remove after 12 seconds
        setTimeout(() => { if (document.getElementById('voiceCallResultBanner')) banner.remove(); }, 12000);
    }

    async markOrderReceived(productId, productName, suggestedQty) {
        const qtyStr = prompt(`📦 Enter received quantity for "${productName}"\n(Suggested order was ${suggestedQty} units):`, suggestedQty);
        if (!qtyStr) return;
        const qty = parseInt(qtyStr);
        if (isNaN(qty) || qty <= 0) {
            this.showNotification('Please enter a valid positive number', 'error');
            return;
        }
        try {
            await this.api(`/products/${productId}/stock`, {
                method: 'PATCH',
                body: { adjustmentType: 'increase', quantity: qty, reason: 'restock', notes: `Stock received - reorder fulfilled (${qty} units)` }
            });
            this.showNotification(`Stock updated! ${productName} +${qty} units received`, 'success');
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Stock update failed: ' + err.message, 'error');
        }
    }

    async markForDisposal(productId) {
        const product = this.products.find(p => (p._id || p.id) == productId);
        if (!product) return;
        if (!confirm(`Mark ${product.currentStock} units of ${product.name} for disposal?`)) return;
        try {
            await this.api(`/products/${productId}/stock`, {
                method: 'PATCH',
                body: { adjustmentType: 'set', quantity: 0, reason: 'expired', notes: 'Expired product disposal' }
            });
            this.showNotification(`${product.name} marked for disposal`, 'warning');
            await this.refreshAllData();
        } catch (err) {
            this.showNotification('Error: ' + err.message, 'error');
        }
    }

    exportData() {
        // Show the format selection modal instead of exporting immediately
        const modal = document.getElementById('exportModal');
        if (modal) modal.classList.remove('hidden');
    }

    closeExportModal() {
        const modal = document.getElementById('exportModal');
        if (modal) modal.classList.add('hidden');
    }

    exportAsJSON() {
        const data = {
            exportDate: new Date().toISOString(),
            products: this.products,
            categories: this.categories,
            suppliers: this.suppliers,
            salesData: this.salesData,
            stockAdjustments: this.stockAdjustments || []
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `invex_export_${new Date().toISOString().split('T')[0]}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        this.closeExportModal();
        this.showNotification('JSON exported successfully!', 'success');
    }

    exportAsPDF() {
        try {
            const { jsPDF } = window.jspdf;
            const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
            const dateStr = new Date().toLocaleDateString('en-IN');
            const primaryColor = [37, 99, 235]; // blue

            // - Header -
            doc.setFillColor(...primaryColor);
            doc.rect(0, 0, 297, 18, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(14);
            doc.setFont('helvetica', 'bold');
            doc.text('InveXa sTacK - Inventory Report', 14, 12);
            doc.setFontSize(9);
            doc.setFont('helvetica', 'normal');
            doc.text(`Generated: ${dateStr}`, 240, 12);
            doc.setTextColor(0, 0, 0);

            // - Summary Stats -
            const totalValue = this.products.reduce((s, p) => s + (p.currentStock * p.costPrice), 0);
            const lowStock = this.products.filter(p => p.currentStock <= p.minimumStock).length;
            doc.setFontSize(9);
            doc.text(`Total Products: ${this.products.length} | Total Inventory Value: Rs. ${totalValue.toLocaleString('en-IN', { minimumFractionDigits: 2 })} | Low Stock Items: ${lowStock} | Suppliers: ${this.suppliers.length}`, 14, 26);

            // - Products Table -
            doc.setFontSize(11);
            doc.setFont('helvetica', 'bold');
            doc.text('Products - Current Inventory', 14, 34);

            doc.autoTable({
                startY: 37,
                head: [['Name', 'Category', 'Supplier', 'Stock', 'Min Stock', 'Cost Rs.', 'Sell Rs.', 'Status', 'Expiry']],
                body: this.products.map(p => {
                    const status = p.currentStock <= p.minimumStock ? 'Low' : p.currentStock <= p.minimumStock * 1.5 ? 'Medium' : 'Good';
                    return [
                        p.name,
                        p.category,
                        p.supplier,
                        p.currentStock,
                        p.minimumStock,
                        `Rs. ${(p.costPrice || 0).toFixed(2)}`,
                        `Rs. ${(p.sellingPrice || 0).toFixed(2)}`,
                        status,
                        p.expiryDate ? new Date(p.expiryDate).toLocaleDateString('en-IN') : 'N/A'
                    ];
                }),
                styles: { fontSize: 8, cellPadding: 2 },
                headStyles: { fillColor: primaryColor, textColor: 255, fontStyle: 'bold' },
                alternateRowStyles: { fillColor: [245, 247, 255] },
                didParseCell: (data) => {
                    if (data.column.index === 7 && data.section === 'body') {
                        if (data.cell.raw === 'Low') data.cell.styles.textColor = [220, 38, 38];
                        else if (data.cell.raw === 'Medium') data.cell.styles.textColor = [217, 119, 6];
                        else data.cell.styles.textColor = [22, 163, 74];
                    }
                }
            });

            // - Suppliers Table -
            const afterProducts = doc.lastAutoTable.finalY + 10;
            doc.addPage();
            doc.setFillColor(...primaryColor);
            doc.rect(0, 0, 297, 18, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(14);
            doc.setFont('helvetica', 'bold');
            doc.text('InveXa sTacK - Suppliers & Categories', 14, 12);
            doc.setTextColor(0, 0, 0);

            doc.setFontSize(11);
            doc.setFont('helvetica', 'bold');
            doc.text('Suppliers', 14, 27);

            doc.autoTable({
                startY: 30,
                head: [['Name', 'Contact', 'Phone', 'Email', 'Reliability %', 'Lead Time', 'Total Orders']],
                body: this.suppliers.map(s => [
                    s.name, s.contact || '', s.phone || '', s.email || '',
                    `${s.reliability || 0}%`, `${s.avgLeadTime || 0} days`, `${s.totalOrders || 0}%`
                ]),
                styles: { fontSize: 8, cellPadding: 2 },
                headStyles: { fillColor: primaryColor, textColor: 255, fontStyle: 'bold' },
                alternateRowStyles: { fillColor: [245, 247, 255] }
            });

            // - Categories Table -
            const afterSuppliers = doc.lastAutoTable.finalY + 10;
            doc.setFontSize(11);
            doc.setFont('helvetica', 'bold');
            doc.text('Categories', 14, afterSuppliers);

            doc.autoTable({
                startY: afterSuppliers + 3,
                head: [['Category', 'Total Products', 'Total Value', 'Avg Margin %']],
                body: this.categories.map(c => [
                    c.name,
                    c.totalProducts || 0,
                    `Rs. ${(c.totalValue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
                    `${(c.avgMargin || 0).toFixed(1)}%`
                ]),
                styles: { fontSize: 8, cellPadding: 2 },
                headStyles: { fillColor: primaryColor, textColor: 255, fontStyle: 'bold' },
                alternateRowStyles: { fillColor: [245, 247, 255] }
            });

            // - Footer with page numbers -
            const pageCount = doc.internal.getNumberOfPages();
            for (let i = 1; i <= pageCount; i++) {
                doc.setPage(i);
                doc.setFontSize(8);
                doc.setTextColor(150);
                doc.text(`Page ${i} of ${pageCount} | InveXa sTacK Inventory Report | ${dateStr}`, 14, 207);
            }

            doc.save(`invex_report_${new Date().toISOString().split('T')[0]}.pdf`);
            this.closeExportModal();
            this.showNotification('PDF report exported successfully!', 'success');
        } catch (err) {
            console.error('PDF export error:', err);
            this.showNotification('PDF export failed: ' + err.message + ' - Try JSON instead.', 'error');
        }
    }

    _getActivePredictionType() {
        const activeTab = document.querySelector('#prediction .analytics-tabs .tab-btn.active')?.dataset?.tab;
        const map = {
            forecasts: 'sales',
            anomalies: 'anomaly',
            seasonal: 'seasonal',
            procurement: 'procurement',
            strategy: 'strategy'
        };
        return map[activeTab] || 'sales';
    }

    // Advanced Analytics methods
    async runAdvancedAnalytics() {
        const period = parseInt(document.getElementById('predictionPeriod')?.value, 10) || 30;
        const type = this._getActivePredictionType();
        const aggregation = document.getElementById('aggregationLevel')?.value || 'weekly';
        const model = document.getElementById('forecastModel')?.value || 'lightgbm';

        this.showNotification('Fetching real sales data & running forecasts...', 'info');

        try {
            // Fetch REAL sales data from API (last 180 days for robust training)
            const token = localStorage.getItem('invexa_token');
            const authH = { 'Content-Type': 'application/json' };
            if (token) authH['Authorization'] = 'Bearer ' + token;
            const res = await fetch(`${API_BASE}/sales?days=180`, { headers: authH });
            const realSales = await res.json();

            // Aggregate real sales by date - fill every day in range
            const dailyMap = {};
            const today = new Date(); today.setHours(0, 0, 0, 0);
            for (let i = 179; i >= 0; i--) {
                const d = new Date(today); d.setDate(today.getDate() - i);
                const ds = d.toISOString().split('T')[0];
                dailyMap[ds] = { date: ds, totalSales: 0, transactions: 0, items: 0 };
            }
            realSales.forEach(sale => {
                const dateStr = new Date(sale.saleDate || sale.createdAt).toISOString().split('T')[0];
                if (dailyMap[dateStr]) {
                    dailyMap[dateStr].totalSales += sale.totalAmount || 0;
                    dailyMap[dateStr].transactions += 1;
                    dailyMap[dateStr].items += (sale.items || []).reduce((s, i) => s + (i.quantity || 0), 0);
                }
            });
            this.realSalesTimeSeries = Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date));

            // Use real data as the single source of truth for all charts
            this.extendedSalesData = this.realSalesTimeSeries;
            this.salesData = this.realSalesTimeSeries.slice(-7);
            this._realSaleCount = realSales.length;

            // Compute REAL seasonal multipliers from actual data
            this._computedSeasonalMultipliers = this._computeRealSeasonalMultipliers();

            this.performHistoricalAggregation(aggregation);
            await this.createAdvancedCharts(period, type, model);
            this.generateDynamicStrategy();
            this.generateAdvancedInsights(period, type, aggregation, model);

            // FIX: S4 - Save model selection to localStorage for persistence
            localStorage.setItem('invexa_forecast_model', model);

            const dataLabel = realSales.length > 0
                ? `✅ Forecasting complete   ${realSales.length} real sales records analysed!`
                : ' No sales recorded yet   forecasts will improve as you record sales';
            this.showNotification(dataLabel, realSales.length > 0 ? 'success' : 'info');
        } catch (err) {
            console.error('Analytics error:', err);
            this.showNotification('Analytics failed: ' + err.message, 'error');
        }
    }

    switchAnalyticsTab(tabName) {
        const container = document.getElementById('prediction');
        if (!container) return;
        const allowed = new Set(['forecasts', 'anomalies', 'seasonal', 'procurement', 'strategy']);
        if (!allowed.has(tabName)) return;

        container.querySelectorAll('.analytics-tabs .tab-btn').forEach(btn => {
            btn.classList.remove('active');
        });
        const targetBtn = container.querySelector(`.analytics-tabs .tab-btn[data-tab="${tabName}"]`);
        if (targetBtn) targetBtn.classList.add('active');

        container.querySelectorAll('.analytics-tab-content').forEach(content => {
            content.classList.remove('active');
        });
        const targetContent = document.getElementById(`${tabName}-tab`);
        if (targetContent) targetContent.classList.add('active');

        requestAnimationFrame(() => {
            Object.values(this.charts || {}).forEach(chart => {
                if (chart && typeof chart.resize === 'function') {
                    try { chart.resize(); } catch (_) { }
                }
            });
        });
    }

    performHistoricalAggregation(level) {
        this.aggregatedData = this.aggregateSalesData(level);
    }

    aggregateSalesData(level) {
        const aggregated = {};
        // Use real sales time series as the data source
        const data = this.realSalesTimeSeries || this.extendedSalesData || this.salesData || [];
        if (data.length === 0) return aggregated;

        data.forEach(sale => {
            const date = new Date(sale.date);
            let key;

            switch (level) {
                case 'daily':
                    key = date.toISOString().split('T')[0];
                    break;
                case 'weekly':
                    const weekStart = new Date(date);
                    weekStart.setDate(date.getDate() - date.getDay());
                    key = weekStart.toISOString().split('T')[0];
                    break;
                case 'monthly':
                    key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
                    break;
                case 'quarterly':
                    const quarter = Math.floor(date.getMonth() / 3) + 1;
                    key = `${date.getFullYear()}-Q${quarter}`;
                    break;
            }

            if (!aggregated[key]) {
                aggregated[key] = {
                    totalSales: 0,
                    transactions: 0,
                    dates: []
                };
            }
            aggregated[key].totalSales += sale.totalSales;
            aggregated[key].transactions += sale.transactions;
            aggregated[key].dates.push(date);
        });

        return aggregated;
    }

    generateExtendedHistoricalData() {
        // Use REAL sales time series if available   no fake data generation
        if (this.realSalesTimeSeries && this.realSalesTimeSeries.length > 0) {
            this.extendedSalesData = this.realSalesTimeSeries;
            return;
        }
        // If no real data exists at all, extendedSalesData stays as set in runAdvancedAnalytics
    }


    _formatINR(val) {
        const num = Number(val) || 0;
        return '₹' + Math.round(num).toLocaleString('en-IN');
    }

    _renderTabSummary(containerId, pills) {
        const el = document.getElementById(containerId);
        if (!el) return;
        el.innerHTML = (pills || []).map(p => `
            <div class="summary-kpi-pill">
                <span class="kpi-label">${p.label}</span>
                <span class="kpi-value" style="${p.color ? `color:${p.color};` : ''}">${p.value}</span>
                <span class="kpi-note">${p.note || ''}</span>
            </div>
        `).join('');
    }

    async createAdvancedCharts(period, type, model) {
        // Create ALL tab charts; await forecast chart so LightGBM API predictions complete before summary/export.
        try { await this.createForecastCharts(period, model); } catch (e) { console.warn('Forecast charts:', e.message); }
        try { this.createAnomalyCharts(); } catch (e) { console.warn('Anomaly charts:', e.message); }
        try { this.createSeasonalCharts(); } catch (e) { console.warn('Seasonal charts:', e.message); }
        try { this.createProcurementCharts(); } catch (e) { console.warn('Procurement charts:', e.message); }
    }

    async createForecastCharts(period, model) {
        let forecastSeries = [];
        let modelTitle = 'LightGBM AI';
        // Route to one of our 3 promoted models: LightGBM (ML Trees), Linear Regression (OLS), SARIMA v2 (Seasonal)
        switch (model) {
            case 'linear':
                forecastSeries = this.createLinearForecastChart(period) || [];
                modelTitle = 'Linear Regression';
                break;
            case 'sarima':
            case 'exponential':
                forecastSeries = this.createSARIMAForecastChart(period) || [];
                modelTitle = 'SARIMA v2';
                break;
            case 'lightgbm':
            default:
                forecastSeries = (await this.createLightGBMForecastChart(period)) || [];
                modelTitle = 'LightGBM AI';
                break;
        }
        const urgentCount = this.createInventoryPredictionChart(period) || 0;
        this.createHistoricalAggregationChart();
        const topDemandItem = this.createDemandPredictionChart(period);

        const salesData = this.realSalesTimeSeries || this.extendedSalesData || this.salesData || [];
        const past30 = salesData.slice(-30);
        const pastDailyAvg = past30.length > 0 ? past30.reduce((s, d) => s + (d.totalSales || 0), 0) / past30.length : 0;
        const predTotal = forecastSeries.reduce((s, v) => s + (Number(v) || 0), 0);
        const predAvg = forecastSeries.length > 0 ? predTotal / forecastSeries.length : 0;
        const pctDiff = pastDailyAvg > 0 ? ((predAvg - pastDailyAvg) / pastDailyAvg) * 100 : 0;
        this._lastActiveForecast = {
            model,
            modelTitle,
            period,
            predTotal,
            predAvg,
            pastDailyAvg,
            pctDiff,
            urgentCount
        };

        this._renderTabSummary('forecastsTabSummary', [
            {
                label: `Predicted ${period}d Revenue`,
                value: this._formatINR(predTotal),
                note: `Model: ${modelTitle}`
            },
            {
                label: 'Expected Daily Avg',
                value: this._formatINR(predAvg),
                note: `Past 30d avg: ${this._formatINR(pastDailyAvg)}`
            },
            {
                label: 'Projected Pace Change',
                value: `${pctDiff >= 0 ? '+' : ''}${pctDiff.toFixed(1)}%`,
                color: pctDiff >= 0 ? '#10b981' : '#ef4444',
                note: pctDiff >= 0 ? 'Trending higher than recent 30d' : 'Slightly slower than recent 30d'
            },
            {
                label: 'Urgent Stockout Risk (<7d)',
                value: `${urgentCount} items`,
                color: urgentCount > 0 ? '#ef4444' : '#10b981',
                note: topDemandItem ? `Top mover: ${topDemandItem}` : 'Check Stockout Runway'
            }
        ]);
    }

    async lightgbmForecast(salesData, period) {
        const token = localStorage.getItem('invexa_token');
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch(`${API_BASE}/invexa-agent/forecast/lightgbm`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                periods: period,
                dailySeries: (salesData || []).map(d => ({ date: d.date, totalSales: d.totalSales || 0 }))
            })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `LightGBM HTTP ${res.status}`);
        }
        return res.json();
    }

    async createLightGBMForecastChart(period) {
        const ctx = document.getElementById('salesForecastChart');
        if (!ctx) return [];

        const salesData = this.realSalesTimeSeries || this.extendedSalesData || this.salesData || [];
        if (salesData.length === 0) return [];
        const historicalSales = salesData.map(d => d.totalSales);

        try {
            const lgb = await this.lightgbmForecast(salesData, period);
            this._lastLightGBMForecast = lgb;
            const pts = lgb.point || [];
            const label = lgb.modelUsed === 'lightgbm'
                ? 'LightGBM AI Forecast (80% Interval)'
                : 'LightGBM AI Forecast (Cold-Start Fallback)';
            this._renderForecastChart(
                ctx,
                salesData,
                historicalSales,
                pts,
                period,
                label,
                '#10b981',
                'rgba(16,185,129,0.12)',
                { low: lgb.low, high: lgb.high }
            );
            return pts;
        } catch (err) {
            console.warn('LightGBM service fallback to Linear Regression:', err.message);
            const fallback = this.linearRegressionForecast(historicalSales, period);
            this._renderForecastChart(
                ctx,
                salesData,
                historicalSales,
                fallback,
                period,
                'LightGBM Fallback (Linear Regression)',
                '#8b5cf6',
                'rgba(139,92,246,0.1)'
            );
            return fallback;
        }
    }

    createSARIMAForecastChart(period) {
        const ctx = document.getElementById('salesForecastChart');
        if (!ctx) return [];

        const salesData = this.realSalesTimeSeries || this.extendedSalesData || this.salesData || [];
        if (salesData.length === 0) return [];
        const historicalSales = salesData.map(d => d.totalSales);
        const forecast = this.sarimaForecast(historicalSales, period);
        this._renderForecastChart(ctx, salesData, historicalSales, forecast, period, 'SARIMA v2 Seasonal Forecast', '#ef4444', 'rgba(239,68,68,0.1)');
        return forecast;
    }

    // - -- - Exponential Smoothing Chart (retained for legacy callers, uses damped additive v2) - -- -
    createExponentialSmoothingChart(period) {
        const ctx = document.getElementById('salesForecastChart');
        if (!ctx) return [];

        const salesData = this.realSalesTimeSeries || this.extendedSalesData || this.salesData || [];
        if (salesData.length === 0) return [];
        const historicalSales = salesData.map(d => d.totalSales);
        const forecast = this.exponentialSmoothingForecast(historicalSales, period);
        this._renderForecastChart(ctx, salesData, historicalSales, forecast, period, 'Damped Additive Holt-Winters v2', '#e67e22', 'rgba(230,126,34,0.1)');
        return forecast;
    }

    // - -- - Linear Regression Chart - -- -
    createLinearForecastChart(period) {
        const ctx = document.getElementById('salesForecastChart');
        if (!ctx) return [];

        const salesData = this.realSalesTimeSeries || this.extendedSalesData || this.salesData || [];
        if (salesData.length === 0) return [];
        const historicalSales = salesData.map(d => d.totalSales);
        const forecast = this.linearRegressionForecast(historicalSales, period);
        this._renderForecastChart(ctx, salesData, historicalSales, forecast, period, 'Linear Regression Forecast', '#8b5cf6', 'rgba(139,92,246,0.1)');
        return forecast;
    }

    // - -- - Shared forecast chart renderer (with optional confidence intervals) - -- -
    _renderForecastChart(ctx, salesData, historicalSales, forecast, period, modelLabel, fgColor, bgColor, bounds = null) {
        const labels = [];
        const lastDate = new Date(salesData[salesData.length - 1].date);

        // Last 30 days of historical labels
        const showDays = Math.min(30, historicalSales.length);
        for (let i = historicalSales.length - showDays; i < historicalSales.length; i++) {
            const date = new Date(lastDate);
            date.setDate(lastDate.getDate() - (historicalSales.length - 1 - i));
            labels.push(date.toLocaleDateString());
        }
        // Future labels
        for (let i = 1; i <= period; i++) {
            const date = new Date(lastDate);
            date.setDate(lastDate.getDate() + i);
            labels.push(date.toLocaleDateString());
        }

        const historicalData = historicalSales.slice(-showDays);
        const pad = Array(historicalData.length).fill(null);
        const forecastData = [...pad, ...forecast];

        const datasets = [{
            label: 'Historical Sales',
            data: historicalData,
            borderColor: 'rgb(75, 192, 192)',
            backgroundColor: 'rgba(75, 192, 192, 0.1)',
            tension: 0.3, fill: true, pointRadius: 1
        }, {
            label: modelLabel,
            data: forecastData,
            borderColor: fgColor,
            backgroundColor: bgColor,
            borderDash: [5, 5],
            tension: 0.3, fill: !bounds, pointRadius: 2
        }];

        if (bounds && Array.isArray(bounds.high) && Array.isArray(bounds.low)) {
            datasets.push({
                label: 'Upper 90%',
                data: [...pad, ...bounds.high],
                borderColor: 'rgba(16,185,129,0.28)',
                borderWidth: 1,
                borderDash: [3, 3],
                fill: false,
                pointRadius: 0,
                tension: 0.3
            });
            datasets.push({
                label: 'Lower 10%',
                data: [...pad, ...bounds.low],
                borderColor: 'rgba(16,185,129,0.28)',
                backgroundColor: 'rgba(16,185,129,0.08)',
                borderWidth: 1,
                borderDash: [3, 3],
                fill: '-1',
                pointRadius: 0,
                tension: 0.3
            });
        }

        if (this.charts.salesForecastChart) {
            this.charts.salesForecastChart.destroy();
        }

        this.charts.salesForecastChart = new Chart(ctx, {
            type: 'line',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    title: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => c.raw == null ? null : `${c.dataset.label}: ${this._formatINR(c.raw)}`
                        }
                    }
                },
                scales: {
                    x: { ticks: { maxTicksLimit: 10 } },
                    y: { beginAtZero: true, ticks: { callback: v => this._formatINR(v) } }
                }
            }
        });
    }

    _olsLine(values) {
        const n = values.length;
        if (n === 0) return { slope: 0, intercept: 0 };
        if (n === 1) return { slope: 0, intercept: values[0] };
        const sumX = (n * (n - 1)) / 2;
        const sumY = values.reduce((a, b) => a + b, 0);
        let sumXY = 0;
        let sumXX = 0;
        for (let i = 0; i < n; i++) {
            sumXY += i * values[i];
            sumXX += i * i;
        }
        const denom = n * sumXX - sumX * sumX;
        const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
        const intercept = (sumY - slope * sumX) / n;
        return { slope, intercept };
    }

    // Promoted SARIMA v2 (validated in prediction/: 81.55% accuracy at 30d, -0.0008 bias, LOW overfitting)
    sarimaForecast(data, periods) {
        const vals = (data || []).map(v => Math.max(0, Number(v) || 0));
        const n = vals.length;
        if (n === 0 || periods <= 0) return Array(Math.max(0, periods)).fill(0);
        if (n < 8) {
            const avg = Math.round((vals.reduce((a, b) => a + b, 0) / n) * 100) / 100;
            return Array(periods).fill(avg);
        }

        const seasonLen = 7;
        const recentWindow = vals.slice(-Math.min(28, n));
        const recentMean = recentWindow.reduce((a, b) => a + b, 0) / recentWindow.length;

        const bucketRatios = Array.from({ length: seasonLen }, () => []);
        const lookbackStart = Math.max(seasonLen, n - 180);
        for (let t = lookbackStart; t < n; t++) {
            const localAvg = vals.slice(t - seasonLen, t).reduce((a, b) => a + b, 0) / seasonLen;
            if (localAvg > 1e-6) {
                const ratio = Math.min(1.5, Math.max(0.6, vals[t] / localAvg));
                bucketRatios[t % seasonLen].push(ratio);
            }
        }

        const rawSf = bucketRatios.map(b => (b.length > 0 ? b.reduce((a, c) => a + c, 0) / b.length : 1.0));
        const sfMean = rawSf.reduce((a, b) => a + b, 0) / seasonLen;
        let weekdaySf = rawSf.map(r => Math.min(1.35, Math.max(0.7, sfMean > 0 ? r / sfMean : 1.0)));
        const normMean = weekdaySf.reduce((a, b) => a + b, 0) / seasonLen;
        weekdaySf = weekdaySf.map(r => r / normMean);

        const shrink = Math.min(1.0, Math.max(0.0, (n - 14) / 70.0)) * 0.7;
        weekdaySf = weekdaySf.map(r => 1.0 + shrink * (r - 1.0));

        const trendWin = vals.slice(-Math.min(90, n));
        let { slope } = this._olsLine(trendWin);
        const maxStepSlope = 0.02 * Math.max(recentMean, 1.0);
        slope = Math.max(-maxStepSlope, Math.min(maxStepSlope, slope));
        const phi = 0.90;

        const last14 = vals.slice(-Math.min(14, n));
        const mean14 = last14.reduce((a, b) => a + b, 0) / last14.length;
        const baseLevel = 0.5 * recentMean + 0.5 * mean14;

        const forecast = [];
        let cumDamp = 0;
        for (let i = 1; i <= periods; i++) {
            cumDamp += Math.pow(phi, i);
            const trendLevel = baseLevel + 0.5 * slope * cumDamp;
            const sf = weekdaySf[(n + i - 1) % seasonLen];
            forecast.push(Math.round(Math.max(0, trendLevel * sf) * 100) / 100);
        }
        return forecast;
    }

    // Damped Additive Holt-Winters v2 (replaces unstable week-1 multiplicative v1)
    exponentialSmoothingForecast(data, periods) {
        const vals = (data || []).map(v => Math.max(0, Number(v) || 0));
        const n = vals.length;
        if (n === 0 || periods <= 0) return Array(Math.max(0, periods)).fill(0);
        if (n < 14) {
            const avg = Math.round((vals.reduce((a, b) => a + b, 0) / n) * 100) / 100;
            return Array(periods).fill(avg);
        }

        const seasonLen = 7;
        const alpha = 0.14, beta = 0.03, gamma = 0.10, phi = 0.88;
        const initSlice = vals.slice(0, Math.min(n, 28));
        let level = initSlice.reduce((a, b) => a + b, 0) / initSlice.length;

        const nInitWeeks = Math.max(1, Math.floor(initSlice.length / seasonLen));
        let seasonals = Array(seasonLen).fill(0);
        for (let w = 0; w < nInitWeeks; w++) {
            const wk = initSlice.slice(w * seasonLen, (w + 1) * seasonLen);
            const wkMean = wk.reduce((a, b) => a + b, 0) / wk.length;
            wk.forEach((v, j) => { seasonals[j] += (v - wkMean) / nInitWeeks; });
        }
        const sMean = seasonals.reduce((a, b) => a + b, 0) / seasonLen;
        seasonals = seasonals.map(s => s - sMean);

        const { slope: initSlope } = this._olsLine(initSlice);
        const maxSlope = 0.02 * Math.max(level, 1.0);
        let trend = Math.max(-maxSlope, Math.min(maxSlope, initSlope));

        for (let t = 0; t < n; t++) {
            const si = t % seasonLen;
            const prevLevel = level;
            const prevS = seasonals[si];
            level = alpha * (vals[t] - prevS) + (1 - alpha) * (prevLevel + phi * trend);
            trend = beta * (level - prevLevel) + (1 - beta) * phi * trend;
            seasonals[si] = gamma * (vals[t] - level) + (1 - gamma) * prevS;
        }
        const finalSMean = seasonals.reduce((a, b) => a + b, 0) / seasonLen;
        seasonals = seasonals.map(s => s - finalSMean);

        const forecast = [];
        let cumPhi = 0;
        for (let i = 1; i <= periods; i++) {
            cumPhi += Math.pow(phi, i);
            const si = (n + i - 1) % seasonLen;
            forecast.push(Math.round(Math.max(0, level + trend * cumPhi + seasonals[si]) * 100) / 100);
        }
        return forecast;
    }

    createHistoricalAggregationChart() {
        const ctx = document.getElementById('historicalAggregationChart');
        if (!ctx) return;

        const level = document.getElementById('aggregationLevel')?.value || 'weekly';
        const aggregated = this.aggregateSalesData(level);
        this.aggregatedData = aggregated;
        const keys = Object.keys(aggregated).sort().slice(-14);
        const sales = keys.map(key => Math.round(aggregated[key].totalSales));
        const ma3 = sales.map((_, idx) => {
            const win = sales.slice(Math.max(0, idx - 2), idx + 1);
            return Math.round(win.reduce((a, b) => a + b, 0) / win.length);
        });

        const badge = document.getElementById('badgeHistoricalAggregation');
        if (badge) badge.textContent = level.charAt(0).toUpperCase() + level.slice(1);

        if (this.charts.historicalAggregationChart) {
            this.charts.historicalAggregationChart.destroy();
        }

        this.charts.historicalAggregationChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: keys,
                datasets: [{
                    label: `${level.charAt(0).toUpperCase() + level.slice(1)} Sales`,
                    data: sales,
                    backgroundColor: 'rgba(59, 130, 246, 0.55)',
                    borderColor: 'rgba(59, 130, 246, 1)',
                    borderWidth: 1,
                    borderRadius: 6
                }, {
                    type: 'line',
                    label: '3-Period Moving Avg',
                    data: ma3,
                    borderColor: '#f59e0b',
                    backgroundColor: 'transparent',
                    borderWidth: 2,
                    tension: 0.3,
                    pointRadius: 2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    title: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${this._formatINR(c.raw)}` } }
                },
                scales: {
                    x: { ticks: { maxTicksLimit: 8 } },
                    y: { beginAtZero: true, ticks: { callback: v => this._formatINR(v) } }
                }
            }
        });
    }

    createAnomalyCharts() {
        const stats = this.createAnomalyDetectionChart();
        const peakDrop = this.createOutlierAnalysisChart();
        this.createTrendDeviationChart();
        this.createConfidenceIntervalsChart();

        const salesData = this.extendedSalesData || this.salesData || [];
        const vals = salesData.map(d => Number(d.totalSales) || 0);
        const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
        const std = vals.length > 1 ? Math.sqrt(vals.reduce((s, v) => s + Math.pow(v - avg, 2), 0) / vals.length) : 0;
        const lowBand = Math.max(0, avg - 2 * std);
        const highBand = avg + 2 * std;

        this._renderTabSummary('anomaliesTabSummary', [
            {
                label: 'Unusual Days Flagged',
                value: `${stats ? stats.count : 0} of ${vals.length} days`,
                color: stats && stats.count > 0 ? '#f59e0b' : '#10b981',
                note: 'Outside mean ± 2σ normal range'
            },
            {
                label: 'Normal Daily Revenue',
                value: `${this._formatINR(lowBand)} – ${this._formatINR(highBand)}`,
                note: `Daily average: ${this._formatINR(avg)}`
            },
            {
                label: 'Highest Sales Spike',
                value: peakDrop?.topSpike ? `${peakDrop.topSpike.date} (+${peakDrop.topSpike.pct.toFixed(0)}%)` : 'None',
                color: '#10b981',
                note: peakDrop?.topSpike ? this._formatINR(peakDrop.topSpike.val) : 'No abnormal spike'
            },
            {
                label: 'Biggest Sales Drop',
                value: peakDrop?.topDrop ? `${peakDrop.topDrop.date} (${peakDrop.topDrop.pct.toFixed(0)}%)` : 'None',
                color: peakDrop?.topDrop ? '#ef4444' : '#10b981',
                note: peakDrop?.topDrop ? this._formatINR(peakDrop.topDrop.val) : 'No abnormal dip'
            }
        ]);
    }

    createAnomalyDetectionChart() {
        const ctx = document.getElementById('anomalyDetectionChart');
        if (!ctx) return { count: 0 };

        const allData = this.extendedSalesData || this.salesData || [];
        const allVals = allData.map(d => Number(d.totalSales) || 0);
        const mean = allVals.length > 0 ? allVals.reduce((a, b) => a + b, 0) / allVals.length : 0;
        const std = allVals.length > 1 ? Math.sqrt(allVals.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / allVals.length) : 0;
        const upper = mean + 2 * std;
        const lower = Math.max(0, mean - 2 * std);

        const viewSlice = allData.slice(-90);
        const viewVals = viewSlice.map(d => Number(d.totalSales) || 0);
        const anomalies = viewVals.map(v => v > upper || v < lower);
        const labels = viewSlice.map(d => new Date(d.date).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }));

        const spikeData = viewVals.map(v => v > upper ? v : null);
        const dipData = viewVals.map(v => v < lower ? v : null);
        const totalFlagged = allVals.filter(v => std > 0 && Math.abs((v - mean) / std) > 2.0).length;

        const badge = document.getElementById('badgeAnomalyDetection');
        if (badge) {
            badge.textContent = `${totalFlagged} flagged`;
            badge.className = `chart-badge ${totalFlagged > 0 ? 'chart-badge--warn' : 'chart-badge--ok'}`;
        }

        if (this.charts.anomalyDetectionChart) {
            this.charts.anomalyDetectionChart.destroy();
        }

        this.charts.anomalyDetectionChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: 'Daily Sales',
                    data: viewVals,
                    borderColor: '#3b82f6',
                    backgroundColor: 'transparent',
                    borderWidth: 2,
                    tension: 0.2,
                    pointRadius: 1.5
                }, {
                    label: 'Upper Normal (+2σ)',
                    data: viewVals.map(() => Math.round(upper)),
                    borderColor: 'rgba(148,163,184,0.45)',
                    borderDash: [4, 4],
                    pointRadius: 0,
                    fill: false
                }, {
                    label: 'Lower Normal (-2σ)',
                    data: viewVals.map(() => Math.round(lower)),
                    borderColor: 'rgba(148,163,184,0.45)',
                    backgroundColor: 'rgba(148,163,184,0.10)',
                    borderDash: [4, 4],
                    pointRadius: 0,
                    fill: '-1'
                }, {
                    label: 'Unusual Spike',
                    data: spikeData,
                    borderColor: '#10b981',
                    backgroundColor: '#10b981',
                    pointRadius: 6,
                    pointHoverRadius: 8,
                    showLine: false
                }, {
                    label: 'Unusual Drop',
                    data: dipData,
                    borderColor: '#ef4444',
                    backgroundColor: '#ef4444',
                    pointRadius: 6,
                    pointHoverRadius: 8,
                    showLine: false
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    title: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => c.raw == null ? null : `${c.dataset.label}: ${this._formatINR(c.raw)}`
                        }
                    }
                },
                scales: {
                    x: { ticks: { maxTicksLimit: 10 } },
                    y: { beginAtZero: true, ticks: { callback: v => this._formatINR(v) } }
                }
            }
        });
        return { count: totalFlagged, anomalyFlagsInView: anomalies };
    }

    detectAnomalies(data) {
        if (!data || data.length === 0) return [];
        const mean = data.reduce((a, b) => a + b, 0) / data.length;
        const std = Math.sqrt(data.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / data.length);
        if (std === 0) return data.map(() => false);
        return data.map(val => Math.abs((val - mean) / std) > 2.5);
    }

    createOutlierAnalysisChart() {
        const ctx = document.getElementById('outlierAnalysisChart');
        if (!ctx) return {};

        const salesData = this.extendedSalesData || this.salesData || [];
        const vals = salesData.map(d => Number(d.totalSales) || 0);
        const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 1;

        const ranked = salesData
            .map(d => {
                const val = Number(d.totalSales) || 0;
                const pct = avg > 0 ? ((val - avg) / avg) * 100 : 0;
                return {
                    date: new Date(d.date).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', year: '2-digit' }),
                    val,
                    pct
                };
            })
            .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));

        const topSurprise = ranked.slice(0, 8);
        const topSpike = ranked.find(r => r.pct > 0) || null;
        const topDrop = ranked.find(r => r.pct < 0) || null;

        if (this.charts.outlierAnalysisChart) {
            this.charts.outlierAnalysisChart.destroy();
        }

        this.charts.outlierAnalysisChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: topSurprise.map(r => r.date),
                datasets: [{
                    label: '% vs Average Day',
                    data: topSurprise.map(r => +r.pct.toFixed(1)),
                    backgroundColor: topSurprise.map(r => r.pct >= 0 ? 'rgba(16, 185, 129, 0.72)' : 'rgba(239, 68, 68, 0.72)'),
                    borderColor: topSurprise.map(r => r.pct >= 0 ? '#10b981' : '#ef4444'),
                    borderWidth: 1,
                    borderRadius: 6
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => {
                                const row = topSurprise[c.dataIndex];
                                const sign = row.pct >= 0 ? '+' : '';
                                return `${sign}${row.pct.toFixed(1)}% vs avg (${this._formatINR(row.val)})`;
                            }
                        }
                    }
                },
                scales: {
                    x: { ticks: { callback: v => `${v >= 0 ? '+' : ''}${v}%` } }
                }
            }
        });
        return { topSpike, topDrop };
    }

    detectOutliers(data) {
        if (!data || data.length === 0) return [];
        const sorted = [...data].sort((a, b) => a - b);
        const q1 = sorted[Math.floor(sorted.length * 0.25)];
        const q3 = sorted[Math.floor(sorted.length * 0.75)];
        const iqr = q3 - q1;
        const lowerBound = q1 - 1.5 * iqr;
        const upperBound = q3 + 1.5 * iqr;
        return data.map(val => val < lowerBound || val > upperBound);
    }

    createTrendDeviationChart() {
        const ctx = document.getElementById('trendDeviationChart');
        if (!ctx) return;

        const salesData = (this.extendedSalesData || this.salesData || []).slice(-52);
        const data = salesData.map(d => Number(d.totalSales) || 0);
        const deviationsPct = [];
        const labels = [];

        for (let i = 6; i < data.length; i++) {
            const ma7 = data.slice(i - 6, i + 1).reduce((a, b) => a + b, 0) / 7;
            const pct = ma7 > 0 ? ((data[i] - ma7) / ma7) * 100 : 0;
            deviationsPct.push(+pct.toFixed(1));
            labels.push(new Date(salesData[i].date).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }));
        }

        if (this.charts.trendDeviationChart) {
            this.charts.trendDeviationChart.destroy();
        }

        this.charts.trendDeviationChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: '% Above / Below 7-Day Avg',
                    data: deviationsPct,
                    backgroundColor: deviationsPct.map(v => v >= 0 ? 'rgba(16, 185, 129, 0.65)' : 'rgba(239, 68, 68, 0.65)'),
                    borderColor: deviationsPct.map(v => v >= 0 ? '#10b981' : '#ef4444'),
                    borderWidth: 1,
                    borderRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => `${c.raw >= 0 ? '+' : ''}${c.raw}% vs 7-day average`
                        }
                    }
                },
                scales: {
                    x: { ticks: { maxTicksLimit: 10 } },
                    y: { ticks: { callback: v => `${v >= 0 ? '+' : ''}${v}%` } }
                }
            }
        });
    }

    createConfidenceIntervalsChart() {
        const ctx = document.getElementById('confidenceIntervalsChart');
        if (!ctx) return;

        const allData = this.extendedSalesData || this.salesData || [];
        const sliceLen = Math.min(30, allData.length);
        const startIdx = allData.length - sliceLen;
        const labels = [];
        const actual = [];
        const upperBand = [];
        const lowerBand = [];

        for (let idx = startIdx; idx < allData.length; idx++) {
            const win = allData.slice(Math.max(0, idx - 13), idx + 1).map(d => Number(d.totalSales) || 0);
            const mean = win.reduce((a, b) => a + b, 0) / win.length;
            const std = win.length > 1 ? Math.sqrt(win.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / win.length) : 0;
            labels.push(new Date(allData[idx].date).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }));
            actual.push(Math.round(Number(allData[idx].totalSales) || 0));
            upperBand.push(Math.round(mean + 1.5 * std));
            lowerBand.push(Math.round(Math.max(0, mean - 1.5 * std)));
        }

        if (this.charts.confidenceIntervalsChart) {
            this.charts.confidenceIntervalsChart.destroy();
        }

        this.charts.confidenceIntervalsChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: 'Actual Daily Sales',
                    data: actual,
                    borderColor: '#0ea5e9',
                    backgroundColor: 'transparent',
                    borderWidth: 2,
                    tension: 0.25,
                    pointRadius: 2
                }, {
                    label: 'Upper Expected (+1.5σ)',
                    data: upperBand,
                    borderColor: 'rgba(139, 92, 246, 0.45)',
                    borderDash: [4, 4],
                    fill: false,
                    pointRadius: 0,
                    tension: 0.25
                }, {
                    label: 'Lower Expected (-1.5σ)',
                    data: lowerBand,
                    borderColor: 'rgba(139, 92, 246, 0.45)',
                    backgroundColor: 'rgba(139, 92, 246, 0.12)',
                    borderDash: [4, 4],
                    fill: '-1',
                    pointRadius: 0,
                    tension: 0.25
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    title: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${this._formatINR(c.raw)}` } }
                },
                scales: {
                    x: { ticks: { maxTicksLimit: 8 } },
                    y: { beginAtZero: true, ticks: { callback: v => this._formatINR(v) } }
                }
            }
        });
    }

    createSeasonalCharts() {
        const salesData = this.extendedSalesData || this.salesData || [];
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dowTotals = Array(7).fill(0);
        const dowCounts = Array(7).fill(0);
        const monthMap = {};

        salesData.forEach(d => {
            const dt = new Date(d.date);
            if (isNaN(dt)) return;
            const val = Number(d.totalSales) || 0;
            const dow = dt.getDay();
            dowTotals[dow] += val;
            dowCounts[dow] += 1;
            const mk = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
            if (!monthMap[mk]) monthMap[mk] = { total: 0, days: 0, label: dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) };
            monthMap[mk].total += val;
            monthMap[mk].days += 1;
        });

        const monFirst = [1, 2, 3, 4, 5, 6, 0].map(dow => ({
            day: dayNames[dow],
            avg: dowCounts[dow] > 0 ? dowTotals[dow] / dowCounts[dow] : 0,
            isWeekend: dow === 0 || dow === 6
        }));
        const overallDayAvg = monFirst.filter(x => x.avg > 0).length > 0
            ? monFirst.filter(x => x.avg > 0).reduce((s, x) => s + x.avg, 0) / monFirst.filter(x => x.avg > 0).length
            : 0;
        const sortedDays = [...monFirst].filter(x => x.avg > 0).sort((a, b) => b.avg - a.avg);
        const bestDay = sortedDays[0] || { day: '—', avg: 0 };
        const slowDay = sortedDays[sortedDays.length - 1] || { day: '—', avg: 0 };

        const wknd = monFirst.filter(x => x.isWeekend && x.avg > 0);
        const wkdy = monFirst.filter(x => !x.isWeekend && x.avg > 0);
        const wkndAvg = wknd.length ? wknd.reduce((s, x) => s + x.avg, 0) / wknd.length : 0;
        const wkdyAvg = wkdy.length ? wkdy.reduce((s, x) => s + x.avg, 0) / wkdy.length : 0;
        const wkndLift = wkdyAvg > 0 ? ((wkndAvg - wkdyAvg) / wkdyAvg) * 100 : 0;

        const monthsSorted = Object.entries(monthMap)
            .map(([k, v]) => ({ key: k, ...v }))
            .sort((a, b) => b.total - a.total);
        const bestMonth = monthsSorted[0];

        this._renderTabSummary('seasonalTabSummary', [
            {
                label: 'Strongest Day',
                value: `${bestDay.day} (${this._formatINR(bestDay.avg)})`,
                color: '#10b981',
                note: overallDayAvg > 0 ? `${(((bestDay.avg - overallDayAvg) / overallDayAvg) * 100).toFixed(0)}% above daily avg` : ''
            },
            {
                label: 'Slowest Day',
                value: `${slowDay.day} (${this._formatINR(slowDay.avg)})`,
                color: '#f59e0b',
                note: 'Good day for restocking & audits'
            },
            {
                label: 'Weekend vs Weekday',
                value: `${wkndLift >= 0 ? '+' : ''}${wkndLift.toFixed(1)}%`,
                color: wkndLift >= 0 ? '#3b82f6' : '#f59e0b',
                note: `Wknd ${this._formatINR(wkndAvg)} vs Wkdy ${this._formatINR(wkdyAvg)}`
            },
            {
                label: 'Peak Month (Real Data)',
                value: bestMonth ? bestMonth.label : '—',
                note: bestMonth ? `Total ${this._formatINR(bestMonth.total)}` : 'Needs sales history'
            }
        ]);

        this.createSeasonalDecompositionChart();
        this.createSeasonalAdjustmentChart(monFirst, overallDayAvg);
        this.createYearOverYearChart();
        this.createSeasonalIndexChart();
    }

    createSeasonalDecompositionChart() {
        const ctx = document.getElementById('seasonalDecompositionChart');
        if (!ctx) return;

        const viewSlice = (this.extendedSalesData || this.salesData || []).slice(-90);
        const data = viewSlice.map(d => Number(d.totalSales) || 0);
        const { trend, seasonal } = this.seasonalDecompose(data, 7);
        const swingPct = seasonal.map((ratio, i) => (trend[i] && trend[i] > 0) ? +((ratio - 1) * 100).toFixed(1) : null);
        const labels = viewSlice.map(d => new Date(d.date).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }));

        if (this.charts.seasonalDecompositionChart) {
            this.charts.seasonalDecompositionChart.destroy();
        }

        this.charts.seasonalDecompositionChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: 'Daily Sales (₹)',
                    data,
                    yAxisID: 'y',
                    borderColor: '#3b82f6',
                    backgroundColor: 'transparent',
                    borderWidth: 1.5,
                    tension: 0.2,
                    pointRadius: 1
                }, {
                    label: '7-Day Trend (₹)',
                    data: trend,
                    yAxisID: 'y',
                    borderColor: '#f59e0b',
                    backgroundColor: 'transparent',
                    borderWidth: 2.5,
                    tension: 0.3,
                    pointRadius: 0
                }, {
                    label: 'Weekly Rhythm Swing (%)',
                    data: swingPct,
                    yAxisID: 'y1',
                    borderColor: '#a855f7',
                    backgroundColor: 'rgba(168, 85, 247, 0.12)',
                    borderDash: [4, 4],
                    borderWidth: 1.5,
                    tension: 0.25,
                    pointRadius: 0,
                    fill: true
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    title: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => {
                                if (c.raw == null) return null;
                                if (c.dataset.yAxisID === 'y1') return `${c.dataset.label}: ${c.raw >= 0 ? '+' : ''}${c.raw}%`;
                                return `${c.dataset.label}: ${this._formatINR(c.raw)}`;
                            }
                        }
                    }
                },
                scales: {
                    x: { ticks: { maxTicksLimit: 9 } },
                    y: { position: 'left', beginAtZero: true, ticks: { callback: v => this._formatINR(v) } },
                    y1: { position: 'right', grid: { drawOnChartArea: false }, ticks: { callback: v => `${v >= 0 ? '+' : ''}${v}%` } }
                }
            }
        });
    }

    seasonalDecompose(data, period) {
        const trend = this.movingAverage(data, period);
        const seasonal = new Array(data.length).fill(1);
        const residual = new Array(data.length).fill(0);

        for (let i = 0; i < data.length; i++) {
            if (trend[i] && trend[i] > 0 && data[i] != null) {
                seasonal[i] = data[i] / trend[i];
                residual[i] = data[i] - trend[i];
            }
        }
        return { trend, seasonal, residual };
    }

    movingAverage(data, window) {
        const result = new Array(data.length).fill(null);
        for (let i = window - 1; i < data.length; i++) {
            const sum = data.slice(i - window + 1, i + 1).reduce((a, b) => a + b, 0);
            result[i] = sum / window;
        }
        return result;
    }

    createSeasonalAdjustmentChart(monFirst, overallDayAvg) {
        const ctx = document.getElementById('seasonalAdjustmentChart');
        if (!ctx) return;

        let dowRows = monFirst;
        if (!dowRows) {
            const salesData = this.extendedSalesData || this.salesData || [];
            const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const sums = Array(7).fill(0);
            const cnts = Array(7).fill(0);
            salesData.forEach(d => {
                const dt = new Date(d.date);
                if (!isNaN(dt)) {
                    sums[dt.getDay()] += Number(d.totalSales) || 0;
                    cnts[dt.getDay()] += 1;
                }
            });
            dowRows = [1, 2, 3, 4, 5, 6, 0].map(dow => ({ day: dayNames[dow], avg: cnts[dow] ? sums[dow] / cnts[dow] : 0 }));
            overallDayAvg = dowRows.reduce((s, r) => s + r.avg, 0) / 7;
        }

        const avgLine = overallDayAvg || 1;
        if (this.charts.seasonalAdjustmentChart) {
            this.charts.seasonalAdjustmentChart.destroy();
        }

        this.charts.seasonalAdjustmentChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: dowRows.map(r => r.day),
                datasets: [{
                    label: 'Avg Daily Sales (₹)',
                    data: dowRows.map(r => Math.round(r.avg)),
                    backgroundColor: dowRows.map(r =>
                        r.avg >= avgLine * 1.05 ? 'rgba(16, 185, 129, 0.72)' :
                            r.avg <= avgLine * 0.95 ? 'rgba(239, 68, 68, 0.65)' : 'rgba(59, 130, 246, 0.68)'
                    ),
                    borderRadius: 8
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => {
                                const pct = avgLine > 0 ? ((c.raw - avgLine) / avgLine) * 100 : 0;
                                return `Avg: ${this._formatINR(c.raw)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% vs overall avg)`;
                            }
                        }
                    }
                },
                scales: {
                    y: { beginAtZero: true, ticks: { callback: v => this._formatINR(v) } }
                }
            }
        });
    }

    createYearOverYearChart() {
        const ctx = document.getElementById('yearOverYearChart');
        if (!ctx) return;

        const salesData = this.extendedSalesData || this.salesData || [];
        const byYearMonth = {};
        const monthlySeq = {};
        const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

        salesData.forEach(d => {
            const dt = new Date(d.date);
            if (isNaN(dt)) return;
            const y = dt.getFullYear();
            const m = dt.getMonth();
            const val = Number(d.totalSales) || 0;
            if (!byYearMonth[y]) byYearMonth[y] = Array(12).fill(0);
            byYearMonth[y][m] += val;
            const ym = `${y}-${String(m + 1).padStart(2, '0')}`;
            monthlySeq[ym] = (monthlySeq[ym] || 0) + val;
        });

        const years = Object.keys(byYearMonth).map(Number).sort((a, b) => a - b);
        let labels = [];
        let datasets = [];

        if (years.length >= 2) {
            const curY = years[years.length - 1];
            const prevY = years[years.length - 2];
            const activeIdx = monthShort.map((_, i) => i).filter(i => byYearMonth[curY][i] > 0 || byYearMonth[prevY][i] > 0);
            labels = activeIdx.map(i => monthShort[i]);
            datasets = [
                {
                    label: `${curY} Revenue`,
                    data: activeIdx.map(i => Math.round(byYearMonth[curY][i])),
                    backgroundColor: 'rgba(16, 185, 129, 0.72)',
                    borderRadius: 6
                },
                {
                    label: `${prevY} Revenue`,
                    data: activeIdx.map(i => Math.round(byYearMonth[prevY][i])),
                    backgroundColor: 'rgba(148, 163, 184, 0.55)',
                    borderRadius: 6
                }
            ];
        } else {
            const keys = Object.keys(monthlySeq).sort().slice(-12);
            labels = keys.map(k => {
                const [yr, mo] = k.split('-');
                return `${monthShort[Number(mo) - 1]} ${yr.slice(2)}`;
            });
            datasets = [{
                label: 'Monthly Sales (Real ₹)',
                data: keys.map(k => Math.round(monthlySeq[k])),
                backgroundColor: 'rgba(59, 130, 246, 0.7)',
                borderRadius: 6
            }];
        }

        const badge = document.getElementById('badgeYearOverYear');
        if (badge) badge.textContent = years.length >= 2 ? 'YoY Real ₹' : 'Month-by-Month ₹';

        if (this.charts.yearOverYearChart) {
            this.charts.yearOverYearChart.destroy();
        }

        this.charts.yearOverYearChart = new Chart(ctx, {
            type: 'bar',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${this._formatINR(c.raw)}` } }
                },
                scales: {
                    y: { beginAtZero: true, ticks: { callback: v => this._formatINR(v) } }
                }
            }
        });
    }

    createSeasonalIndexChart() {
        const ctx = document.getElementById('seasonalIndexChart');
        if (!ctx) return;

        const seasonalIndex = this.calculateSeasonalIndex();
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const activePairs = months
            .map((label, i) => ({ label, idx: +seasonalIndex[i].toFixed(2) }))
            .filter(p => p.idx > 0);

        if (this.charts.seasonalIndexChart) {
            this.charts.seasonalIndexChart.destroy();
        }

        this.charts.seasonalIndexChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: activePairs.map(p => p.label),
                datasets: [{
                    label: 'Seasonality Ratio (1.00 = Average)',
                    data: activePairs.map(p => p.idx),
                    backgroundColor: activePairs.map(p =>
                        p.idx >= 1.05 ? 'rgba(16, 185, 129, 0.72)' :
                            p.idx <= 0.95 ? 'rgba(239, 68, 68, 0.65)' : 'rgba(59, 130, 246, 0.68)'
                    ),
                    borderRadius: 6
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => {
                                const diff = (c.raw - 1) * 100;
                                return `${c.raw.toFixed(2)}× (${diff >= 0 ? '+' : ''}${diff.toFixed(0)}% vs average month)`;
                            }
                        }
                    }
                },
                scales: {
                    y: { beginAtZero: true, ticks: { callback: v => v.toFixed(1) + '×' } }
                }
            }
        });
    }

    calculateSeasonalIndex() {
        const salesData = this.extendedSalesData || this.salesData || [];
        const monthlyTotals = new Array(12).fill(0);
        const monthlyCounts = new Array(12).fill(0);

        salesData.forEach(sale => {
            const month = new Date(sale.date).getMonth();
            monthlyTotals[month] += Number(sale.totalSales) || 0;
            monthlyCounts[month] += 1;
        });

        const monthlyAverages = monthlyTotals.map((total, index) =>
            monthlyCounts[index] > 0 ? total / monthlyCounts[index] : 0
        );
        const nonZero = monthlyAverages.filter(v => v > 0);
        const overallAverage = nonZero.length > 0 ? nonZero.reduce((a, b) => a + b, 0) / nonZero.length : 1;

        return monthlyAverages.map(avg => avg > 0 && overallAverage > 0 ? avg / overallAverage : 0);
    }

    createProcurementCharts() {
        const urgentRows = (this.products || []).map(p => {
            const leadTime = Math.max(1, Number(this.getSupplierLeadTime(p.supplier)) || 3);
            const dailyDemand = Math.max(0.05, (Number(p.salesVelocity) || 0) / 7);
            const leadTimeDemand = Math.ceil(dailyDemand * leadTime);
            const safetyStock = Math.max(Number(p.minimumStock) || 5, Math.ceil(leadTimeDemand * 0.5));
            const reorderPoint = leadTimeDemand + safetyStock;
            const currentStock = Math.max(0, Number(p.currentStock) || 0);
            const deficit = Math.max(0, reorderPoint - currentStock);
            const daysLeft = currentStock <= 0 ? 0 : currentStock / dailyDemand;
            const suggestedOrder = deficit > 0 ? Math.max(deficit, leadTimeDemand + safetyStock) : 0;
            return {
                name: p.name,
                currentStock,
                reorderPoint,
                leadTimeDemand,
                safetyStock,
                deficit,
                daysLeft,
                suggestedOrder,
                leadTime
            };
        }).sort((a, b) => (a.currentStock - a.reorderPoint) - (b.currentStock - b.reorderPoint));

        const belowReorder = urgentRows.filter(r => r.currentStock <= r.reorderPoint).length;
        const outNow = urgentRows.filter(r => r.currentStock <= 0).length;
        const totalSuggested = urgentRows.reduce((s, r) => s + r.suggestedOrder, 0);
        const avgLead = (this.suppliers && this.suppliers.length > 0)
            ? this.suppliers.reduce((s, sup) => s + (Number(sup.avgLeadTime) || 3), 0) / this.suppliers.length
            : 3;

        this._renderTabSummary('procurementTabSummary', [
            {
                label: 'Below Reorder Point',
                value: `${belowReorder} products`,
                color: belowReorder > 0 ? '#ef4444' : '#10b981',
                note: 'Should be ordered before lead time hits'
            },
            {
                label: 'Out of Stock Right Now',
                value: `${outNow} products`,
                color: outNow > 0 ? '#ef4444' : '#10b981',
                note: outNow > 0 ? 'Immediate restock recommended' : 'All items have stock on shelf'
            },
            {
                label: 'Total Suggested Order Qty',
                value: `${totalSuggested.toLocaleString('en-IN')} units`,
                color: '#3b82f6',
                note: 'Covers lead time + 50% safety buffer'
            },
            {
                label: 'Avg Supplier Lead Time',
                value: `${avgLead.toFixed(1)} days`,
                note: `Target benchmark: 3.0 days`
            }
        ]);

        this.createProcurementPlanningChart(urgentRows);
        this.createReorderPointChart(urgentRows);
        this.createLeadTimeOptimizationChart();
        this.createSupplierPerformanceChart();
    }

    createProcurementPlanningChart(urgentRows) {
        const ctx = document.getElementById('procurementPlanningChart');
        if (!ctx) return;

        const topUrgent = (urgentRows || []).slice(0, 8);
        const labels = topUrgent.map(p => p.name.length > 22 ? p.name.slice(0, 20) + '…' : p.name);

        if (this.charts.procurementPlanningChart) {
            this.charts.procurementPlanningChart.destroy();
        }

        this.charts.procurementPlanningChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: 'Current Stock (Units)',
                    data: topUrgent.map(p => p.currentStock),
                    backgroundColor: topUrgent.map(p => p.currentStock <= p.reorderPoint ? 'rgba(239, 68, 68, 0.78)' : 'rgba(16, 185, 129, 0.72)'),
                    borderRadius: 5
                }, {
                    label: 'Reorder Point (Units)',
                    data: topUrgent.map(p => p.reorderPoint),
                    backgroundColor: 'rgba(245, 158, 11, 0.68)',
                    borderRadius: 5
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    tooltip: {
                        callbacks: {
                            afterBody: items => {
                                const row = topUrgent[items[0].dataIndex];
                                return row ? [`Days remaining: ${row.daysLeft.toFixed(1)}d | Lead time: ${row.leadTime}d`] : [];
                            }
                        }
                    }
                },
                scales: {
                    x: { beginAtZero: true, title: { display: true, text: 'Units' } }
                }
            }
        });
    }

    createReorderPointChart(urgentRows) {
        const ctx = document.getElementById('reorderPointChart');
        if (!ctx) return;

        const needOrder = (urgentRows || []).filter(r => r.suggestedOrder > 0);
        const rows = (needOrder.length > 0 ? needOrder : (urgentRows || [])).slice(0, 8);
        const labels = rows.map(p => p.name.length > 22 ? p.name.slice(0, 20) + '…' : p.name);

        if (this.charts.reorderPointChart) {
            this.charts.reorderPointChart.destroy();
        }

        this.charts.reorderPointChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: 'Lead-Time Cover (Units)',
                    data: rows.map(p => p.leadTimeDemand),
                    backgroundColor: 'rgba(59, 130, 246, 0.72)',
                    borderRadius: 4
                }, {
                    label: 'Safety Stock Buffer (Units)',
                    data: rows.map(p => p.safetyStock),
                    backgroundColor: 'rgba(168, 85, 247, 0.68)',
                    borderRadius: 4
                }, {
                    label: 'Urgent Shortfall (Units)',
                    data: rows.map(p => p.deficit),
                    backgroundColor: 'rgba(239, 68, 68, 0.78)',
                    borderRadius: 4
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    tooltip: {
                        callbacks: {
                            footer: items => {
                                const row = rows[items[0].dataIndex];
                                return row ? `Suggested Order Qty: ${row.suggestedOrder} units` : '';
                            }
                        }
                    }
                },
                scales: {
                    x: { stacked: true, beginAtZero: true, title: { display: true, text: 'Units' } },
                    y: { stacked: true }
                }
            }
        });
    }

    createLeadTimeOptimizationChart() {
        const ctx = document.getElementById('leadTimeOptimizationChart');
        if (!ctx) return;

        const suppliers = [...(this.suppliers || [])]
            .sort((a, b) => (Number(b.avgLeadTime) || 0) - (Number(a.avgLeadTime) || 0))
            .slice(0, 7);
        const labels = suppliers.map(s => s.name.length > 20 ? s.name.slice(0, 18) + '…' : s.name);

        if (this.charts.leadTimeOptimizationChart) {
            this.charts.leadTimeOptimizationChart.destroy();
        }

        this.charts.leadTimeOptimizationChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: 'Avg Delivery Lead Time (Days)',
                    data: suppliers.map(s => Number(s.avgLeadTime) || 0),
                    backgroundColor: suppliers.map(s => (Number(s.avgLeadTime) || 0) > 4 ? 'rgba(239, 68, 68, 0.72)' : 'rgba(59, 130, 246, 0.72)'),
                    borderRadius: 6
                }, {
                    label: 'Store Target (3 Days)',
                    data: suppliers.map(() => 3),
                    type: 'line',
                    borderColor: '#10b981',
                    borderDash: [5, 5],
                    borderWidth: 2,
                    pointRadius: 0,
                    fill: false
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.raw} days` } }
                },
                scales: {
                    y: { beginAtZero: true, title: { display: true, text: 'Days' } }
                }
            }
        });
    }

    createSupplierPerformanceChart() {
        const ctx = document.getElementById('supplierPerformanceChart');
        if (!ctx) return;

        const suppliers = [...(this.suppliers || [])]
            .map(s => ({
                name: s.name.length > 20 ? s.name.slice(0, 18) + '…' : s.name,
                reliability: Number(s.reliability) || 0,
                onTimeDelivery: Number(s.onTimeDelivery) || 0
            }))
            .sort((a, b) => (b.reliability + b.onTimeDelivery) - (a.reliability + a.onTimeDelivery))
            .slice(0, 7);

        if (this.charts.supplierPerformanceChart) {
            this.charts.supplierPerformanceChart.destroy();
        }

        this.charts.supplierPerformanceChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: suppliers.map(s => s.name),
                datasets: [{
                    label: 'Reliability (%)',
                    data: suppliers.map(s => s.reliability),
                    backgroundColor: 'rgba(16, 185, 129, 0.75)',
                    borderRadius: 5
                }, {
                    label: 'On-Time Delivery (%)',
                    data: suppliers.map(s => s.onTimeDelivery),
                    backgroundColor: 'rgba(59, 130, 246, 0.72)',
                    borderRadius: 5
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.raw}%` } }
                },
                scales: {
                    x: { beginAtZero: true, max: 100, ticks: { callback: v => v + '%' } }
                }
            }
        });
    }

    generateAdvancedInsights(period, type, aggregation, model) {
        const insightsDiv = document.getElementById('predictionInsights');
        if (!insightsDiv) return;

        const ts = this.realSalesTimeSeries || this.extendedSalesData || [];
        const salesCount = this._realSaleCount || 0;
        const products = this.products || [];
        const esc = str => String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

        const totalRev = ts.reduce((s, d) => s + (Number(d.totalSales) || 0), 0);
        const activeDays = ts.filter(d => (Number(d.totalSales) || 0) > 0).length;
        const dailyAvg = activeDays > 0 ? totalRev / activeDays : 0;
        const last30Rev = ts.slice(-30).reduce((s, d) => s + (Number(d.totalSales) || 0), 0);
        const prev30Rev = ts.slice(-60, -30).reduce((s, d) => s + (Number(d.totalSales) || 0), 0);
        const growthPct = prev30Rev > 0 ? ((last30Rev - prev30Rev) / prev30Rev * 100) : 0;
        const last7Rev = ts.slice(-7).reduce((s, d) => s + (Number(d.totalSales) || 0), 0);
        const prev7Rev = ts.slice(-14, -7).reduce((s, d) => s + (Number(d.totalSales) || 0), 0);
        const weekGrowth = prev7Rev > 0 ? ((last7Rev - prev7Rev) / prev7Rev * 100) : 0;

        const salesValues = ts.filter(d => d.totalSales > 0).map(d => Number(d.totalSales) || 0);
        const mean = salesValues.length > 0 ? salesValues.reduce((s, v) => s + v, 0) / salesValues.length : 0;
        const variance = salesValues.length > 1 ? salesValues.reduce((s, v) => s + (v - mean) ** 2, 0) / (salesValues.length - 1) : 0;
        const cv = mean > 0 ? (Math.sqrt(variance) / mean * 100) : 0;
        const confLevel = cv < 20 ? { label: 'High Confidence', badge: 'ok', pct: 90 } : cv < 40 ? { label: 'Moderate', badge: 'warn', pct: 75 } : { label: 'Volatile Data', badge: 'danger', pct: 60 };

        const activeForecast = (this._lastActiveForecast && this._lastActiveForecast.period === period) ? this._lastActiveForecast : null;
        const forecastModelName = activeForecast ? activeForecast.modelTitle : (model === 'linear' ? 'Linear Regression' : model === 'sarima' ? 'SARIMA v2' : 'LightGBM AI');
        const forecastedRev = activeForecast ? activeForecast.predTotal : (dailyAvg * period * (1 + growthPct / 100));
        const forecastedDaily = activeForecast ? activeForecast.predAvg : (forecastedRev / Math.max(1, period));
        const forecastPacePct = activeForecast ? activeForecast.pctDiff : growthPct;

        const rawSeries = ts.map(d => Number(d.totalSales) || 0);
        const anomalies = this.detectAnomalies(rawSeries);
        const anomalyDates = [];
        anomalies.forEach((flag, i) => { if (flag && ts[i]) anomalyDates.push(ts[i].date); });
        const anomalyCount = anomalyDates.length;
        const anomalyRate = rawSeries.length > 0 ? (anomalyCount / rawSeries.length) * 100 : 0;

        const sm = this.calculateSeasonalIndex();
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const activeMonths = sm.map((v, i) => ({ month: months[i], idx: v })).filter(x => x.idx > 0);
        const peakMonth = activeMonths.length ? [...activeMonths].sort((a, b) => b.idx - a.idx)[0] : null;
        const slowMonth = activeMonths.length ? [...activeMonths].sort((a, b) => a.idx - b.idx)[0] : null;

        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dowBuckets = Array.from({ length: 7 }, () => []);
        ts.forEach(d => {
            const dt = new Date(d.date);
            if (!isNaN(dt) && d.totalSales > 0) dowBuckets[dt.getDay()].push(Number(d.totalSales) || 0);
        });
        const dowStats = dowBuckets.map((arr, i) => ({ day: dayNames[i], avg: arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0 })).filter(x => x.avg > 0);
        const bestWeekday = dowStats.length ? [...dowStats].sort((a, b) => b.avg - a.avg)[0] : null;
        const curMonthIdx = sm[new Date().getMonth()] || 1.0;

        const lowStock = products.filter(p => (p.currentStock || 0) <= (p.minimumStock || 0));
        const criticalStock = products
            .map(p => {
                const dailyVel = (Number(p.salesVelocity) || 0) / 7;
                const daysLeft = dailyVel > 0 ? (Number(p.currentStock) || 0) / dailyVel : 999;
                return { name: p.name, stock: p.currentStock || 0, daysLeft };
            })
            .filter(p => p.daysLeft < 7)
            .sort((a, b) => a.daysLeft - b.daysLeft);

        const totalInvValue = products.reduce((s, p) => s + (p.costPrice || 0) * (p.currentStock || 0), 0);
        const avgMargin = products.length > 0 ? products.reduce((s, p) => {
            const m = p.sellingPrice > 0 ? ((p.sellingPrice - (p.costPrice || 0)) / p.sellingPrice * 100) : 0;
            return s + m;
        }, 0) / products.length : 0;

        const badgeEl = document.getElementById('insightsMetaBadge');
        if (badgeEl) {
            badgeEl.textContent = `${forecastModelName} · ${period}d · ${salesCount} records`;
            badgeEl.className = 'chart-badge chart-badge--ok';
        }

        const card = ({ icon, iconTone, title, badgeText, badgeTone, metric, submetric, bullets, chips, full }) => `
            <div class="ai-insight-card ${full ? 'ai-insight-card--full' : ''}">
                <div class="ai-insight-top">
                    <div class="ai-insight-title-group">
                        <span class="ai-insight-icon ai-insight-icon--${iconTone}"><i class="fas ${icon}"></i></span>
                        <h4 class="ai-insight-title">${title}</h4>
                    </div>
                    <span class="chart-badge chart-badge--${badgeTone}">${badgeText}</span>
                </div>
                <div class="ai-insight-hero">
                    <span class="ai-insight-metric">${metric}</span>
                    <span class="ai-insight-submetric">${submetric}</span>
                </div>
                <ul class="ai-insight-list">
                    ${bullets.map(b => `<li><i class="fas fa-circle-check" style="color:${b.color || '#3b82f6'};"></i><span>${b.text}</span></li>`).join('')}
                </ul>
                ${chips && chips.length ? `<div class="ai-chip-row">${chips.map(c => `<span class="ai-mini-chip">${esc(c)}</span>`).join('')}</div>` : ''}
            </div>
        `;

        const recs = [];
        if (criticalStock.length > 0) recs.push({ color: '#ef4444', text: `<strong>Urgent Reorder:</strong> ${criticalStock.length} item(s) have under 7 days of stock left (${esc(criticalStock.slice(0, 3).map(p => `${p.name} ~${Math.floor(p.daysLeft)}d`).join(', '))}).` });
        if (growthPct >= 8) recs.push({ color: '#10b981', text: `<strong>Demand Rising (+${growthPct.toFixed(1)}%):</strong> Increase buffer on fastest-moving SKUs ahead of weekend peaks.` });
        if (growthPct <= -8) recs.push({ color: '#f59e0b', text: `<strong>Revenue Soft (${growthPct.toFixed(1)}%):</strong> Run bundle discounts or feature slower items during mid-week dips.` });
        if (bestWeekday) recs.push({ color: '#3b82f6', text: `<strong>Staffing &amp; Fresh Stock:</strong> Schedule deliveries just before <strong>${bestWeekday.day}</strong> (highest day avg ${this._formatINR(bestWeekday.avg)}).` });
        if (avgMargin < 20 && products.length > 0) recs.push({ color: '#f59e0b', text: `<strong>Margin Watch:</strong> Average store margin is <strong>${avgMargin.toFixed(1)}%</strong> — review supplier cost or top-volume pricing.` });
        if (totalInvValue > 0 && dailyAvg > 0 && totalInvValue > dailyAvg * 60) recs.push({ color: '#8b5cf6', text: `<strong>Working Capital:</strong> Current stock value (${this._formatINR(totalInvValue)}) covers ~${Math.round(totalInvValue / dailyAvg)} days of sales — avoid over-ordering slow movers.` });
        if (recs.length === 0) recs.push({ color: '#10b981', text: `<strong>Healthy Operations:</strong> Revenue, stock levels, and margins look balanced. Keep tracking weekly trends.` });

        const cardsHtml = [
            card({
                icon: 'fa-chart-line',
                iconTone: growthPct >= 0 ? 'green' : 'amber',
                title: 'Revenue & Pace',
                badgeText: `${growthPct >= 0 ? '+' : ''}${growthPct.toFixed(1)}% 30d`,
                badgeTone: growthPct >= 0 ? 'ok' : 'warn',
                metric: `${this._formatINR(dailyAvg)} / day`,
                submetric: `${activeDays} active days`,
                bullets: [
                    { color: '#3b82f6', text: `Last 30 days total: <strong>${this._formatINR(last30Rev)}</strong> (${salesCount} orders analyzed)` },
                    { color: weekGrowth >= 0 ? '#10b981' : '#ef4444', text: `Week-over-week pace: <strong>${weekGrowth >= 0 ? '+' : ''}${weekGrowth.toFixed(1)}%</strong>` }
                ]
            }),
            card({
                icon: 'fa-brain',
                iconTone: 'blue',
                title: `${forecastModelName} (${period}d Outlook)`,
                badgeText: `${confLevel.label} (~${confLevel.pct}%)`,
                badgeTone: confLevel.badge,
                metric: this._formatINR(forecastedRev),
                submetric: `~${this._formatINR(forecastedDaily)} / day expected`,
                bullets: [
                    { color: forecastPacePct >= 0 ? '#10b981' : '#f59e0b', text: `Expected pace vs past 30d: <strong>${forecastPacePct >= 0 ? '+' : ''}${forecastPacePct.toFixed(1)}%</strong>` },
                    { color: '#8b5cf6', text: `Daily volatility (CV): <strong>${cv.toFixed(1)}%</strong> (${cv > 40 ? 'prefer 7–14d horizon' : 'stable enough for 30d planning'})` }
                ]
            }),
            card({
                icon: 'fa-bolt',
                iconTone: anomalyCount > 5 ? 'amber' : 'purple',
                title: 'Unusual Sales Days',
                badgeText: anomalyCount === 0 ? 'All Normal' : `${anomalyCount} Flagged`,
                badgeTone: anomalyCount > 5 ? 'warn' : 'ok',
                metric: `${anomalyCount} / ${rawSeries.length} days`,
                submetric: `${anomalyRate.toFixed(1)}% spike/drop rate`,
                bullets: [
                    { color: '#3b82f6', text: anomalyCount > 0 ? `Days outside normal range (mean ± 2σ) point to promos, holidays, or stockouts.` : `No extreme outlier days detected — revenue stays consistently steady.` }
                ],
                chips: anomalyDates.slice(-4)
            }),
            card({
                icon: 'fa-calendar-alt',
                iconTone: 'purple',
                title: 'Seasonality & Best Days',
                badgeText: bestWeekday ? `Peak: ${bestWeekday.day}` : 'Seasonal',
                badgeTone: 'ok',
                metric: bestWeekday ? `${bestWeekday.day} (${this._formatINR(bestWeekday.avg)})` : `${curMonthIdx.toFixed(2)}× Index`,
                submetric: activeMonths.length > 0 ? `${activeMonths.length} active months` : 'Needs 30+ days',
                bullets: [
                    { color: '#10b981', text: peakMonth ? `Strongest month so far: <strong>${peakMonth.month}</strong> (${peakMonth.idx.toFixed(2)}× average)` : `Record more months to reveal monthly seasonal peaks.` },
                    { color: '#f59e0b', text: slowMonth ? `Slowest active month: <strong>${slowMonth.month}</strong> (${slowMonth.idx.toFixed(2)}× average)` : `Best weekday rhythm uses actual daily store totals.` }
                ]
            }),
            card({
                icon: 'fa-boxes-stacked',
                iconTone: criticalStock.length > 0 ? 'red' : 'green',
                title: 'Stock & Reorder Health',
                badgeText: criticalStock.length > 0 ? `${criticalStock.length} Critical` : 'Healthy Stock',
                badgeTone: criticalStock.length > 0 ? 'danger' : 'ok',
                metric: `${criticalStock.length} critical (<7d)`,
                submetric: `${lowStock.length} below min stock`,
                bullets: [
                    { color: criticalStock.length > 0 ? '#ef4444' : '#10b981', text: criticalStock.length > 0 ? `Items below 7-day supply need POs placed immediately.` : `No product is currently projected to run out within 7 days.` },
                    { color: '#3b82f6', text: `Total inventory value: <strong>${this._formatINR(totalInvValue)}</strong> · Avg margin: <strong>${avgMargin.toFixed(1)}%</strong>` }
                ],
                chips: criticalStock.slice(0, 4).map(p => `${p.name} (~${Math.floor(p.daysLeft)}d)`)
            }),
            card({
                icon: 'fa-list-check',
                iconTone: 'green',
                title: 'Recommended Actions Now',
                badgeText: `${recs.length} Action${recs.length > 1 ? 's' : ''}`,
                badgeTone: 'ok',
                metric: `${products.length} SKUs Monitored`,
                submetric: `Updated ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`,
                bullets: recs
            })
        ];

        insightsDiv.innerHTML = `<div class="ai-insights-grid">${cardsHtml.join('')}</div>`;

        // â"€â"€ Gemini AI Enhancement â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€\_prediction
        const aiKey = localStorage.getItem('gemini_api_key');
        if (aiKey) {
            const grid = insightsDiv.querySelector('.ai-insights-grid');
            const aiCard = document.createElement('div');
            aiCard.className = 'ai-insight-card ai-insight-card--full';
            aiCard.innerHTML = `
                <div class="ai-insight-top">
                    <div class="ai-insight-title-group">
                        <span class="ai-insight-icon ai-insight-icon--blue"><i class="fas fa-robot"></i></span>
                        <h4 class="ai-insight-title">AI Forecast Commentary (Gemini)</h4>
                    </div>
                    <span class="chart-badge">Live AI Summary</span>
                </div>
                <div id="aiPredictionText" style="font-size:0.86rem;color:var(--color-text-secondary);"><i class="fas fa-spinner fa-spin"></i> Generating AI analysis...</div>
            `;
            grid.appendChild(aiCard);

            const wkTrend = prev7Rev > 0 ? ((last7Rev - prev7Rev) / prev7Rev * 100).toFixed(1) : '0';
            const top5 = [...products].sort((a, b) => (b.sellingPrice * (b.salesVelocity || 0)) - (a.sellingPrice * (a.salesVelocity || 0))).slice(0, 5);
            const prompt = `You are a retail forecast analyst. Give 4 concise bullet points on the ${period}-day ${type} outlook for a small Indian retail store.\nKey data — Model: ${forecastModelName}, Projected: Rs.${forecastedRev.toFixed(0)}, Daily avg rev: Rs.${dailyAvg.toFixed(0)}, Last 30d: Rs.${last30Rev.toFixed(0)}, WoW trend: ${wkTrend}%, Sales records: ${salesCount}, Top products: ${top5.map(p => p.name).join(', ')}, Stockout risks (<7d): ${criticalStock.length > 0 ? criticalStock.slice(0, 4).map(p => p.name).join(', ') : 'None'}.\nBullets must cover: (1) ${period}-day revenue outlook, (2) biggest risk, (3) one action to take this week, (4) forecast confidence. Use - bullet format, be brief.`;
            this.callGemini(aiKey, prompt, { temperature: 0.6, maxOutputTokens: 400 })
                .then(txt => {
                    const html = txt.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/^[-•]\s?(.+)$/gm, '<li style="margin:4px 0;">$1</li>').replace(/\n/g, '');
                    const el = document.getElementById('aiPredictionText');
                    if (el) el.innerHTML = `<ul style="margin:4px 0 0 18px;padding:0;line-height:1.55;">${html}</ul>`;
                }).catch(err => {
                    const el = document.getElementById('aiPredictionText');
                    if (el) el.innerHTML = '<span style="color:#f59e0b;font-size:0.82rem;">AI unavailable: ' + esc(err.message) + '</span>';
                });
        }
    }

    exportAnalytics() {
        const period = parseInt(document.getElementById('predictionPeriod')?.value, 10) || 30;
        const type = this._getActivePredictionType();
        const aggregation = document.getElementById('aggregationLevel')?.value || 'weekly';
        const model = document.getElementById('forecastModel')?.value || 'lightgbm';

        const analytics = {
            timestamp: new Date().toISOString(),
            parameters: {
                period: period,
                type: type,
                aggregation: aggregation,
                model: model
            },
            historicalData: this.aggregatedData,
            forecasts: {
                lightgbm: this._lastLightGBMForecast?.point || null,
                sarima: this.sarimaForecast(
                    (this.extendedSalesData || this.salesData).map(d => d.totalSales), period
                ),
                linear: this.linearRegressionForecast(
                    (this.extendedSalesData || this.salesData).map(d => d.totalSales), period
                )
            },
            anomalies: {
                detected: this.detectAnomalies((this.extendedSalesData || this.salesData).map(d => d.totalSales)),
                outliers: this.detectOutliers((this.extendedSalesData || this.salesData).map(d => d.totalSales))
            },
            seasonal: {
                multipliers: this.getSeasonalMultiplier(),
                index: this.calculateSeasonalIndex(),
                decomposition: this.seasonalDecompose(
                    (this.extendedSalesData || this.salesData).map(d => d.totalSales), 7
                )
            },
            procurement: {
                reorderPoints: this.products.map(p => ({
                    name: p.name,
                    currentStock: p.currentStock,
                    reorderPoint: p.minimumStock + (p.minimumStock * 0.2),
                    leadTime: this.getSupplierLeadTime(p.supplier)
                })),
                supplierPerformance: this.suppliers.map(s => ({
                    name: s.name,
                    reliability: s.reliability,
                    leadTime: s.avgLeadTime,
                    onTimeDelivery: s.onTimeDelivery
                }))
            }
        };

        const blob = new Blob([JSON.stringify(analytics, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `advanced_analytics_${new Date().toISOString().split('T')[0]}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        this.showNotification('Advanced analytics exported successfully!', 'success');
    }

    createSalesForecastChart(period) {
        const ctx = document.getElementById('salesForecastChart');
        if (!ctx) return;

        // Use existing sales data and extend with linear regression forecast
        const salesData = this.salesData.map(d => d.totalSales);
        const dates = this.salesData.map(d => new Date(d.date));

        // Simple linear regression for forecasting
        const forecast = this.linearRegressionForecast(salesData, period);

        const futureDates = [];
        const lastDate = new Date(dates[dates.length - 1]);
        for (let i = 1; i <= period; i++) {
            const date = new Date(lastDate);
            date.setDate(date.getDate() + i);
            futureDates.push(date);
        }

        if (this.charts.salesForecastChart) {
            this.charts.salesForecastChart.destroy();
        }

        this.charts.salesForecastChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels: [...dates.map(d => d.toLocaleDateString()), ...futureDates.map(d => d.toLocaleDateString())],
                datasets: [{
                    label: 'Historical Sales',
                    data: salesData,
                    borderColor: 'rgb(75, 192, 192)',
                    backgroundColor: 'rgba(75, 192, 192, 0.2)',
                    tension: 0.1
                }, {
                    label: 'Forecasted Sales',
                    data: [...Array(salesData.length).fill(null), ...forecast],
                    borderColor: 'rgb(255, 99, 132)',
                    backgroundColor: 'rgba(255, 99, 132, 0.2)',
                    borderDash: [5, 5],
                    tension: 0.1
                }]
            },
            options: {
                responsive: true,
                plugins: {
                    title: {
                        display: true,
                        text: 'Sales Forecast (Linear Regression)'
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            callback: function (value) {
                                return '₹' + value.toLocaleString('en-IN');
                            }
                        }
                    }
                }
            }
        });
    }

    createInventoryPredictionChart(period) {
        const ctx = document.getElementById('inventoryPredictionChart');
        if (!ctx) return 0;

        const ranked = (this.products || [])
            .map(p => {
                const dailyRate = Math.max(0, (Number(p.salesVelocity) || 0) / 7);
                const stock = Math.max(0, Number(p.currentStock) || 0);
                const rawDays = stock <= 0 ? 0 : (dailyRate > 0 ? stock / dailyRate : 365);
                const daysLeft = +Math.min(90, rawDays).toFixed(1);
                return {
                    name: p.name.length > 22 ? p.name.slice(0, 20) + '…' : p.name,
                    stock,
                    dailyRate,
                    daysLeft,
                    urgent: rawDays < 7
                };
            })
            .sort((a, b) => a.daysLeft - b.daysLeft);

        const topRunway = ranked.slice(0, 8);
        const urgentCount = ranked.filter(r => r.urgent).length;

        const badge = document.getElementById('badgeInventoryPrediction');
        if (badge) {
            badge.textContent = urgentCount > 0 ? `${urgentCount} < 7d` : 'Healthy';
            badge.className = `chart-badge ${urgentCount > 0 ? 'chart-badge--danger' : 'chart-badge--ok'}`;
        }

        if (this.charts.inventoryPredictionChart) {
            this.charts.inventoryPredictionChart.destroy();
        }

        this.charts.inventoryPredictionChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: topRunway.map(r => r.name),
                datasets: [{
                    label: 'Days of Stock Left',
                    data: topRunway.map(r => r.daysLeft),
                    backgroundColor: topRunway.map(r =>
                        r.daysLeft < 7 ? 'rgba(239, 68, 68, 0.78)' :
                            r.daysLeft <= 14 ? 'rgba(245, 158, 11, 0.75)' : 'rgba(16, 185, 129, 0.72)'
                    ),
                    borderRadius: 6
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: c => {
                                const r = topRunway[c.dataIndex];
                                return `${r.daysLeft} days left (Stock: ${r.stock} units, ~${r.dailyRate.toFixed(1)}/day)`;
                            }
                        }
                    }
                },
                scales: {
                    x: { beginAtZero: true, title: { display: true, text: 'Days Left (capped at 90d)' } }
                }
            }
        });
        return urgentCount;
    }

    createSeasonalTrendsChart() {
        const ctx = document.getElementById('seasonalTrendsChart');
        if (!ctx) return;

        // Analyze seasonal patterns (simplified - using month-based analysis)
        const monthlySales = Array(12).fill(0);
        const monthlyCounts = Array(12).fill(0);

        this.salesData.forEach(sale => {
            const month = new Date(sale.date).getMonth();
            monthlySales[month] += sale.totalSales;
            monthlyCounts[month] += 1;
        });

        const avgMonthlySales = monthlySales.map((total, index) =>
            monthlyCounts[index] > 0 ? total / monthlyCounts[index] : 0
        );

        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
            'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

        if (this.charts.seasonalTrendsChart) {
            this.charts.seasonalTrendsChart.destroy();
        }

        this.charts.seasonalTrendsChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: months,
                datasets: [{
                    label: 'Average Monthly Sales',
                    data: avgMonthlySales,
                    backgroundColor: 'rgba(54, 162, 235, 0.6)',
                    borderColor: 'rgba(54, 162, 235, 1)',
                    borderWidth: 1
                }]
            },
            options: {
                responsive: true,
                plugins: {
                    title: {
                        display: true,
                        text: 'Seasonal Sales Trends'
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            callback: function (value) {
                                return '$' + value.toLocaleString();
                            }
                        }
                    }
                }
            }
        });
    }

    createDemandPredictionChart(period) {
        const ctx = document.getElementById('demandPredictionChart');
        if (!ctx) return '';

        const seasonalMultipliers = this.getSeasonalMultiplier();
        const horizonMonth = new Date(Date.now() + Math.floor(period / 2) * 86400000).getMonth();
        const rawFactor = Number(seasonalMultipliers[horizonMonth]) || 1.0;
        const seasonFactor = rawFactor > 0 ? Math.min(1.3, Math.max(0.75, rawFactor)) : 1.0;

        const topSkus = (this.products || [])
            .map(p => {
                const dailyRate = (Number(p.salesVelocity) || 0) / 7;
                const expectedDemand = Math.round(dailyRate * period * seasonFactor);
                return {
                    fullName: p.name,
                    name: p.name.length > 22 ? p.name.slice(0, 20) + '…' : p.name,
                    currentStock: Math.max(0, Number(p.currentStock) || 0),
                    expectedDemand
                };
            })
            .sort((a, b) => b.expectedDemand - a.expectedDemand)
            .slice(0, 7);

        if (this.charts.demandPredictionChart) {
            this.charts.demandPredictionChart.destroy();
        }

        this.charts.demandPredictionChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: topSkus.map(s => s.name),
                datasets: [{
                    label: `Expected ${period}d Demand (Units)`,
                    data: topSkus.map(s => s.expectedDemand),
                    backgroundColor: 'rgba(139, 92, 246, 0.72)',
                    borderRadius: 5
                }, {
                    label: 'Current Stock (Units)',
                    data: topSkus.map(s => s.currentStock),
                    backgroundColor: topSkus.map(s => s.currentStock < s.expectedDemand ? 'rgba(239, 68, 68, 0.75)' : 'rgba(16, 185, 129, 0.72)'),
                    borderRadius: 5
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    title: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.raw} units` } }
                },
                scales: {
                    x: { beginAtZero: true, title: { display: true, text: 'Units' } }
                }
            }
        });
        return topSkus[0] ? topSkus[0].fullName : '';
    }

    linearRegressionForecast(data, periods) {
        const vals = (data || []).map(v => Math.max(0, Number(v) || 0));
        const n = vals.length;
        if (n === 0 || periods <= 0) return Array(Math.max(0, periods)).fill(0);
        const { slope, intercept } = this._olsLine(vals);

        const forecast = [];
        for (let i = 0; i < periods; i++) {
            forecast.push(Math.round(Math.max(0, intercept + slope * (n + i)) * 100) / 100);
        }

        return forecast;
    }

    getSeasonalMultiplier() {
        // Return REAL computed seasonal multipliers if available
        if (this._computedSeasonalMultipliers) return this._computedSeasonalMultipliers;
        // Fallback: compute from real data or return flat (no fake seasonal patterns)
        return this._computeRealSeasonalMultipliers();
    }

    _computeRealSeasonalMultipliers() {
        const ts = this.realSalesTimeSeries || this.extendedSalesData || [];
        if (ts.length < 7) return Array(12).fill(1.0);
        const monthTotals = Array(12).fill(0);
        const monthCounts = Array(12).fill(0);
        ts.forEach(d => {
            const m = new Date(d.date).getMonth();
            monthTotals[m] += d.totalSales;
            monthCounts[m]++;
        });
        const monthAvgs = monthTotals.map((t, i) => monthCounts[i] > 0 ? t / monthCounts[i] : 0);
        const nonZero = monthAvgs.filter(v => v > 0);
        const overallAvg = nonZero.length > 0 ? nonZero.reduce((s, v) => s + v, 0) / nonZero.length : 1;
        return monthAvgs.map(v => overallAvg > 0 ? +(v / overallAvg).toFixed(3) : 1.0);
    }

    generatePredictionInsights(period, type) {
        const insightsDiv = document.getElementById('predictionInsights');
        if (!insightsDiv) return;

        const insights = [];

        // Sales insights
        const salesSrc = this.realSalesTimeSeries || this.salesData || [];
        const avgSales = salesSrc.length > 0 ? salesSrc.reduce((sum, d) => sum + d.totalSales, 0) / salesSrc.length : 0;
        insights.push(`<div class="alert-item">
            <div class="alert-content">
                <h4><i class="fas fa-chart-line"></i> Sales Trend</h4>
                <p>Average daily sales: ₹${avgSales.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}. Expected ${period}-day forecast shows ₹${(avgSales * period * 1.05).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} total revenue.</p>
            </div>
        </div>`);

        // Inventory insights
        const lowStockProducts = this.products.filter(p => p.currentStock <= p.minimumStock);
        if (lowStockProducts.length > 0) {
            insights.push(`<div class="alert-item alert-item--warning">
                <div class="alert-content">
                    <h4><i class="fas fa-exclamation-triangle"></i> Inventory Alert</h4>
                    <p>${lowStockProducts.length} products are at or below minimum stock levels. Reorder recommended within ${period} days.</p>
                </div>
            </div>`);
        }

        // Seasonal insights
        const currentMonth = new Date().getMonth();
        const seasonalMultiplier = this.getSeasonalMultiplier()[currentMonth];
        const seasonText = seasonalMultiplier > 1.2 ? 'peak season' : seasonalMultiplier < 0.9 ? 'off-season' : 'normal season';
        insights.push(`<div class="alert-item">
            <div class="alert-content">
                <h4><i class="fas fa-calendar"></i> Seasonal Analysis</h4>
                <p>Current period is ${seasonText} with ${((seasonalMultiplier - 1) * 100).toFixed(0)}% demand variation. Adjust inventory accordingly.</p>
            </div>
        </div>`);

        // AI recommendations
        insights.push(`<div class="alert-item">
            <div class="alert-content">
                <h4><i class="fas fa-robot"></i> AI Recommendations</h4>
                <p>Based on historical data, increase stock for high-velocity items by 15%. Consider promotional pricing for slow-moving products.</p>
            </div>
        </div>`);

        insightsDiv.innerHTML = insights.join('');
    }

    exportPredictions() {
        const period = parseInt(document.getElementById('predictionPeriod')?.value, 10) || 30;
        const type = this._getActivePredictionType();

        const predictions = {
            period: period,
            type: type,
            timestamp: new Date().toISOString(),
            salesForecast: this.linearRegressionForecast(
                this.salesData.map(d => d.totalSales), period
            ),
            inventoryPredictions: this.products.map(p => ({
                name: p.name,
                currentStock: p.currentStock,
                predictedDepletion: Math.ceil(p.currentStock / (p.salesVelocity / 7))
            })),
            seasonalMultipliers: this.getSeasonalMultiplier()
        };

        const blob = new Blob([JSON.stringify(predictions, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `predictions_${new Date().toISOString().split('T')[0]}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        this.showNotification('Predictions exported successfully!', 'success');
    }

    generateDynamicStrategy() {
        const container = document.getElementById('dynamicStrategyInsights');
        if (!container) return;

        const products = this.products || [];
        const ts = this.realSalesTimeSeries || [];
        const esc = str => String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
        const dailyRate = p => Math.max(0, (Number(p.salesVelocity) || 0) / 7);
        const fmtDays = d => d < 1 ? '<1d left' : `${d.toFixed(1).replace(/\.0$/, '')}d left`;

        // 1. Stock-Out Risk (using daily rate = weekly salesVelocity / 7)
        const stockOutRisk = products
            .map(p => {
                const rate = dailyRate(p);
                const stock = Math.max(0, Number(p.currentStock) || 0);
                const daysLeft = stock <= 0 ? 0 : (rate > 0 ? stock / rate : 999);
                return { name: p.name, stock, rate, daysLeft };
            })
            .filter(r => r.daysLeft <= 7)
            .sort((a, b) => a.daysLeft - b.daysLeft)
            .slice(0, 5);

        // 2. Overstock Warning (>60 days of supply)
        const overstocked = products
            .map(p => {
                const rate = dailyRate(p);
                const stock = Math.max(0, Number(p.currentStock) || 0);
                const daysOfStock = rate > 0 ? stock / rate : (stock > 20 ? 999 : 0);
                const unitVal = Number(p.costPrice) > 0 ? Number(p.costPrice) : (Number(p.sellingPrice) || 0);
                return { name: p.name, stock, daysOfStock: Math.round(daysOfStock), value: unitVal * stock };
            })
            .filter(r => r.daysOfStock > 60 && r.stock > 20)
            .sort((a, b) => b.daysOfStock - a.daysOfStock)
            .slice(0, 5);

        // 3. Cost-Price / Margin Analysis (avoid contradicting cards when costPrice is missing)
        const pricedProducts = products.filter(p => (Number(p.costPrice) || 0) > 0 && (Number(p.sellingPrice) || 0) > 0);
        const hasCostData = pricedProducts.length > 0;
        const lowMarginProducts = pricedProducts
            .map(p => ({
                name: p.name,
                margin: ((p.sellingPrice - p.costPrice) / p.sellingPrice) * 100,
                suggestedPrice: Math.ceil(p.costPrice / 0.8)
            }))
            .filter(r => r.margin < 15 && r.margin >= 0)
            .sort((a, b) => a.margin - b.margin)
            .slice(0, 5);

        const highMargin = pricedProducts
            .map(p => ({
                name: p.name,
                margin: ((p.sellingPrice - p.costPrice) / p.sellingPrice) * 100,
                sellingPrice: p.sellingPrice
            }))
            .filter(r => r.margin > 25)
            .sort((a, b) => b.margin - a.margin)
            .slice(0, 5);

        // 4. Revenue & Week-over-Week Trend (clean day span label)
        const totalRevenue = ts.reduce((s, d) => s + (Number(d.totalSales) || 0), 0);
        const spanDays = ts.length || 0;
        const recentDays = ts.slice(-7);
        const olderDays = ts.slice(-14, -7);
        const recentAvg = recentDays.length > 0 ? recentDays.reduce((s, d) => s + (Number(d.totalSales) || 0), 0) / recentDays.length : 0;
        const olderAvg = olderDays.length > 0 ? olderDays.reduce((s, d) => s + (Number(d.totalSales) || 0), 0) / olderDays.length : 0;
        const trendPct = olderAvg > 0 ? ((recentAvg - olderAvg) / olderAvg * 100) : 0;
        const trendColor = trendPct >= 0 ? '#10b981' : '#ef4444';

        // 5. Top Revenue Drivers, Slow Movers (<2/wk), & Expiring Soon (<=30d)
        const topProducts = [...products]
            .map(p => ({
                name: p.name,
                monthlyRev: (Number(p.sellingPrice) || 0) * dailyRate(p) * 30
            }))
            .sort((a, b) => b.monthlyRev - a.monthlyRev)
            .slice(0, 5);
        const projectedRevenue = topProducts.reduce((s, p) => s + p.monthlyRev, 0);

        const slowMovers = products
            .filter(p => dailyRate(p) < 0.5 && (Number(p.currentStock) || 0) > 10)
            .sort((a, b) => (a.salesVelocity || 0) - (b.salesVelocity || 0))
            .slice(0, 5);

        const nowMs = Date.now();
        const nearExpiry = products
            .filter(p => {
                if (!p.expiryDate) return false;
                const days = (new Date(p.expiryDate).getTime() - nowMs) / 86400000;
                return days >= -1 && days <= 30;
            })
            .map(p => ({
                name: p.name,
                daysLeft: Math.max(0, Math.ceil((new Date(p.expiryDate).getTime() - nowMs) / 86400000))
            }))
            .sort((a, b) => a.daysLeft - b.daysLeft)
            .slice(0, 5);

        const strategyCard = ({ icon, iconTone, title, badgeText, badgeTone, subtitle, rowsHtml }) => `
            <div class="strategy-card">
                <div class="ai-insight-top">
                    <div class="ai-insight-title-group">
                        <span class="ai-insight-icon ai-insight-icon--${iconTone}"><i class="fas ${icon}"></i></span>
                        <div>
                            <h4 class="ai-insight-title">${title}</h4>
                            ${subtitle ? `<p class="chart-subtitle">${subtitle}</p>` : ''}
                        </div>
                    </div>
                    <span class="chart-badge chart-badge--${badgeTone}">${badgeText}</span>
                </div>
                <div class="strategy-card__rows">${rowsHtml}</div>
            </div>
        `;

        container.innerHTML = `
            <div class="tab-summary-banner" style="margin-bottom:18px;">
                <div class="summary-kpi-pill">
                    <span class="kpi-label">Total Revenue (${spanDays}d)</span>
                    <span class="kpi-value">${this._formatINR(totalRevenue)}</span>
                    <span class="kpi-note">Daily avg: ${this._formatINR(spanDays > 0 ? totalRevenue / spanDays : 0)}</span>
                </div>
                <div class="summary-kpi-pill">
                    <span class="kpi-label">Week-over-Week Trend</span>
                    <span class="kpi-value" style="color:${trendColor};">${trendPct >= 0 ? '+' : ''}${trendPct.toFixed(1)}%</span>
                    <span class="kpi-note">${trendPct >= 0 ? 'Pace improving vs prior 7d' : 'Pace softer than prior 7d'}</span>
                </div>
                <div class="summary-kpi-pill">
                    <span class="kpi-label">Urgent Reorder (&le;7d)</span>
                    <span class="kpi-value" style="color:${stockOutRisk.length > 0 ? '#ef4444' : '#10b981'};">${stockOutRisk.length} items</span>
                    <span class="kpi-note">${overstocked.length} overstocked (&gt;60d supply)</span>
                </div>
                <div class="summary-kpi-pill">
                    <span class="kpi-label">Expiring Soon (&le;30d)</span>
                    <span class="kpi-value" style="color:${nearExpiry.length > 0 ? '#f59e0b' : '#10b981'};">${nearExpiry.length} items</span>
                    <span class="kpi-note">Top 5 monthly est: ${this._formatINR(projectedRevenue)}</span>
                </div>
            </div>

            <div class="strategy-cards-grid">
                ${strategyCard({
                    icon: 'fa-fire',
                    iconTone: stockOutRisk.length > 0 ? 'red' : 'green',
                    title: 'Stock-Out Risk',
                    badgeText: stockOutRisk.length > 0 ? `${stockOutRisk.length} Urgent` : 'Healthy',
                    badgeTone: stockOutRisk.length > 0 ? 'danger' : 'ok',
                    subtitle: 'Items with ≤7 days stock at current daily pace.',
                    rowsHtml: stockOutRisk.length > 0
                        ? stockOutRisk.map(p => `
                            <div class="strategy-row">
                                <span class="strategy-row__name">${esc(p.name)}</span>
                                <span class="strategy-row__val" style="color:#ef4444;">${p.stock === 0 ? 'Out of stock' : `${fmtDays(p.daysLeft)} · ${p.stock}u`}</span>
                            </div>`).join('')
                        : `<p class="strategy-empty">All tracked products have more than 7 days of stock remaining.</p>`
                })}

                ${strategyCard({
                    icon: 'fa-warehouse',
                    iconTone: overstocked.length > 0 ? 'amber' : 'green',
                    title: 'Overstock Watch',
                    badgeText: overstocked.length > 0 ? `${overstocked.length} High Supply` : 'Balanced',
                    badgeTone: overstocked.length > 0 ? 'warn' : 'ok',
                    subtitle: 'Items holding >60 days of supply tying up cash.',
                    rowsHtml: overstocked.length > 0
                        ? overstocked.map(p => `
                            <div class="strategy-row">
                                <span class="strategy-row__name">${esc(p.name)}</span>
                                <span class="strategy-row__val" style="color:#d97706;">${p.daysOfStock}d supply · ${this._formatINR(p.value)}</span>
                            </div>`).join('')
                        : `<p class="strategy-empty">No overstocked items detected — capital is rotating well.</p>`
                })}

                ${strategyCard({
                    icon: 'fa-rocket',
                    iconTone: 'blue',
                    title: 'Top Revenue Drivers',
                    badgeText: `${this._formatINR(projectedRevenue)}/mo`,
                    badgeTone: 'ok',
                    subtitle: 'Estimated monthly revenue from top-selling items.',
                    rowsHtml: topProducts.length > 0
                        ? topProducts.map((p, i) => `
                            <div class="strategy-row">
                                <span class="strategy-row__name"><strong>#${i + 1}</strong> ${esc(p.name)}</span>
                                <span class="strategy-row__val" style="color:#3b82f6;">${this._formatINR(p.monthlyRev)}/mo</span>
                            </div>`).join('')
                        : `<p class="strategy-empty">No sales velocity recorded yet.</p>`
                })}

                ${strategyCard({
                    icon: 'fa-tags',
                    iconTone: !hasCostData ? 'purple' : (lowMarginProducts.length > 0 ? 'amber' : 'green'),
                    title: 'Margin & Pricing Watch',
                    badgeText: !hasCostData ? 'No Cost Data' : (lowMarginProducts.length > 0 ? `${lowMarginProducts.length} Low` : 'Healthy'),
                    badgeTone: !hasCostData ? 'warn' : (lowMarginProducts.length > 0 ? 'warn' : 'ok'),
                    subtitle: 'Products below 15% gross margin needing price review.',
                    rowsHtml: !hasCostData
                        ? `<p class="strategy-empty">Add <strong>cost prices</strong> to products in Real-time Stock to unlock margin checks.</p>`
                        : (lowMarginProducts.length > 0
                            ? lowMarginProducts.map(p => `
                                <div class="strategy-row">
                                    <span class="strategy-row__name">${esc(p.name)}</span>
                                    <span class="strategy-row__val" style="color:#d97706;">${p.margin.toFixed(1)}% &rarr; ${this._formatINR(p.suggestedPrice)}</span>
                                </div>`).join('')
                            : `<p class="strategy-empty">All ${pricedProducts.length} cost-tracked products earn at least 15% margin.</p>`)
                })}

                ${strategyCard({
                    icon: 'fa-percent',
                    iconTone: !hasCostData ? 'purple' : 'green',
                    title: 'High-Margin Stars',
                    badgeText: !hasCostData ? 'No Cost Data' : `${highMargin.length} Stars`,
                    badgeTone: !hasCostData ? 'warn' : 'ok',
                    subtitle: 'Top profit earners (>25% margin) to keep always in stock.',
                    rowsHtml: !hasCostData
                        ? `<p class="strategy-empty">Once cost prices are entered, your highest-margin items appear here.</p>`
                        : (highMargin.length > 0
                            ? highMargin.map(p => `
                                <div class="strategy-row">
                                    <span class="strategy-row__name">${esc(p.name)}</span>
                                    <span class="strategy-row__val" style="color:#10b981;">${p.margin.toFixed(0)}% margin</span>
                                </div>`).join('')
                            : `<p class="strategy-empty">No products currently exceed 25% margin.</p>`)
                })}

                ${strategyCard({
                    icon: 'fa-hourglass-half',
                    iconTone: nearExpiry.length > 0 || slowMovers.length > 0 ? 'amber' : 'green',
                    title: 'Slow-Movers &amp; Expiry',
                    badgeText: nearExpiry.length > 0 ? `${nearExpiry.length} Expiring` : (slowMovers.length > 0 ? `${slowMovers.length} Slow` : 'Clean'),
                    badgeTone: nearExpiry.length > 0 ? 'danger' : (slowMovers.length > 0 ? 'warn' : 'ok'),
                    subtitle: 'Items needing bundle deals or clearance soon.',
                    rowsHtml: (nearExpiry.length > 0 || slowMovers.length > 0)
                        ? [
                            ...nearExpiry.map(p => `
                                <div class="strategy-row">
                                    <span class="strategy-row__name">${esc(p.name)}</span>
                                    <span class="strategy-row__val" style="color:#ef4444;">Expires in ${p.daysLeft}d</span>
                                </div>`),
                            ...slowMovers.slice(0, Math.max(0, 5 - nearExpiry.length)).map(p => `
                                <div class="strategy-row">
                                    <span class="strategy-row__name">${esc(p.name)}</span>
                                    <span class="strategy-row__val" style="color:#d97706;">${dailyRate(p).toFixed(1)}/d · ${p.currentStock}u</span>
                                </div>`)
                        ].join('')
                        : `<p class="strategy-empty">No slow-movers or products expiring in the next 30 days.</p>`
                })}
            </div>
        `;

        // Populate priority recommendation checklist cleanly below the 6 strategy cards
        const realCards = document.getElementById('realStrategyCards');
        if (realCards) {
            const avgMarginAll = pricedProducts.length > 0
                ? pricedProducts.reduce((s, p) => s + ((p.sellingPrice - p.costPrice) / p.sellingPrice * 100), 0) / pricedProducts.length
                : 0;

            const strategies = [
                trendPct >= 10 ? { color: '#10b981', text: `<strong>Demand Rising (+${trendPct.toFixed(1)}% WoW):</strong> Increase safety stock on top-5 revenue drivers ahead of weekend peaks.` } : null,
                trendPct <= -10 ? { color: '#f59e0b', text: `<strong>Revenue Soft (${trendPct.toFixed(1)}% WoW):</strong> Launch bundle offers or highlight slower movers near checkout.` } : null,
                stockOutRisk.length > 0 ? { color: '#ef4444', text: `<strong>Place Reorders Now:</strong> ${esc(stockOutRisk.slice(0, 3).map(p => `${p.name} (${fmtDays(p.daysLeft)})`).join(', '))} will run low soon.` } : null,
                overstocked.length > 0 ? { color: '#d97706', text: `<strong>Pause Over-Ordering:</strong> Pause POs for ${esc(overstocked.slice(0, 3).map(p => `${p.name} (${p.daysOfStock}d)`).join(', '))} to free cash.` } : null,
                nearExpiry.length > 0 ? { color: '#ef4444', text: `<strong>Clear Expiring Stock:</strong> Discount or bundle ${esc(nearExpiry.map(p => `${p.name} (${p.daysLeft}d)`).join(', '))} before expiry.` } : null,
                highMargin.length > 0 ? { color: '#10b981', text: `<strong>Protect Margin Leaders:</strong> Keep 100% shelf availability on ${esc(highMargin.slice(0, 3).map(p => p.name).join(', '))}.` } : null,
                lowMarginProducts.length > 0 ? { color: '#8b5cf6', text: `<strong>Reprice Low-Margin Items:</strong> Review supplier rates or pricing on ${esc(lowMarginProducts.slice(0, 3).map(p => p.name).join(', '))} (&lt;15% margin).` } : null,
                hasCostData && avgMarginAll >= 25 ? { color: '#10b981', text: `<strong>Healthy Margin Base:</strong> Tracked products average <strong>${avgMarginAll.toFixed(1)}%</strong> gross margin.` } : null
            ].filter(Boolean);

            if (strategies.length === 0) {
                strategies.push({ color: '#10b981', text: '<strong>Inventory Balanced:</strong> Stock, expiry, and revenue trends look healthy right now.' });
            }

            realCards.innerHTML = `
            <div class="ai-insight-card ai-insight-card--full">
                <div class="ai-insight-top">
                    <div class="ai-insight-title-group">
                        <span class="ai-insight-icon ai-insight-icon--amber"><i class="fas fa-lightbulb"></i></span>
                        <div>
                            <h4 class="ai-insight-title">Priority Store Action Plan</h4>
                            <p class="chart-subtitle">Highest-impact moves computed from your live stock, expiry, velocity, and sales data.</p>
                        </div>
                    </div>
                    <span class="chart-badge chart-badge--ok">${strategies.length} Action${strategies.length > 1 ? 's' : ''}</span>
                </div>
                <ul class="ai-insight-list">
                    ${strategies.map(s => `<li><i class="fas fa-circle-check" style="color:${s.color};"></i><span>${s.text}</span></li>`).join('')}
                </ul>
            </div>`;
        }
    }

    // -"¢-"¢-"¢-"¢-"¢-"¢-"¢-"¢_prediction
    //  SALES & PROFIT HUB
    // -"¢-"¢-"¢-"¢-"¢-"¢-"¢-"¢_prediction

    initSalesProfitHub() {
        // Set up tab switching
        const tabContainer = document.getElementById('spTabs');
        if (tabContainer && !tabContainer.dataset.initialized) {
            tabContainer.dataset.initialized = '1';
            tabContainer.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-sptab]');
                if (!btn) return;
                const tabName = btn.dataset.sptab;
                tabContainer.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                document.querySelectorAll('.sp-tab-content').forEach(t => { t.style.display = 'none'; t.classList.remove('active'); });
                const target = document.getElementById('sp-' + tabName);
                if (target) { target.style.display = 'block'; target.classList.add('active'); }
                // Render tab-specific content & resize active Chart.js canvases cleanly
                if (tabName === 'revenue') this.renderRevenueTab();
                if (tabName === 'profitbreakdown') this.renderProfitTab();
                if (tabName === 'soldproducts') this.loadSoldProducts();
                requestAnimationFrame(() => {
                    Object.values(this.charts || {}).forEach(chart => {
                        if (chart && typeof chart.resize === 'function') {
                            try { chart.resize(); } catch (_) { }
                        }
                    });
                });
            });
        }
        // Default render
        this.renderRevenueTab();
    }

    renderRevenueTab() {
        // KPI cards
        const totalRevenue = this.salesData.reduce((s, d) => s + (d.totalSales || 0), 0);
        const avgDaily = this.salesData.length > 0 ? totalRevenue / this.salesData.length : 0;
        const bestDay = this.salesData.reduce((best, d) => (!best || d.totalSales > best.totalSales ? d : best), null);
        const totalTxns = this.salesData.reduce((s, d) => s + (d.transactions || 0), 0);

        const el = (id) => document.getElementById(id);
        if (el('spTotalRevenue')) el('spTotalRevenue').textContent = this._formatINR(totalRevenue);
        if (el('spAvgDaily')) el('spAvgDaily').textContent = this._formatINR(avgDaily);
        if (el('spBestDay') && bestDay) el('spBestDay').textContent = new Date(bestDay.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
        if (el('spTotalTxns')) el('spTotalTxns').textContent = totalTxns;

        // Revenue line+bar combo chart
        setTimeout(() => {
            const ctx = document.getElementById('spRevenueChart');
            if (!ctx) return;
            if (this.charts.spRevenue) this.charts.spRevenue.destroy();
            const spColors = this.getChartColors();
            const labels = this.salesData.map(d => new Date(d.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }));
            const data = this.salesData.map(d => d.totalSales || 0);
            this.charts.spRevenue = new Chart(ctx, {
                type: 'bar',
                data: {
                    labels,
                    datasets: [{
                        label: 'Revenue (₹)',
                        data,
                        backgroundColor: 'rgba(0,102,255,0.65)',
                        borderRadius: 6,
                        order: 2
                    }, {
                        label: 'Trend',
                        data,
                        type: 'line',
                        borderColor: '#10b981',
                        backgroundColor: 'rgba(16,185,129,0.1)',
                        fill: true,
                        tension: 0.4,
                        pointRadius: 3,
                        pointBackgroundColor: '#10b981',
                        order: 1
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { position: 'top', labels: { color: spColors.textColor } } },
                    scales: {
                        y: { beginAtZero: true, grid: { color: spColors.gridColor }, ticks: { color: spColors.textColor, callback: v => '₹' + v.toLocaleString('en-IN') } },
                        x: { grid: { color: spColors.gridColor }, ticks: { color: spColors.textColor } }
                    }
                }
            });

            // Category sales doughnut
            const catCtx = document.getElementById('spCategorySalesChart');
            if (!catCtx) return;
            if (this.charts.spCatSales) this.charts.spCatSales.destroy();
            const catColors = ['#0066FF', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
            this.charts.spCatSales = new Chart(catCtx, {
                type: 'doughnut',
                data: {
                    labels: this.categories.map(c => c.name),
                    datasets: [{
                        data: this.categories.map(c => c.totalValue || 0),
                        backgroundColor: catColors,
                        borderWidth: 2,
                        borderColor: spColors.doughnutBorder
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { position: 'right', labels: { color: spColors.textColor } } }
                }
            });
        }, 150);
    }

    renderProfitTab() {
        const products = this.products;
        // Calculate profit data
        let totalProfit = 0, marginSum = 0;
        const catProfit = {};
        products.forEach(p => {
            const margin = p.costPrice > 0 ? ((p.sellingPrice - p.costPrice) / p.costPrice * 100) : 0;
            const profit = (p.sellingPrice - p.costPrice) * p.currentStock;
            totalProfit += profit;
            marginSum += margin;
            const cat = p.category || 'Other';
            catProfit[cat] = (catProfit[cat] || 0) + profit;
        });
        const avgMargin = products.length > 0 ? (marginSum / products.length) : 0;
        const topCat = Object.entries(catProfit).sort((a, b) => b[1] - a[1]);
        const lowestMarginProduct = [...products].sort((a, b) => {
            const ma = a.costPrice > 0 ? ((a.sellingPrice - a.costPrice) / a.costPrice * 100) : 0;
            const mb = b.costPrice > 0 ? ((b.sellingPrice - b.costPrice) / b.costPrice * 100) : 0;
            return ma - mb;
        })[0];

        const el = (id) => document.getElementById(id);
        if (el('spTotalProfit')) el('spTotalProfit').textContent = '₹' + totalProfit.toLocaleString('en-IN', { minimumFractionDigits: 2 });
        if (el('spAvgMargin')) el('spAvgMargin').textContent = avgMargin.toFixed(1) + '%';
        if (el('spTopCategory') && topCat.length > 0) el('spTopCategory').textContent = topCat[0][0];
        if (el('spLowestMargin') && lowestMarginProduct) el('spLowestMargin').textContent = lowestMarginProduct.name;

        // Profit doughnut
        setTimeout(() => {
            const ctx = document.getElementById('spProfitDoughnut');
            if (!ctx) return;
            if (this.charts.spProfitDoughnut) this.charts.spProfitDoughnut.destroy();
            const profitColors = this.getChartColors();
            const catColors = ['#10b981', '#0066FF', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
            this.charts.spProfitDoughnut = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: Object.keys(catProfit),
                    datasets: [{ data: Object.values(catProfit), backgroundColor: catColors, borderWidth: 2, borderColor: profitColors.doughnutBorder }]
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { color: profitColors.textColor } } } }
            });

            // Revenue vs Cost vs Profit bar
            const barCtx = document.getElementById('spProfitBarChart');
            if (!barCtx) return;
            if (this.charts.spProfitBar) this.charts.spProfitBar.destroy();
            const catNames = [...new Set(products.map(p => p.category || 'Other'))];
            const revData = catNames.map(c => products.filter(p => p.category === c).reduce((s, p) => s + p.sellingPrice * p.currentStock, 0));
            const costData = catNames.map(c => products.filter(p => p.category === c).reduce((s, p) => s + p.costPrice * p.currentStock, 0));
            const profData = catNames.map((c, i) => revData[i] - costData[i]);
            this.charts.spProfitBar = new Chart(barCtx, {
                type: 'bar',
                data: {
                    labels: catNames,
                    datasets: [
                        { label: 'Revenue', data: revData, backgroundColor: '#0066FF', borderRadius: 4 },
                        { label: 'Cost', data: costData, backgroundColor: '#ef4444', borderRadius: 4 },
                        { label: 'Profit', data: profData, backgroundColor: '#10b981', borderRadius: 4 }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { position: 'top', labels: { color: profitColors.textColor } } },
                    scales: {
                        y: { beginAtZero: true, grid: { color: profitColors.gridColor }, ticks: { color: profitColors.textColor, callback: v => '₹' + v.toLocaleString('en-IN') } },
                        x: { grid: { color: profitColors.gridColor }, ticks: { color: profitColors.textColor } }
                    }
                }
            });
        }, 150);

        // Profit table
        const tbody = document.getElementById('spProfitTableBody');
        if (tbody) {
            tbody.innerHTML = products.map(p => {
                const margin = p.costPrice > 0 ? ((p.sellingPrice - p.costPrice) / p.costPrice * 100) : 0;
                const potentialProfit = (p.sellingPrice - p.costPrice) * p.currentStock;
                const color = margin >= 30 ? '#10b981' : margin >= 15 ? '#f59e0b' : '#ef4444';
                return `<tr>
                    <td><strong>${p.name}</strong></td>
                    <td>${p.category}</td>
                    <td>₹${p.costPrice.toLocaleString('en-IN')}</td>
                    <td>₹${p.sellingPrice.toLocaleString('en-IN')}</td>
                    <td><span style="color:${color};font-weight:600;">${margin.toFixed(1)}%</span></td>
                    <td>${p.currentStock}</td>
                    <td style="font-weight:600;color:${potentialProfit >= 0 ? '#10b981' : '#ef4444'}">₹${potentialProfit.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                </tr>`;
            }).join('');
        }
    }

    // - -- - Sold Products - -- -
    async loadSoldProducts() {
        const days = document.getElementById('soldDays')?.value || '30';
        try {
            const token = localStorage.getItem('invexa_token');
            const authH = { 'Content-Type': 'application/json' };
            if (token) authH['Authorization'] = 'Bearer ' + token;
            const res = await fetch(`${API_BASE}/sales?days=${days}`, { headers: authH });
            this.soldData = await res.json();
            this.renderSoldProducts();
        } catch (err) {
            console.error('Failed to load sold products:', err);
        }
    }

    renderSoldProducts() {
        const search = (document.getElementById('soldSearch')?.value || '').toLowerCase();
        const sales = this.soldData || [];
        const tbody = document.getElementById('soldTableBody');
        if (!tbody) return;

        // Flatten sale items
        let rows = [];
        sales.forEach(sale => {
            (sale.items || []).forEach(item => {
                rows.push({
                    date: sale.saleDate || sale.createdAt,
                    productName: item.productName,
                    quantity: item.quantity,
                    price: item.price,
                    subtotal: item.subtotal,
                    category: this.products.find(p => p.name === item.productName)?.category || '-'
                });
            });
        });

        // Apply search
        if (search) {
            rows = rows.filter(r => r.productName.toLowerCase().includes(search) || r.category.toLowerCase().includes(search));
        }

        // KPIs
        const totalItems = rows.reduce((s, r) => s + r.quantity, 0);
        const totalRevenue = rows.reduce((s, r) => s + r.subtotal, 0);
        const el = (id) => document.getElementById(id);
        if (el('soldTotalItems')) el('soldTotalItems').textContent = totalItems;
        if (el('soldTotalRevenue')) el('soldTotalRevenue').textContent = '₹' + totalRevenue.toLocaleString('en-IN', { minimumFractionDigits: 2 });

        // Render table
        tbody.innerHTML = rows.length === 0
            ? '<tr><td colspan="7" style="text-align:center;color:var(--color-text-secondary);padding:32px;">No sales recorded yet</td></tr>'
            : rows.map((r, i) => `<tr>
                <td>${i + 1}</td>
                <td>${new Date(r.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} <span style="color:var(--color-text-secondary);font-size:0.78rem;">${new Date(r.date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span></td>
                <td><strong>${r.productName}</strong></td>
                <td>${r.category}</td>
                <td>${r.quantity}</td>
                <td>₹${r.price.toLocaleString('en-IN')}</td>
                <td style="font-weight:600;">₹${r.subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
            </tr>`).join('');
    }

    // - -- - Export Functions - --"-
    exportSoldJSON() {
        const data = this.soldData || [];
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `invexa-sales-${new Date().toISOString().split('T')[0]}.json`;
        a.click(); URL.revokeObjectURL(url);
        this.showNotification('Sales data exported as JSON', 'success');
    }

    exportSoldPDF() {
        try {
            const { jsPDF } = window.jspdf;
            const doc = new jsPDF();
            doc.setFontSize(18);
            doc.text('InveXa sTacK - Sales Report', 14, 22);
            doc.setFontSize(10);
            doc.text(`Generated: ${new Date().toLocaleDateString('en-IN')}`, 14, 30);

            const sales = this.soldData || [];
            const rows = [];
            sales.forEach(sale => {
                (sale.items || []).forEach(item => {
                    rows.push([
                        new Date(sale.saleDate || sale.createdAt).toLocaleDateString('en-IN'),
                        item.productName,
                        item.quantity,
                        'Rs. ' + item.price.toLocaleString('en-IN'),
                        'Rs. ' + item.subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })
                    ]);
                });
            });

            doc.autoTable({
                head: [['Date', 'Product', 'Qty', 'Unit Price', 'Subtotal']],
                body: rows,
                startY: 36,
                theme: 'striped',
                headStyles: { fillColor: [0, 102, 255] }
            });

            const total = rows.reduce((s, r) => s + parseFloat(r[4].replace(/[₹,]/g, '').replace(/Rs\.\s*/g, '')), 0);
            doc.setFontSize(12);
            doc.text(`Total: Rs. ${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 14, doc.lastAutoTable.finalY + 14);

            doc.save(`invexa-sales-${new Date().toISOString().split('T')[0]}.pdf`);
            this.showNotification('Sales report exported as PDF', 'success');
        } catch (err) {
            this.showNotification('PDF export failed: ' + err.message, 'error');
        }
    }

    // -"¢-"¢-"¢-"¢-"¢-"¢-"¢-"¢_prediction
    //  SALES CALENDAR HEATMAP
    // -"¢_prediction

    renderSalesCalendar() {
        const container = document.getElementById('salesCalendar');
        if (!container) return;

        // Build sales-by-date map
        const salesMap = {};
        this.salesData.forEach(d => { salesMap[d.date] = d.totalSales || 0; });

        // Generate 12 weeks of calendar data
        const weeks = 12;
        const days = [];
        const today = new Date();
        for (let i = weeks * 7 - 1; i >= 0; i--) {
            const d = new Date(today);
            d.setDate(d.getDate() - i);
            const key = d.toISOString().split('T')[0];
            days.push({ date: d, key, value: salesMap[key] || 0 });
        }

        // Find max for color scaling
        const maxSales = Math.max(...days.map(d => d.value), 1);
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        // Build calendar grid
        let html = `<div style="overflow-x:auto;">
            <div style="display:flex;gap:3px;">
            <div style="display:flex;flex-direction:column;gap:3px;margin-right:6px;padding-top:24px;">
                ${dayNames.map(n => `<div style="height:18px;font-size:0.65rem;color:var(--color-text-secondary);line-height:18px;">${n}</div>`).join('')}
            </div>`;

        // Group by week
        let currentWeek = [];
        let weekLabels = [];
        days.forEach((d, i) => {
            if (i === 0 || d.date.getDay() === 0) {
                if (currentWeek.length > 0) {
                    weekLabels.push(currentWeek);
                }
                currentWeek = [];
            }
            currentWeek.push(d);
        });
        if (currentWeek.length > 0) weekLabels.push(currentWeek);

        weekLabels.forEach((week, wi) => {
            const monthLabel = wi === 0 || week[0].date.getDate() <= 7
                ? week[0].date.toLocaleDateString('en-IN', { month: 'short' }) : '';
            html += `<div style="display:flex;flex-direction:column;gap:3px;">
                <div style="height:20px;font-size:0.65rem;color:var(--color-text-secondary);text-align:center;">${monthLabel}</div>`;
            // Fill empty days at start of first week
            if (wi === 0) {
                for (let e = 0; e < week[0].date.getDay(); e++) {
                    html += `<div style="width:18px;height:18px;"></div>`;
                }
            }
            week.forEach(d => {
                const intensity = d.value / maxSales;
                let bg;
                if (d.value === 0) bg = 'rgba(255,255,255,0.05)';
                else if (intensity < 0.25) bg = 'rgba(0,102,255,0.2)';
                else if (intensity < 0.5) bg = 'rgba(0,102,255,0.4)';
                else if (intensity < 0.75) bg = 'rgba(0,102,255,0.65)';
                else bg = '#0066FF';
                html += `<div style="width:18px;height:18px;background:${bg};border-radius:3px;cursor:pointer;" title="${d.date.toLocaleDateString('en-IN')}: ₹${d.value.toLocaleString('en-IN')}"></div>`;
            });
            html += `</div>`;
        });

        html += `</div>
            <div style="display:flex;align-items:center;gap:6px;margin-top:12px;justify-content:flex-end;">
                <span style="font-size:0.7rem;color:var(--color-text-secondary);">Less</span>
                <div style="width:14px;height:14px;background:rgba(255,255,255,0.05);border-radius:2px;"></div>
                <div style="width:14px;height:14px;background:rgba(0,102,255,0.2);border-radius:2px;"></div>
                <div style="width:14px;height:14px;background:rgba(0,102,255,0.4);border-radius:2px;"></div>
                <div style="width:14px;height:14px;background:rgba(0,102,255,0.65);border-radius:2px;"></div>
                <div style="width:14px;height:14px;background:#0066FF;border-radius:2px;"></div>
                <span style="font-size:0.7rem;color:var(--color-text-secondary);">More</span>
            </div>
        </div>`;

        container.innerHTML = html;
    }

    // -"¢-"¢-"¢-"¢_prediction
    //  INVOICE / RECEIPT GENERATOR
    // -"¢_prediction

    showInvoice(saleData) {
        const body = document.getElementById('invoiceBody');
        if (!body) return;

        const invoiceNo = 'INV-' + Date.now().toString().slice(-8);
        const now = new Date();
        const user = JSON.parse(localStorage.getItem('invexa_user') || '{}');

        body.innerHTML = `
            <div id="invoicePrintArea" style="font-family:'Inter','Outfit',sans-serif;color:var(--color-text);">
                <div style="text-align:center;padding-bottom:16px;border-bottom:2px dashed var(--color-border);margin-bottom:16px;">
                    <h2 style="margin:0;font-size:1.4rem;color:var(--color-text);">InveXa sTacK</h2>
                    <p style="color:var(--color-text-secondary);font-size:0.8rem;margin:4px 0;">Grocery Inventory Management System</p>
                    <p style="font-size:0.75rem;color:var(--color-text-secondary);">Invoice #${invoiceNo}</p>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:0.82rem;margin-bottom:16px;color:var(--color-text);">
                    <div><strong>Date:</strong> ${now.toLocaleDateString('en-IN')}<br><strong>Time:</strong> ${now.toLocaleTimeString('en-IN')}</div>
                    <div style="text-align:right;"><strong>Cashier:</strong> ${user.fullName || user.username || 'N/A'}<br><strong>Role:</strong> ${user.role || 'staff'}</div>
                </div>
                <table style="width:100%;border-collapse:collapse;font-size:0.85rem;color:var(--color-text);">
                    <thead>
                        <tr style="border-bottom:2px solid var(--color-border);">
                            <th style="text-align:left;padding:8px 4px;color:var(--color-text);">Item</th>
                            <th style="text-align:center;padding:8px 4px;color:var(--color-text);">Qty</th>
                            <th style="text-align:right;padding:8px 4px;color:var(--color-text);">Price</th>
                            <th style="text-align:right;padding:8px 4px;color:var(--color-text);">Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${(saleData.items || []).map(item => `
                            <tr style="border-bottom:1px solid var(--color-border);">
                                <td style="padding:6px 4px;">${item.productName}</td>
                                <td style="text-align:center;padding:6px 4px;">${item.quantity}</td>
                                <td style="text-align:right;padding:6px 4px;">₹${item.price.toLocaleString('en-IN')}</td>
                                <td style="text-align:right;padding:6px 4px;font-weight:600;">₹${item.subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
                <div style="border-top:2px dashed var(--color-border);margin-top:12px;padding-top:12px;">
                    <div style="display:flex;justify-content:space-between;font-size:1.1rem;font-weight:700;color:var(--color-text);">
                        <span>TOTAL</span>
                        <span style="color:#10b981;">₹${(saleData.totalAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                    </div>
                    <p style="text-align:center;margin-top:16px;font-size:0.75rem;color:var(--color-text-secondary);">Thank you for your purchase!<br>" InveXa sTacK "</p>
                </div>
            </div>
        `;

        document.getElementById('invoiceModal').classList.remove('hidden');
    }

    printInvoice() {
        const printArea = document.getElementById('invoicePrintArea');
        if (!printArea) return;
        const win = window.open('', '_blank', 'width=400,height=600');
        win.document.write(`<html><head><title>InveXa Receipt</title><style>
            body{font-family:'Inter','Segoe UI',sans-serif;padding:20px;color:#222;max-width:380px;margin:0 auto;}
            table{width:100%;border-collapse:collapse}th,td{padding:6px 4px}th{text-align:left;border-bottom:2px solid #333}
            tr{border-bottom:1px solid #eee}
        </style></head><body>${printArea.innerHTML}</body></html>`);
        win.document.close();
        setTimeout(() => { win.print(); win.close(); }, 300);
    }

    showNotification(message, type = 'info') {
        const notification = document.createElement('div');
        notification.className = `notification notification--${type}`;
        notification.innerHTML = `
            <i class="fas fa-${type === 'success' ? 'check-circle' : type === 'error' ? 'exclamation-circle' : 'info-circle'}"></i>
            ${message}
        `;

        document.body.appendChild(notification);

        setTimeout(() => {
            notification.classList.add('show');
        }, 100);

        setTimeout(() => {
            notification.classList.remove('show');
            setTimeout(() => {
                if (document.body.contains(notification)) {
                    document.body.removeChild(notification);
                }
            }, 300);
        }, 3000);
    }

    // FIX: Task 5 — Low stock login alert popup
    checkLowStockAlert() {
        // Don't show if dismissed within last 30 minutes
        const dismissed = sessionStorage.getItem('lowStockDismissedAt');
        if (dismissed && (Date.now() - parseInt(dismissed)) < 30 * 60 * 1000) return;

        const lowItems = (this.products || []).filter(p => p.currentStock <= p.minimumStock);
        if (lowItems.length === 0) return;

        const modal = document.getElementById('lowStockAlertModal');
        const body = document.getElementById('lowStockAlertBody');
        const list = document.getElementById('lowStockAlertList');
        const more = document.getElementById('lowStockAlertMore');
        if (!modal || !list) return;

        const maxShow = 5;
        body.textContent = `${lowItems.length} product${lowItems.length > 1 ? 's are' : ' is'} below minimum stock levels.`;
        list.innerHTML = lowItems.slice(0, maxShow).map(p => `
            <li>
                <span><strong>${this.escapeHtml(p.name)}</strong></span>
                <span style="color:#ef4444;font-weight:600;">${p.currentStock} / ${p.minimumStock} min</span>
            </li>
        `).join('');

        if (lowItems.length > maxShow) {
            more.style.display = 'block';
            more.textContent = `+ ${lowItems.length - maxShow} more items...`;
        } else {
            more.style.display = 'none';
        }
        modal.style.display = 'flex';
    }

    escapeHtml(unsafe) {
        if (typeof unsafe !== 'string') return '';
        return unsafe
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }
}

// Initialize the application
let app;
window.addEventListener('DOMContentLoaded', () => {
    app = new GroceryInventorySystem();
    window.app = app;
});
