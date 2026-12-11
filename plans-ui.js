/* plans-ui.js - Save Plans, access-code login, payments, forgot code, Refer & Earn */
(function () {
    'use strict';
    const API = p => (window.API_BASE || '') + p;
    const LS = {
        get: k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
        set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
        del: k => { try { localStorage.removeItem(k); } catch (e) {} }
    };
    const h = (tag, props, ...kids) => {
        const e = document.createElement(tag);
        Object.entries(props || {}).forEach(([k, v]) => {
            if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
            else if (k.startsWith('on')) e[k] = v; else if (v !== false && v != null) e.setAttribute(k, v);
        });
        kids.flat().forEach(c => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); });
        return e;
    };
    async function post(path, body) {
        const r = await fetch(API(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(j.error || 'Error ' + r.status), { status: r.status });
        return j;
    }
    async function getJ(path) {
        const r = await fetch(API(path), { cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(j.error || 'Error ' + r.status), { status: r.status });
        return j;
    }
    const money = (n, cur) => cur === 'inr' ? '₹' + (Math.round(n * 100) / 100) : '$' + (Math.round(n * 1000) / 1000);
    const fmtDate = ms => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const copyText = async (t, btn) => {
        try { await navigator.clipboard.writeText(t); } catch (e) {
            const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = t; document.body.append(ta); ta.select();
            try { document.execCommand('copy'); } catch (e2) {} ta.remove();
        }
        if (btn) { const o = btn.textContent; btn.textContent = '✓ Copied'; setTimeout(() => btn.textContent = o, 1500); }
    };

    /* ---------- state ---------- */
    let acct = null; try { acct = JSON.parse(LS.get('fd_acct') || 'null'); } catch (e) {}
    let plansData = null;
    let cur = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').indexOf('Calcutta') >= 0 || (Intl.DateTimeFormat().resolvedOptions().timeZone || '') === 'Asia/Kolkata' ? 'inr' : 'usd';
    const code = () => LS.get('fd_code');
    const refId = () => LS.get('fd_ref');
    function setAcct(u) {
        acct = u;
        if (u) { LS.set('fd_code', u.code); LS.set('fd_acct', JSON.stringify({ forever: u.forever && u.active, expiresAt: u.expiresAt, plan: u.planLabel, active: u.active })); }
        else { LS.del('fd_code'); LS.del('fd_acct'); }
        renderCard();
        window.dispatchEvent(new Event('fd-acct'));
    }
    async function refreshAccount() {
        if (!code()) return;
        try { setAcct((await post('/api/account', { code: code() })).user); }
        catch (e) { if (e.status === 404) setAcct(null); }
    }

    // ?ref=CODE : link se aaye dost ka referral yaad rakho
    try {
        const r = new URLSearchParams(location.search).get('ref');
        if (r && /^[A-Za-z0-9]{4,12}$/.test(r)) LS.set('fd_ref', r.toUpperCase());
    } catch (e) {}

    /* ---------- modal ---------- */
    let overlay = null;
    function closeSheet() { if (overlay) { overlay.remove(); overlay = null; } }
    function sheet(...kids) {
        closeSheet();
        const x = h('button', { class: 'fd-x', type: 'button', text: '✕', 'aria-label': 'Close', onclick: closeSheet });
        const box = h('div', { class: 'sheet wide' }, x, kids);
        overlay = h('div', { class: 'fd-modal show', onclick: e => { if (e.target === overlay) closeSheet(); } }, box);
        document.body.append(overlay);
        return box;
    }
    const msg = () => h('div', { class: 'fd-msg' });
    const say = (el, text, kind) => { el.className = 'fd-msg' + (kind ? ' ' + kind : ''); el.textContent = text; };

    /* ---------- status card ---------- */
    let card = null;
    function mountCard() {
        const anchor = document.getElementById('downloads');
        if (!anchor || card) return;
        card = h('section', { class: 'dl-card', id: 'planCard' },
            h('h2', { text: '💎 Save Plans' }),
            h('p', { class: 'dl-sub', id: 'planStatus' }),
            h('div', { class: 'dl-top' },
                h('button', { class: 'dl-pill gold', type: 'button', text: '💎 Save Plans', onclick: openPlans }),
                h('button', { class: 'dl-pill', type: 'button', id: 'loginBtn2', onclick: openLogin }),
                h('button', { class: 'dl-pill green', type: 'button', text: '💸 Refer & Earn', onclick: openRefer })));
        anchor.parentNode.insertBefore(card, anchor);
        renderCard();
    }
    function renderCard() {
        if (!card) return;
        const s = card.querySelector('#planStatus'); s.replaceChildren();
        const g = t => h('b', { class: 'grad', text: t });
        if (acct && acct.active) {
            s.append('✅ ', g(acct.planLabel || 'Plan'), ' active — your videos are saved ', ...(acct.forever ? [g('forever ♾')] : ['until ', g(fmtDate(acct.expiresAt))]), '.');
        } else if (acct && acct.planLabel) {
            s.append('⚠️ Your ', g(acct.planLabel), ' plan ended on ' + fmtDate(acct.expiresAt) + '. Renew to keep your videos.');
        } else {
            s.append('Free: videos are auto-deleted after ', g((window.FDCore ? window.FDCore.getCfg().retentionDays : 7) + ' days'), '. Pick a plan to keep them 1 month, 3 months, 6 months, 1 year or forever.');
        }
        card.querySelector('#loginBtn2').textContent = acct ? '🔑 My Account' : '🔑 Login with Access Code';
    }

    /* ---------- plans + payment ---------- */
    async function loadPlans() {
        if (!plansData) plansData = await getJ('/api/plans');
        return plansData;
    }
    async function openPlans() {
        const box = sheet(h('h3', { text: '💎 Save Plans' }), h('p', { text: 'Loading…' }));
        let d; try { d = await loadPlans(); } catch (e) { box.replaceChildren(box.firstChild, h('p', { class: 'fd-msg err', text: 'Could not load plans. Please try again.' })); return; }
        const canInr = d.inr, canUsd = d.networks.length > 0;
        if (cur === 'inr' && !canInr && canUsd) cur = 'usd';
        if (cur === 'usd' && !canUsd && canInr) cur = 'inr';
        const phone = h('input', { class: 'fd-in', type: 'tel', placeholder: 'Mobile number (optional)', autocomplete: 'tel' });
        const email = h('input', { class: 'fd-in', type: 'email', placeholder: 'Email (optional, for receipt)', autocomplete: 'email' });
        const m = msg();
        const list = h('div');
        const seg = h('div', { class: 'fd-seg' });
        function draw() {
            seg.replaceChildren(
                h('button', { type: 'button', class: cur === 'inr' ? 'on' : '', text: '₹ INR (UPI / Card)', onclick: () => { cur = 'inr'; draw(); } }),
                h('button', { type: 'button', class: cur === 'usd' ? 'on' : '', text: '$ USD (Crypto)', onclick: () => { cur = 'usd'; draw(); } }));
            list.replaceChildren();
            const avail = cur === 'inr' ? canInr : canUsd;
            if (!avail) list.append(h('p', { class: 'fd-msg', text: cur === 'inr' ? 'INR payment is not available right now.' : 'USD (crypto) payment is not available right now.' }));
            d.plans.filter(p => p[cur] > 0).forEach(p => {
                list.append(h('div', { class: 'fd-plan' },
                    h('div', { class: 'nm' }, p.label, h('small', { text: p.days ? 'Videos saved ' + p.days + ' days' : 'Videos saved forever' })),
                    h('div', { class: 'pr', text: money(p[cur], cur) }),
                    h('button', { class: 'fd-btn sm', type: 'button', text: 'Buy', disabled: avail ? null : 'disabled', onclick: () => cur === 'inr' ? payInr(p, phone.value, email.value, m) : payUsd(p, d) })));
            });
            phone.style.display = email.style.display = cur === 'inr' ? '' : 'none';
        }
        box.replaceChildren(h('button', { class: 'fd-x', type: 'button', text: '✕', onclick: closeSheet }),
            h('h3', { text: '💎 Save Plans' }),
            h('p', { text: 'Pay once and get an Access Code instantly. Your downloaded videos stay saved for the plan period instead of 7 days.' }),
            seg, list, phone, email, m,
            h('p', { class: 'fd-msg', text: 'Already paid and lost your code?' }),
            h('button', { class: 'fd-link', type: 'button', text: 'Forgot code? Recover with Transaction ID', onclick: openRecover }));
        draw();
    }

    let cfLoaded = null;
    function loadCashfree() {
        if (window.Cashfree) return Promise.resolve();
        if (!cfLoaded) cfLoaded = new Promise((res, rej) => {
            const s = document.createElement('script'); s.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
            s.onload = res; s.onerror = () => rej(new Error('Payment page could not load. Check your internet.'));
            document.head.append(s);
        });
        return cfLoaded;
    }
    async function payInr(plan, phone, email, m) {
        say(m, 'Opening secure payment…');
        try {
            const [o] = await Promise.all([
                post('/api/pay/inr/create', { planId: plan.id, ref: refId(), code: code(), phone, email, returnBase: location.origin }),
                loadCashfree()
            ]);
            LS.set('fd_pending', o.orderId);
            const cf = window.Cashfree({ mode: o.mode });
            cf.checkout({ paymentSessionId: o.sessionId, redirectTarget: '_self' });
        } catch (e) { say(m, e.message, 'err'); }
    }

    function showCode(r) {
        LS.del('fd_pending');
        LS.set('fd_code', r.code);
        refreshAccount();
        const copyB = h('button', { class: 'fd-btn full', type: 'button', text: 'Copy Access Code' });
        copyB.onclick = () => copyText(r.code, copyB);
        sheet(h('h3', { text: '🎉 Payment successful!' }),
            h('p', { text: (r.planLabel || 'Your plan') + ' is active' + (r.forever ? ' forever.' : r.expiresAt ? ' until ' + fmtDate(r.expiresAt) + '.' : '.') }),
            h('div', { class: 'fd-code', text: r.code }), copyB,
            h('p', { class: 'fd-msg', text: 'Save this code (screenshot it). You can use it to login on any device. You are already logged in on this device.' }),
            h('button', { class: 'fd-btn alt full', type: 'button', text: 'Done', onclick: closeSheet }));
    }

    async function payUsd(plan, d) {
        const m = msg();
        let net = d.networks[0];
        const box = sheet(h('h3', { text: '$ Pay with Crypto' }), h('p', { text: 'Choose network…' }));
        const pick = h('div', { class: 'fd-seg', style: 'flex-wrap:wrap' });
        d.networks.forEach(n => pick.append(h('button', { type: 'button', text: n.name, onclick: () => { net = n; go(); } })));
        box.replaceChildren(h('button', { class: 'fd-x', type: 'button', text: '✕', onclick: closeSheet }), h('h3', { text: '$ Pay with Crypto' }),
            h('p', { text: plan.label + ' — ' + money(plan.usd, 'usd') + '. Choose the network you will pay with:' }), pick, m);
        if (d.networks.length === 1) go();
        async function go() {
            say(m, 'Creating your payment…');
            try {
                const o = await post('/api/pay/usd/create', { planId: plan.id, network: net.id, ref: refId(), code: code() });
                LS.set('fd_pending_usd', o.orderId);
                const st = msg(); say(st, o.auto ? '⏳ Waiting for your payment… it is verified automatically (within 10 minutes) and your Access Code appears here.' : 'After you pay, send your Transaction ID to support on Telegram to get your code.');
                const amt = h('b', { text: o.amount + ' USDT' });
                const cA = h('button', { class: 'fd-btn sm', type: 'button', text: 'Copy' }); cA.onclick = () => copyText(o.address, cA);
                const cM = h('button', { class: 'fd-btn sm', type: 'button', text: 'Copy amount' }); cM.onclick = () => copyText(String(o.amount), cM);
                box.replaceChildren(h('button', { class: 'fd-x', type: 'button', text: '✕', onclick: closeSheet }),
                    h('h3', { text: '$ Pay ' + money(plan.usd, 'usd') + ' — ' + plan.label }),
                    h('p', {}, 'Send exactly ', amt, ' on the ', h('b', { text: o.network }), ' network. The amount must match exactly (the small extra digits identify your payment).'),
                    net.qr ? h('img', { class: 'fd-qr', src: net.qr, alt: 'Payment QR code' }) : null,
                    h('div', { class: 'fd-addr' }, h('code', { text: o.address }), cA),
                    h('div', {}, cM), st,
                    h('p', { class: 'fd-msg', text: 'Order ID: ' + o.orderId }),
                    h('button', { class: 'fd-link', type: 'button', text: 'Paid but no code? Recover with Transaction ID', onclick: openRecover }));
                if (o.auto) pollUsd(o.orderId, st);
            } catch (e) { say(m, e.message, 'err'); }
        }
    }
    function pollUsd(orderId, st) {
        let n = 0;
        const t = setInterval(async () => {
            if (!document.body.contains(st)) { clearInterval(t); return; }
            if (++n > 600) { clearInterval(t); return; }
            try {
                const r = await getJ('/api/pay/usd/status?order_id=' + encodeURIComponent(orderId));
                if (r.status === 'paid') { clearInterval(t); LS.del('fd_pending_usd'); showCode(r); }
                else if (r.status === 'expired' || r.status === 'rejected') { clearInterval(t); say(st, 'This payment window expired. If you already paid, use "Recover with Transaction ID".', 'err'); }
            } catch (e) { /* network blip - keep polling */ }
        }, 6000);
    }

    // Cashfree se wapas aane par (?cf_order=...) payment confirm karo
    async function handleReturn() {
        const q = new URLSearchParams(location.search), id = q.get('cf_order') || LS.get('fd_pending');
        if (!id) return;
        if (q.get('cf_order')) { history.replaceState(null, '', location.pathname + location.hash); }
        const st = msg(); say(st, 'Checking your payment…');
        sheet(h('h3', { text: '🔄 Verifying payment' }), h('p', { text: 'Please wait, do not close this page.' }), st);
        for (let i = 0; i < 40; i++) {
            try {
                const r = await getJ('/api/pay/inr/verify?order_id=' + encodeURIComponent(id));
                if (r.status === 'paid') return showCode(r);
                if (r.status === 'failed') { LS.del('fd_pending'); return sheet(h('h3', { text: 'Payment not completed' }), h('p', { text: 'The payment failed or was cancelled. You were not charged. You can try again.' }), h('button', { class: 'fd-btn full', type: 'button', text: 'Try again', onclick: openPlans })); }
            } catch (e) { if (e.status === 404) { LS.del('fd_pending'); return closeSheet(); } }
            await new Promise(r => setTimeout(r, 3000));
        }
        sheet(h('h3', { text: 'Still confirming…' }), h('p', { text: 'Your bank is taking longer than usual. Your Access Code will be ready within a few minutes. Save your Order ID:' }),
            h('div', { class: 'fd-code', text: id }), h('p', { class: 'fd-msg', text: 'Then tap "Login → Forgot code" and paste this Order ID to get your code.' }),
            h('button', { class: 'fd-btn full', type: 'button', text: 'Recover my code', onclick: openRecover }));
    }

    /* ---------- login / account ---------- */
    function openLogin() {
        if (acct) return openAccount();
        const inp = h('input', { class: 'fd-in', placeholder: 'FD-XXXX-XXXX-XXXX', autocomplete: 'off', autocapitalize: 'characters' });
        const m = msg();
        const go = h('button', { class: 'fd-btn full', type: 'button', text: 'Login', onclick: async () => {
            say(m, 'Checking…');
            try { const r = await post('/api/account', { code: inp.value }); setAcct(r.user); closeSheet(); } catch (e) { say(m, e.message, 'err'); }
        } });
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') go.click(); });
        sheet(h('h3', { text: '🔑 Login with Access Code' }), h('p', { text: 'Enter the Access Code you got after payment to use your plan on this device.' }), inp, go, m,
            h('button', { class: 'fd-link', type: 'button', text: 'Forgot code? Recover with Transaction ID', onclick: openRecover }),
            h('p', { class: 'fd-msg', text: 'No plan yet? Tap "Save Plans".' }));
    }
    function openAccount() {
        refreshAccount();
        const u = acct;
        sheet(h('h3', { text: '🔑 My Account' }),
            h('div', { class: 'fd-code', text: u.code }),
            h('p', {}, u.active ? ['✅ ', h('b', { class: 'grad', text: u.planLabel }), u.forever ? ' — forever' : ' — until ' + fmtDate(u.expiresAt)] : (u.planLabel ? '⚠️ ' + u.planLabel + ' ended ' + fmtDate(u.expiresAt) : 'No active plan (free account)')),
            h('button', { class: 'fd-btn full', type: 'button', text: u.active ? 'Extend / Upgrade plan' : 'Buy a plan', onclick: openPlans }),
            h('div', { style: 'height:8px' }),
            h('button', { class: 'fd-btn alt full', type: 'button', text: 'Logout from this device', onclick: () => { setAcct(null); closeSheet(); } }));
    }
    function openRecover() {
        const inp = h('input', { class: 'fd-in', placeholder: 'Transaction ID / Order ID / UTR', autocomplete: 'off' });
        const m = msg();
        const go = h('button', { class: 'fd-btn full', type: 'button', text: 'Get my Access Code', onclick: async () => {
            say(m, 'Searching your payment…');
            try { showCode(await post('/api/recover', { txid: inp.value })); } catch (e) { say(m, e.message, 'err'); }
        } });
        sheet(h('h3', { text: '🧾 Forgot Access Code' }),
            h('p', { text: 'Paste your payment Transaction ID (crypto hash, UPI/UTR number or Order ID). We will find your payment and show your code.' }), inp, go, m);
    }

    /* ---------- refer & earn ---------- */
    async function openRefer() {
        if (!acct) {
            const m = msg();
            const d = await loadPlans().catch(() => ({ refPercent: 10, minWithdrawInr: 100, minWithdrawUsd: 1 }));
            return sheet(h('h3', { text: '💸 Refer & Earn' }),
                h('p', {}, 'Share your link. When a friend buys a plan, you earn ', h('b', { class: 'grad', text: d.refPercent + '%' }), ' of their plan price. Withdraw from ' + money(d.minWithdrawInr, 'inr') + ' / ' + money(d.minWithdrawUsd, 'usd') + ' in INR or crypto — paid the same day.'),
                h('button', { class: 'fd-btn full', type: 'button', text: 'Create my free referral account', onclick: async () => {
                    say(m, 'Creating…');
                    try { const r = await post('/api/account/free'); setAcct(r.user); showFree(r.user); } catch (e) { say(m, e.message, 'err'); }
                } }), m,
                h('button', { class: 'fd-link', type: 'button', text: 'I already have an Access Code', onclick: openLogin }));
        }
        await refreshAccount();
        const u = acct, d = await loadPlans().catch(() => ({ refPercent: 10, minWithdrawInr: 100, minWithdrawUsd: 1 }));
        const link = location.origin + '/?ref=' + u.refId;
        const cL = h('button', { class: 'fd-btn sm', type: 'button', text: 'Copy' }); cL.onclick = () => copyText(link, cL);
        const share = h('button', { class: 'fd-btn sm', type: 'button', text: 'Share', onclick: () => {
            const t = 'Download YouTube, Facebook, Instagram & TikTok videos free!';
            if (navigator.share) navigator.share({ title: document.title, text: t, url: link }).catch(() => {});
            else window.open('https://wa.me/?text=' + encodeURIComponent(t + ' ' + link), '_blank');
        } });
        const wCur = h('select', { class: 'fd-in' }, h('option', { value: 'inr', text: 'Withdraw INR balance (' + money(u.balInr, 'inr') + ')' }), h('option', { value: 'usd', text: 'Withdraw USD balance (' + money(u.balUsd, 'usd') + ')' }));
        const wMethod = h('select', { class: 'fd-in' }, h('option', { value: 'upi', text: 'UPI' }), h('option', { value: 'bank', text: 'Bank account' }), h('option', { value: 'crypto', text: 'Crypto (USDT address + network)' }));
        const wDest = h('input', { class: 'fd-in', placeholder: 'UPI ID / bank details / crypto address' });
        const wm = msg();
        const wBtn = h('button', { class: 'fd-btn full', type: 'button', text: 'Request withdrawal', onclick: async () => {
            say(wm, 'Sending request…');
            try { const r = await post('/api/withdraw', { code: u.code, currency: wCur.value, method: wMethod.value, dest: wDest.value }); setAcct(r.user); say(wm, '✅ Request sent. It will be paid the same day.', 'ok'); setTimeout(openRefer, 1200); }
            catch (e) { say(wm, e.message, 'err'); }
        } });
        sheet(h('h3', { text: '💸 Refer & Earn' }),
            h('p', {}, 'Earn ', h('b', { class: 'grad', text: d.refPercent + '%' }), ' of every plan your friends buy through your link.'),
            h('div', { class: 'fd-addr' }, h('code', { text: link }), cL, share),
            h('div', { class: 'fd-stat' },
                h('div', {}, h('b', { text: String(u.refCount) }), h('span', { text: 'Friends' })),
                h('div', {}, h('b', { text: money(u.balInr, 'inr') }), h('span', { text: 'INR balance' })),
                h('div', {}, h('b', { text: money(u.balUsd, 'usd') }), h('span', { text: 'USD balance' }))),
            h('h4', { text: 'Withdraw' }),
            h('p', { class: 'fd-msg', text: 'Minimum ' + money(d.minWithdrawInr, 'inr') + ' or ' + money(d.minWithdrawUsd, 'usd') + '. Requests are paid the same day.' }),
            wCur, wMethod, wDest, wBtn, wm,
            u.wdLog && u.wdLog.length ? [h('h4', { text: 'Recent withdrawals' }), h('ul', { class: 'fd-list' }, u.wdLog.slice(0, 5).map(w => h('li', { text: fmtDate(w.ts) + ' — ' + money(w.amount, w.currency) + ' — ' + w.status })))] : null,
            h('p', { class: 'fd-msg', text: 'Your account code: ' + u.code + ' (keep it safe — it is your login).' }));
    }
    function showFree(u) {
        const cB = h('button', { class: 'fd-btn full', type: 'button', text: 'Copy code' }); cB.onclick = () => copyText(u.code, cB);
        sheet(h('h3', { text: '✅ Referral account ready' }), h('p', { text: 'Save this code. It is your login for Refer & Earn on any device.' }),
            h('div', { class: 'fd-code', text: u.code }), cB, h('div', { style: 'height:8px' }),
            h('button', { class: 'fd-btn alt full', type: 'button', text: 'Open Refer & Earn', onclick: openRefer }));
    }

    /* ---------- boot ---------- */
    mountCard();
    refreshAccount();
    handleReturn();
    const pu = LS.get('fd_pending_usd');
    if (pu && !new URLSearchParams(location.search).get('cf_order')) {
        getJ('/api/pay/usd/status?order_id=' + encodeURIComponent(pu)).then(r => { if (r.status === 'paid') showCode(r); else if (r.status !== 'pending') LS.del('fd_pending_usd'); }).catch(() => {});
    }
    window.FDPlans = { openPlans, openLogin, openRefer };
})();
