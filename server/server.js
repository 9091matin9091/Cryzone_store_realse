const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
try { require('dotenv').config(); } catch (e) { /* dotenv اختیاریه؛ بدونش هم متغیرهای محیطی سیستم خونده می‌شن */ }
let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch (e) { /* ایمیل واقعی اختیاریه */ }

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '../public')));

const STORAGE_PATH = path.join(__dirname, '../storage');

const COLLECTIONS = {
    products: { file: 'products/products.json', def: [] },
    users: { file: 'users/users.json', def: [] },
    orders: { file: 'orders/orders.json', def: [] },
    tickets: { file: 'tickets/tickets.json', def: [] },
    chat: { file: 'chat/chat.json', def: [] },
    discounts: { file: 'discounts/discounts.json', def: [] },
    categories: { file: 'categories/categories.json', def: [] },
    testimonials: { file: 'testimonials/testimonials.json', def: [] },
    wheel: { file: 'settings/wheel.json', def: null },
    custom: { file: 'settings/custom.json', def: null },
    customRoles: { file: 'settings/customRoles.json', def: [] },
    ads: { file: 'settings/ads.json', def: [] },
    auditLog: { file: 'settings/auditLog.json', def: [] },
    paymentGateway: { file: 'settings/paymentGateway.json', def: null },
    footerImages: { file: 'settings/footerImages.json', def: [] },
    cardPayment: { file: 'settings/cardPayment.json', def: null }
};

// ================================================================
//  دو حالت ذخیره‌سازی:
//  1) اگه MONGODB_URI ست شده باشه -> MongoDB (پایدار، مناسب برای هاست ابری مثل Cloudflare/Render/Railway)
//  2) در غیر این صورت -> فایل JSON روی دیسک (پیش‌فرض، بدون نیاز به هیچ تنظیمی، مناسب اجرای لوکال)
//  هر دو حالت دقیقاً همون API رو میدن (GET/PUT /api/store/:collection) پس فرقی برای فرانت‌اند نداره.
// ================================================================
const USE_MONGO = !!process.env.MONGODB_URI;
let StoreModel = null;
let mongoReady = false;

async function initMongo() {
    if (!USE_MONGO) return;
    try {
        const mongoose = require('mongoose');
        await mongoose.connect(process.env.MONGODB_URI);
        const schema = new mongoose.Schema({
            key: { type: String, required: true, unique: true },
            data: mongoose.Schema.Types.Mixed
        });
        StoreModel = mongoose.models.StoreDoc || mongoose.model('StoreDoc', schema);
        mongoReady = true;
        console.log('✅ به MongoDB وصل شد.');
    } catch (e) {
        console.error('❌ اتصال به MongoDB ناموفق بود، برمی‌گردیم به حالت فایل JSON:', e.message);
        mongoReady = false;
    }
}

function readFileJSON(filePath, def) {
    try {
        if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, 'utf8').trim();
            if (!raw) return def;
            return JSON.parse(raw);
        }
        return def;
    } catch (e) {
        console.error('خطا در خواندن فایل:', filePath, e.message);
        return def;
    }
}

function writeFileJSON(filePath, data) {
    try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
        return true;
    } catch (e) {
        console.error('خطا در ذخیره فایل:', filePath, e.message);
        return false;
    }
}

async function storeGet(key, def) {
    if (USE_MONGO && mongoReady) {
        const doc = await StoreModel.findOne({ key });
        return doc ? doc.data : def;
    }
    const col = COLLECTIONS[key];
    return readFileJSON(path.join(STORAGE_PATH, col.file), def !== undefined ? def : col.def);
}

async function storeSet(key, data) {
    if (USE_MONGO && mongoReady) {
        await StoreModel.updateOne({ key }, { key, data }, { upsert: true });
        return true;
    }
    const col = COLLECTIONS[key];
    return writeFileJSON(path.join(STORAGE_PATH, col.file), data);
}

app.get('/api/store/:collection', async (req, res) => {
    if (!COLLECTIONS[req.params.collection]) return res.status(404).json({ error: 'کالکشن نامعتبر' });
    try {
        const data = await storeGet(req.params.collection, COLLECTIONS[req.params.collection].def);
        res.json(data);
    } catch (e) {
        res.status(500).json({ error: 'خطا در خواندن داده' });
    }
});

app.put('/api/store/:collection', async (req, res) => {
    if (!COLLECTIONS[req.params.collection]) return res.status(404).json({ error: 'کالکشن نامعتبر' });
    try {
        const ok = await storeSet(req.params.collection, req.body);
        if (!ok) return res.status(500).json({ error: 'ذخیره ناموفق بود' });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'خطا در ذخیره داده' });
    }
});

// ================================================================
//  کاربران آنلاین واقعی (heartbeat)
// ================================================================
const onlineUsers = new Map();
const ONLINE_TIMEOUT_MS = 45 * 1000;

app.post('/api/heartbeat', (req, res) => {
    const { key, name, avatar } = req.body || {};
    if (!key) return res.status(400).json({ error: 'کلید کاربر لازم است' });
    onlineUsers.set(key, { name: name || 'کاربر', avatar: avatar || '👤', lastSeen: Date.now() });
    res.json({ success: true });
});

app.get('/api/online-users', (req, res) => {
    const now = Date.now();
    const list = [];
    for (const [key, v] of onlineUsers.entries()) {
        if (now - v.lastSeen > ONLINE_TIMEOUT_MS) { onlineUsers.delete(key); continue; }
        list.push({ name: v.name, avatar: v.avatar });
    }
    res.json({ count: list.length, users: list });
});

// ================================================================
//  بازیابی رمز عبور
// ================================================================
const resetCodes = new Map();

function getMailer() {
    if (!nodemailer) return null;
    if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
    return nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === 'true',
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
}

app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body || {};
    const users = await storeGet('users', []);
    const user = users.find(u => u.email === email);
    if (!user) return res.status(404).json({ error: 'کاربری با این ایمیل پیدا نشد' });

    const code = String(Math.floor(100000 + Math.random() * 900000));
    resetCodes.set(email, { code, expires: Date.now() + 10 * 60 * 1000 });

    const mailer = getMailer();
    if (mailer) {
        try {
            await mailer.sendMail({
                from: process.env.SMTP_FROM || process.env.SMTP_USER,
                to: email,
                subject: 'کد بازیابی رمز عبور Cryzon Store',
                text: `کد بازیابی رمز عبور شما: ${code}`
            });
            return res.json({ success: true, emailed: true });
        } catch (e) {
            console.error('ارسال ایمیل ناموفق:', e.message);
        }
    }
    res.json({ success: true, emailed: false, code });
});

app.post('/api/reset-password', async (req, res) => {
    const { email, code, newPassword } = req.body || {};
    const entry = resetCodes.get(email);
    if (!entry || entry.code !== code || Date.now() > entry.expires) {
        return res.status(400).json({ error: 'کد بازیابی اشتباه یا منقضی شده است' });
    }
    const users = await storeGet('users', []);
    const user = users.find(u => u.email === email);
    if (!user) return res.status(404).json({ error: 'کاربر پیدا نشد' });
    user.password = newPassword;
    await storeSet('users', users);
    resetCodes.delete(email);
    res.json({ success: true });
});

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/index.html'));
});

initMongo().finally(() => {
    app.listen(PORT, () => {
        console.log('========================================');
        console.log('🚀 Cryzon_Store v1.12.0 Server is running!');
        console.log(`📍 URL: http://localhost:${PORT}`);
        console.log(`💾 حالت ذخیره‌سازی: ${USE_MONGO && mongoReady ? 'MongoDB' : 'فایل JSON (لوکال)'}`);
        console.log('========================================');
    });
});
