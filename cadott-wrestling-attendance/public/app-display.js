// Main app script for displaying and managing athletes
(function() {
    let athletes = [];
    let currentFilter = 'all';
    const ATTENDANCE_STORAGE_KEY = 'attendanceRecordsV1';
    const PRACTICE_DATES_KEY = 'practiceDatesV1';
    const PRACTICE_FINALIZED_KEY = 'practiceFinalizedV1';

    function loadFinalizedMap() {
        try { return JSON.parse(localStorage.getItem(PRACTICE_FINALIZED_KEY) || '{}'); } catch (_) { return {}; }
    }
    function saveFinalizedMap(map) {
        try { localStorage.setItem(PRACTICE_FINALIZED_KEY, JSON.stringify(map)); } catch (_) {}
        // Sync to Firebase if available
        if (window.firebaseSync && window.firebaseSync.isReady()) {
            const { doc, setDoc } = window.firestoreFunctions;
            if (doc && setDoc) {
                setDoc(doc(window.db, 'attendance', 'finalized'), {
                    finalized: map,
                    lastUpdated: new Date().toISOString()
                }).catch(err => console.warn('Firebase sync error:', err));
            }
        }
    }
    function isTodayFinalized() {
        const map = loadFinalizedMap();
        const today = getTodayCentralKey();
        return !!map[today];
    }
    function setTodayFinalized(value) {
        const map = loadFinalizedMap();
        const today = getTodayCentralKey();
        if (value) map[today] = true; else delete map[today];
        saveFinalizedMap(map);
    }

    // Initialize the app
    // The roster comes from the app database (cached on this device); it is
    // imported in Coaches Corner rather than read from a Google Sheet.
    let currentSearch = '';
    let rosterWaitTimer = null;

    function setRoster(list) {
        athletes = window.Roster ? window.Roster.prepare(list) : (list || []);
        athletes.forEach(a => {
            a.checkedIn = getAttendanceForToday(buildAthleteKey(a));
        });
    }

    function init() {
        setRoster(window.Roster ? window.Roster.load() : []);
        setupEventListeners();
        if (athletes.length === 0) {
            // New device: give the database a moment to deliver the roster
            showLoading();
            rosterWaitTimer = setTimeout(() => { renderAthletes(); updateStats(); }, 6000);
        } else {
            renderAthletes();
        }
        updateStats();
        updateSubmittedBadge();
        // Keep the roster matched to the registration Form
        if (window.Roster && window.Roster.autoSync) window.Roster.autoSync();
    }

    // Show loading indicator
    function showLoading() {
        const loadingState = document.getElementById('loading-state');
        if (loadingState) loadingState.classList.remove('hidden');
    }

    // Remove duplicate simple refresh (kept enhanced refresh above)

    // Setup event listeners
    function setupEventListeners() {
        // Grade tab filtering
        const gradeTabs = document.querySelectorAll('.grade-tab');
        gradeTabs.forEach(tab => {
            tab.addEventListener('click', function() {
                gradeTabs.forEach(t => t.classList.remove('active'));
                this.classList.add('active');
                currentFilter = this.dataset.grade;
                renderAthletes();
            });
        });

        // Search functionality
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
            searchInput.addEventListener('input', function(e) {
                currentSearch = e.target.value.trim().toLowerCase();
                renderAthletes();
            });
        }

        // Export CSV button
        const exportBtn = document.getElementById('export-csv-btn');
        if (exportBtn) {
            exportBtn.addEventListener('click', exportAttendanceCSV);
        }

        // Reset attendance history button
        const resetBtn = document.getElementById('reset-attendance-btn');
        if (resetBtn) {
            resetBtn.addEventListener('click', resetAttendanceHistory);
        }
    }

    function escapeHTML(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // Render athletes to the grid
    function renderAthletes() {
        const container = document.getElementById('athlete-list');
        if (!container) return; // pages without the check-in grid (Coaches Corner)
        const loadingState = document.getElementById('loading-state');
        const emptyState = document.getElementById('empty-state');

        if (loadingState) loadingState.classList.add('hidden');

        let displayAthletes = athletes.slice();
        if (currentFilter !== 'all') {
            displayAthletes = displayAthletes.filter(a => a.gradeGroup === currentFilter);
        }
        if (currentSearch) {
            displayAthletes = displayAthletes.filter(a =>
                `${a.firstName} ${a.lastName}`.toLowerCase().includes(currentSearch));
        }

        // Show empty state if no athletes
        if (displayAthletes.length === 0) {
            container.innerHTML = '';
            if (emptyState) {
                const noRoster = athletes.length === 0;
                const t = document.getElementById('empty-title');
                const x = document.getElementById('empty-text');
                if (t) t.textContent = noRoster ? 'No Roster Loaded' : 'No Wrestlers Found';
                if (x) x.textContent = noRoster
                    ? 'A coach can import the roster in Coaches Corner.'
                    : 'Check your search or pick a different group.';
                emptyState.classList.remove('hidden');
            }
            return;
        }

        if (emptyState) emptyState.classList.add('hidden');

        // Sort by last name, then first name
        displayAthletes.sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));

        const locked = isTodayFinalized();
        const gradeLabel = g => (window.Roster ? window.Roster.gradeLabel(g) : `Grade ${g}`);
        container.innerHTML = displayAthletes.map(athlete => {
            const key = buildAthleteKey(athlete);
            const summary = getAthleteAttendanceSummary(key);
            const summaryText = summary.total > 0 ? `Season: ${summary.present}/${summary.total} (${summary.percent}%)` : '';
            const hasUSA = athlete.usaMembership || false;
            const badge = hasUSA
                ? `<img src="usa_wrestling_logo.jpg" alt="USA Wrestling member" class="usa" />`
                : `<div class="mark">${athlete.checkedIn ? '&#10003;' : ''}</div>`;
            const label = locked ? 'Submitted' : (athlete.checkedIn ? '&#10003; Checked In &middot; Undo' : 'Check In');

            return `
            <div class="athlete-card ${athlete.checkedIn ? 'checked-in' : ''} ${hasUSA ? 'usa-member' : ''}" data-id="${athlete.id}">
                <div class="who">
                    <div>
                        <h3>${escapeHTML(athlete.firstName)} ${escapeHTML(athlete.lastName)}</h3>
                        <p class="meta">${escapeHTML(gradeLabel(athlete.grade))}${athlete.weight ? ' &bull; ' + escapeHTML(athlete.weight) + ' lbs' : ''}</p>
                        ${summaryText ? `<p class="season">${summaryText}</p>` : ''}
                    </div>
                    ${badge}
                </div>
                <button class="check-in-btn ${athlete.checkedIn ? 'out' : ''}" ${locked ? 'disabled' : ''} onclick="toggleCheckIn(${athlete.id})">${label}</button>
            </div>`;
        }).join('');
    }

    // Toggle check-in status
    window.toggleCheckIn = function(athleteId) {
        if (isTodayFinalized()) { showToast('📌 Today is submitted and locked'); return; }
        const athlete = athletes.find(a => a.id === athleteId);
        if (athlete) {
            athlete.checkedIn = !athlete.checkedIn;
            // Persist today's attendance
            const key = buildAthleteKey(athlete);
            setAttendanceForToday(key, athlete.checkedIn);
            renderAthletes();
            updateStats();
            
            // Show toast notification
            showToast(`${athlete.firstName} ${athlete.lastName} ${athlete.checkedIn ? 'checked in' : 'checked out'}`);
        }
    };

    // Update stats
    function updateStats() {
        const checkedInCount = athletes.filter(a => a.checkedIn).length;
        const totalCount = athletes.length;
        const attendanceRate = totalCount > 0 ? Math.round((checkedInCount / totalCount) * 100) : 0;
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        set('checked-in-count', checkedInCount);
        set('total-count', totalCount);
        set('attendance-rate', attendanceRate + '%');
        updateGroupCounters();
    }

    // Per-group counters, plus a progress bar along the bottom of each tab
    function updateGroupCounters() {
        ['4k', 'k-1', '2-3', '4-5'].forEach(g => {
            const total = athletes.filter(a => a.gradeGroup === g).length;
            const checked = athletes.filter(a => a.gradeGroup === g && a.checkedIn).length;
            const el = document.getElementById(`group-count-${g}`);
            if (el) el.textContent = `${checked}/${total}`;
            const tab = document.querySelector(`.grade-tab[data-grade="${g}"]`);
            if (tab) {
                const percent = total > 0 ? Math.round((checked / total) * 100) : 0;
                tab.style.setProperty('--pct', percent + '%');
                tab.style.setProperty('--bar', percent === 100 ? '#16a34a' : '#f5c518');
            }
        });
    }

    // Show toast notification
    function showToast(message) {
        if (typeof window.showToast === 'function') { window.showToast(message); return; }
        document.querySelectorAll('.cw-toast').forEach(t => t.remove());
        const toast = document.createElement('div');
        toast.className = 'cw-toast';
        toast.textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2600);
    }

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Listen for Firebase real-time updates and refresh UI
    window.addEventListener('firebase-attendance-updated', function(event) {
        console.log('Firebase attendance update detected, refreshing UI...');
        // Restore checked-in status from updated localStorage
        athletes.forEach(a => {
            a.checkedIn = getAttendanceForToday(buildAthleteKey(a));
        });
        renderAthletes();
        updateStats();
        updateSubmittedBadge();
    });

    function onRosterUpdate(event) {
        if (rosterWaitTimer) { clearTimeout(rosterWaitTimer); rosterWaitTimer = null; }
        setRoster(event.detail || []);
        renderAthletes();
        updateStats();
    }
    window.addEventListener('firebase-athletes-updated', onRosterUpdate);
    window.addEventListener('roster-changed', onRosterUpdate);

    window.addEventListener('firebase-finalized-updated', function(event) {
        console.log('Firebase finalized status updated, refreshing badge...');
        updateSubmittedBadge();
    });

    // ---------- Attendance CSV export ----------
    function exportAttendanceCSV() {
        const records = (function(){ try { return JSON.parse(localStorage.getItem(ATTENDANCE_STORAGE_KEY) || '{}'); } catch(_) { return {}; } })();
        const dates = (function(){ try { return JSON.parse(localStorage.getItem(PRACTICE_DATES_KEY) || '[]'); } catch(_) { return []; } })();

        // Build a lookup from key to latest display info (name, grade)
        const info = new Map();
        athletes.forEach(a => {
            info.set(buildAthleteKey(a), { lastName: a.lastName, firstName: a.firstName, grade: a.grade, usaMembership: !!a.usaMembership });
        });

        // Get all unique athlete keys from current roster and historical records
        const allKeys = new Set([...Array.from(info.keys())]);
        for (const date of Object.keys(records)) {
            for (const key of Object.keys(records[date] || {})) {
                allKeys.add(key);
            }
        }

        // Helper to convert grade to numeric value for sorting (4K, K, 1st, 2nd, etc.)
        function gradeToNumber(grade) {
            const g = String(grade).toLowerCase().trim();
            if (g === '4k') return -1;  // 4K comes before K
            if (g === 'k' || g === 'kindergarten') return 0;
            // Extract number from grades like "1st", "2nd", "3rd", "4th", "5th"
            const match = g.match(/^(\d+)/);
            if (match) return parseInt(match[1], 10);
            // If no match, put at end
            return 999;
        }

        // Sort athletes by grade (4K through 5th), then by last name within each grade
        const sortedKeys = Array.from(allKeys).sort((a, b) => {
            const aInfo = info.get(a) || keyToInfoFallback(a);
            const bInfo = info.get(b) || keyToInfoFallback(b);
            
            // First, sort by grade
            const gradeA = gradeToNumber(aInfo.grade);
            const gradeB = gradeToNumber(bInfo.grade);
            if (gradeA !== gradeB) {
                return gradeA - gradeB;
            }
            
            // If same grade, sort by last name
            return aInfo.lastName.localeCompare(bInfo.lastName);
        });

        dates.sort();

        // Format dates as MM/DD/YYYY for header (e.g., 10/30/2025)
        function formatDateUS(dateKey) {
            try {
                const [y, m, d] = String(dateKey).split('-');
                if (!y || !m || !d) return dateKey;
                const mm = String(parseInt(m, 10)).padStart(2, '0');
                const dd = String(parseInt(d, 10)).padStart(2, '0');
                return `${mm}/${dd}/${y}`;
            } catch (_) {
                return dateKey;
            }
        }

        const formattedDates = dates.map(formatDateUS);

        // Build header: First Name, Last Name, Grade, USA Membership, then each formatted date
        const header = ['First Name', 'Last Name', 'Grade', 'USA Membership', ...formattedDates];
        const rows = [header];

        // Build each athlete row
        for (const key of sortedKeys) {
            const meta = info.get(key) || keyToInfoFallback(key);
            const usaMembership = meta.usaMembership ? 'Yes' : 'No';
            const row = [meta.firstName, meta.lastName, meta.grade, usaMembership];
            
            // Add attendance for each date
            for (const date of dates) {
                const present = !!(records[date] && records[date][key]);
                row.push(present ? 'Y' : 'N');
            }
            
    rows.push(row);
}

const csv = rows.map(r => r.map(escapeCSV).join(',')).join('\n');
const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `cadott_wrestling_attendance_${getTodayCentralKey()}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('📄 Attendance CSV exported');
    }

    function escapeCSV(val) {
        const s = String(val ?? '');
        if (s.includes(',') || s.includes('"') || s.includes('\n')) {
            return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
    }

    function keyToInfoFallback(key) {
        const [ln, fn, gr] = String(key).split('|');
        return { lastName: capitalize(ln), firstName: capitalize(fn), grade: gr };
    }

    function capitalize(s) {
        s = (s || '').toString();
        return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s;
    }

    // ---------- Attendance persistence helpers ----------
    function buildAthleteKey(a) {
        const ln = (a.lastName || '').toString().trim().toLowerCase();
        const fn = (a.firstName || '').toString().trim().toLowerCase();
        const gr = (a.grade || '').toString().trim().toLowerCase();
        return `${ln}|${fn}|${gr}`;
    }

    function loadAttendanceRecords() {
        try {
            return JSON.parse(localStorage.getItem(ATTENDANCE_STORAGE_KEY) || '{}');
        } catch (_) { return {}; }
    }

    function saveAttendanceRecords(records) {
        try { localStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(records)); } catch (_) {}
        // Sync to Firebase if available
        if (window.firebaseSync && window.firebaseSync.isReady()) {
            // Firebase sync handles the full records object internally
            const { doc, setDoc } = window.firestoreFunctions;
            if (doc && setDoc) {
                setDoc(doc(window.db, 'attendance', 'records'), {
                    records: records,
                    lastUpdated: new Date().toISOString()
                }).catch(err => console.warn('Firebase sync error:', err));
            }
        }
    }

    function loadPracticeDates() {
        try { return JSON.parse(localStorage.getItem(PRACTICE_DATES_KEY) || '[]'); } catch (_) { return []; }
    }

    function savePracticeDates(dates) {
        try { localStorage.setItem(PRACTICE_DATES_KEY, JSON.stringify(dates)); } catch (_) {}
        // Sync to Firebase if available
        if (window.firebaseSync && window.firebaseSync.isReady()) {
            const { doc, setDoc } = window.firestoreFunctions;
            if (doc && setDoc) {
                setDoc(doc(window.db, 'attendance', 'practice-dates'), {
                    dates: dates,
                    lastUpdated: new Date().toISOString()
                }).catch(err => console.warn('Firebase sync error:', err));
            }
        }
    }

    function getTodayCentralKey() {
        const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
        return fmt.format(new Date());
    }

    function setAttendanceForToday(athleteKey, isCheckedIn) {
        const records = loadAttendanceRecords();
        const today = getTodayCentralKey();
        if (!records[today]) records[today] = {};
        records[today][athleteKey] = !!isCheckedIn;
        saveAttendanceRecords(records);
        // Track practice date if anyone is checked in today
        if (isCheckedIn) {
            const dates = loadPracticeDates();
            if (!dates.includes(today)) {
                dates.push(today);
                savePracticeDates(dates);
            }
        }
    }

    function getAttendanceForToday(athleteKey) {
        const records = loadAttendanceRecords();
        const today = getTodayCentralKey();
        return !!(records[today] && records[today][athleteKey]);
    }

    function getAthleteAttendanceSummary(athleteKey) {
        const records = loadAttendanceRecords();
        const dates = loadPracticeDates();
        const total = dates.length;
        let present = 0;
        for (const d of dates) {
            if (records[d] && records[d][athleteKey]) present++;
        }
        const percent = total > 0 ? Math.round((present / total) * 100) : 0;
        return { present, total, percent };
    }

    // ---------- Reset attendance history ----------
    function resetAttendanceHistory() {
        const confirmMsg = 'Reset ALL attendance history (practice dates + check-ins)? This cannot be undone.';
        if (!window.confirm(confirmMsg)) return;
        try {
            localStorage.removeItem(ATTENDANCE_STORAGE_KEY);
            localStorage.removeItem(PRACTICE_DATES_KEY);
            localStorage.removeItem(PRACTICE_FINALIZED_KEY);
        } catch (_) {}
        // Broadcast reset to Firebase so other devices update immediately
        if (window.firebaseSync && window.firebaseSync.isReady()) {
            try {
                window.firebaseSync.resetAllAttendance();
            } catch (e) {
                console.warn('Firebase resetAllAttendance failed', e);
            }
        }
        // Clear checkedIn flags for current roster
        athletes.forEach(a => a.checkedIn = false);
        renderAthletes();
        updateStats();
        updateSubmittedBadge();
        showToast('🧹 Attendance history reset');
    }

    // Expose reset function for Coaches Corner page
    window.resetAttendanceHistory = resetAttendanceHistory;

    // ---------- Reset ONLY today's attendance ----------
    function resetTodayAttendance() {
        const todayKey = getTodayCentralKey();
        const confirmMsg = 'Clear all check-ins for TODAY only? Past attendance will remain.';
        if (!window.confirm(confirmMsg)) return;
        const records = loadAttendanceRecords();
        // Remove today's record entirely
        if (records[todayKey]) {
            delete records[todayKey];
            saveAttendanceRecords(records);
        }
        // Remove today from practice dates (it will be re-added if someone checks in again)
        let dates = loadPracticeDates();
        if (dates.includes(todayKey)) {
            dates = dates.filter(d => d !== todayKey);
            savePracticeDates(dates);
        }
        // Clear today's finalized lock if set
        setTodayFinalized(false);
        // Clear in-memory checkedIn flags for current roster
        athletes.forEach(a => a.checkedIn = false);
        renderAthletes();
        updateStats();
        updateSubmittedBadge();
        showToast('🔁 Today\'s attendance cleared');
    }

    window.resetTodayAttendance = resetTodayAttendance;

    // ---------- Submit today's attendance (lock) ----------
    function updateSubmittedBadge() {
        const badge = document.getElementById('submitted-badge');
        if (!badge) return;
        if (isTodayFinalized()) {
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }

    function submitTodayAttendance() {
        if (isTodayFinalized()) { showToast('📌 Today is already submitted'); return; }
        if (!window.confirm('Submit and lock TODAY\'s attendance? This will disable check-ins/outs for today.')) return;
        setTodayFinalized(true);
        renderAthletes();
        updateStats();
        updateSubmittedBadge();
        showToast('📌 Today submitted and locked');
    }

    window.submitTodayAttendance = submitTodayAttendance;
    window.exportAttendanceCSV = exportAttendanceCSV;
})();
