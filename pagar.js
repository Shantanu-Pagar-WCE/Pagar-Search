(() => {
    'use strict';

    /* ---------- Config ---------- */
    const DB_URL = 'https://linkedin-7cd3e-default-rtdb.asia-southeast1.firebasedatabase.app';
    const PAGE = 60;
    const CHUNK = 1500;
    const MONTHS = {
        jan: 0,
        feb: 1,
        mar: 2,
        apr: 3,
        may: 4,
        jun: 5,
        jul: 6,
        aug: 7,
        sep: 8,
        oct: 9,
        nov: 10,
        dec: 11
    };
    const COLORS = ['#2563eb', '#0e7490', '#4f46e5', '#7c3aed', '#0369a1', '#1d4ed8', '#0f766e', '#6d28d9'];

    /* ---------- State ---------- */
    let people = [];
    let companies = [];
    let companyIndex = new Map();
    let filtered = [];
    let shown = 0;
    let pendingRows = null;

    const $ = id => document.getElementById(id);
    const el = {
        q: $('q'),
        company: $('company'),
        role: $('role'),
        location: $('location'),
        year: $('year'),
        sort: $('sort'),
        complete: $('complete'),
        hasEmail: $('hasEmail'),
        reset: $('reset'),
        list: $('companyList'),
        chips: $('topCompanies'),
        grid: $('grid'),
        count: $('count'),
        empty: $('empty'),
        more: $('more'),
        stats: $('stats'),
        dlg: $('importDialog'),
        openImport: $('openImport'),
        file: $('csvFile'),
        info: $('importInfo'),
        useLocal: $('useLocal'),
        upload: $('uploadFb'),
        prog: $('prog'),
        status: $('importStatus')
    };

    /* ---------- Helpers ---------- */
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    } [c]));
    const norm = s => String(s ?? '').toLowerCase().trim();
    const regexEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const debounce = (fn, ms) => {
        let t;
        return (...a) => {
            clearTimeout(t);
            t = setTimeout(() => fn(...a), ms);
        };
    };
    const seqNum = k => parseInt(String(k).replace(/\D+/g, ''), 10) || 0;

    function highlight(text, terms) {
        const safe = esc(text);
        if (!terms.length) return safe;
        const re = new RegExp('(' + terms.map(t => regexEsc(esc(t))).join('|') + ')', 'gi');
        return safe.replace(re, '<mark>$1</mark>');
    }

    function parseDate(s) {
        const m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/.exec((s || '').trim());
        return m ? Date.UTC(+m[3], MONTHS[m[2].toLowerCase()] ?? 0, +m[1]) : 0;
    }

    function parseCSV(text) {
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
        const rows = [];
        let row = [],
            f = '',
            q = false;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (q) {
                if (c === '"') {
                    if (text[i + 1] === '"') {
                        f += '"';
                        i++;
                    } else q = false;
                } else f += c;
            } else if (c === '"') q = true;
            else if (c === ',') {
                row.push(f);
                f = '';
            } else if (c === '\n' || c === '\r') {
                if (c === '\r' && text[i + 1] === '\n') i++;
                row.push(f);
                f = '';
                rows.push(row);
                row = [];
            } else f += c;
        }
        if (f || row.length) {
            row.push(f);
            rows.push(row);
        }
        return rows;
    }

    function csvToRecords(text) {
        const rows = parseCSV(text);
        const h = rows.findIndex(r => r[0] && r[0].trim() === 'First Name');
        if (h < 0) throw new Error('This does not look like LinkedIn\'s Connections.csv (no "First Name" column).');
        const head = rows[h].map(x => x.trim());
        const idx = n => head.indexOf(n);
        const [iF, iL, iU, iE, iC, iP, iD] = ['First Name', 'Last Name', 'URL', 'Email Address', 'Company', 'Position', 'Connected On'].map(idx);
        return rows.slice(h + 1).filter(r => r.length > 2 && (r[iF] || r[iL])).map(r => {
            const first = (r[iF] || '').trim(),
                last = (r[iL] || '').trim();
            return {
                firstName: first,
                lastName: last,
                name: (first + ' ' + last).trim(),
                url: (r[iU] || '').trim(),
                email: (r[iE] || '').trim(),
                company: (r[iC] || '').trim(),
                position: (r[iP] || '').trim(),
                connectedOn: (r[iD] || '').trim(),
                connectedTs: parseDate(r[iD])
            };
        });
    }

    function buildCompanies(list) {
        const m = new Map();
        list.forEach(p => {
            if (p.company) m.set(p.company, (m.get(p.company) || 0) + 1);
        });
        return [...m].map(([name, count]) => ({
            name,
            count
        })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }

    /* ---------- Load from Firebase ---------- */
    async function loadFromFirebase() {
        el.stats.textContent = 'Loading your connections…';
        try {
            const res = await fetch(`${DB_URL}/connections.json`);
            if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ?
                'Firebase denied access. Set the database rules to allow read and write.' :
                'Firebase returned status ' + res.status);
            const data = await res.json();
            if (!data) return showNoData();
            const list = Object.keys(data).sort((a, b) => seqNum(a) - seqNum(b)).map(k => data[k]);
            setPeople(list);
        } catch (e) {
            showError(e.message || String(e));
        }
    }

    function setPeople(list) {
        people = list.map(p => {
            const past = Array.isArray(p.pastCompanies) ? p.pastCompanies.join(', ') : (p.pastCompanies || '');
            return {
                ...p,
                past,
                _name: norm(p.name),
                _role: norm(p.position),
                _co: norm(p.company),
                _loc: norm(p.location),
                year: p.connectedTs ? new Date(p.connectedTs).getUTCFullYear() : 0
            };
        });
        companies = buildCompanies(people);
        companyIndex = new Map(companies.map(c => [norm(c.name), c.name]));
        const years = [...new Set(people.map(p => p.year).filter(Boolean))].sort((a, b) => b - a);
        el.year.innerHTML = '<option value="">Any year</option>' + years.map(y => `<option>${y}</option>`).join('');
        el.stats.textContent = `${people.length.toLocaleString()} connections · ${companies.length.toLocaleString()} companies`;
        renderChips();
        apply();
    }

    function showNoData() {
        people = [];
        filtered = [];
        el.grid.innerHTML = '';
        el.more.hidden = true;
        el.count.textContent = '';
        el.stats.textContent = 'No connections yet';
        el.empty.hidden = false;
        el.empty.innerHTML = '<strong>Your database is empty</strong>Import Connections.csv from your LinkedIn export to get started.<br><button class="btn primary" type="button" id="emptyImport">Import data</button>';
        $('emptyImport').onclick = () => el.dlg.showModal();
    }

    function showError(msg) {
        el.stats.textContent = 'Could not load connections';
        el.grid.innerHTML = '';
        el.more.hidden = true;
        el.count.textContent = '';
        el.empty.hidden = false;
        el.empty.innerHTML = `<strong>Something went wrong</strong>${esc(msg)}<br><button class="btn primary" type="button" id="retry">Try again</button>`;
        $('retry').onclick = loadFromFirebase;
    }

    /* ---------- Filtering ---------- */
    function terms(s) {
        return norm(s).split(/\s+/).filter(Boolean);
    }

    function apply() {
        const qT = terms(el.q.value),
            rT = terms(el.role.value),
            lT = terms(el.location.value);
        const cRaw = norm(el.company.value);
        const exact = companyIndex.has(cRaw);
        const yr = +el.year.value || 0;
        const needDone = el.complete.checked,
            needMail = el.hasEmail.checked;

        filtered = people.filter(p => {
            if (qT.length && !qT.every(t => p._name.includes(t))) return false;
            if (rT.length && !rT.every(t => p._role.includes(t))) return false;
            if (lT.length && !lT.every(t => p._loc.includes(t))) return false;
            if (cRaw && (exact ? p._co !== cRaw : !p._co.includes(cRaw))) return false;
            if (yr && p.year !== yr) return false;
            if (needDone && (!p.company || !p.position)) return false;
            if (needMail && !p.email) return false;
            return true;
        });

        const s = el.sort.value;
        if (s === 'new') filtered.sort((a, b) => b.connectedTs - a.connectedTs);
        else if (s === 'old') filtered.sort((a, b) => (a.connectedTs || 9e15) - (b.connectedTs || 9e15));
        else if (s === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name));
        else if (s === 'company') filtered.sort((a, b) => (!a.company - !b.company) || a.company.localeCompare(b.company) || a.name.localeCompare(b.name));

        document.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', exact && norm(c.dataset.c) === cRaw));
        shown = 0;
        el.grid.innerHTML = '';
        el.count.textContent = `${filtered.length.toLocaleString()} ${filtered.length === 1 ? 'person' : 'people'}`;
        if (!filtered.length && people.length) {
            el.empty.hidden = false;
            el.empty.innerHTML = '<strong>No matches</strong>Try removing a filter or checking the spelling.';
        } else el.empty.hidden = true;
        renderMore({
            qT,
            rT,
            lT,
            cRaw,
            exact
        });
    }

    let lastHL = {
        qT: [],
        rT: [],
        lT: [],
        cRaw: '',
        exact: false
    };

    function renderMore(hl) {
        if (hl) lastHL = hl;
        const {
            qT,
            rT,
            lT,
            cRaw,
            exact
        } = lastHL;
        const slice = filtered.slice(shown, shown + PAGE);
        el.grid.insertAdjacentHTML('beforeend', slice.map(p => card(p, qT, rT, lT, !exact && cRaw ? [cRaw] : [])).join(''));
        shown += slice.length;
        el.more.hidden = shown >= filtered.length;
        el.more.textContent = `Show more (${(filtered.length - shown).toLocaleString()} left)`;
    }

    function initials(n) {
        const p = n.split(/\s+/).filter(Boolean);
        return ((p[0]?. [0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase() || '?';
    }

    function colorFor(n) {
        let h = 0;
        for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        return COLORS[h % COLORS.length];
    }

    function card(p, qT, rT, lT, cT) {
        const none = '<span class="none">Not listed</span>';
        const co = p.company ?
            `<button class="linkbtn" type="button" data-company="${esc(p.company)}" title="Filter by this company">${highlight(p.company, cT)}</button>` :
            none;
        const rows = [
            ['Company', co],
            ['Role', p.position ? highlight(p.position, rT) : none]
        ];
        if (p.past) rows.push(['Past', esc(p.past)]);
        if (p.location) rows.push(['Location', highlight(p.location, lT)]);
        rows.push(['Connected', esc(p.connectedOn || '—')]);
        if (p.email) rows.push(['Email', `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>`]);
        return `<article class="card">
    <div class="card-top">
      <div class="avatar" style="background:${colorFor(p.name)}" aria-hidden="true">${esc(initials(p.name))}</div>
      <div class="who">
        <h3 class="name">${highlight(p.name, qT)}</h3>
        <p class="role">${p.position ? esc(p.position) : 'No headline'}</p>
      </div>
    </div>
    <dl class="rows">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    ${p.url ? `<div class="card-foot"><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">View on LinkedIn</a></div>` : ''}
  </article>`;
    }

    /* ---------- Company typeahead + chips ---------- */
    function renderChips() {
        el.chips.innerHTML = companies.slice(0, 10).map(c =>
            `<button class="chip" type="button" data-c="${esc(c.name)}" title="${c.count} connections">${esc(c.name.length > 26 ? c.name.slice(0, 25) + '…' : c.name)}</button>`).join('');
    }

    let active = -1;

    function showList() {
        const t = norm(el.company.value);
        const hits = (t ? companies.filter(c => norm(c.name).includes(t)) : companies).slice(0, 10);
        if (!hits.length) return hideList();
        el.list.innerHTML = hits.map((c, i) => `<li role="option" data-c="${esc(c.name)}" id="opt${i}"><span>${highlight(c.name, t ? [t] : [])}</span><span>${c.count}</span></li>`).join('');
        el.list.hidden = false;
        el.company.setAttribute('aria-expanded', 'true');
        active = -1;
    }

    function hideList() {
        el.list.hidden = true;
        el.company.setAttribute('aria-expanded', 'false');
        active = -1;
    }

    function pickCompany(name) {
        el.company.value = name;
        hideList();
        apply();
    }

    el.company.addEventListener('input', () => {
        showList();
        debouncedApply();
    });
    el.company.addEventListener('focus', showList);
    el.company.addEventListener('keydown', e => {
        const items = [...el.list.children];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (el.list.hidden) showList();
            e.preventDefault();
            active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items.forEach((li, i) => li.setAttribute('aria-selected', i === active));
            items[active]?.scrollIntoView({
                block: 'nearest'
            });
        } else if (e.key === 'Enter' && active >= 0) {
            e.preventDefault();
            pickCompany(items[active].dataset.c);
        } else if (e.key === 'Escape') hideList();
    });
    el.list.addEventListener('mousedown', e => {
        const li = e.target.closest('li');
        if (li) {
            e.preventDefault();
            pickCompany(li.dataset.c);
        }
    });
    document.addEventListener('click', e => {
        if (!e.target.closest('.combo')) hideList();
    });

    el.chips.addEventListener('click', e => {
        const c = e.target.closest('.chip');
        if (!c) return;
        el.company.value = norm(el.company.value) === norm(c.dataset.c) ? '' : c.dataset.c;
        apply();
    });
    el.grid.addEventListener('click', e => {
        const b = e.target.closest('[data-company]');
        if (!b) return;
        el.company.value = b.dataset.company;
        apply();
        window.scrollTo({
            top: 0,
            behavior: 'smooth'
        });
    });

    /* ---------- Wiring ---------- */
    const debouncedApply = debounce(apply, 140);
    [el.q, el.role, el.location].forEach(i => i.addEventListener('input', debouncedApply));
    [el.year, el.sort, el.complete, el.hasEmail].forEach(i => i.addEventListener('change', apply));
    el.more.addEventListener('click', () => renderMore());
    el.reset.addEventListener('click', () => {
        [el.q, el.company, el.role, el.location].forEach(i => i.value = '');
        el.year.value = '';
        el.sort.value = 'new';
        el.complete.checked = el.hasEmail.checked = false;
        apply();
    });

    /* ---------- Import ---------- */
    function setStatus(msg, err) {
        el.status.textContent = msg;
        el.status.classList.toggle('err', !!err);
    }

    el.openImport.addEventListener('click', () => el.dlg.showModal());
    el.file.addEventListener('change', async () => {
        pendingRows = null;
        el.useLocal.disabled = el.upload.disabled = true;
        setStatus('');
        const f = el.file.files[0];
        if (!f) return;
        try {
            pendingRows = csvToRecords(await f.text());
            const cos = buildCompanies(pendingRows).length;
            el.info.textContent = `Found ${pendingRows.length.toLocaleString()} connections and ${cos.toLocaleString()} companies.`;
            el.useLocal.disabled = el.upload.disabled = !pendingRows.length;
        } catch (e) {
            el.info.textContent = '';
            setStatus(e.message, true);
        }
    });

    el.useLocal.addEventListener('click', () => {
        if (!pendingRows) return;
        setPeople(pendingRows);
        el.dlg.close();
    });

    async function fb(path, method, body) {
        const res = await fetch(`${DB_URL}/${path}.json`, {
            method,
            body: body ? JSON.stringify(body) : undefined
        });
        if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ?
            'Firebase denied the write. Set the database rules to allow read and write, then try again.' :
            'Firebase returned status ' + res.status);
    }

    el.upload.addEventListener('click', async () => {
        if (!pendingRows) return;
        const rows = pendingRows,
            cos = buildCompanies(rows);
        el.upload.disabled = el.useLocal.disabled = el.file.disabled = true;
        el.prog.hidden = false;
        el.prog.value = 0;
        setStatus('Clearing old data…');
        try {
            await fb('connections', 'DELETE');
            await fb('companies', 'DELETE');
            for (let i = 0; i < rows.length; i += CHUNK) {
                const part = {};
                rows.slice(i, i + CHUNK).forEach((r, j) => {
                    part['connection' + (i + j + 1)] = r;
                });
                await fb('connections', 'PATCH', part);
                const done = Math.min(i + CHUNK, rows.length);
                el.prog.value = Math.round(done / (rows.length + 1) * 100);
                setStatus(`Uploaded ${done.toLocaleString()} of ${rows.length.toLocaleString()} connections…`);
            }
            const cObj = {};
            cos.forEach((c, i) => {
                cObj['company' + (i + 1)] = c;
            });
            await fb('companies', 'PATCH', cObj);
            el.prog.value = 100;
            setStatus('Done. Reloading from Firebase…');
            await loadFromFirebase();
            el.dlg.close();
        } catch (e) {
            setStatus(e.message || String(e), true);
        } finally {
            el.file.disabled = false;
            el.upload.disabled = el.useLocal.disabled = false;
            el.prog.hidden = true;
        }
    });

    /* ---------- Auth gate ---------- */
    const SESSION = 'ne_session';
    const PBKDF2_ITER = 150000;
    const A = id => document.getElementById(id);
    const enc = new TextEncoder();
    const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
    const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    const emailKey = e => btoa(unescape(encodeURIComponent(e))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    async function hashPassword(pw, saltB64, iter) {
        const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({
            name: 'PBKDF2',
            hash: 'SHA-256',
            salt: fromB64(saltB64),
            iterations: iter
        }, key, 256);
        return toB64(bits);
    }

    async function api(path, method = 'GET', body, headers = {}, query = '') {
        const res = await fetch(`${DB_URL}/${path}.json${query}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (res.status === 401 || res.status === 403) throw new Error('Firebase denied access. Set the database rules to allow read and write.');
        return res;
    }

    function showTab(which) {
        const login = which === 'login';
        A('loginForm').hidden = !login;
        A('signupForm').hidden = login;
        A('tabLogin').classList.toggle('on', login);
        A('tabSignup').classList.toggle('on', !login);
        A('tabLogin').setAttribute('aria-selected', login);
        A('tabSignup').setAttribute('aria-selected', !login);
        A('liMsg').textContent = A('suMsg').textContent = '';
    }
    A('tabLogin').onclick = () => showTab('login');
    A('tabSignup').onclick = () => showTab('signup');
    document.querySelectorAll('[data-eye]').forEach(b => b.addEventListener('click', () => {
        const i = A(b.dataset.eye);
        const show = i.type === 'password';
        i.type = show ? 'text' : 'password';
        b.textContent = show ? 'Hide' : 'Show';
    }));

    function enterApp(user) {
        localStorage.setItem(SESSION, JSON.stringify({
            key: user.key,
            email: user.email
        }));
        A('meName').textContent = user.name;
        A('auth').hidden = true;
        A('app').hidden = false;
        document.body.classList.remove('locked');
        loadFromFirebase();
    }

    A('logout').addEventListener('click', () => {
        localStorage.removeItem(SESSION);
        location.reload();
    });

    /* Sign up */
    A('signupForm').addEventListener('submit', async e => {
        e.preventDefault();
        const msg = A('suMsg'),
            btn = A('suBtn');
        const v = {
            name: A('suName').value.trim().replace(/\s+/g, ' '),
            email: norm(A('suEmail').value),
            phone: A('suPhone').value.trim(),
            college: A('suCollege').value.trim(),
            company: A('suCompany').value.trim(),
            pass: A('suPass').value,
            pass2: A('suPass2').value
        };
        const digits = v.phone.replace(/\D/g, '');
        let err = '';
        if (v.name.length < 2) err = 'Enter your full name.';
        else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) err = 'Enter a valid email address.';
        else if (!/^\+?[0-9\s-]+$/.test(v.phone) || digits.length < 7 || digits.length > 15) err = 'Enter a valid phone number (7 to 15 digits).';
        else if (!v.college) err = 'Enter your college.';
        else if (!v.company) err = 'Enter your company, or “Student”.';
        else if (v.pass.length < 8) err = 'Password must be at least 8 characters.';
        else if (v.pass !== v.pass2) err = 'The two passwords do not match.';
        msg.classList.remove('ok');
        if (err) {
            msg.textContent = err;
            return;
        }
        if (!window.crypto?.subtle) {
            msg.textContent = 'This page must be opened over https or localhost to create accounts.';
            return;
        }

        btn.disabled = true;
        msg.textContent = 'Creating your account…';
        try {
            const ek = emailKey(v.email);
            const existing = await (await api('userEmails/' + ek)).json();
            if (existing) {
                msg.textContent = 'An account with this email already exists. Sign in instead.';
                return;
            }

            const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
            const record = {
                name: v.name,
                email: v.email,
                phone: v.phone,
                college: v.college,
                company: v.company,
                passwordHash: await hashPassword(v.pass, salt, PBKDF2_ITER),
                salt,
                iterations: PBKDF2_ITER,
                createdAt: new Date().toISOString()
            };

            const keys = await (await api('users', 'GET', undefined, {}, '?shallow=true')).json();
            let n = Math.max(0, ...Object.keys(keys || {}).map(seqNum)) + 1,
                key = null;
            for (let tries = 0; tries < 8; tries++, n++) {
                const r = await api('users/user' + n, 'PUT', record, {
                    'if-match': 'null_etag'
                });
                if (r.ok) {
                    key = 'user' + n;
                    break;
                }
                if (r.status !== 412) throw new Error('Could not save your account (status ' + r.status + ').');
            }
            if (!key) throw new Error('Could not save your account. Please try again.');
            await api('userEmails/' + ek, 'PUT', key);
            enterApp({
                key,
                email: v.email,
                name: v.name
            });
        } catch (ex) {
            msg.textContent = ex.message || String(ex);
        } finally {
            btn.disabled = false;
        }
    });

    /* Sign in */
    let fails = 0,
        lockUntil = 0;
    A('loginForm').addEventListener('submit', async e => {
        e.preventDefault();
        const msg = A('liMsg'),
            btn = A('liBtn');
        const email = norm(A('liEmail').value),
            pass = A('liPass').value;
        if (Date.now() < lockUntil) {
            msg.textContent = `Too many attempts. Try again in ${Math.ceil((lockUntil - Date.now()) / 1000)} seconds.`;
            return;
        }
        if (!email || !pass) {
            msg.textContent = 'Enter your email and password.';
            return;
        }
        if (!window.crypto?.subtle) {
            msg.textContent = 'This page must be opened over https or localhost to sign in.';
            return;
        }

        btn.disabled = true;
        msg.textContent = 'Signing in…';
        try {
            const key = await (await api('userEmails/' + emailKey(email))).json();
            const u = key ? await (await api('users/' + key)).json() : null;
            const ok = u && (await hashPassword(pass, u.salt, u.iterations || PBKDF2_ITER)) === u.passwordHash;
            if (!ok) {
                if (++fails >= 5) {
                    lockUntil = Date.now() + 30000;
                    fails = 0;
                    msg.textContent = 'Too many attempts. Try again in 30 seconds.';
                } else msg.textContent = 'Email or password is incorrect.';
                return;
            }
            fails = 0;
            msg.textContent = '';
            enterApp({
                key,
                email: u.email,
                name: u.name
            });
        } catch (ex) {
            msg.textContent = ex.message || String(ex);
        } finally {
            btn.disabled = false;
        }
    });

    /* Resume a saved session, otherwise stay on the login screen */
    (async () => {
        try {
            const s = JSON.parse(localStorage.getItem(SESSION) || 'null');
            if (!s || !s.key) return;
            const u = await (await api('users/' + s.key)).json();
            if (u && u.email === s.email) enterApp({
                key: s.key,
                email: u.email,
                name: u.name
            });
            else localStorage.removeItem(SESSION);
        } catch (_) {
            /* stay on login screen */ }
    })();
})();
