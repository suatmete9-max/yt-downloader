/* app-core.js - shared by both downloader sites.
   window.APP (set in index.html) : { filePrefix:'Video', pwa:true|false, legacyAd:fn }  */
(function () {
    'use strict';
    const APP = Object.assign({ filePrefix: 'Video', pwa: true, legacyAd: null }, window.APP || {});
    const API = p => (window.API_BASE || '') + p;
    const $ = id => document.getElementById(id);
    const GRACE_DAYS = 3;          // plan khatam hone ke baad itne din video bache rahte hain
    const SHOW_RECENT = 3;         // bahar sirf itne latest videos dikhte hain, baaki folder me

    /* ---------- IndexedDB ---------- */
    const dbReady = new Promise((resolve, reject) => {
        const req = indexedDB.open('fd-db', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    async function dbTx(mode, fn) {
        const db = await dbReady;
        return new Promise((resolve, reject) => {
            const tx = db.transaction('files', mode);
            const out = fn(tx.objectStore('files'));
            tx.oncomplete = () => resolve(out && out.result);
            tx.onerror = () => reject(tx.error);
        });
    }
    const dbAdd = rec => dbTx('readwrite', s => s.add(rec));
    const dbAll = () => dbTx('readonly', s => s.getAll());
    const dbDel = id => dbTx('readwrite', s => s.delete(id));

    /* ---------- helpers ---------- */
    const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
    const fmtDate = ms => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    function saveToDevice(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    function setStatus(color, bg, text) {
        const d = document.createElement('div');
        d.style.cssText = `background:${bg};color:${color};padding:12px;border-radius:10px;`;
        d.textContent = text;
        $('status').replaceChildren(d);
    }
    async function notifyDone(name) {
        if (!APP.pwa || !('Notification' in window) || Notification.permission !== 'granted') return;
        const opts = { body: name + ' — tap to view', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'fd-done' };
        try {
            const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
            if (reg) await reg.showNotification('✅ Download complete', opts);
            else new Notification('✅ Download complete', opts);
        } catch (e) { console.warn('Notification failed', e); }
    }

    /* ---------- admin config ---------- */
    const DEFAULT_CFG = {
        downloadsEnabled: true, notice: '', adsEnabled: true, adLink: APP.adLink || 'https://omg10.com/4/11726573', showBanners: true,
        telegramLink: 'https://t.me/UltimateAppHub', telegramPopup: true, telegramDelayMin: 6, telegramRepeatMin: 0,
        retentionDays: 7, adTagHtml: '', adCloseDelaySec: 5
    };
    let CFG = DEFAULT_CFG;
    try { CFG = { ...DEFAULT_CFG, ...JSON.parse(localStorage.getItem('fd_cfg') || '{}') }; } catch (e) {}
    if (/YOUR_CHANNEL/.test(CFG.telegramLink || '')) CFG.telegramLink = DEFAULT_CFG.telegramLink;
    window.openDirectLinkAd = () => { if (CFG.adLink) window.open(CFG.adLink, '_blank'); else if (APP.legacyAd) APP.legacyAd(); };

    /* ---------- plan state (written by plans-ui.js, read here) ---------- */
    function planUntil() {
        try {
            const a = JSON.parse(localStorage.getItem('fd_acct') || 'null');
            if (!a) return 0;
            if (a.forever) return Infinity;
            return a.expiresAt > Date.now() ? a.expiresAt : 0;
        } catch (e) { return 0; }
    }
    // is video ko kab tak rakhna hai
    function keepUntil(f) {
        const base = f.date + Math.max(1, CFG.retentionDays) * 86400000;
        const p = planUntil();
        if (p === Infinity) return Infinity;
        let grace = 0;
        try { const a = JSON.parse(localStorage.getItem('fd_acct') || 'null'); if (a && a.expiresAt) grace = a.expiresAt + GRACE_DAYS * 86400000; } catch (e) {}
        return Math.max(base, p || 0, grace);
    }

    function applyConfig() {
        document.querySelectorAll('#tgBtn, #tgGo').forEach(a => a.href = CFG.telegramLink);
        if ($('tgBtn')) $('tgBtn').style.display = CFG.telegramLink ? '' : 'none';
        document.querySelectorAll('.mini-banner-ad').forEach(a => a.style.display = CFG.showBanners ? '' : 'none');
        const sub = $('dlSub');
        if (sub) {
            sub.replaceChildren();
            const g = document.createElement('b'); g.className = 'grad'; g.textContent = CFG.retentionDays + ' days';
            sub.append('Downloaded videos are saved here and auto-deleted after ', g, '. Want to keep them longer? Get a Save Plan above. You can watch them offline.');
        }
        const n = $('notice'); if (n) { n.textContent = CFG.notice || ''; n.style.display = CFG.notice ? '' : 'none'; }
    }
    function loadConfig() {
        fetch(API('/api/config'), { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(c => {
            if (!c) return;
            CFG = { ...DEFAULT_CFG, ...c };
            try { localStorage.setItem('fd_cfg', JSON.stringify(CFG)); } catch (e) {}
            applyConfig(); purgeOld(); renderList();
        }).catch(() => {});
    }

    /* ---------- AD: har download par, fullscreen ---------- */
    function adOn() { return CFG.adsEnabled && !!(CFG.adTagHtml || CFG.adLink || APP.legacyAd); }
    // direct-link ad: new tab khulta hai, user wapas aaye tab download aage badhta hai
    function showAdThenContinue() {
        return new Promise(resolve => {
            let w = null;
            try { w = window.open(CFG.adLink, '_blank'); } catch (e) {}
            if (!w) return resolve();                       // popup block -> seedha download
            let left = false;
            const done = () => { document.removeEventListener('visibilitychange', onVis); clearTimeout(quick); clearTimeout(max); setTimeout(resolve, 300); };
            const onVis = () => { if (document.visibilityState === 'hidden') left = true; else if (left) done(); };
            document.addEventListener('visibilitychange', onVis);
            const quick = setTimeout(() => { if (!left) done(); }, 1500);   // popunder: page wahin rahi
            const max = setTimeout(done, 90000);                           // safety
        });
    }
    function showFullscreenAd() {
        return new Promise(resolve => {
            const prevOverflow = document.body.style.overflow;
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;background:#0b0b12;display:flex;flex-direction:column';
            const bar = document.createElement('div');
            bar.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 14px;padding-top:max(10px,env(safe-area-inset-top));color:#cbd5e1;font:600 12px Poppins,sans-serif';
            const label = document.createElement('span');
            label.textContent = 'Advertisement — your download starts after you close this';
            const x = document.createElement('button');
            x.type = 'button'; x.disabled = true;
            x.style.cssText = 'flex:none;min-width:44px;height:36px;border:0;border-radius:18px;padding:0 14px;background:#fff;color:#111;font:800 14px Poppins,sans-serif;cursor:pointer;opacity:.6';
            const frame = document.createElement('iframe');
            frame.style.cssText = 'flex:1;width:100%;border:0;background:#0b0b12';
            frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms');
            frame.srcdoc = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;min-height:100%;background:#0b0b12;display:flex;align-items:center;justify-content:center}</style></head><body>' + CFG.adTagHtml + '</body></html>';
            let tick = null;
            let left = Math.max(0, Math.round(CFG.adCloseDelaySec || 0));
            const onKey = e => { if (e.key === 'Escape' && !x.disabled) close(); };
            function close() {
                clearInterval(tick);
                document.removeEventListener('keydown', onKey);
                wrap.remove();
                document.body.style.overflow = prevOverflow;
                resolve();
            }
            function enable() { x.disabled = false; x.style.opacity = '1'; x.textContent = '✕ Close'; x.onclick = close; }
            if (left > 0) {
                x.textContent = 'Close in ' + left;
                tick = setInterval(() => {
                    left--;
                    if (left <= 0) { clearInterval(tick); enable(); } else x.textContent = 'Close in ' + left;
                }, 1000);
            } else enable();
            document.addEventListener('keydown', onKey);
            bar.append(label, x);
            wrap.append(bar, frame);
            document.body.style.overflow = 'hidden';
            document.body.appendChild(wrap);
        });
    }
    function runAd() {
        if (CFG.adTagHtml) return showFullscreenAd();
        if (CFG.adLink) return showAdThenContinue();
        if (APP.legacyAd) { try { APP.legacyAd(); } catch (e) {} return new Promise(r => setTimeout(r, 1200)); }
        return Promise.resolve();
    }

    /* ---------- auto delete ---------- */
    async function purgeOld() {
        try {
            const t = Date.now();
            const old = (await dbAll()).filter(f => keepUntil(f) < t);
            if (!old.length) return;
            for (const f of old) await dbDel(f.id);
            renderList();
        } catch (e) {}
    }

    /* ---------- downloads list: latest 3 outside, rest in folder ---------- */
    let folderOpen = false;
    function keepLabel(f) {
        const k = keepUntil(f), g = document.createElement('b'); g.className = 'grad';
        if (k === Infinity) g.textContent = 'saved forever ♾';
        else {
            const left = Math.max(0, Math.ceil((k - Date.now()) / 86400000));
            const onPlan = planUntil() > 0 && k > f.date + CFG.retentionDays * 86400000;
            g.textContent = onPlan ? 'saved until ' + fmtDate(planUntil()) : 'deletes in ' + left + ' day' + (left === 1 ? '' : 's');
        }
        return g;
    }
    function mkItem(f) {
        const item = document.createElement('div'); item.className = 'dl-item';
        const t = document.createElement('strong'); t.textContent = f.name;
        const m = document.createElement('span');
        m.append(fmtSize(f.size) + ' • ' + new Date(f.date).toLocaleString() + ' • ', keepLabel(f));
        const acts = document.createElement('div'); acts.className = 'dl-actions';
        const mk = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; if (cls) b.className = cls; b.onclick = fn; acts.appendChild(b); };
        mk('▶ Play', '', () => playFile(f));
        mk('Save', '', () => saveToDevice(f.blob, f.name));
        mk('🗑 Delete', 'del', async () => { await dbDel(f.id); renderList(); });
        item.append(t, m, acts);
        return item;
    }
    async function renderList() {
        const list = $('dlList'); if (!list) return;
        const files = (await dbAll()).sort((a, b) => b.date - a.date);
        list.replaceChildren();
        if (!files.length) {
            const e = document.createElement('div'); e.className = 'dl-empty'; e.textContent = 'No downloads yet.';
            list.appendChild(e); return;
        }
        files.slice(0, SHOW_RECENT).forEach(f => list.appendChild(mkItem(f)));
        const older = files.slice(SHOW_RECENT);
        if (!older.length) return;
        const folder = document.createElement('div'); folder.className = 'dl-folder';
        const head = document.createElement('button'); head.type = 'button';
        const cnt = document.createElement('b'); cnt.textContent = older.length;
        const body = document.createElement('div'); body.className = 'dl-in'; body.style.display = folderOpen ? '' : 'none';
        const setHead = () => { head.replaceChildren((folderOpen ? '📂' : '📁') + ' Saved Videos folder', cnt); };
        setHead();
        head.onclick = () => { folderOpen = !folderOpen; body.style.display = folderOpen ? '' : 'none'; setHead(); };
        older.forEach(f => body.appendChild(mkItem(f)));
        folder.append(head, body);
        list.appendChild(folder);
    }

    let playUrl = null;
    function playFile(f) {
        const v = $('playVideo');
        if (playUrl) URL.revokeObjectURL(playUrl);
        playUrl = URL.createObjectURL(f.blob);
        v.src = playUrl;
        $('playModal').classList.add('show');
        v.play().catch(() => {});
    }
    function closePlayer() {
        const v = $('playVideo');
        v.pause(); v.removeAttribute('src'); v.load();
        if (playUrl) { URL.revokeObjectURL(playUrl); playUrl = null; }
        $('playModal').classList.remove('show');
    }
    $('playClose').onclick = closePlayer;
    $('playModal').onclick = e => { if (e.target === $('playModal')) closePlayer(); };

    /* ---------- Telegram popup ---------- */
    const pageOpenedAt = Date.now();
    let tgShown = 0, tgLastAt = 0, busy = false;
    function tgTick() {
        if (!CFG.telegramPopup || !CFG.telegramLink || !(CFG.telegramDelayMin > 0)) return;
        if (document.visibilityState !== 'visible' || busy) return;
        if (document.querySelector('.fd-modal.show') || document.body.style.overflow === 'hidden') return;
        const now = Date.now();
        const due = tgShown === 0
            ? now - pageOpenedAt >= CFG.telegramDelayMin * 60000
            : CFG.telegramRepeatMin > 0 && now - tgLastAt >= CFG.telegramRepeatMin * 60000;
        if (!due) return;
        tgShown++; tgLastAt = now;
        $('tgModal').classList.add('show');
    }
    setInterval(tgTick, 10000);
    $('tgLater').onclick = () => $('tgModal').classList.remove('show');
    $('tgGo').addEventListener('click', () => $('tgModal').classList.remove('show'));

    /* ---------- main download ---------- */
    window.fetchVideo = async function () {
        if (busy) return;
        const inputLink = $('userInput').value.trim();
        const quality = $('qualitySelect').value;
        if (!inputLink || (!inputLink.includes('http://') && !inputLink.includes('https://'))) {
            setStatus('#dc2626', '#fee2e2', 'Please enter a valid video link!');
            return;
        }
        if (APP.pwa && 'Notification' in window && Notification.permission === 'default') {
            try { Notification.requestPermission(); } catch (e) {}      // permission tap se hi maangni padti hai
        }
        if (!CFG.downloadsEnabled) {
            setStatus('#dc2626', '#fee2e2', CFG.notice || 'Downloads are temporarily unavailable. Please try again later.');
            return;
        }
        busy = true;
        if (adOn()) {                                   // HAR download par ad (koi cooldown nahi)
            setStatus('#7c3aed', '#ede9fe', 'Close the ad to start your download ⏳');
            await runAd();
        }
        setStatus('#d97706', '#fef3c7', 'Processing stream... ⏳');
        const bar = $('dlBar'), fill = $('dlBarFill');
        try {
            const res = await fetch(API(`/download?url=${encodeURIComponent(inputLink)}&quality=${quality}`));
            if (!res.ok) throw new Error((await res.text()) || ('Error ' + res.status));
            const total = parseInt(res.headers.get('content-length') || '0', 10);
            const reader = res.body.getReader();
            const chunks = []; let got = 0;
            bar.style.display = 'block'; fill.style.width = total ? '0%' : '30%';
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value); got += value.length;
                if (total) {
                    const p = Math.round(got / total * 100);
                    fill.style.width = p + '%';
                    setStatus('#d97706', '#fef3c7', `Downloading... ${p}%`);
                } else {
                    setStatus('#d97706', '#fef3c7', `Downloading... ${fmtSize(got)}`);
                }
            }
            const blob = new Blob(chunks, { type: res.headers.get('content-type') || 'video/mp4' });
            const name = `${APP.filePrefix}_${quality}p_${Date.now()}.mp4`;
            try { await dbAdd({ name, blob, size: blob.size, date: Date.now() }); }
            catch (e) { console.warn('Could not store in app', e); }
            saveToDevice(blob, name);                   // phone ki downloads me bhi
            setStatus('#059669', '#d1fae5', '✅ Download complete! Find it in "My Downloads".');
            await renderList();
            purgeOld();
            notifyDone(name);
        } catch (err) {
            console.error(err);
            setStatus('#dc2626', '#fee2e2', 'Download failed: ' + (err.message || 'unknown error').slice(0, 140));
        } finally {
            busy = false;
            setTimeout(() => { bar.style.display = 'none'; fill.style.width = '0'; }, 800);
        }
    };

    /* ---------- PWA (sirf jahan APP.pwa true ho) ---------- */
    if (APP.pwa && 'serviceWorker' in navigator) {
        window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(e => console.warn('SW failed', e)));
        navigator.serviceWorker.addEventListener('message', e => {
            if (e.data && e.data.type === 'open-downloads') $('downloads').scrollIntoView({ behavior: 'smooth' });
        });
    }
    let deferredInstall = null;
    if (APP.pwa && $('installBtn')) {
        window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('installBtn').style.display = ''; });
        $('installBtn').onclick = async () => {
            if (!deferredInstall) return;
            deferredInstall.prompt(); await deferredInstall.userChoice;
            deferredInstall = null; $('installBtn').style.display = 'none';
        };
        window.addEventListener('appinstalled', () => { $('installBtn').style.display = 'none'; });
        const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
        if (isIOS && !isStandalone && $('iosHint')) $('iosHint').style.display = '';
    }

    /* ---------- public hooks for plans-ui.js ---------- */
    window.FDCore = { API, renderList, purgeOld, getCfg: () => CFG, planUntil };
    window.addEventListener('fd-acct', () => { purgeOld(); renderList(); });

    renderList(); applyConfig(); purgeOld();
    setInterval(purgeOld, 3600000);
    setInterval(renderList, 3600000);
    if (window.requestIdleCallback) window.requestIdleCallback(loadConfig, { timeout: 500 }); else setTimeout(loadConfig, 300);
    if (location.hash === '#downloads' && $('downloads')) $('downloads').scrollIntoView();

    // Render server ko jaga ke rakhna
    const keepAlive = () => fetch(API('/ping')).catch(() => {});
    keepAlive(); setInterval(keepAlive, 12 * 60 * 1000);
})();
