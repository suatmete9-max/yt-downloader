/* admin-pay.js - admin panel: plans & payments, access codes, orders, withdrawals.
   admin.html ke api() helper ko use karta hai (login ke baad initPayAdmin() call hota hai). */
(function () {
    'use strict';
    const h = (tag, props, ...kids) => {
        const e = document.createElement(tag);
        Object.entries(props || {}).forEach(([k, v]) => {
            if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
            else if (k.startsWith('on')) e[k] = v; else if (v !== false && v != null) e.setAttribute(k, v);
        });
        kids.flat().forEach(c => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); });
        return e;
    };
    const fmt = ms => ms ? new Date(ms).toLocaleString() : '-';
    const day = ms => ms ? new Date(ms).toISOString().slice(0, 10) : '';
    const copy = async (t, b) => { try { await navigator.clipboard.writeText(t); if (b) { const o = b.textContent; b.textContent = '✓'; setTimeout(() => b.textContent = o, 1200); } } catch (e) { prompt('Copy:', t); } };
    let api, host, pay = null, plansForSelect = [];

    function card(title, ...kids) { return h('div', { class: 'card' }, h('h2', { text: title }), kids); }
    function note(el, text, ok) { el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = text; }
    const lbl = t => h('label', { text: t });

    /* ---------------- Plans & payment settings ---------------- */
    function buildPay(d) {
        pay = d.pay;
        const box = h('div');
        if (d.storage !== 'firestore') box.append(h('div', { class: 'msg err', style: 'background:#fef2f2;padding:10px;border-radius:10px;margin-bottom:10px', text: '⚠ Permanent storage set nahi hai! Render par FIREBASE_SERVICE_ACCOUNT add karo, warna server restart par saare access codes, orders aur balances ud jayenge.' }));
        box.append(h('div', { class: 'msg ' + (d.cashfree.ready ? 'ok' : 'err'), text: d.cashfree.ready ? '✅ Cashfree connected (' + d.cashfree.env + ')' : '⚠ Cashfree keys missing: Render me CASHFREE_APP_ID aur CASHFREE_SECRET_KEY add karo.' }));
        if (pay.networks.some(n => n.chain === 'bep20' && n.enabled) && !d.keys.etherscan) box.append(h('div', { class: 'msg err', text: '⚠ BEP20 auto-verify ke liye ETHERSCAN_API_KEY env chahiye.' }));

        const inr = h('input', { type: 'checkbox' }); inr.checked = pay.cashfreeEnabled;
        const rec = h('input', { type: 'checkbox' }); rec.checked = pay.recoverEnabled;
        const refP = h('input', { type: 'number', value: pay.refPercent, step: '0.5' });
        const minI = h('input', { type: 'number', value: pay.minWithdrawInr });
        const minU = h('input', { type: 'number', value: pay.minWithdrawUsd, step: '0.1' });
        box.append(
            h('div', { class: 'row' }, inr, h('span', { text: 'INR payment (Cashfree) ON' })),
            h('div', { class: 'row' }, rec, h('span', { text: '"Forgot code" (Transaction ID se code wapas) ON' })),
            lbl('Referral commission (%)'), refP, lbl('Minimum withdrawal INR (₹)'), minI, lbl('Minimum withdrawal USD ($)'), minU);

        box.append(h('h2', { text: '💎 Plans', style: 'margin-top:16px' }));
        const planRows = h('div');
        const addPlan = p => {
            const r = h('div', { class: 'kw', 'data-plan': '1' });
            const f = (ph, v, type, w) => h('input', { type: type || 'text', value: v, placeholder: ph, title: ph, style: 'width:' + (w || '100%') + ';margin:2px 0;padding:8px;border:1px solid #cbd5e1;border-radius:8px' });
            const id = f('id', p.id), lab = f('Name (e.g. 1 Month)', p.label), days = f('Days (0 = forever)', p.days, 'number'), pi = f('INR ₹', p.inr, 'number'), pu = f('USD $', p.usd, 'number');
            pu.step = '0.01';
            const en = h('input', { type: 'checkbox' }); en.checked = p.enabled !== false;
            r.append(h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:6px' }, lab, id, days, pi, pu, h('label', { class: 'row', style: 'margin:0' }, en, h('span', { text: 'ON' }))),
                h('button', { class: 'alt', type: 'button', text: '🗑 Remove', style: 'margin-top:6px;padding:7px 10px', onclick: () => r.remove() }));
            r._get = () => ({ id: id.value, label: lab.value, days: Number(days.value), inr: Number(pi.value), usd: Number(pu.value), enabled: en.checked });
            planRows.append(r);
        };
        pay.plans.forEach(addPlan);
        box.append(planRows, h('button', { class: 'alt', type: 'button', text: '＋ Add plan', style: 'margin-top:8px', onclick: () => addPlan({ id: 'p' + (planRows.children.length + 1), label: 'New plan', days: 30, inr: 99, usd: 1.99, enabled: true }) }));

        box.append(h('h2', { text: '$ USD / Crypto networks', style: 'margin-top:16px' }));
        const netRows = h('div');
        const addNet = n => {
            const r = h('div', { class: 'kw' });
            const nm = h('input', { type: 'text', value: n.name, placeholder: 'Name (USDT TRC20)' });
            const id = h('input', { type: 'text', value: n.id, placeholder: 'id (trc20)' });
            const ch = h('select', {}, ...[['trc20', 'TRC20 (auto-verify)'], ['bep20', 'BEP20 (auto-verify, needs Etherscan key)'], ['manual', 'Other / manual approve']].map(([v, t]) => h('option', { value: v, text: t, selected: n.chain === v ? 'selected' : null })));
            const ad = h('input', { type: 'text', value: n.address, placeholder: 'Wallet address' });
            const en = h('input', { type: 'checkbox' }); en.checked = !!n.enabled;
            let qr = n.qr || '';
            const img = h('img', { style: 'max-width:130px;display:' + (qr ? 'block' : 'none') + ';margin:6px 0;border-radius:8px' }); if (qr) img.src = qr;
            const file = h('input', { type: 'file', accept: 'image/*', onchange: async () => {
                const f = file.files[0]; if (!f) return;
                const bmp = await createImageBitmap(f); const sc = Math.min(1, 420 / Math.max(bmp.width, bmp.height));
                const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * sc); cv.height = Math.round(bmp.height * sc);
                cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
                qr = cv.toDataURL('image/png'); img.src = qr; img.style.display = 'block';
            } });
            r.append(lbl('Name'), nm, lbl('Network type'), ch, lbl('Wallet address'), ad, lbl('QR code photo'), file, img,
                h('button', { class: 'alt', type: 'button', text: 'Remove QR', style: 'padding:6px 10px', onclick: () => { qr = ''; img.style.display = 'none'; } }),
                h('div', { class: 'row' }, en, h('span', { text: 'ON (users ko dikhao)' })),
                h('button', { class: 'alt', type: 'button', text: '🗑 Remove network', style: 'padding:7px 10px', onclick: () => r.remove() }));
            r._get = () => ({ id: id.value || nm.value, name: nm.value, chain: ch.value, address: ad.value.trim(), qr, enabled: en.checked });
            netRows.append(r);
        };
        pay.networks.forEach(addNet);
        box.append(netRows, h('button', { class: 'alt', type: 'button', text: '＋ Add network', style: 'margin-top:8px', onclick: () => addNet({ id: 'net' + (netRows.children.length + 1), name: 'USDT (TRC20)', chain: 'trc20', address: '', qr: '', enabled: true }) }));

        const m = h('div', { class: 'msg' });
        box.append(h('div', { style: 'margin-top:14px' }, h('button', { type: 'button', text: '💾 Save plans & payments', onclick: async () => {
            note(m, 'Saving…', true);
            try {
                const r = await api('/api/admin/pay', { method: 'PUT', body: JSON.stringify({
                    cashfreeEnabled: inr.checked, recoverEnabled: rec.checked, refPercent: Number(refP.value), minWithdrawInr: Number(minI.value), minWithdrawUsd: Number(minU.value),
                    plans: [...planRows.children].map(x => x._get()), networks: [...netRows.children].map(x => x._get())
                }) });
                pay = r.pay; plansForSelect = pay.plans; note(m, '✅ Saved', true);
            } catch (e) { note(m, e.message, false); }
        } })), m);
        return card('💎 Plans & Payments', box);
    }

    /* ---------------- Access codes ---------------- */
    function buildCodes() {
        const out = h('div'), made = h('div'), msg = h('div', { class: 'msg' });
        const sel = h('select', {}, ...plansForSelect.map(p => h('option', { value: p.id, text: p.label + (p.days ? ' (' + p.days + ' days)' : ' (forever)') })), h('option', { value: 'custom', text: 'Custom days…' }), h('option', { value: 'none', text: 'No plan (free account)' }));
        const days = h('input', { type: 'number', value: 30, placeholder: 'Days' });
        const forever = h('input', { type: 'checkbox' });
        const cnt = h('input', { type: 'number', value: 1, min: 1, max: 50 });
        const nm = h('input', { type: 'text', placeholder: 'Name / note (optional)' });
        const q = h('input', { type: 'text', placeholder: '🔎 Search code / name / plan' });
        const toggle = () => { days.parentElement.style.display = sel.value === 'custom' ? '' : 'none'; };
        sel.onchange = toggle;
        const gen = h('div', {}, lbl('Naya access code banao'), sel,
            h('div', { style: 'display:none' }, lbl('Days'), days, h('label', { class: 'row' }, forever, h('span', { text: 'Forever' }))),
            lbl('Kitne codes (max 50)'), cnt, nm,
            h('div', { style: 'margin-top:8px' }, h('button', { type: 'button', text: '＋ Generate', onclick: async () => {
                note(msg, 'Creating…', true);
                try {
                    const r = await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ planId: sel.value === 'none' ? '' : sel.value, days: Number(days.value), forever: forever.checked, count: Number(cnt.value), name: nm.value }) });
                    made.replaceChildren(h('div', { class: 'msg ok', text: '✅ Naye codes:' }), ...r.users.map(u => h('div', { class: 'kw' }, h('b', { text: u.code }), ' ', h('button', { class: 'alt', type: 'button', text: 'Copy', style: 'padding:4px 8px', onclick: ev => copy(u.code, ev.target) }))));
                    note(msg, '', true); load();
                } catch (e) { note(msg, e.message, false); }
            } })), msg, made);
        async function load() {
            try {
                const r = await api('/api/admin/users?q=' + encodeURIComponent(q.value));
                out.replaceChildren(h('div', { class: 'msg', text: 'Total: ' + r.total + (r.total > r.users.length ? ' (pehle ' + r.users.length + ' dikh rahe)' : '') }), ...r.users.map(row));
            } catch (e) { out.replaceChildren(h('div', { class: 'msg err', text: e.message })); }
        }
        function row(u) {
            const b = h('div', { class: 'kw' });
            const head = h('div', {}, h('b', { text: u.code }), ' ', h('button', { class: 'alt', type: 'button', text: 'Copy', style: 'padding:3px 8px', onclick: ev => copy(u.code, ev.target) }));
            const info = h('div', { style: 'font-size:12px;color:#64748b;margin:3px 0', text: [u.name, u.planLabel || 'no plan', u.forever ? 'forever' : (u.expiresAt ? 'till ' + day(u.expiresAt) : ''), u.active ? 'ACTIVE' : 'inactive', u.disabled ? 'DISABLED' : '', 'refs ' + (u.refCount || 0), '₹' + (u.balInr || 0) + ' / $' + (u.balUsd || 0), u.source].filter(Boolean).join(' • ') });
            const edit = h('div', { style: 'display:none;margin-top:6px' });
            const eName = h('input', { type: 'text', value: u.name || '', placeholder: 'Name' });
            const eExp = h('input', { type: 'date', value: day(u.expiresAt) });
            const eFor = h('input', { type: 'checkbox' }); eFor.checked = !!u.forever;
            const eDis = h('input', { type: 'checkbox' }); eDis.checked = !!u.disabled;
            const eBi = h('input', { type: 'number', value: u.balInr || 0 }), eBu = h('input', { type: 'number', value: u.balUsd || 0, step: '0.001' });
            const eMsg = h('div', { class: 'msg' });
            edit.append(lbl('Name'), eName, lbl('Expiry date'), eExp, h('label', { class: 'row' }, eFor, h('span', { text: 'Forever' })), h('label', { class: 'row' }, eDis, h('span', { text: 'Block this code' })), lbl('Referral balance ₹'), eBi, lbl('Referral balance $'), eBu,
                h('button', { type: 'button', text: '💾 Save', onclick: async () => {
                    try {
                        await api('/api/admin/users/' + encodeURIComponent(u.code), { method: 'PUT', body: JSON.stringify({ name: eName.value, forever: eFor.checked, disabled: eDis.checked, expiresAt: eExp.value ? new Date(eExp.value + 'T23:59:59').getTime() : 0, balInr: Number(eBi.value), balUsd: Number(eBu.value) }) });
                        load();
                    } catch (e) { note(eMsg, e.message, false); }
                } }), eMsg);
            b.append(head, info, h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                h('button', { class: 'alt', type: 'button', text: '✏ Edit', style: 'padding:6px 10px', onclick: () => edit.style.display = edit.style.display ? '' : 'none' }),
                ...[30, 90, 365].map(n => h('button', { class: 'alt', type: 'button', text: '+' + n + 'd', style: 'padding:6px 10px', onclick: async () => { await api('/api/admin/users/' + encodeURIComponent(u.code), { method: 'PUT', body: JSON.stringify({ addDays: n }) }); load(); } })),
                h('button', { class: 'alt', type: 'button', text: '🗑 Delete', style: 'padding:6px 10px;color:#b91c1c', onclick: async () => { if (!confirm('Delete ' + u.code + '?')) return; await api('/api/admin/users/' + encodeURIComponent(u.code), { method: 'DELETE' }); load(); } })), edit);
            return b;
        }
        q.oninput = () => { clearTimeout(q._t); q._t = setTimeout(load, 300); };
        setTimeout(() => { toggle(); load(); }, 0);
        return card('🔑 Access Codes', gen, h('div', { style: 'margin-top:14px' }, q), out);
    }

    /* ---------------- Orders ---------------- */
    function buildOrders() {
        const out = h('div'), msg = h('div', { class: 'msg' });
        async function load() {
            try {
                const r = await api('/api/admin/orders');
                out.replaceChildren(...r.orders.slice(0, 100).map(o => {
                    const amt = (o.currency === 'INR' ? '₹' : '$') + o.amount;
                    const b = h('div', { class: 'kw' }, h('b', { text: amt + ' • ' + o.planLabel + ' • ' + o.status.toUpperCase() }),
                        h('div', { style: 'font-size:12px;color:#64748b', text: [o.id, o.kind === 'usd' ? o.network : 'Cashfree', fmt(o.createdAt), o.txid && 'tx ' + o.txid, o.utr && 'UTR ' + o.utr, o.userCode && 'code ' + o.userCode, o.commission && 'ref ₹/$' + o.commission].filter(Boolean).join(' • ') }));
                    if (o.status === 'pending' || o.status === 'expired' || o.status === 'failed') {
                        b.append(h('button', { type: 'button', text: '✔ Approve (code do)', style: 'padding:6px 10px;margin-right:6px', onclick: async () => { if (!confirm('Payment mil gaya? Code ban jayega.')) return; try { await api('/api/admin/orders/' + o.id + '/approve', { method: 'POST', body: '{}' }); load(); } catch (e) { note(msg, e.message, false); } } }),
                            h('button', { class: 'alt', type: 'button', text: '✖ Reject', style: 'padding:6px 10px', onclick: async () => { await api('/api/admin/orders/' + o.id + '/reject', { method: 'POST', body: '{}' }); load(); } }));
                    }
                    return b;
                }), r.orders.length ? null : h('div', { class: 'msg', text: 'Abhi koi order nahi.' }));
            } catch (e) { note(msg, e.message, false); }
        }
        setTimeout(load, 0);
        return card('🧾 Orders', h('button', { class: 'alt', type: 'button', text: '↻ Refresh', onclick: load }), msg, out);
    }

    /* ---------------- Withdrawals ---------------- */
    function buildWithdrawals() {
        const out = h('div'), msg = h('div', { class: 'msg' });
        async function load() {
            try {
                const r = await api('/api/admin/withdrawals');
                out.replaceChildren(...r.withdrawals.slice(0, 100).map(w => {
                    const b = h('div', { class: 'kw' }, h('b', { text: (w.currency === 'inr' ? '₹' : '$') + w.amount + ' • ' + w.method.toUpperCase() + ' • ' + w.status.toUpperCase() }),
                        h('div', { style: 'font-size:12px;word-break:break-all;margin:3px 0' }, w.dest, ' ', h('button', { class: 'alt', type: 'button', text: 'Copy', style: 'padding:3px 8px', onclick: ev => copy(w.dest, ev.target) })),
                        h('div', { style: 'font-size:12px;color:#64748b', text: fmt(w.ts) + ' • ' + w.code }));
                    if (w.status === 'pending') {
                        const act = st => async () => { if (!confirm(st === 'paid' ? 'Payment bhej diya? Paid mark karo.' : 'Reject karke balance wapas karein?')) return; try { await api('/api/admin/withdrawals/' + w.id, { method: 'POST', body: JSON.stringify({ status: st }) }); load(); } catch (e) { note(msg, e.message, false); } };
                        b.append(h('button', { type: 'button', text: '✔ Mark paid', style: 'padding:6px 10px;margin-right:6px', onclick: act('paid') }), h('button', { class: 'alt', type: 'button', text: '✖ Reject (refund)', style: 'padding:6px 10px', onclick: act('rejected') }));
                    }
                    return b;
                }), r.withdrawals.length ? null : h('div', { class: 'msg', text: 'Abhi koi withdrawal request nahi.' }));
            } catch (e) { note(msg, e.message, false); }
        }
        setTimeout(load, 0);
        return card('💸 Withdrawals (Refer & Earn)', h('button', { class: 'alt', type: 'button', text: '↻ Refresh', onclick: load }), msg, out);
    }

    /* ---------------- summary ---------------- */
    function buildSummary(s) {
        const st = (v, t) => h('div', {}, h('b', { text: String(v) }), h('span', { text: t }));
        return card('📈 Sales', h('div', { class: 'stats' }, st('₹' + s.revenueInr, 'INR revenue'), st('$' + s.revenueUsd, 'USD revenue'), st(s.paidOrders, 'Paid orders')),
            h('div', { class: 'stats', style: 'margin-top:10px' }, st(s.users, 'Accounts'), st(s.active, 'Active plans'), st(s.pendingWithdrawals, 'Pending withdrawals')));
    }

    window.initPayAdmin = async function (apiFn, mount) {
        api = apiFn; host = mount; host.replaceChildren();
        try {
            const [d, s] = await Promise.all([api('/api/admin/pay'), api('/api/admin/summary')]);
            plansForSelect = d.pay.plans;
            host.append(buildSummary(s), buildPay(d), buildCodes(), buildOrders(), buildWithdrawals());
        } catch (e) { host.append(card('Plans & Payments', h('div', { class: 'msg err', text: e.message }))); }
    };
})();
