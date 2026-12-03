// Roster module for Cadott Wrestling check-in
// The roster lives in the app's own database (Firestore, cached in localStorage).
// It is loaded by importing a CSV in Coaches Corner; no public Google Sheet is read.
(function () {
    'use strict';

    const ATHLETES_KEY = 'athletesData';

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
        if (n <= 1) return '4k-1';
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
            gradeGroup: a.gradeGroup, weight: a.weight, usaMembership: a.usaMembership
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

    window.Roster = {
        cleanName, normalizeGrade, gradeOrder, gradeGroup, gradeLabel, key,
        prepare, sortByGradeThenName, load, save, parseCSV, carryMemberships
    };
})();
