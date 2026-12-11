'use strict';
/*
 * paywall.js  -  Save plans, access codes, Cashfree (INR), crypto (USD, auto-verify),
 *                refer & earn, withdrawals, admin APIs.
 * Same file is used by both apps (fast-downloader and yt-downloader).
 *
 * ENV:
 *   FIREBASE_SERVICE_ACCOUNT  Firebase service-account JSON (plain or base64)  -> PERMANENT storage (Firestore)
 *   CASHFREE_APP_ID, CASHFREE_SECRET_KEY, CASHFREE_ENV=PROD|TEST (default PROD)
 *   TRONGRID_API_KEY          optional (TRC20 checks)
 *   ETHERSCAN_API_KEY         needed only for BEP20 auto-verify (Etherscan V2 API, chainid 56)
 *   PUBLIC_API_URL            optional, https URL of this Render server (for Cashfree webhook)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const ORDER_TTL = 2 * 3600e3;          // crypto order is watched for 2 hours
const round2 = n => Math.round(n * 100) / 100;
const round3 = n => Math.round(n * 1000) / 1000;
const now = () => Date.now();

/* ---------------------------------------------------------------- storage */
function createStore(dataDir, appId) {
    const saRaw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    if (saRaw) {
        try {
            const admin = require('firebase-admin');
            const json = JSON.parse(saRaw.startsWith('{') ? saRaw : Buffer.from(saRaw, 'base64').toString('utf8'));
            const fapp = admin.apps.find(a => a && a.name === appId) || admin.initializeApp({ credential: admin.credential.cert(json) }, appId);
            const db = fapp.firestore();
            const col = c => db.collection(appId + '_' + c);
            return {
                mode: 'firestore',
                get: async (c, id) => { const d = await col(c).doc(id).get(); return d.exists ? d.data() : null; },
                put: async (c, id, v) => { await col(c).doc(id).set(JSON.parse(JSON.stringify(v))); },
                del: async (c, id) => { await col(c).doc(id).delete(); },
                all: async c => (await col(c).get()).docs.map(d => d.data())
            };
        } catch (e) { console.error('[paywall] Firestore start failed, falling back to file storage:', e.message); }
    }
    const mem = {}, timers = {};
    const file = c => path.join(dataDir, 'db_' + c + '.json');
    const load = c => {
        if (mem[c]) return mem[c];
        try { mem[c] = JSON.parse(fs.readFileSync(file(c), 'utf8')); } catch (e) { mem[c] = {}; }
        return mem[c];
    };
    const flush = c => {
        clearTimeout(timers[c]);
        timers[c] = setTimeout(() => {
            try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file(c), JSON.stringify(mem[c])); }
            catch (e) { console.warn('[paywall] save failed:', e.message); }
        }, 200);
    };
    console.warn('[paywall] WARNING: FIREBASE_SERVICE_ACCOUNT not set - using local file storage. On Render free the disk is erased on every restart, so codes would be LOST.');
    return {
        mode: 'file',
        get: async (c, id) => { const v = load(c)[id]; return v ? JSON.parse(JSON.stringify(v)) : null; },
        put: async (c, id, v) => { load(c)[id] = JSON.parse(JSON.stringify(v)); flush(c); },
        del: async (c, id) => { delete load(c)[id]; flush(c); },
        all: async c => Object.values(load(c)).map(v => JSON.parse(JSON.stringify(v)))
    };
}

/* ---------------------------------------------------------------- defaults */
const DEFAULT_PAY = {
    cashfreeEnabled: true,
    recoverEnabled: true,
    refPercent: 10,
    minWithdrawInr: 100,
    minWithdrawUsd: 1,
    plans: [
        { id: 'm1', label: '1 Month', days: 30, inr: 49, usd: 0.99, enabled: true },
        { id: 'm3', label: '3 Months', days: 90, inr: 129, usd: 2.49, enabled: true },
        { id: 'm6', label: '6 Months', days: 180, inr: 229, usd: 3.99, enabled: true },
        { id: 'y1', label: '1 Year', days: 365, inr: 399, usd: 6.99, enabled: true },
        { id: 'forever', label: 'Forever', days: 0, inr: 799, usd: 12.99, enabled: true }
    ],
    networks: [
        { id: 'trc20', name: 'USDT (TRC20)', chain: 'trc20', address: '', qr: '', enabled: false },
        { id: 'bep20', name: 'USDT (BEP20)', chain: 'bep20', address: '', qr: '', enabled: false }
    ]
};
const TOKENS = {
    trc20: { contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', decimals: 6 },
    bep20: { contract: '0x55d398326f99059fF775485246999027B3197955', decimals: 18, chainid: 56 }
};

function cleanPay(b, cur) {
    const num = (v, d, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
    const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
    const slug = (v, d) => str(v, 24).toLowerCase().replace(/[^a-z0-9_-]/g, '') || d;
    const out = {
        cashfreeEnabled: typeof b.cashfreeEnabled === 'boolean' ? b.cashfreeEnabled : cur.cashfreeEnabled,
        recoverEnabled: typeof b.recoverEnabled === 'boolean' ? b.recoverEnabled : cur.recoverEnabled,
        refPercent: num(b.refPercent, cur.refPercent, 0, 90),
        minWithdrawInr: num(b.minWithdrawInr, cur.minWithdrawInr, 1, 1e6),
        minWithdrawUsd: num(b.minWithdrawUsd, cur.minWithdrawUsd, 0.1, 1e5),
        plans: cur.plans, networks: cur.networks
    };
    if (Array.isArray(b.plans)) {
        const seen = new Set();
        out.plans = b.plans.slice(0, 12).map((p, i) => {
            let id = slug(p.id, 'p' + (i + 1)); while (seen.has(id)) id += 'x'; seen.add(id);
            return {
                id, label: str(p.label, 30) || id, days: Math.round(num(p.days, 30, 0, 3650)),
                inr: round2(num(p.inr, 0, 0, 1e6)), usd: round2(num(p.usd, 0, 0, 1e5)), enabled: p.enabled !== false
            };
        });
    }
    if (Array.isArray(b.networks)) {
        const seen = new Set();
        out.networks = b.networks.slice(0, 10).map((n, i) => {
            let id = slug(n.id, 'net' + (i + 1)); while (seen.has(id)) id += 'x'; seen.add(id);
            const chain = ['trc20', 'bep20', 'manual'].includes(n.chain) ? n.chain : 'manual';
            const qr = typeof n.qr === 'string' && /^data:image\/(png|jpe?g|webp);base64,/.test(n.qr) && n.qr.length < 600000 ? n.qr : '';
            return { id, name: str(n.name, 40) || id, chain, address: str(n.address, 120), qr, enabled: n.enabled !== false };
        });
    }
    return out;
}

/* ---------------------------------------------------------------- helpers */
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function rndStr(len) { const b = crypto.randomBytes(len); let s = ''; for (let i = 0; i < len; i++) s += B32[b[i] % 32]; return s; }
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
function fmtCode(prefix, raw) { return prefix + '-' + raw.match(/.{1,4}/g).join('-'); }

function create({ dataDir, appId, codePrefix }) {
    const store = createStore(dataDir, appId);
    codePrefix = codePrefix || 'FD';
    let chain = Promise.resolve();
    const locked = fn => { const run = chain.then(() => fn()); chain = run.catch(() => {}); return run; };

    let payCache = null;
    async function getPay() {
        if (payCache) return payCache;
        const saved = await store.get('meta', 'pay');
        payCache = saved ? cleanPay({ ...DEFAULT_PAY, ...saved }, DEFAULT_PAY) : JSON.parse(JSON.stringify(DEFAULT_PAY));
        return payCache;
    }

    const CF = { id: process.env.CASHFREE_APP_ID || '', secret: process.env.CASHFREE_SECRET_KEY || '', prod: !/^(test|sandbox)/i.test(process.env.CASHFREE_ENV || 'PROD') };
    const cfReady = () => !!(CF.id && CF.secret);
    const cfBase = () => CF.prod ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
    const cfHeaders = () => ({ 'x-client-id': CF.id, 'x-client-secret': CF.secret, 'x-api-version': '2023-08-01', 'Content-Type': 'application/json' });

    const newUser = (extra = {}) => {
        const raw = rndStr(12);
        return Object.assign({
            code: fmtCode(codePrefix, raw), refId: rndStr(7), name: '', note: '', planId: '', planLabel: '',
            expiresAt: 0, forever: false, createdAt: now(), source: 'admin', disabled: false,
            balInr: 0, balUsd: 0, refCount: 0, earnedInr: 0, earnedUsd: 0, wdLog: []
        }, extra);
    };
    const saveUser = async u => { await store.put('users', u.code, u); await store.put('refs', u.refId, { code: u.code }); };
    function applyPlan(u, plan) {
        u.planId = plan.id; u.planLabel = plan.label;
        if (!plan.days) { u.forever = true; u.expiresAt = 0; }
        else if (!u.forever) { u.expiresAt = Math.max(now(), u.expiresAt || 0) + plan.days * 864e5; }
    }
    const isActive = u => !!u && !u.disabled && (u.forever || (u.expiresAt || 0) > now());
    const publicUser = u => ({
        code: u.code, name: u.name || '', planId: u.planId, planLabel: u.planLabel || '', active: isActive(u), forever: !!u.forever,
        expiresAt: u.expiresAt || 0, refId: u.refId, balInr: u.balInr || 0, balUsd: u.balUsd || 0, refCount: u.refCount || 0,
        earnedInr: u.earnedInr || 0, earnedUsd: u.earnedUsd || 0, wdLog: (u.wdLog || []).slice(0, 10)
    });
    const newOrderId = () => codePrefix + 'O' + now().toString(36).toUpperCase() + rndStr(6);

    /* ----- fulfil an order exactly once: create/extend account, give referral commission ----- */
    function fulfil(orderId, extra = {}) {
        return locked(async () => {
            const order = await store.get('orders', orderId);
            if (!order) return null;
            if (order.status === 'paid') return order;
            const keys = [extra.txid, extra.cfPaymentId, extra.utr].filter(Boolean).map(s => String(s).toLowerCase());
            for (const k of keys) { const t = await store.get('txs', k); if (t && t.order !== orderId) return null; }
            const pay = await getPay();
            const plan = pay.plans.find(p => p.id === order.planId) || { id: order.planId, label: order.planLabel, days: order.days };
            let user = order.forCode ? await store.get('users', order.forCode) : null;
            if (!user) user = newUser({ source: order.kind === 'inr' ? 'cashfree' : 'crypto' });
            applyPlan(user, plan);
            user.lastOrder = order.id;
            await saveUser(user);
            if (order.ref) {
                const r = await store.get('refs', order.ref);
                const ru = r && await store.get('users', r.code);
                if (ru && ru.code !== user.code && !ru.disabled && pay.refPercent > 0) {
                    const amt = order.kind === 'inr' ? round2(order.amount * pay.refPercent / 100) : round3(order.amount * pay.refPercent / 100);
                    if (amt > 0) {
                        if (order.kind === 'inr') { ru.balInr = round2((ru.balInr || 0) + amt); ru.earnedInr = round2((ru.earnedInr || 0) + amt); }
                        else { ru.balUsd = round3((ru.balUsd || 0) + amt); ru.earnedUsd = round3((ru.earnedUsd || 0) + amt); }
                        ru.refCount = (ru.refCount || 0) + 1;
                        await store.put('users', ru.code, ru);
                        order.commission = amt; order.refCode = ru.code;
                    }
                }
            }
            Object.assign(order, extra, { status: 'paid', paidAt: now(), userCode: user.code });
            keys.push(order.id.toLowerCase());
            for (const k of keys) await store.put('txs', k, { order: order.id });
            await store.put('orders', order.id, order);
            pendingUsd.delete(order.id);
            return order;
        });
    }

    /* ----- Cashfree ----- */
    async function verifyInr(order) {
        if (!order || order.status === 'paid' || order.kind !== 'inr' || !cfReady()) return order;
        try {
            const r = await axios.get(`${cfBase()}/orders/${encodeURIComponent(order.id)}`, { headers: cfHeaders(), timeout: 15000 });
            const st = r.data && r.data.order_status;
            if (st === 'PAID') {
                const extra = {};
                try {
                    const p = await axios.get(`${cfBase()}/orders/${encodeURIComponent(order.id)}/payments`, { headers: cfHeaders(), timeout: 15000 });
                    const ok = (p.data || []).find(x => x.payment_status === 'SUCCESS');
                    if (ok) { extra.cfPaymentId = String(ok.cf_payment_id || ''); extra.utr = ok.bank_reference ? String(ok.bank_reference) : ''; }
                } catch (e) { /* payments list is optional */ }
                return (await fulfil(order.id, extra)) || order;
            }
            if ((st === 'EXPIRED' || st === 'TERMINATED') && order.status === 'pending') {
                order.status = 'failed'; await store.put('orders', order.id, order);
            }
        } catch (e) { console.warn('[paywall] verifyInr', order.id, e.response ? e.response.status : e.message); }
        return order;
    }

    /* ----- crypto ----- */
    const pendingUsd = new Map();
    const incCache = {};
    async function incoming(net, sinceMs, fresh) {
        const ck = net.id + ':' + net.address;
        const c = incCache[ck];
        if (!fresh && c && now() - c.t < 15000 && c.since <= sinceMs) return c.list;
        let list = [];
        try {
            if (net.chain === 'trc20') {
                const T = TOKENS.trc20;
                const r = await axios.get(`https://api.trongrid.io/v1/accounts/${net.address}/transactions/trc20`, {
                    params: { only_to: true, only_confirmed: true, limit: 200, contract_address: T.contract, min_timestamp: Math.max(0, Math.floor(sinceMs)) },
                    headers: process.env.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': process.env.TRONGRID_API_KEY } : {}, timeout: 15000
                });
                list = ((r.data && r.data.data) || []).filter(t => String(t.to) === net.address).map(t => ({
                    txid: t.transaction_id, from: t.from, ts: Number(t.block_timestamp),
                    amount: Number(t.value) / Math.pow(10, Number((t.token_info && t.token_info.decimals) || T.decimals))
                }));
            } else if (net.chain === 'bep20') {
                const T = TOKENS.bep20;
                const r = await axios.get('https://api.etherscan.io/v2/api', {
                    params: { chainid: T.chainid, module: 'account', action: 'tokentx', contractaddress: T.contract, address: net.address, page: 1, offset: 200, sort: 'desc', apikey: process.env.ETHERSCAN_API_KEY || '' }, timeout: 15000
                });
                const rows = r.data && Array.isArray(r.data.result) ? r.data.result : [];
                list = rows.filter(t => String(t.to).toLowerCase() === net.address.toLowerCase()).map(t => ({
                    txid: t.hash, from: t.from, ts: Number(t.timeStamp) * 1000, amount: Number(t.value) / Math.pow(10, Number(t.tokenDecimal || T.decimals))
                })).filter(t => t.ts >= sinceMs);
            }
        } catch (e) { console.warn('[paywall] chain check failed', net.id, e.response ? e.response.status : e.message); return c ? c.list : []; }
        incCache[ck] = { t: now(), since: sinceMs, list };
        return list;
    }
    async function checkCrypto(netId, fresh) {
        const pay = await getPay();
        const net = pay.networks.find(n => n.id === netId);
        const orders = [...pendingUsd.values()].filter(o => o.network === netId);
        if (!net || !net.address || net.chain === 'manual' || !orders.length) return;
        const since = Math.min(...orders.map(o => o.createdAt)) - 120000;
        const txs = await incoming(net, since, fresh);
        for (const o of orders) {
            if (now() - o.createdAt > ORDER_TTL) { o.status = 'expired'; pendingUsd.delete(o.id); await store.put('orders', o.id, o); continue; }
            const m = txs.find(t => Math.abs(t.amount - o.amount) < 0.00051 && t.ts >= o.createdAt - 60000);
            if (m) await fulfil(o.id, { txid: m.txid, from: m.from });
        }
    }
    async function pollAll() {
        if (!pendingUsd.size) return;
        for (const netId of new Set([...pendingUsd.values()].map(o => o.network))) await checkCrypto(netId, true).catch(() => {});
    }
    async function init() {
        try {
            const os = await store.all('orders');
            os.filter(o => o.kind === 'usd' && o.status === 'pending').forEach(o => pendingUsd.set(o.id, o));
        } catch (e) { console.warn('[paywall] init', e.message); }
        setInterval(() => pollAll().catch(() => {}), 20000);
    }

    /* ----- tiny rate limiter ----- */
    const rl = new Map();
    function limited(req, key, max, windowMs) {
        const k = key + ':' + req.ip, e = rl.get(k);
        if (!e || now() - e.t > windowMs) { rl.set(k, { n: 1, t: now() }); return false; }
        e.n++; return e.n > max;
    }
    setInterval(() => { for (const [k, e] of rl) if (now() - e.t > 3600e3) rl.delete(k); }, 600e3).unref();

    /* ---------------------------------------------------------------- routes */
    function mount(app, { adminOnly, allowedOrigins, siteOf }) {
        const J = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error('[paywall]', e); if (!res.headersSent) res.status(500).json({ error: 'Server error, please try again' }); });
        const cleanRef = v => { v = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return v.length >= 4 && v.length <= 12 ? v : ''; };
        const originOf = req => {
            const o = String((req.body && req.body.returnBase) || '').replace(/\/+$/, '');
            return allowedOrigins.includes(o) ? o : siteOf(req);
        };
        async function planFor(id, cur) {
            const pay = await getPay();
            const p = pay.plans.find(x => x.id === id && x.enabled);
            return p && p[cur] > 0 ? p : null;
        }
        async function forCodeOf(v) {
            const c = normCode(v); if (!c) return '';
            const u = await store.get('users', fmtCodeSafe(c));
            return u && !u.disabled ? u.code : '';
        }
        const fmtCodeSafe = c => c.startsWith(codePrefix) ? fmtCode(codePrefix, c.slice(codePrefix.length)) : c;

        app.get('/api/plans', J(async (req, res) => {
            const pay = await getPay();
            res.setHeader('Cache-Control', 'no-cache');
            res.json({
                plans: pay.plans.filter(p => p.enabled), refPercent: pay.refPercent, minWithdrawInr: pay.minWithdrawInr, minWithdrawUsd: pay.minWithdrawUsd,
                inr: pay.cashfreeEnabled && cfReady(), recover: pay.recoverEnabled,
                networks: pay.networks.filter(n => n.enabled && n.address).map(n => ({ id: n.id, name: n.name, address: n.address, qr: n.qr, auto: n.chain !== 'manual' }))
            });
        }));

        app.post('/api/pay/inr/create', J(async (req, res) => {
            const pay = await getPay();
            if (!pay.cashfreeEnabled || !cfReady()) return res.status(503).json({ error: 'INR payment is not available right now' });
            if (limited(req, 'create', 20, 3600e3)) return res.status(429).json({ error: 'Too many attempts, try later' });
            const b = req.body || {}, plan = await planFor(b.planId, 'inr');
            if (!plan) return res.status(400).json({ error: 'Plan not found' });
            const order = {
                id: newOrderId(), kind: 'inr', planId: plan.id, planLabel: plan.label, days: plan.days, amount: plan.inr, currency: 'INR',
                status: 'pending', createdAt: now(), ref: cleanRef(b.ref), forCode: await forCodeOf(b.code)
            };
            const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
            const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email || '')) ? String(b.email).slice(0, 80) : '';
            const base = originOf(req), api = (process.env.PUBLIC_API_URL || siteOf(req)).replace(/\/+$/, '');
            try {
                const r = await axios.post(`${cfBase()}/orders`, {
                    order_id: order.id, order_amount: order.amount, order_currency: 'INR',
                    customer_details: { customer_id: 'c' + rndStr(10), customer_phone: phone.length === 10 ? phone : '9999999999', customer_email: email || 'customer@example.com' },
                    order_meta: { return_url: `${base}/?cf_order={order_id}`, notify_url: /^https:/.test(api) ? `${api}/api/pay/inr/webhook` : undefined },
                    order_note: plan.label + ' save plan'
                }, { headers: cfHeaders(), timeout: 20000 });
                order.cfSession = true;
                await store.put('orders', order.id, order);
                res.json({ orderId: order.id, sessionId: r.data.payment_session_id, mode: CF.prod ? 'production' : 'sandbox' });
            } catch (e) {
                console.error('[paywall] cashfree create', e.response ? JSON.stringify(e.response.data) : e.message);
                res.status(502).json({ error: (e.response && e.response.data && e.response.data.message) || 'Payment gateway error' });
            }
        }));

        app.get('/api/pay/inr/verify', J(async (req, res) => {
            if (limited(req, 'verify', 120, 600e3)) return res.status(429).json({ error: 'Slow down' });
            let order = await store.get('orders', String(req.query.order_id || '').toUpperCase().slice(0, 40));
            if (!order || order.kind !== 'inr') return res.status(404).json({ error: 'Order not found' });
            order = await verifyInr(order);
            if (order.status === 'paid') return res.json({ status: 'paid', ...(await resultFor(order)) });
            res.json({ status: order.status });
        }));

        app.post('/api/pay/inr/webhook', J(async (req, res) => {
            const sig = req.headers['x-webhook-signature'], ts = req.headers['x-webhook-timestamp'];
            if (cfReady() && req.rawBody && sig && ts) {
                const exp = crypto.createHmac('sha256', CF.secret).update(ts + req.rawBody.toString('utf8')).digest('base64');
                if (exp !== sig) return res.status(401).end();
            }
            const id = req.body && req.body.data && req.body.data.order && req.body.data.order.order_id;
            if (id) { const o = await store.get('orders', String(id).toUpperCase()); if (o) await verifyInr(o); }
            res.json({ ok: true });
        }));

        async function resultFor(order) {
            const u = await store.get('users', order.userCode);
            return u ? { code: u.code, planLabel: u.planLabel, expiresAt: u.expiresAt || 0, forever: !!u.forever } : {};
        }

        app.post('/api/pay/usd/create', J(async (req, res) => {
            if (limited(req, 'create', 20, 3600e3)) return res.status(429).json({ error: 'Too many attempts, try later' });
            const b = req.body || {}, pay = await getPay();
            const net = pay.networks.find(n => n.id === b.network && n.enabled && n.address);
            const plan = await planFor(b.planId, 'usd');
            if (!net || !plan) return res.status(400).json({ error: 'Plan or network not available' });
            for (const o of [...pendingUsd.values()]) if (now() - o.createdAt > ORDER_TTL) { o.status = 'expired'; pendingUsd.delete(o.id); await store.put('orders', o.id, o); }
            const used = new Set([...pendingUsd.values()].filter(o => o.network === net.id).map(o => o.amount.toFixed(3)));
            let amount = 0;
            for (let i = 0; i < 300 && !amount; i++) {
                const a = round3(plan.usd + (1 + Math.floor(Math.random() * 99)) / 1000);
                if (!used.has(a.toFixed(3))) amount = a;
            }
            if (!amount) return res.status(503).json({ error: 'Busy, try again in a minute' });
            const order = {
                id: newOrderId(), kind: 'usd', planId: plan.id, planLabel: plan.label, days: plan.days, amount, currency: 'USD', network: net.id,
                status: 'pending', createdAt: now(), ref: cleanRef(b.ref), forCode: await forCodeOf(b.code)
            };
            await store.put('orders', order.id, order);
            pendingUsd.set(order.id, order);
            res.json({ orderId: order.id, amount, address: net.address, network: net.name, auto: net.chain !== 'manual', expiresAt: order.createdAt + ORDER_TTL });
        }));

        app.get('/api/pay/usd/status', J(async (req, res) => {
            if (limited(req, 'ustatus', 600, 3600e3)) return res.status(429).json({ error: 'Slow down' });
            let order = await store.get('orders', String(req.query.order_id || '').toUpperCase().slice(0, 40));
            if (!order || order.kind !== 'usd') return res.status(404).json({ error: 'Order not found' });
            if (order.status === 'pending') { await checkCrypto(order.network, false).catch(() => {}); order = await store.get('orders', order.id); }
            if (order.status === 'paid') return res.json({ status: 'paid', ...(await resultFor(order)) });
            res.json({ status: order.status });
        }));

        /* forgot code: order id / UTR / payment id / blockchain transaction id */
        app.post('/api/recover', J(async (req, res) => {
            const pay = await getPay();
            if (!pay.recoverEnabled) return res.status(403).json({ error: 'Recovery is off. Please contact support on Telegram.' });
            if (limited(req, 'recover', 12, 3600e3)) return res.status(429).json({ error: 'Too many tries. Try again in an hour.' });
            const q = String((req.body && req.body.txid) || '').trim().replace(/\s+/g, '').slice(0, 100);
            if (q.length < 8) return res.status(400).json({ error: 'Enter a valid transaction ID' });
            const key = q.toLowerCase();
            const hit = await store.get('txs', key);
            let order = hit ? await store.get('orders', hit.order) : await store.get('orders', q.toUpperCase());
            if (order && order.kind === 'inr' && order.status === 'pending') order = await verifyInr(order);
            if (order && order.status === 'paid') return res.json({ ok: true, ...(await resultFor(order)) });
            if (order && order.status === 'pending') return res.status(202).json({ error: 'Payment not confirmed yet. Please wait a few minutes and try again.' });
            for (const net of pay.networks.filter(n => n.enabled && n.address && n.chain !== 'manual')) {
                const t = (await incoming(net, now() - 14 * 864e5, true)).find(x => String(x.txid).toLowerCase() === key);
                if (!t) continue;
                const plan = pay.plans.filter(p => p.enabled && p.usd > 0 && p.usd <= t.amount + 0.001).sort((a, b) => b.usd - a.usd)[0];
                if (!plan) return res.status(400).json({ error: 'Amount is too small for any plan. Contact support.' });
                const o = { id: newOrderId(), kind: 'usd', planId: plan.id, planLabel: plan.label, days: plan.days, amount: t.amount, currency: 'USD', network: net.id, status: 'pending', createdAt: now(), recovered: true };
                await store.put('orders', o.id, o);
                const done = await fulfil(o.id, { txid: t.txid, from: t.from });
                if (done && done.status === 'paid') return res.json({ ok: true, ...(await resultFor(done)) });
            }
            res.status(404).json({ error: 'Transaction not found yet. If you just paid, wait 10 minutes and try again, or contact support on Telegram.' });
        }));

        /* ----- account ----- */
        async function userFromBody(req) {
            const c = normCode(req.body && req.body.code); if (!c) return null;
            const u = await store.get('users', fmtCodeSafe(c));
            return u && !u.disabled ? u : null;
        }
        app.post('/api/account', J(async (req, res) => {
            if (limited(req, 'login', 30, 900e3)) return res.status(429).json({ error: 'Too many attempts, try again in 15 minutes' });
            const u = await userFromBody(req);
            if (!u) return res.status(404).json({ error: 'Invalid access code' });
            res.json({ user: publicUser(u) });
        }));
        app.post('/api/account/free', J(async (req, res) => {
            if (limited(req, 'free', 5, 3600e3)) return res.status(429).json({ error: 'Too many accounts created, try later' });
            const u = newUser({ source: 'free' });
            await saveUser(u);
            res.json({ user: publicUser(u) });
        }));
        app.post('/api/withdraw', J(async (req, res) => {
            if (limited(req, 'wd', 10, 3600e3)) return res.status(429).json({ error: 'Too many requests, try later' });
            const b = req.body || {}, pay = await getPay();
            const cur = b.currency === 'usd' ? 'usd' : 'inr';
            const method = ['upi', 'bank', 'crypto'].includes(b.method) ? b.method : '';
            const dest = String(b.dest || '').trim().slice(0, 200);
            if (!method || dest.length < 4) return res.status(400).json({ error: 'Enter payout method and details' });
            const out = await locked(async () => {
                const u = await userFromBody(req);
                if (!u) return { code: 404, error: 'Invalid access code' };
                const bal = cur === 'inr' ? (u.balInr || 0) : (u.balUsd || 0);
                const min = cur === 'inr' ? pay.minWithdrawInr : pay.minWithdrawUsd;
                const amount = b.amount ? Number(b.amount) : bal;
                if (!Number.isFinite(amount) || amount < min) return { code: 400, error: `Minimum withdrawal is ${cur === 'inr' ? '₹' : '$'}${min}` };
                if (amount > bal + 1e-9) return { code: 400, error: 'Not enough balance' };
                const a = cur === 'inr' ? round2(amount) : round3(amount);
                if (cur === 'inr') u.balInr = round2(bal - a); else u.balUsd = round3(bal - a);
                const w = { id: 'W' + now().toString(36).toUpperCase() + rndStr(4), code: u.code, refId: u.refId, currency: cur, amount: a, method, dest, status: 'pending', ts: now() };
                u.wdLog = [{ id: w.id, currency: cur, amount: a, status: 'pending', ts: w.ts }, ...(u.wdLog || [])].slice(0, 30);
                await store.put('withdrawals', w.id, w); await store.put('users', u.code, u);
                return { user: publicUser(u) };
            });
            if (out.error) return res.status(out.code).json({ error: out.error });
            res.json(out);
        }));

        /* ----- admin ----- */
        const A = [adminOnly];
        const nameOf = u => ({ ...u, active: isActive(u) });
        app.get('/api/admin/pay', A, J(async (req, res) => {
            res.json({ pay: await getPay(), storage: store.mode, cashfree: { ready: cfReady(), env: CF.prod ? 'PROD' : 'TEST' }, keys: { etherscan: !!process.env.ETHERSCAN_API_KEY, trongrid: !!process.env.TRONGRID_API_KEY } });
        }));
        app.put('/api/admin/pay', A, J(async (req, res) => {
            payCache = cleanPay(req.body || {}, await getPay());
            await store.put('meta', 'pay', payCache);
            res.json({ pay: payCache });
        }));
        app.get('/api/admin/summary', A, J(async (req, res) => {
            const [os, us, ws] = await Promise.all([store.all('orders'), store.all('users'), store.all('withdrawals')]);
            const paid = os.filter(o => o.status === 'paid');
            const sum = k => round2(paid.filter(o => o.kind === k).reduce((s, o) => s + o.amount, 0));
            res.json({ paidOrders: paid.length, revenueInr: sum('inr'), revenueUsd: sum('usd'), users: us.length, active: us.filter(isActive).length, pendingWithdrawals: ws.filter(w => w.status === 'pending').length });
        }));
        app.get('/api/admin/users', A, J(async (req, res) => {
            const q = String(req.query.q || '').toLowerCase();
            let us = (await store.all('users')).map(nameOf).sort((a, b) => b.createdAt - a.createdAt);
            if (q) us = us.filter(u => [u.code, u.name, u.note, u.planLabel, u.refId].join(' ').toLowerCase().includes(q));
            res.json({ users: us.slice(0, 300), total: us.length });
        }));
        app.post('/api/admin/users', A, J(async (req, res) => {
            const b = req.body || {}, pay = await getPay();
            const count = Math.min(50, Math.max(1, Math.round(Number(b.count) || 1)));
            const plan = b.planId === 'custom' ? { id: 'custom', label: b.label || 'Custom', days: b.forever ? 0 : Math.max(1, Math.round(Number(b.days) || 30)) } : pay.plans.find(p => p.id === b.planId);
            const made = [];
            for (let i = 0; i < count; i++) {
                const u = newUser({ name: String(b.name || '').slice(0, 60), note: String(b.note || '').slice(0, 200), source: 'admin' });
                if (plan) applyPlan(u, plan);
                await saveUser(u); made.push(nameOf(u));
            }
            res.json({ users: made });
        }));
        app.put('/api/admin/users/:code', A, J(async (req, res) => {
            const out = await locked(async () => {
                const u = await store.get('users', req.params.code);
                if (!u) return null;
                const b = req.body || {};
                if (b.name != null) u.name = String(b.name).slice(0, 60);
                if (b.note != null) u.note = String(b.note).slice(0, 200);
                if (b.planLabel != null) u.planLabel = String(b.planLabel).slice(0, 30);
                if (typeof b.forever === 'boolean') u.forever = b.forever;
                if (b.expiresAt != null && Number.isFinite(Number(b.expiresAt))) u.expiresAt = Math.max(0, Number(b.expiresAt));
                if (b.addDays != null && Number.isFinite(Number(b.addDays))) u.expiresAt = Math.max(now(), u.expiresAt || 0) + Number(b.addDays) * 864e5;
                if (typeof b.disabled === 'boolean') u.disabled = b.disabled;
                if (b.balInr != null && Number.isFinite(Number(b.balInr))) u.balInr = round2(Math.max(0, Number(b.balInr)));
                if (b.balUsd != null && Number.isFinite(Number(b.balUsd))) u.balUsd = round3(Math.max(0, Number(b.balUsd)));
                await store.put('users', u.code, u);
                return u;
            });
            if (!out) return res.status(404).json({ error: 'Not found' });
            res.json({ user: nameOf(out) });
        }));
        app.delete('/api/admin/users/:code', A, J(async (req, res) => {
            const u = await store.get('users', req.params.code);
            if (!u) return res.status(404).json({ error: 'Not found' });
            await store.del('users', u.code); await store.del('refs', u.refId);
            res.json({ ok: true });
        }));
        app.get('/api/admin/orders', A, J(async (req, res) => {
            const os = (await store.all('orders')).sort((a, b) => b.createdAt - a.createdAt);
            res.json({ orders: os.slice(0, 300) });
        }));
        app.post('/api/admin/orders/:id/approve', A, J(async (req, res) => {
            const o = await store.get('orders', req.params.id);
            if (!o) return res.status(404).json({ error: 'Not found' });
            const done = await fulfil(o.id, { manual: true, txid: String((req.body && req.body.txid) || '').trim() || undefined });
            res.json({ order: done || o });
        }));
        app.post('/api/admin/orders/:id/reject', A, J(async (req, res) => {
            const o = await store.get('orders', req.params.id);
            if (!o || o.status === 'paid') return res.status(400).json({ error: 'Cannot reject' });
            o.status = 'rejected'; pendingUsd.delete(o.id); await store.put('orders', o.id, o);
            res.json({ order: o });
        }));
        app.get('/api/admin/withdrawals', A, J(async (req, res) => {
            res.json({ withdrawals: (await store.all('withdrawals')).sort((a, b) => b.ts - a.ts).slice(0, 300) });
        }));
        app.post('/api/admin/withdrawals/:id', A, J(async (req, res) => {
            const st = req.body && req.body.status;
            if (!['paid', 'rejected'].includes(st)) return res.status(400).json({ error: 'Bad status' });
            const out = await locked(async () => {
                const w = await store.get('withdrawals', req.params.id);
                if (!w || w.status !== 'pending') return null;
                w.status = st; w.note = String((req.body && req.body.note) || '').slice(0, 200); w.doneAt = now();
                const u = await store.get('users', w.code);
                if (u) {
                    if (st === 'rejected') { if (w.currency === 'inr') u.balInr = round2((u.balInr || 0) + w.amount); else u.balUsd = round3((u.balUsd || 0) + w.amount); }
                    u.wdLog = (u.wdLog || []).map(x => x.id === w.id ? { ...x, status: st } : x);
                    await store.put('users', u.code, u);
                }
                await store.put('withdrawals', w.id, w);
                return w;
            });
            if (!out) return res.status(400).json({ error: 'Already processed or not found' });
            res.json({ withdrawal: out });
        }));
    }

    return { store, mount, init, _t: { fulfil, getPay, incoming, verifyInr, pendingUsd, applyPlan, newUser, saveUser, checkCrypto, cleanPay } };
}

module.exports = { create, DEFAULT_PAY };
