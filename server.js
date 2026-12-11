const express = require('express');
const cors = require('cors');
const axios = require('axios');
const https = require('https');
const http = require('http');

const app = express();
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ||
    'https://yt-downloader-rt9h.onrender.com,http://localhost:3000')
    .split(',').map(x => x.trim());
app.use(cors({
    origin: (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.includes(origin)),
    exposedHeaders: ['Content-Length']
}));
app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
// ==========================================
// ADMIN CONFIG + STATS + LOGIN
// ==========================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
app.set('trust proxy', 1);

// Render free me disk reset hoti hai; persistent disk ho to DATA_DIR uski taraf point karo
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CFG_FILE = path.join(DATA_DIR, 'config.json');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const envKeys = (process.env.RAPIDAPI_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// Plans / access codes / referral / payments (see paywall.js). Permanent storage = Firestore (FIREBASE_SERVICE_ACCOUNT)
const pw = require('./paywall').create({ dataDir: DATA_DIR, appId: 'yt', codePrefix: 'YT' });

const DEFAULT_CFG = {
    downloadsEnabled: true, notice: '',
    adsEnabled: true, adLink: 'https://omg10.com/4/11726573', adCooldownMin: 5, showBanners: true,
    telegramLink: 'https://t.me/UltimateAppHub', telegramPopup: true, telegramDelayMin: 6, telegramRepeatMin: 0,
    retentionDays: 7, adTagHtml: '', adCloseDelaySec: 5
};
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, v) => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); }
    catch (e) { console.warn('Save failed:', e.message); }
};
let cfg = { ...DEFAULT_CFG, ...readJson(CFG_FILE, {}) };
let stats = readJson(STATS_FILE, { total: 0, failed: 0, days: {} });
if (/YOUR_CHANNEL/.test(cfg.telegramLink || '')) cfg.telegramLink = DEFAULT_CFG.telegramLink;
// Render ki disk restart par mit jaati hai - isliye settings/stats Firestore me bhi save hoti hain (agar set ho)
pw.store.get('meta', 'config').then(c => { if (c) { cfg = { ...cfg, ...c }; if (/YOUR_CHANNEL/.test(cfg.telegramLink || '')) cfg.telegramLink = DEFAULT_CFG.telegramLink; } }).catch(() => {});
pw.store.get('meta', 'stats').then(st => { if (st && st.days) stats = st; }).catch(() => {});

let statsTimer;
function bump(kind) {
    const day = new Date().toISOString().slice(0, 10);
    const d = stats.days[day] || (stats.days[day] = { ok: 0, fail: 0 });
    d[kind]++;
    if (kind === 'ok') stats.total++; else stats.failed++;
    const keys = Object.keys(stats.days).sort();
    while (keys.length > 30) delete stats.days[keys.shift()];
    clearTimeout(statsTimer);
    statsTimer = setTimeout(() => { writeJson(STATS_FILE, stats); pw.store.put('meta', 'stats', stats).catch(() => {}); }, 5000);
}

function cleanCfg(b) {
    const bool = (v, d) => typeof v === 'boolean' ? v : d;
    const num = (v, d, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
    const url = (v, d) => /^https?:\/\//i.test(String(v || '').trim()) ? String(v).trim().slice(0, 500) : d;
    return {
        downloadsEnabled: bool(b.downloadsEnabled, cfg.downloadsEnabled),
        notice: String(b.notice == null ? cfg.notice : b.notice).slice(0, 300),
        adsEnabled: bool(b.adsEnabled, cfg.adsEnabled),
        adLink: url(b.adLink, cfg.adLink),
        adCooldownMin: num(b.adCooldownMin, cfg.adCooldownMin, 0, 1440),
        showBanners: bool(b.showBanners, cfg.showBanners),
        telegramLink: url(b.telegramLink, cfg.telegramLink),
        telegramPopup: bool(b.telegramPopup, cfg.telegramPopup),
        telegramDelayMin: num(b.telegramDelayMin, cfg.telegramDelayMin, 0, 1440),
        telegramRepeatMin: num(b.telegramRepeatMin, cfg.telegramRepeatMin, 0, 1440),
        retentionDays: Math.round(num(b.retentionDays, cfg.retentionDays, 1, 365)),
        adTagHtml: String(b.adTagHtml == null ? cfg.adTagHtml : b.adTagHtml).slice(0, 5000),
        adCloseDelaySec: Math.round(num(b.adCloseDelaySec, cfg.adCloseDelaySec, 0, 30))
    };
}

// Stateless signed token (12 ghante)
const SECRET = crypto.createHash('sha256').update('fd-admin:' + ADMIN_PASSWORD).digest();
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const makeToken = () => { const exp = String(Date.now() + 12 * 3600e3); return exp + '.' + sign(exp); };
function validToken(t) {
    const [exp, sig] = String(t || '').split('.');
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    const a = Buffer.from(sig), b = Buffer.from(sign(exp));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function adminOnly(req, res, next) {
    const t = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!ADMIN_PASSWORD || !validToken(t)) return res.status(401).json({ error: 'Login karo' });
    next();
}

const fails = new Map();
app.post('/api/admin/login', (req, res) => {
    if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Server par ADMIN_PASSWORD set nahi hai' });
    const f = fails.get(req.ip) || { n: 0, t: Date.now() };
    if (Date.now() - f.t > 15 * 60e3) { f.n = 0; f.t = Date.now(); }
    if (f.n >= 5) return res.status(429).json({ error: 'Bahut attempts. 15 min baad try karo' });
    const h = s => crypto.createHash('sha256').update(String(s || '')).digest();
    if (!crypto.timingSafeEqual(h(req.body && req.body.password), h(ADMIN_PASSWORD))) {
        f.n++; fails.set(req.ip, f);
        return res.status(401).json({ error: 'Galat password' });
    }
    fails.delete(req.ip);
    res.json({ token: makeToken() });
});
app.get('/api/config', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.json(cfg); });
app.get('/api/admin/config', adminOnly, (req, res) => res.json({ config: cfg, stats }));
app.put('/api/admin/config', adminOnly, (req, res) => {
    cfg = cleanCfg(req.body || {});
    writeJson(CFG_FILE, cfg);
    pw.store.put('meta', 'config', cfg).catch(() => {});
    res.json({ config: cfg });
});
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));
pw.mount(app, { adminOnly, allowedOrigins: ALLOWED_ORIGINS, siteOf: req => siteOf(req) });
pw.init();

// Source files / secrets ko public hone se roko
app.use((req, res, next) => {
    if (/^\/(server\.js|paywall\.js|package(-lock)?\.json|node_modules|data(\/|$)|\.)/i.test(req.path)) return res.status(404).end();
    next();
});
app.get('/ping', (req, res) => res.send('ok'));
app.use(['/admin', '/admin.html', '/api'], (req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
const siteOf = req => (process.env.SITE_URL || (req.protocol + '://' + req.get('host'))).replace(/\/+$/, '');
app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send('User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /download\n\nSitemap: ' + siteOf(req) + '/sitemap.xml\n');
});
app.use(express.static(__dirname));

app.get('/download', async (req, res) => {
    if (!cfg.downloadsEnabled) return res.status(503).send(cfg.notice || 'Downloads are temporarily unavailable. Please try again later.');
    const ytUrl = req.query.url;
    // Frontend se aayi quality uthana, default 360p
    const requestedQuality = req.query.quality || '360';

    if (!ytUrl) {
        return res.status(400).send("Link missing!");
    }

    const rapidApiHost = 'ziyotech-youtube-downloader-api.p.rapidapi.com';
    const rapidApiUrl = `https://${rapidApiHost}/rapid/youtube?url=${encodeURIComponent(ytUrl)}&type=video&quality=${requestedQuality}`;

    // RapidAPI keys (better: Render env RAPIDAPI_KEYS=key1,key2)
    const apiKeys = envKeys.length ? envKeys : [
        'a79029a42amsh34dd30872ea2f85p183dcbjsn3e284363d40b', // Pehli API Key
        '74b0bf4963mshf95a9cf1f718e20p1f8a2djsn9bca7a6d74dd'  // Dusri API Key
    ];

    let downloadUrl = "";
    let success = false;

    for (let i = 0; i < apiKeys.length; i++) {
        try {
            console.log(`Trying API Key Index: ${i}`);
            const apiResponse = await axios.get(rapidApiUrl, {
                headers: { 'x-rapidapi-key': apiKeys[i], 'x-rapidapi-host': rapidApiHost }
            });
            if (apiResponse.data && apiResponse.data.medias && apiResponse.data.medias.length > 0) {
                downloadUrl = apiResponse.data.medias[0].url;
            } else {
                downloadUrl = apiResponse.data.url || apiResponse.data.link;
            }
            if (downloadUrl) { success = true; break; }
        } catch (error) {
            console.warn(`API Key ${i} failed or limit reached. Trying next API Key...`);
        }
    }

    if (!success || !downloadUrl) {
        bump('fail');
        return res.status(404).send("Could not fetch this video. The link may be invalid, or the service limit has been reached. Please try again later.");
    }

    try {
        const videoStream = await axios({ method: 'get', url: downloadUrl, responseType: 'stream' });
        res.setHeader('Content-Disposition', `attachment; filename="YouTube_Video_${requestedQuality}p.mp4"`);
        res.setHeader('Content-Type', 'video/mp4');
        if (videoStream.headers['content-length']) res.setHeader('Content-Length', videoStream.headers['content-length']);
        bump('ok');
        videoStream.data.pipe(res);
    } catch (error) {
        console.error("Stream Error:", error.message);
        bump('fail');
        res.status(500).send("Server Error!");
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server chal raha hai: http://localhost:${PORT}`);
    startSelfPing();
});

// ==========================================
// PREVENT RENDER SLEEP MODE (SELF-PING SYSTEM)
// ==========================================
function startSelfPing() {
    const SITE_URL = process.env.RENDER_EXTERNAL_URL || 'https://yt-downloader-rt9h.onrender.com/';
    const INTERVAL = 10 * 60 * 1000;
    setInterval(() => {
        const protocol = SITE_URL.startsWith('https') ? https : http;
        protocol.get(SITE_URL, (res) => {
            console.log(`[Self-Ping Successful] Status Code: ${res.statusCode}`);
        }).on('error', (err) => {
            console.error(`[Self-Ping Error]: ${err.message}`);
        });
    }, INTERVAL);
}
