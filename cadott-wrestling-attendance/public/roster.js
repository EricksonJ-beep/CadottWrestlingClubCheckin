// Roster module for Cadott Wrestling check-in
// The roster lives in the app's own database (Firestore, cached in localStorage).
// It is loaded by importing a CSV in Coaches Corner; no public Google Sheet is read.
(function () {
    'use strict';

    const ATHLETES_KEY = 'athletesData';

    // Roster-only Google Sheet (last name, first name, grade) that mirrors the
    // registration Form. The registration sheet itself stays private.
    const ROSTER_SHEET_ID = '169Z3Egb-BkzVg1F1FzXeNTZOfhYwY5DCPuPH4kSyim0';
    const ROSTER_SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + ROSTER_SHEET_ID + '/gviz/tq?tqx=out:csv&headers=1';
    const LAST_SYNC_KEY = 'rosterLastSyncV1';
    const AUTO_SYNC_EVERY_MS = 5 * 60 * 1000;

    // Practice groups, in display order
    const GROUPS = [
        { id: '4k', label: '4K', title: '4K' },
        { id: 'k-1', label: 'K-1st', title: 'Kindergarten-1st Grade' },
        { id: '2-3', label: '2nd-3rd', title: '2nd-3rd Grade' },
        { id: '4-5', label: '4th-5th', title: '4th-5th Grade' }
    ];

    // Tidy a name: trim, collapse spaces, and fix names typed in all lower/upper case.
    function cleanName(value) {
        let s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
        if (!s) return '';
        const letters = s.replace(/[^A-Za-z]/g, '');
        if (letters && (letters === letters.toLowerCase() || (letters.length > 2 && letters === letters.toUpperCase()))) {
            s = s.toLowerCase().replace(/(^|[\s\-'])([a-z])/g, (m, pre, ch) => pre + ch.toUpperCase());
        }
        return s;
    }

    // Normalize grade text ("1st Grade", "first", "Kindergarten", "4k") to 4K, K, 1st..12th
    function normalizeGrade(value) {
        const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim().toLowerCase();
        if (!s) return '';
        if (s.startsWith('4k') || s.startsWith('pre')) return '4K';
        if (s === 'k' || s === '5k' || s.startsWith('kinder')) return 'K';
        const words = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8 };
        let n = null;
        const m = s.match(/^(\d{1,2})/);
        if (m) n = parseInt(m[1], 10);
        else for (const w in words) { if (s.startsWith(w)) { n = words[w]; break; } }
        if (n === null) return String(value).trim();
        const suffix = n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th';
        return n + suffix;
    }

    function gradeOrder(grade) {
        const g = normalizeGrade(grade);
        if (g === '4K') return -1;
        if (g === 'K') return 0;
        const n = parseInt(g, 10);
        return isNaN(n) ? 999 : n;
    }

    function gradeGroup(grade) {
        const n = gradeOrder(grade);
        if (n < 0) return '4k';
        if (n <= 1) return 'k-1';
        if (n <= 3) return '2-3';
        if (n <= 5) return '4-5';
        return 'all';
    }

    function gradeLabel(grade) {
        const g = normalizeGrade(grade);
        if (g === '4K') return '4K';
        if (g === 'K') return 'Kindergarten';
        return g ? g + ' Grade' : '';
    }

    function key(a) {
        const ln = (a.lastName || '').toString().trim().toLowerCase();
        const fn = (a.firstName || '').toString().trim().toLowerCase();
        const gr = (a.grade || '').toString().trim().toLowerCase();
        return ln + '|' + fn + '|' + gr;
    }

    // Clean a list of athletes: tidy fields, drop blanks and repeats, assign ids and groups.
    function prepare(list) {
        const seen = new Set();
        const out = [];
        (Array.isArray(list) ? list : []).forEach(raw => {
            if (!raw) return;
            const a = {
                firstName: cleanName(raw.firstName),
                lastName: cleanName(raw.lastName),
                grade: normalizeGrade(raw.grade)
            };
            if (!a.firstName || !a.lastName || !a.grade) return;
            const k = key(a);
            if (seen.has(k)) return;
            seen.add(k);
            a.id = out.length + 1;
            a.gradeGroup = gradeGroup(a.grade);
            a.weight = raw.weight || null;
            a.usaMembership = !!raw.usaMembership;
            a.manual = !!raw.manual; // added by a coach, not from the registration Form
            a.checkedIn = false;
            out.push(a);
        });
        return out;
    }

    function sortByGradeThenName(list) {
        return list.slice().sort((a, b) => {
            const g = gradeOrder(a.grade) - gradeOrder(b.grade);
            if (g !== 0) return g;
            const l = a.lastName.localeCompare(b.lastName);
            return l !== 0 ? l : a.firstName.localeCompare(b.firstName);
        });
    }

    function load() {
        try { return prepare(JSON.parse(localStorage.getItem(ATHLETES_KEY) || '[]')); }
        catch (_) { return []; }
    }

    // Wait briefly for the database connection (it starts a moment after page load).
    function waitForSync(ms) {
        return new Promise(resolve => {
            const start = Date.now();
            (function check() {
                if (window.firebaseSync && window.firebaseSync.isReady()) return resolve(true);
                if (Date.now() - start >= ms) return resolve(false);
                setTimeout(check, 200);
            })();
        });
    }

    // Save the roster on this device and push it to every other device.
    // Resolves to { athletes, synced }; synced is false if only this device was updated.
    async function save(list) {
        const clean = prepare(list).map(a => ({
            id: a.id, firstName: a.firstName, lastName: a.lastName, grade: a.grade,
            gradeGroup: a.gradeGroup, weight: a.weight, usaMembership: a.usaMembership, manual: a.manual
        }));
        try { localStorage.setItem(ATHLETES_KEY, JSON.stringify(clean)); } catch (_) {}
        const synced = await waitForSync(5000);
        if (synced) await window.firebaseSync.saveAthletes(clean);
        window.dispatchEvent(new CustomEvent('roster-changed', { detail: clean }));
        return { athletes: clean, synced };
    }

    // ---- CSV import ----
    function parseCSVRows(text) {
        const rows = [];
        let row = [], cur = '', inQuotes = false;
        const s = String(text || '').replace(/^﻿/, '');
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (inQuotes) {
                if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else inQuotes = false; }
                else cur += c;
            } else if (c === '"') inQuotes = true;
            else if (c === ',') { row.push(cur); cur = ''; }
            else if (c === '\n' || c === '\r') {
                if (c === '\r' && s[i + 1] === '\n') i++;
                row.push(cur); cur = '';
                if (row.some(v => v.trim() !== '')) rows.push(row);
                row = [];
            } else cur += c;
        }
        row.push(cur);
        if (row.some(v => v.trim() !== '')) rows.push(row);
        return rows;
    }

    // Reads a roster CSV. Columns are found by their header names ("Last Name",
    // "First Name", "Grade"), so a full Google Form export also works; only those
    // three columns are ever kept.
    function parseCSV(text) {
        const rows = parseCSVRows(text);
        if (rows.length === 0) return [];
        const header = rows[0].map(h => h.toLowerCase());
        let iLast = header.findIndex(h => h.includes('last') && !h.includes('parent') && !h.includes('guardian'));
        let iFirst = header.findIndex(h => h.includes('first') && !h.includes('parent') && !h.includes('guardian'));
        let iGrade = header.findIndex(h => h.includes('grade'));
        let start = 1;
        if (iLast < 0 || iFirst < 0 || iGrade < 0) {
            // No recognizable header: assume Last, First, Grade in the first three columns
            iLast = 0; iFirst = 1; iGrade = 2; start = 0;
        }
        const list = [];
        for (let r = start; r < rows.length; r++) {
            list.push({ lastName: rows[r][iLast], firstName: rows[r][iFirst], grade: rows[r][iGrade] });
        }
        return prepare(list);
    }

    // Carry USA Wrestling membership flags from the current roster onto a new list.
    function carryMemberships(newList, oldList) {
        const members = new Set(oldList.filter(a => a.usaMembership).map(key));
        newList.forEach(a => { if (members.has(key(a))) a.usaMembership = true; });
        return newList;
    }

    // ---- Live sync from the registration Form ----
    function lastSync() {
        try { return JSON.parse(localStorage.getItem(LAST_SYNC_KEY) || 'null'); } catch (_) { return null; }
    }
    function noteSync(info) {
        try { localStorage.setItem(LAST_SYNC_KEY, JSON.stringify(info)); } catch (_) {}
        window.dispatchEvent(new CustomEvent('roster-sync', { detail: info }));
        return info;
    }

    // Pull the current registrations and make the roster match them.
    // Wrestlers a coach added by hand are kept; USA memberships are carried over.
    // Nothing is changed if the sheet can't be read or comes back empty.
    async function syncFromSheet(options) {
        const force = !!(options && options.force);
        let incoming = [];
        try {
            const res = await fetch(ROSTER_SHEET_URL, { cache: 'no-store' });
            const type = res.headers.get('content-type') || '';
            if (!res.ok || type.indexOf('csv') === -1) throw new Error('Roster sheet is not readable');
            incoming = parseCSV(await res.text());
        } catch (e) {
            return noteSync({ ok: false, at: Date.now(), reason: 'unreachable' });
        }
        if (incoming.length === 0) return noteSync({ ok: false, at: Date.now(), reason: 'empty' });

        const existing = load();
        const fromForm = existing.filter(a => !a.manual);
        if (!force && fromForm.length > 0 && incoming.length < fromForm.length * 0.7) {
            // A big drop usually means the sheet is mid-edit; wait for a coach to confirm
            return noteSync({ ok: false, at: Date.now(), reason: 'shrunk', count: incoming.length });
        }
        const incomingKeys = new Set(incoming.map(key));
        const existingKeys = new Set(existing.map(key));
        const added = incoming.filter(a => !existingKeys.has(key(a))).length;
        const removed = fromForm.filter(a => !incomingKeys.has(key(a))).length;
        let synced = true;
        if (added || removed) {
            const keepManual = existing.filter(a => a.manual && !incomingKeys.has(key(a)));
            const result = await save(carryMemberships(incoming, existing).concat(keepManual));
            synced = result.synced;
        }
        return noteSync({ ok: true, at: Date.now(), count: incoming.length, added, removed, synced });
    }

    // Sync on page load (at most every few minutes per device). Waits for the
    // database to deliver the current roster first so nothing gets overwritten.
    function autoSync() {
        const last = lastSync();
        if (last && last.ok && Date.now() - last.at < AUTO_SYNC_EVERY_MS) return;
        let started = false;
        const start = () => { if (started) return; started = true; syncFromSheet(); };
        window.addEventListener('firebase-athletes-updated', start, { once: true });
        setTimeout(start, 8000);
    }

    window.Roster = {
        GROUPS, lastSync, syncFromSheet, autoSync,
        cleanName, normalizeGrade, gradeOrder, gradeGroup, gradeLabel, key,
        prepare, sortByGradeThenName, load, save, parseCSV, carryMemberships
    };
})();
