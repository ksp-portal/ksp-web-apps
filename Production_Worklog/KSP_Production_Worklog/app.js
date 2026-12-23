/* KSP Production Worklog Dashboard — Main Application Logic */
(function () {
  'use strict';

  const APP_ID = 'worklog';
  const LOGIN_PAGE = '../../index.html';
  const LANG_KEY = 'ksp_portal_lang_v1';

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtHrs = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtInt = n => Math.round(Number(n) || 0).toLocaleString('en-US');
  const fmtPct = n => (Number(n) || 0).toFixed(1) + '%';

  /* ---------------- State ---------------- */
  const STATE = {
    lang: 'th',
    site: 'HCM',
    view: 'overview',
    user: null,
    authMode: 'open',
    source: 'sample',       // 'live' | 'sample' | 'empty'
    sourceLabel: '',
    employees: {},          // shortName -> fullName
    allRows: [],            // normalized records for current site
    filteredRows: [],
    filters: {
      dateFrom: '',
      dateTo: '',
      preset: 'all',
      shift: 'all',
      workType: 'all',
      worker: '',
      machine: '',
      search: '',
      quick: ''             // '' | 'ot' | 'machine' | 'indirect' | 'audit'
    },
    rawPage: 1,
    rawPageSize: 100,
    auditCat: 'errors',
    cacheBySite: {}
  };

  /* ---------------- i18n ---------------- */
  function t(key) {
    const dict = (window.WL_I18N && window.WL_I18N[STATE.lang]) || (window.WL_I18N && window.WL_I18N.th) || {};
    return dict[key] || (window.WL_I18N && window.WL_I18N.th && window.WL_I18N.th[key]) || key;
  }

  function applyLang(lang) {
    STATE.lang = (window.WL_I18N && window.WL_I18N[lang]) ? lang : 'th';
    try { localStorage.setItem(LANG_KEY, STATE.lang); } catch (e) {}
    document.documentElement.lang = STATE.lang;
    document.querySelectorAll('.lang-btn[data-lang]').forEach(b => {
      b.classList.toggle('active', b.dataset.lang === STATE.lang);
    });
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const k = el.dataset.i18n;
      if (k === 'tabAudit') {
        const badge = el.querySelector('.tab-badge');
        el.childNodes[0].textContent = t(k) + ' ';
        if (badge) el.appendChild(badge);
      } else {
        el.textContent = t(k);
      }
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(el => {
      el.placeholder = t(el.dataset.i18nPh);
    });
    updateSourceStatusUI();
    populateFilterDropdowns();
    renderAll();
  }

  /* ---------------- Toast ---------------- */
  let toastTimer = null;
  function toast(msg, isErr) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = isErr ? 'err' : '';
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3000);
  }

  /* ---------------- Shift & Break Calculator (HUONG DAN) ---------------- */
  function parseTimeMin(str) {
    const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const h = parseInt(m[1], 10), min = parseInt(m[2], 10);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }

  function overlapHours(a1, a2, b1, b2) {
    const lo = Math.max(a1, b1);
    const hi = Math.min(a2, b2);
    return hi > lo ? (hi - lo) / 60 : 0;
  }

  function calcExpectedShiftHours(startStr, endStr) {
    const sRaw = parseTimeMin(startStr);
    const eRaw = parseTimeMin(endStr);
    if (sRaw === null || eRaw === null) return null;
    const shift = (sRaw >= 20 * 60 || sRaw < 8 * 60) ? 'Ca 2' : 'Ca 1';
    const s = sRaw < 8 * 60 ? sRaw + 24 * 60 : sRaw;
    const e = eRaw <= 8 * 60 ? eRaw + 24 * 60 : eRaw;
    if (e <= s) return { shift, hc: 0, tc: 0, total: 0 };

    let hc = 0, tc = 0;
    if (shift === 'Ca 1') {
      hc = overlapHours(s, e, 8 * 60, 10 * 60)
         + overlapHours(s, e, 10 * 60 + 10, 12 * 60)
         + overlapHours(s, e, 13 * 60, 15 * 60)
         + overlapHours(s, e, 15 * 60 + 10, 17 * 60);
      tc = overlapHours(s, e, 17 * 60 + 30, 21 * 60);
    } else {
      hc = overlapHours(s, e, 20 * 60, 22 * 60)
         + overlapHours(s, e, 22 * 60 + 10, 24 * 60)
         + overlapHours(s, e, 25 * 60, 27 * 60)
         + overlapHours(s, e, 27 * 60 + 10, 29 * 60);
      tc = overlapHours(s, e, 29 * 60 + 30, 32 * 60);
    }
    return { shift, hc: +hc.toFixed(4), tc: +tc.toFixed(4), total: +(hc + tc).toFixed(4) };
  }

  /* ---------------- Data Normalization ---------------- */
  function isDirectJob(jobStr) {
    const j = String(jobStr || '').trim();
    if (!j) return false;
    // Production Job Orders in KSP (full format e.g. 9026-1556 or short format e.g. 1556, 1659)
    return /^(?:JO[-\s]*)?\d{3,6}(?:[-/]\d{2,6})?$/i.test(j) || /^\d{3,6}/.test(j);
  }

  function validateDate(dateStr) {
    const s = String(dateStr || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { valid: false, iso: '', reason: 'Invalid format: ' + (s || '(blank)') };
    const y = parseInt(m[1], 10), mo = parseInt(m[2], 10), d = parseInt(m[3], 10);
    if (y < 2024 || y > 2027 || mo < 1 || mo > 12 || d < 1 || d > 31) {
      return { valid: false, iso: '', reason: 'Suspicious year/date: ' + s };
    }
    return { valid: true, iso: s, reason: '' };
  }

  function normalizeRows(rawRows, empMap) {
    const out = [];
    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      if (!r) continue;
      // Support both compact tuple array [0..14] and object format
      const dateRaw = Array.isArray(r) ? r[0] : r.date;
      const job = String((Array.isArray(r) ? r[1] : r.job) || '').trim();
      if (job.toLowerCase() === 'mẫu') continue;

      const start = String((Array.isArray(r) ? r[2] : r.start) || '').trim();
      const end = String((Array.isArray(r) ? r[3] : r.end) || '').trim();
      const shift = String((Array.isArray(r) ? r[4] : r.shift) || '').trim();
      const hc = Number((Array.isArray(r) ? r[5] : r.hc) || 0) || 0;
      const tc = Number((Array.isArray(r) ? r[6] : r.tc) || 0) || 0;
      const total = Number((Array.isArray(r) ? r[7] : r.total) || (hc + tc)) || 0;
      const machine = String((Array.isArray(r) ? r[8] : r.machine) || '').trim();
      const rawMachHrs = Number((Array.isArray(r) ? r[9] : r.machineHrs) || 0) || 0;
      const part = String((Array.isArray(r) ? r[10] : r.part) || '').trim();
      const task = String((Array.isArray(r) ? r[11] : r.task) || '').trim();
      const worker = String((Array.isArray(r) ? r[12] : r.worker) || '').trim();
      const qty = Number((Array.isArray(r) ? r[13] : r.qty) || 0) || 0;
      const cumQty = Number((Array.isArray(r) ? r[14] : r.cumQty) || 0) || 0;

      // Machine hours: use recorded Giờ máy if > 0, else 100% of total hours when machine is specified
      const effMachHrs = rawMachHrs > 0 ? rawMachHrs : (machine ? total : 0);
      const dv = validateDate(dateRaw);
      const exp = calcExpectedShiftHours(start, end);
      const direct = isDirectJob(job);

      const issues = [];
      let isMultiOutput = false;
      if (!dv.valid) issues.push({ type: 'bad_date', detail: dv.reason });
      if (!worker) issues.push({ type: 'no_worker', detail: 'Missing Người sản xuất' });
      if (!start && !end && qty > 0) {
        isMultiOutput = true;
      } else if (exp && (Math.abs(hc - exp.hc) > 0.06 || Math.abs(tc - exp.tc) > 0.06)) {
        issues.push({
          type: 'time_mismatch',
          detail: `Diff HC ${(hc - exp.hc).toFixed(2)}h, TC ${(tc - exp.tc).toFixed(2)}h`
        });
      }

      const fullName = (empMap && empMap[worker]) || worker;
      const searchBlob = [dateRaw, job, machine, part, task, worker, fullName].join(' ').toLowerCase();

      out.push({
        idx: i + 1,
        dateRaw: String(dateRaw || ''),
        dateIso: dv.iso,
        dateValid: dv.valid,
        job,
        jobDisplay: job || '(No Job)',
        direct,
        start,
        end,
        shift,
        hc,
        tc,
        total,
        machine,
        rawMachHrs,
        effMachHrs,
        part,
        task,
        worker,
        workerFull: fullName,
        qty,
        cumQty,
        exp,
        issues,
        hasError: issues.length > 0,
        isMultiOutput,
        searchBlob
      });
    }
    return out;
  }

  /* ---------------- Data Loading (Live GAS + Sample Fallback) ---------------- */
  async function loadSiteData(site, force) {
    STATE.site = site;
    document.querySelectorAll('#siteGroup .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.site === site);
    });

    if (!force && STATE.cacheBySite[site]) {
      applyLoadedDataset(STATE.cacheBySite[site]);
      return;
    }

    // Try Live Apps Script API if authenticated
    const session = window.KSPAuth ? KSPAuth.getSession() : null;
    if (session && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('wlGetData', { token: session.token, site: site, force: !!force });
        if (res && res.ok && res.source === 'live' && Array.isArray(res.rows)) {
          const ds = {
            site,
            source: 'live',
            sourceLabel: (res.sheetName || 'Google Sheets') + (res.updatedAt ? ' · ' + res.updatedAt : ''),
            employees: res.employees || {},
            rows: normalizeRows(res.rows, res.employees || {})
          };
          STATE.cacheBySite[site] = ds;
          applyLoadedDataset(ds);
          if (force) toast(t('refreshed'));
          return;
        } else if (res && !res.ok && res.error) {
          if (res.error === 'UNKNOWN_ACTION') {
            toast('กรุณา Deploy Code.gs เวอร์ชันใหม่บน Apps Script เพื่อเปิดใช้ wlGetData', true);
          } else if (String(res.error).indexOf('CANNOT_OPEN_SHEET') === 0) {
            toast('เปิด Google Sheets ไม่ได้: ตรวจสอบสิทธิ์ Viewer หรือบันทึกไฟล์เป็น Google Sheets', true);
          } else if (force) {
            toast('API: ' + res.error, true);
          }
        }
      } catch (e) {
        if (force) toast('เชื่อมต่อ Apps Script ไม่ได้ — แสดงข้อมูลตัวอย่างแทน', true);
      }
    }

    // Fallback: Sample data for HCM, Empty state for HAN
    if (site === 'HCM' && window.KSP_WORKLOG_SAMPLE_HCM) {
      const sample = window.KSP_WORKLOG_SAMPLE_HCM;
      const ds = {
        site: 'HCM',
        source: 'sample',
        sourceLabel: sample.sourceName || 'Excel Sample',
        employees: sample.employees || {},
        rows: normalizeRows(sample.rows || [], sample.employees || {})
      };
      STATE.cacheBySite[site] = ds;
      applyLoadedDataset(ds);
      if (force) toast(t('refreshed'));
    } else {
      const ds = { site, source: 'empty', sourceLabel: '', employees: {}, rows: [] };
      STATE.cacheBySite[site] = ds;
      applyLoadedDataset(ds);
    }
  }

  function applyLoadedDataset(ds) {
    STATE.source = ds.source;
    STATE.sourceLabel = ds.sourceLabel;
    STATE.employees = ds.employees || {};
    STATE.allRows = ds.rows || [];
    STATE.rawPage = 1;
    resetFilters(false);
    updateSourceStatusUI();
    populateFilterDropdowns();
    applyFiltersAndRender();
  }

  function updateSourceStatusUI() {
    const dot = $('srcDot');
    const txt = $('srcStatusText');
    if (!dot || !txt) return;
    dot.className = 'src-dot ' + (STATE.source === 'live' ? 'src-live' : STATE.source === 'sample' ? 'src-sample' : 'src-empty');
    if (STATE.source === 'live') {
      txt.textContent = t('srcLive') + (STATE.sourceLabel ? ' · ' + STATE.sourceLabel : '');
    } else if (STATE.source === 'sample') {
      txt.textContent = t('srcSample') + ` (${fmtInt(STATE.allRows.length)})`;
    } else {
      txt.textContent = t('srcEmpty');
    }
    const emptyEl = $('emptySiteState');
    const isEmpty = STATE.source === 'empty';
    emptyEl.classList.toggle('hidden', !isEmpty);
    if (isEmpty) {
      $('emptySiteTitle').textContent = t('hanEmptyTitle');
      $('emptySiteDesc').textContent = t('hanEmptyDesc');
    }
    document.querySelectorAll('.view-pane').forEach(p => {
      if (isEmpty) p.classList.add('hidden');
      else p.classList.toggle('hidden', p.id !== 'pane-' + STATE.view);
    });
  }

  function populateFilterDropdowns() {
    const workerCounts = new Map();
    const machineCounts = new Map();
    for (const r of STATE.allRows) {
      if (r.worker) workerCounts.set(r.worker, (workerCounts.get(r.worker) || 0) + 1);
      if (r.machine) machineCounts.set(r.machine, (machineCounts.get(r.machine) || 0) + 1);
    }

    const wSel = $('fltWorker');
    const prevW = STATE.filters.worker;
    const workers = Array.from(workerCounts.keys()).sort((a, b) => a.localeCompare(b, 'vi'));
    wSel.innerHTML = `<option value="">${esc(t('allWorkers'))} (${workers.length})</option>` +
      workers.map(w => {
        const full = STATE.employees[w];
        const label = full && full !== w ? `${w} — ${full}` : w;
        return `<option value="${esc(w)}">${esc(label)}</option>`;
      }).join('');
    wSel.value = workerCounts.has(prevW) ? prevW : '';

    const mSel = $('fltMachine');
    const prevM = STATE.filters.machine;
    const machines = Array.from(machineCounts.keys()).sort((a, b) => a.localeCompare(b, 'vi'));
    mSel.innerHTML = `<option value="">${esc(t('allMachines'))} (${machines.length})</option>` +
      machines.map(m => `<option value="${esc(m)}">${esc(m)} (${machineCounts.get(m)})</option>`).join('');
    mSel.value = machineCounts.has(prevM) ? prevM : '';
  }

  /* ---------------- Filtering ---------------- */
  function getValidDateBounds() {
    let minD = '', maxD = '';
    for (const r of STATE.allRows) {
      if (!r.dateValid) continue;
      if (!minD || r.dateIso < minD) minD = r.dateIso;
      if (!maxD || r.dateIso > maxD) maxD = r.dateIso;
    }
    return { minD, maxD };
  }

  function applyDatePreset(preset) {
    STATE.filters.preset = preset;
    document.querySelectorAll('#datePresets .chip-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.preset === preset);
    });
    const { maxD } = getValidDateBounds();
    if (!maxD || preset === 'all') {
      STATE.filters.dateFrom = '';
      STATE.filters.dateTo = '';
    } else if (preset === 'latestMonth') {
      const ym = maxD.slice(0, 7);
      STATE.filters.dateFrom = ym + '-01';
      STATE.filters.dateTo = ym + '-31';
    } else if (preset === 'prevMonth') {
      const y = parseInt(maxD.slice(0, 4), 10);
      const m = parseInt(maxD.slice(5, 7), 10);
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      const ym = `${py}-${String(pm).padStart(2, '0')}`;
      STATE.filters.dateFrom = ym + '-01';
      STATE.filters.dateTo = ym + '-31';
    } else if (preset === 'last7') {
      const dt = new Date(maxD + 'T00:00:00');
      dt.setDate(dt.getDate() - 6);
      STATE.filters.dateFrom = dt.toISOString().slice(0, 10);
      STATE.filters.dateTo = maxD;
    }
    $('fltDateFrom').value = STATE.filters.dateFrom;
    $('fltDateTo').value = STATE.filters.dateTo;
    STATE.rawPage = 1;
    applyFiltersAndRender();
  }

  function resetFilters(shouldRender) {
    STATE.filters = {
      dateFrom: '', dateTo: '', preset: 'all',
      shift: 'all', workType: 'all', worker: '', machine: '', search: '', quick: ''
    };
    $('fltDateFrom').value = '';
    $('fltDateTo').value = '';
    $('fltWorker').value = '';
    $('fltMachine').value = '';
    $('fltSearch').value = '';
    document.querySelectorAll('#datePresets .chip-btn').forEach(b => b.classList.toggle('active', b.dataset.preset === 'all'));
    document.querySelectorAll('#shiftGroup .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.shift === 'all'));
    document.querySelectorAll('#workTypeGroup .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.wtype === 'all'));
    document.querySelectorAll('#quickFilterNav .alert-btn').forEach(b => b.classList.remove('active'));
    STATE.rawPage = 1;
    if (shouldRender !== false) applyFiltersAndRender();
  }

  function applyFiltersAndRender() {
    const f = STATE.filters;
    const q = f.search.trim().toLowerCase();

    // Base filtered rows (before quick insight filter) to compute accurate quick counts
    const base = STATE.allRows.filter(r => {
      if (f.dateFrom && (!r.dateValid || r.dateIso < f.dateFrom)) return false;
      if (f.dateTo && (!r.dateValid || r.dateIso > f.dateTo)) return false;
      if (f.shift !== 'all' && r.shift !== f.shift) return false;
      if (f.workType === 'direct' && !r.direct) return false;
      if (f.workType === 'indirect' && r.direct) return false;
      if (f.worker && r.worker !== f.worker) return false;
      if (f.machine && r.machine !== f.machine) return false;
      if (q && !r.searchBlob.includes(q)) return false;
      return true;
    });

    // Update quick insight counts
    const cOT = base.filter(r => r.tc > 0).length;
    const cMach = base.filter(r => !!r.machine).length;
    const cInd = base.filter(r => !r.direct).length;
    const cAud = base.filter(r => r.hasError).length;

    updateQuickBadge('cntQfOT', cOT);
    updateQuickBadge('cntQfMachine', cMach);
    updateQuickBadge('cntQfIndirect', cInd);
    updateQuickBadge('cntQfAudit', cAud);

    const audBadge = $('auditTabBadge');
    if (audBadge) {
      audBadge.textContent = cAud;
      audBadge.classList.toggle('zero', cAud === 0);
    }

    // Apply quick filter
    STATE.filteredRows = base.filter(r => {
      if (f.quick === 'ot') return r.tc > 0;
      if (f.quick === 'machine') return !!r.machine;
      if (f.quick === 'indirect') return !r.direct;
      if (f.quick === 'audit') return r.hasError;
      return true;
    });

    renderAll();
  }

  function updateQuickBadge(id, count) {
    const el = $(id);
    if (!el) return;
    el.textContent = fmtInt(count);
    const btn = el.closest('.alert-btn');
    if (btn) btn.classList.toggle('has-items', count > 0);
  }

  /* ---------------- Master Render ---------------- */
  function renderAll() {
    const rows = STATE.filteredRows;
    let totalHrs = 0, hcHrs = 0, tcHrs = 0, machHrs = 0, totalQty = 0, qtyRows = 0;
    let directHrs = 0, indirectHrs = 0, ca1Hrs = 0, ca2Hrs = 0;
    const workerSet = new Set(), daySet = new Set(), jobSet = new Set();

    for (const r of rows) {
      totalHrs += r.total;
      hcHrs += r.hc;
      tcHrs += r.tc;
      machHrs += r.effMachHrs;
      if (r.qty > 0) { totalQty += r.qty; qtyRows++; }
      if (r.direct) directHrs += r.total; else indirectHrs += r.total;
      if (r.shift === 'Ca 1') ca1Hrs += r.total;
      else if (r.shift === 'Ca 2') ca2Hrs += r.total;
      if (r.worker) workerSet.add(r.worker);
      if (r.dateValid) daySet.add(r.dateIso);
      if (r.job) jobSet.add(r.job);
    }

    // Top toolbar pills
    $('mpTotalVal').textContent = fmtHrs(totalHrs) + ' h';
    $('mpHCVal').textContent = fmtHrs(hcHrs) + ' h';
    $('mpTCVal').textContent = fmtHrs(tcHrs) + ' h';
    $('mpWorkersVal').textContent = fmtInt(workerSet.size);
    $('mpRowsVal').textContent = fmtInt(rows.length);

    // Print header
    $('printHeader').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div><b style="font-size:16px">KSP Production Worklog Report — ${esc(STATE.site)}</b>
          <div style="font-size:12px;color:#475569">Total: ${fmtHrs(totalHrs)}h (HC ${fmtHrs(hcHrs)}h / OT ${fmtHrs(tcHrs)}h) · ${fmtInt(workerSet.size)} Workers · ${fmtInt(rows.length)} Records</div>
        </div>
        <div style="font-size:11px;color:#64748b">${new Date().toLocaleString()}</div>
      </div>`;

    if (STATE.source === 'empty') return;

    // Render active view (plus Overview KPIs if on overview)
    if (STATE.view === 'overview') {
      renderOverview(rows, { totalHrs, hcHrs, tcHrs, machHrs, totalQty, qtyRows, directHrs, indirectHrs, ca1Hrs, ca2Hrs, days: daySet.size, jobs: jobSet.size });
    } else if (STATE.view === 'workers') {
      renderWorkersView(rows);
    } else if (STATE.view === 'jobs') {
      renderJobsView(rows);
    } else if (STATE.view === 'machines') {
      renderMachinesView(rows);
    } else if (STATE.view === 'raw') {
      renderRawView(rows);
    } else if (STATE.view === 'audit') {
      renderAuditView(rows);
    }
  }

  /* ---------------- View 1: Overview ---------------- */
  function renderOverview(rows, s) {
    const otRate = s.totalHrs > 0 ? (s.tcHrs / s.totalHrs) * 100 : 0;
    const hcPct = s.totalHrs > 0 ? (s.hcHrs / s.totalHrs) * 100 : 0;
    const directPct = s.totalHrs > 0 ? (s.directHrs / s.totalHrs) * 100 : 0;
    const avgDay = s.days > 0 ? s.totalHrs / s.days : 0;

    $('kpiTotalHrs').textContent = fmtHrs(s.totalHrs) + ' h';
    $('kpiTotalSub').textContent = `${s.days} days · Avg ${fmtHrs(avgDay)} h/day`;
    $('kpiHCHrs').textContent = fmtHrs(s.hcHrs) + ' h';
    $('kpiHCSub').textContent = `${fmtPct(hcPct)} of total hours`;
    $('kpiTCHrs').textContent = fmtHrs(s.tcHrs) + ' h';
    $('kpiTCSub').textContent = `OT Rate: ${fmtPct(otRate)}`;
    $('kpiMachHrs').textContent = fmtHrs(s.machHrs) + ' h';
    $('kpiMachSub').textContent = `100% of total hrs on machine rows`;
    $('kpiOutput').textContent = fmtInt(s.totalQty);
    $('kpiOutputSub').textContent = `${fmtInt(s.jobs)} Jobs · ${fmtInt(s.qtyRows)} output entries`;
    $('kpiDirect').textContent = fmtPct(directPct);
    $('kpiDirectSub').textContent = `Direct ${fmtHrs(s.directHrs)} h · Indirect ${fmtHrs(s.indirectHrs)} h`;

    // 1. Daily Trend Stacked Bar
    const byDay = new Map();
    for (const r of rows) {
      if (!r.dateValid) continue;
      const cur = byDay.get(r.dateIso) || { hc: 0, tc: 0, total: 0 };
      cur.hc += r.hc; cur.tc += r.tc; cur.total += r.total;
      byDay.set(r.dateIso, cur);
    }
    const dayKeys = Array.from(byDay.keys()).sort();
    const maxDayHrs = Math.max(1, ...dayKeys.map(k => byDay.get(k).total));
    const trendEl = $('chartDailyTrend');
    if (!dayKeys.length) {
      trendEl.innerHTML = `<div style="padding:32px;text-align:center;color:var(--muted)">${esc(t('noData'))}</div>`;
    } else {
      const barsHtml = dayKeys.map(k => {
        const d = byDay.get(k);
        const hcH = Math.round((d.hc / maxDayHrs) * 145);
        const tcH = Math.round((d.tc / maxDayHrs) * 145);
        const shortD = k.slice(5); // MM-DD
        return `
          <div class="dbar-col" data-day="${k}" title="${k} | HC: ${fmtHrs(d.hc)}h · OT: ${fmtHrs(d.tc)}h · Total: ${fmtHrs(d.total)}h">
            <div class="dbar-val">${d.total >= 10 ? Math.round(d.total) : d.total.toFixed(1)}</div>
            <div class="dbar-stack">
              <div class="dbar-hc" style="height:${hcH}px"></div>
              ${tcH > 0 ? `<div class="dbar-tc" style="height:${tcH}px"></div>` : ''}
            </div>
            <div class="dbar-lbl">${shortD}</div>
          </div>`;
      }).join('');
      trendEl.innerHTML = `<div class="daily-bars">${barsHtml}</div>`;
      trendEl.querySelectorAll('.dbar-col').forEach(col => {
        col.addEventListener('click', () => {
          const day = col.dataset.day;
          if (STATE.filters.dateFrom === day && STATE.filters.dateTo === day) {
            applyDatePreset('all');
          } else {
            STATE.filters.dateFrom = day;
            STATE.filters.dateTo = day;
            STATE.filters.preset = 'custom';
            $('fltDateFrom').value = day;
            $('fltDateTo').value = day;
            document.querySelectorAll('#datePresets .chip-btn').forEach(b => b.classList.remove('active'));
            applyFiltersAndRender();
          }
        });
      });
    }

    // 2. Direct vs Indirect & Shift Split
    const indPct = 100 - directPct;
    const shiftTot = s.ca1Hrs + s.ca2Hrs;
    const ca1Pct = shiftTot > 0 ? (s.ca1Hrs / shiftTot) * 100 : 0;
    const ca2Pct = shiftTot > 0 ? (s.ca2Hrs / shiftTot) * 100 : 0;

    $('chartSplitViz').innerHTML = `
      <div class="seg-bar-wrap">
        <div class="seg-bar-title">
          <span style="color:var(--green)">Direct Production (${fmtPct(directPct)})</span>
          <span style="color:var(--purple)">Indirect / Support (${fmtPct(indPct)})</span>
        </div>
        <div class="seg-bar-track">
          <div class="seg-bar-fill" style="width:${directPct.toFixed(1)}%;background:linear-gradient(90deg,#16a34a,#22c55e)"></div>
          <div class="seg-bar-fill" style="width:${indPct.toFixed(1)}%;background:linear-gradient(90deg,#7c3aed,#a855f7)"></div>
        </div>
      </div>

      <div class="seg-bar-wrap">
        <div class="seg-bar-title">
          <span style="color:var(--accent)">☀️ Ca 1 (${fmtPct(ca1Pct)})</span>
          <span style="color:var(--indigo)">🌙 Ca 2 (${fmtPct(ca2Pct)})</span>
        </div>
        <div class="seg-bar-track">
          <div class="seg-bar-fill" style="width:${ca1Pct.toFixed(1)}%;background:linear-gradient(90deg,#0284c7,#38bdf8)"></div>
          <div class="seg-bar-fill" style="width:${ca2Pct.toFixed(1)}%;background:linear-gradient(90deg,#4f46e5,#818cf8)"></div>
        </div>
      </div>

      <div class="split-cards">
        <div class="mini-stat">
          <div class="mini-stat-lbl">Direct Production Hours</div>
          <div class="mini-stat-val" style="color:var(--green)">${fmtHrs(s.directHrs)} h</div>
          <div class="mini-stat-sub">Job codes (1659, 1556, 1673...)</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-lbl">Indirect / Support Hours</div>
          <div class="mini-stat-val" style="color:var(--purple)">${fmtHrs(s.indirectHrs)} h</div>
          <div class="mini-stat-sub">5S, Học, Kaizen, Kho, Sửa máy</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-lbl">☀️ Ca 1 (Day Shift)</div>
          <div class="mini-stat-val" style="color:var(--accent)">${fmtHrs(s.ca1Hrs)} h</div>
          <div class="mini-stat-sub">08:00–17:00 HC · 17:30–21:00 TC</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-lbl">🌙 Ca 2 (Night Shift)</div>
          <div class="mini-stat-val" style="color:var(--indigo)">${fmtHrs(s.ca2Hrs)} h</div>
          <div class="mini-stat-sub">20:00–05:00 HC · 05:30–08:00 TC</div>
        </div>
      </div>`;

    // 3. Top 10 Jobs
    const jobMap = new Map();
    for (const r of rows) {
      const k = r.jobDisplay;
      const cur = jobMap.get(k) || { job: k, hc: 0, tc: 0, total: 0, direct: r.direct };
      cur.hc += r.hc; cur.tc += r.tc; cur.total += r.total;
      jobMap.set(k, cur);
    }
    const topJobs = Array.from(jobMap.values()).sort((a, b) => b.total - a.total).slice(0, 10);
    const maxJ = Math.max(1, ...topJobs.map(x => x.total));
    $('chartTopJobs').innerHTML = topJobs.length ? topJobs.map(j => `
      <div class="hbar-item clickable" data-open-job="${esc(j.job)}">
        <div class="hbar-name" title="${esc(j.job)}">${j.direct ? '📦 ' : '🛠️ '}${esc(j.job)}</div>
        <div class="hbar-track">
          <div class="hbar-fill-hc" style="width:${(j.hc / maxJ * 100).toFixed(1)}%"></div>
          <div class="hbar-fill-tc" style="width:${(j.tc / maxJ * 100).toFixed(1)}%"></div>
        </div>
        <div class="hbar-val">${fmtHrs(j.total)} h</div>
      </div>`).join('') : `<div style="padding:20px;text-align:center;color:var(--muted)">${esc(t('noData'))}</div>`;

    $('chartTopJobs').querySelectorAll('[data-open-job]').forEach(el => {
      el.addEventListener('click', () => openJobDrawer(el.dataset.openJob));
    });

    // 4. Top 10 Machines
    const machMap = new Map();
    for (const r of rows) {
      if (!r.machine) continue;
      machMap.set(r.machine, (machMap.get(r.machine) || 0) + r.effMachHrs);
    }
    const topMach = Array.from(machMap.entries()).map(([m, h]) => ({ machine: m, hrs: h }))
      .sort((a, b) => b.hrs - a.hrs).slice(0, 10);
    const maxM = Math.max(1, ...topMach.map(x => x.hrs));
    $('chartTopMachines').innerHTML = topMach.length ? topMach.map(m => `
      <div class="hbar-item">
        <div class="hbar-name" title="${esc(m.machine)}">⚙️ ${esc(m.machine)}</div>
        <div class="hbar-track">
          <div class="hbar-fill-mach" style="width:${(m.hrs / maxM * 100).toFixed(1)}%"></div>
        </div>
        <div class="hbar-val">${fmtHrs(m.hrs)} h</div>
      </div>`).join('') : `<div style="padding:20px;text-align:center;color:var(--muted)">${esc(t('noData'))}</div>`;
  }

  /* ---------------- View 2: Workers ---------------- */
  function renderWorkersView(rows) {
    const map = new Map();
    for (const r of rows) {
      const k = r.worker || '(Blank)';
      let w = map.get(k);
      if (!w) {
        w = { worker: k, full: r.workerFull || k, days: new Set(), jobs: new Set(), hc: 0, tc: 0, total: 0, directHrs: 0, qty: 0, count: 0 };
        map.set(k, w);
      }
      if (r.dateValid) w.days.add(r.dateIso);
      if (r.job) w.jobs.add(r.job);
      w.hc += r.hc; w.tc += r.tc; w.total += r.total;
      if (r.direct) w.directHrs += r.total;
      w.qty += r.qty;
      w.count++;
    }

    const q = ($('wkSearch').value || '').trim().toLowerCase();
    const sortBy = $('wkSort').value || 'total_desc';
    let list = Array.from(map.values()).filter(w => !q || (w.worker + ' ' + w.full).toLowerCase().includes(q));

    list.sort((a, b) => {
      if (sortBy === 'tc_desc') return b.tc - a.tc;
      if (sortBy === 'qty_desc') return b.qty - a.qty;
      if (sortBy === 'direct_desc') return (b.total ? b.directHrs / b.total : 0) - (a.total ? a.directHrs / a.total : 0);
      if (sortBy === 'name_asc') return a.worker.localeCompare(b.worker, 'vi');
      return b.total - a.total;
    });

    const tb = $('workersTableBody');
    tb.innerHTML = list.length ? list.map((w, i) => {
      const otRate = w.total > 0 ? (w.tc / w.total) * 100 : 0;
      const avgDay = w.days.size > 0 ? w.total / w.days.size : 0;
      const dirPct = w.total > 0 ? (w.directHrs / w.total) * 100 : 0;
      return `
        <tr class="clickable-row" data-worker="${esc(w.worker)}">
          <td class="mono">${i + 1}</td>
          <td><b>${esc(w.worker)}</b>${w.full && w.full !== w.worker ? `<span class="sub-txt">${esc(w.full)}</span>` : ''}</td>
          <td class="num">${w.days.size}</td>
          <td class="num">${fmtHrs(w.hc)}</td>
          <td class="num">${w.tc > 0 ? `<span class="tag tag-ot">${fmtHrs(w.tc)}</span>` : '0.00'}</td>
          <td class="num"><b>${fmtHrs(w.total)}</b></td>
          <td class="num">${fmtPct(otRate)}</td>
          <td class="num">${fmtHrs(avgDay)}</td>
          <td class="num"><span class="tag ${dirPct >= 75 ? 'tag-direct' : 'tag-indirect'}">${fmtPct(dirPct)}</span></td>
          <td class="num">${w.jobs.size}</td>
          <td class="num">${fmtInt(w.qty)}</td>
        </tr>`;
    }).join('') : `<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--muted)">${esc(t('noData'))}</td></tr>`;

    tb.querySelectorAll('tr[data-worker]').forEach(tr => {
      tr.addEventListener('click', () => openWorkerDrawer(tr.dataset.worker));
    });
  }

  /* ---------------- View 3: Jobs & Output ---------------- */
  function renderJobsView(rows) {
    const map = new Map();
    for (const r of rows) {
      const k = r.jobDisplay;
      let j = map.get(k);
      if (!j) {
        j = { job: k, direct: r.direct, workers: new Set(), parts: new Set(), hc: 0, tc: 0, total: 0, machHrs: 0, qty: 0, lastDate: '' };
        map.set(k, j);
      }
      if (r.worker) j.workers.add(r.worker);
      if (r.part) j.parts.add(r.part);
      j.hc += r.hc; j.tc += r.tc; j.total += r.total; j.machHrs += r.effMachHrs; j.qty += r.qty;
      if (r.dateValid && r.dateIso > j.lastDate) j.lastDate = r.dateIso;
    }

    const q = ($('jobSearch').value || '').trim().toLowerCase();
    const sortBy = $('jobSort').value || 'total_desc';
    let list = Array.from(map.values()).filter(j => !q || j.job.toLowerCase().includes(q));

    list.sort((a, b) => {
      if (sortBy === 'qty_desc') return b.qty - a.qty;
      if (sortBy === 'workers_desc') return b.workers.size - a.workers.size;
      if (sortBy === 'job_asc') return a.job.localeCompare(b.job, 'vi');
      return b.total - a.total;
    });

    const tb = $('jobsTableBody');
    tb.innerHTML = list.length ? list.map((j, i) => `
      <tr class="clickable-row" data-job="${esc(j.job)}">
        <td class="mono">${i + 1}</td>
        <td><b>${esc(j.job)}</b></td>
        <td><span class="tag ${j.direct ? 'tag-direct' : 'tag-indirect'}">${j.direct ? 'Direct' : 'Indirect'}</span></td>
        <td class="num">${j.workers.size}</td>
        <td class="num">${fmtHrs(j.hc)}</td>
        <td class="num">${j.tc > 0 ? `<span class="tag tag-ot">${fmtHrs(j.tc)}</span>` : '0.00'}</td>
        <td class="num"><b>${fmtHrs(j.total)}</b></td>
        <td class="num">${fmtHrs(j.machHrs)}</td>
        <td class="num">${j.parts.size}</td>
        <td class="num">${fmtInt(j.qty)}</td>
        <td class="mono">${esc(j.lastDate || '-')}</td>
      </tr>`).join('') : `<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--muted)">${esc(t('noData'))}</td></tr>`;

    tb.querySelectorAll('tr[data-job]').forEach(tr => {
      tr.addEventListener('click', () => openJobDrawer(tr.dataset.job));
    });
  }

  /* ---------------- View 4: Machines & Tasks ---------------- */
  function renderMachinesView(rows) {
    const mMap = new Map();
    const tMap = new Map();
    let totalMachHrs = 0, totalTaskHrs = 0;

    for (const r of rows) {
      if (r.machine) {
        let m = mMap.get(r.machine);
        if (!m) { m = { name: r.machine, count: 0, hrs: 0, users: new Map() }; mMap.set(r.machine, m); }
        m.count++; m.hrs += r.effMachHrs; totalMachHrs += r.effMachHrs;
        if (r.worker) m.users.set(r.worker, (m.users.get(r.worker) || 0) + r.effMachHrs);
      }
      if (r.task) {
        let tk = tMap.get(r.task);
        if (!tk) { tk = { name: r.task, count: 0, hrs: 0, qty: 0 }; tMap.set(r.task, tk); }
        tk.count++; tk.hrs += r.total; tk.qty += r.qty; totalTaskHrs += r.total;
      }
    }

    const mList = Array.from(mMap.values()).sort((a, b) => b.hrs - a.hrs);
    $('machinesTableBody').innerHTML = mList.length ? mList.map((m, i) => {
      const topU = Array.from(m.users.entries()).sort((a, b) => b[1] - a[1])[0];
      const share = totalMachHrs > 0 ? (m.hrs / totalMachHrs) * 100 : 0;
      return `<tr>
        <td class="mono">${i + 1}</td>
        <td><b>${esc(m.name)}</b></td>
        <td class="num">${fmtInt(m.count)}</td>
        <td class="num"><b>${fmtHrs(m.hrs)}</b></td>
        <td class="num">${fmtPct(share)}</td>
        <td>${topU ? esc(topU[0]) : '-'}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--muted)">${esc(t('noData'))}</td></tr>`;

    const tList = Array.from(tMap.values()).sort((a, b) => b.hrs - a.hrs);
    $('tasksTableBody').innerHTML = tList.length ? tList.map((tk, i) => {
      const share = totalTaskHrs > 0 ? (tk.hrs / totalTaskHrs) * 100 : 0;
      return `<tr>
        <td class="mono">${i + 1}</td>
        <td><b>${esc(tk.name)}</b></td>
        <td class="num">${fmtInt(tk.count)}</td>
        <td class="num"><b>${fmtHrs(tk.hrs)}</b></td>
        <td class="num">${fmtInt(tk.qty)}</td>
        <td class="num">${fmtPct(share)}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--muted)">${esc(t('noData'))}</td></tr>`;
  }

  /* ---------------- View 5: Raw Worklog ---------------- */
  function renderRawView(rows) {
    const total = rows.length;
    const ps = STATE.rawPageSize;
    const pages = Math.max(1, Math.ceil(total / ps));
    if (STATE.rawPage > pages) STATE.rawPage = pages;
    const startIdx = (STATE.rawPage - 1) * ps;
    const slice = rows.slice(startIdx, startIdx + ps);

    $('rawCountSub').textContent = `${fmtInt(total)} records (Page ${STATE.rawPage} / ${pages})`;

    $('rawTableBody').innerHTML = slice.length ? slice.map(r => `
      <tr>
        <td class="mono">${r.dateValid ? esc(r.dateIso) : `<span class="tag tag-err">${esc(r.dateRaw || 'Blank')}</span>`}</td>
        <td>${r.job ? `<b>${esc(r.job)}</b>` : '<span class="sub-txt">-</span>'}</td>
        <td class="mono">${r.start || r.end ? `${esc(r.start)}–${esc(r.end)}` : (r.isMultiOutput ? '<span class="tag tag-info">Multi</span>' : '-')}</td>
        <td>${r.shift ? `<span class="tag ${r.shift === 'Ca 2' ? 'tag-ca2' : 'tag-ca1'}">${esc(r.shift)}</span>` : '-'}</td>
        <td class="num">${fmtHrs(r.hc)}</td>
        <td class="num">${r.tc > 0 ? `<span class="tag tag-ot">${fmtHrs(r.tc)}</span>` : '0.00'}</td>
        <td class="num"><b>${fmtHrs(r.total)}</b></td>
        <td>${esc(r.machine || '-')}</td>
        <td class="num">${r.effMachHrs > 0 ? fmtHrs(r.effMachHrs) : '-'}</td>
        <td>${esc(r.part || '-')}</td>
        <td>${esc(r.task || '-')}</td>
        <td>${r.worker ? esc(r.worker) : '<span class="tag tag-err">Blank</span>'}</td>
        <td class="num">${r.qty > 0 ? fmtInt(r.qty) : '-'}</td>
        <td class="num">${r.cumQty > 0 ? fmtInt(r.cumQty) : '-'}</td>
      </tr>`).join('') : `<tr><td colspan="14" style="text-align:center;padding:24px;color:var(--muted)">${esc(t('noData'))}</td></tr>`;

    $('rawPager').innerHTML = `
      <div>Showing ${total ? startIdx + 1 : 0} – ${Math.min(total, startIdx + ps)} of ${fmtInt(total)}</div>
      <div class="pager-btns">
        <button type="button" class="btn btn-xs" id="pgPrev" ${STATE.rawPage <= 1 ? 'disabled' : ''}>◀ Prev</button>
        <span class="mono" style="padding:0 6px">${STATE.rawPage} / ${pages}</span>
        <button type="button" class="btn btn-xs" id="pgNext" ${STATE.rawPage >= pages ? 'disabled' : ''}>Next ▶</button>
      </div>`;

    const prev = $('pgPrev'), next = $('pgNext');
    if (prev) prev.onclick = () => { STATE.rawPage--; renderRawView(STATE.filteredRows); };
    if (next) next.onclick = () => { STATE.rawPage++; renderRawView(STATE.filteredRows); };
  }

  /* ---------------- View 6: Data Quality & Time Audit ---------------- */
  function renderAuditView(rows) {
    const badDate = [], noWorker = [], mismatch = [], multiOut = [];
    for (const r of rows) {
      for (const iss of r.issues) {
        if (iss.type === 'bad_date') badDate.push({ r, iss });
        if (iss.type === 'no_worker') noWorker.push({ r, iss });
        if (iss.type === 'time_mismatch') mismatch.push({ r, iss });
      }
      if (r.isMultiOutput) multiOut.push({ r, iss: { type: 'multi_output', detail: 'Output logged without repeating time slot' } });
    }

    $('auCntBadDate').textContent = fmtInt(badDate.length);
    $('auCntNoWorker').textContent = fmtInt(noWorker.length);
    $('auCntMismatch').textContent = fmtInt(mismatch.length);
    $('auCntMulti').textContent = fmtInt(multiOut.length);

    const cat = STATE.auditCat;
    let items = [];
    if (cat === 'bad_date') items = badDate;
    else if (cat === 'no_worker') items = noWorker;
    else if (cat === 'time_mismatch') items = mismatch;
    else if (cat === 'multi_output') items = multiOut;
    else items = [...badDate, ...noWorker, ...mismatch];

    const labelMap = {
      bad_date: ['Bad Date', 'tag-err'],
      no_worker: ['No Worker', 'tag-ot'],
      time_mismatch: ['Time Mismatch', 'tag-indirect'],
      multi_output: ['Multi-Output', 'tag-info']
    };

    $('auditTableBody').innerHTML = items.length ? items.slice(0, 300).map(({ r, iss }) => {
      const [lbl, cls] = labelMap[iss.type] || [iss.type, 'tag-info'];
      return `<tr>
        <td><span class="tag ${cls}">${esc(lbl)}</span></td>
        <td class="mono">${esc(r.dateRaw || '-')}</td>
        <td>${esc(r.worker || '(Blank)')}</td>
        <td>${esc(r.jobDisplay)}</td>
        <td class="mono">${r.start || r.end ? `${esc(r.start)}–${esc(r.end)}` : '-'}</td>
        <td>${esc(r.shift || '-')}</td>
        <td class="num">${fmtHrs(r.hc)} / ${fmtHrs(r.tc)}</td>
        <td class="num">${r.exp ? `${fmtHrs(r.exp.hc)} / ${fmtHrs(r.exp.tc)}` : '-'}</td>
        <td>${esc(iss.detail)}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--green)">✓ No issues found in current filter</td></tr>`;
  }

  /* ---------------- Slide-over Drill-down Drawers ---------------- */
  function openDrawer(title, sub, html) {
    $('drawerTitle').textContent = title;
    $('drawerSub').textContent = sub;
    $('drawerBody').innerHTML = html;
    $('drawerBackdrop').classList.remove('hidden');
    $('detailDrawer').classList.remove('hidden');
    $('detailDrawer').setAttribute('aria-hidden', 'false');
  }

  function closeDrawer() {
    $('drawerBackdrop').classList.add('hidden');
    $('detailDrawer').classList.add('hidden');
    $('detailDrawer').setAttribute('aria-hidden', 'true');
  }

  function openWorkerDrawer(workerKey) {
    const wRows = STATE.filteredRows.filter(r => (r.worker || '(Blank)') === workerKey);
    const full = STATE.employees[workerKey] || workerKey;
    let hc = 0, tc = 0, tot = 0, qty = 0;
    const byJob = new Map();
    for (const r of wRows) {
      hc += r.hc; tc += r.tc; tot += r.total; qty += r.qty;
      byJob.set(r.jobDisplay, (byJob.get(r.jobDisplay) || 0) + r.total);
    }
    const topJobs = Array.from(byJob.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const maxJ = Math.max(1, ...topJobs.map(x => x[1]));

    const html = `
      <div class="drawer-kpis">
        <div class="mini-stat"><div class="mini-stat-lbl">Total Hrs</div><div class="mini-stat-val">${fmtHrs(tot)} h</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">Regular HC</div><div class="mini-stat-val" style="color:var(--green)">${fmtHrs(hc)} h</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">OT (TC)</div><div class="mini-stat-val" style="color:var(--amber)">${fmtHrs(tc)} h</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">Output Qty</div><div class="mini-stat-val" style="color:var(--accent)">${fmtInt(qty)}</div></div>
      </div>
      <div class="panel-card">
        <div class="panel-head"><h3>Top Jobs (${topJobs.length})</h3></div>
        <div class="hbar-list">
          ${topJobs.map(([j, h]) => `
            <div class="hbar-item">
              <div class="hbar-name">${esc(j)}</div>
              <div class="hbar-track"><div class="hbar-fill-hc" style="width:${(h / maxJ * 100).toFixed(1)}%"></div></div>
              <div class="hbar-val">${fmtHrs(h)} h</div>
            </div>`).join('')}
        </div>
      </div>
      <div class="panel-card">
        <div class="panel-head"><h3>Worklog Entries (${fmtInt(wRows.length)})</h3></div>
        <div class="table-wrap">
          <table class="data-table compact-table">
            <thead><tr><th>Date</th><th>Job</th><th>Time</th><th class="num">Total</th><th>Machine</th><th>Part / Task</th><th class="num">Qty</th></tr></thead>
            <tbody>
              ${wRows.slice(0, 150).map(r => `<tr>
                <td class="mono">${esc(r.dateIso || r.dateRaw)}</td>
                <td><b>${esc(r.jobDisplay)}</b></td>
                <td class="mono">${r.start || r.end ? `${esc(r.start)}–${esc(r.end)}` : '-'}</td>
                <td class="num">${fmtHrs(r.total)}</td>
                <td>${esc(r.machine || '-')}</td>
                <td>${esc([r.part, r.task].filter(Boolean).join(' · ') || '-')}</td>
                <td class="num">${r.qty > 0 ? fmtInt(r.qty) : '-'}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
    openDrawer(`👷 ${workerKey}`, `${full} · ${fmtInt(wRows.length)} entries`, html);
  }

  function openJobDrawer(jobKey) {
    const jRows = STATE.filteredRows.filter(r => r.jobDisplay === jobKey);
    let tot = 0, tc = 0, mach = 0, qty = 0;
    const workers = new Map();
    const parts = new Map();

    for (const r of jRows) {
      tot += r.total; tc += r.tc; mach += r.effMachHrs; qty += r.qty;
      if (r.worker) workers.set(r.worker, (workers.get(r.worker) || 0) + r.total);
      const pk = `${r.part || '-'} || ${r.task || '-'}`;
      const cur = parts.get(pk) || { part: r.part || '-', task: r.task || '-', hrs: 0, qty: 0, maxCum: 0 };
      cur.hrs += r.total; cur.qty += r.qty;
      if (r.cumQty > cur.maxCum) cur.maxCum = r.cumQty;
      parts.set(pk, cur);
    }

    const partList = Array.from(parts.values()).sort((a, b) => b.hrs - a.hrs);
    const wList = Array.from(workers.entries()).sort((a, b) => b[1] - a[1]);

    const html = `
      <div class="drawer-kpis">
        <div class="mini-stat"><div class="mini-stat-lbl">Man-Hours</div><div class="mini-stat-val">${fmtHrs(tot)} h</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">OT (TC)</div><div class="mini-stat-val" style="color:var(--amber)">${fmtHrs(tc)} h</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">Machine Hrs</div><div class="mini-stat-val" style="color:var(--purple)">${fmtHrs(mach)} h</div></div>
        <div class="mini-stat"><div class="mini-stat-lbl">Total Qty</div><div class="mini-stat-val" style="color:var(--accent)">${fmtInt(qty)}</div></div>
      </div>
      <div class="panel-card">
        <div class="panel-head"><h3>Parts &amp; Operations Breakdown (${partList.length})</h3></div>
        <div class="table-wrap">
          <table class="data-table compact-table">
            <thead><tr><th>Part (Tên chi tiết)</th><th>Operation (Công việc)</th><th class="num">Hours</th><th class="num">Qty</th><th class="num">Max Lũy kế</th></tr></thead>
            <tbody>
              ${partList.map(p => `<tr>
                <td><b>${esc(p.part)}</b></td>
                <td>${esc(p.task)}</td>
                <td class="num">${fmtHrs(p.hrs)}</td>
                <td class="num">${p.qty > 0 ? fmtInt(p.qty) : '-'}</td>
                <td class="num">${p.maxCum > 0 ? fmtInt(p.maxCum) : '-'}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="panel-card">
        <div class="panel-head"><h3>Workers Involved (${wList.length})</h3></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">
          ${wList.map(([w, h]) => `<span class="tag tag-info">${esc(w)}: ${fmtHrs(h)} h</span>`).join('')}
        </div>
      </div>`;
    openDrawer(`📦 Job: ${jobKey}`, `${fmtInt(jRows.length)} entries · ${wList.length} workers`, html);
  }

  /* ---------------- CSV Export ---------------- */
  function exportCsv() {
    const rows = STATE.filteredRows;
    if (!rows.length) { toast(t('noData'), true); return; }
    const headers = ['Date', 'Job', 'Type', 'Start', 'End', 'Shift', 'HC_Hrs', 'TC_Hrs', 'Total_Hrs', 'Machine', 'Machine_Hrs', 'Part', 'Task', 'Worker', 'Full_Name', 'Qty', 'Cum_Qty'];
    const csvCell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const lines = [headers.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.dateIso || r.dateRaw, r.job, r.direct ? 'Direct' : 'Indirect',
        r.start, r.end, r.shift, r.hc.toFixed(2), r.tc.toFixed(2), r.total.toFixed(2),
        r.machine, r.effMachHrs.toFixed(2), r.part, r.task, r.worker, r.workerFull,
        r.qty || '', r.cumQty || ''
      ].map(csvCell).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `KSP_Worklog_${STATE.site}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (window.KSPAuth) KSPAuth.log(APP_ID, 'WL_EXPORT', `${STATE.site} rows=${rows.length}`);
    toast(t('exportedCsv'));
  }

  /* ---------------- Event Wiring ---------------- */
  function bindEvents() {
    // Language switcher
    document.querySelectorAll('.lang-btn[data-lang]').forEach(b => {
      b.addEventListener('click', () => applyLang(b.dataset.lang));
    });

    // Portal / Logout
    $('btnPortal').addEventListener('click', () => { location.href = LOGIN_PAGE; });
    $('btnLogout').addEventListener('click', async () => {
      if (window.KSPAuth) await KSPAuth.logout();
      location.href = LOGIN_PAGE;
    });

    // Sidebar toggle (Desktop collapse; Mobile handled by theme_responsive.js)
    $('btnToggleSidebar').addEventListener('click', () => {
      if (window.innerWidth <= 900) return;
      const collapsed = $('appShell').classList.toggle('sb-collapsed');
      $('btnToggleSidebar').textContent = collapsed ? '▶' : '◀';
    });

    // Site switcher
    document.querySelectorAll('#siteGroup .seg-btn').forEach(b => {
      b.addEventListener('click', () => loadSiteData(b.dataset.site, false));
    });
    $('btnSwitchToHCM').addEventListener('click', () => loadSiteData('HCM', false));

    // View tabs
    document.querySelectorAll('#viewTabs .vtab').forEach(b => {
      b.addEventListener('click', () => {
        STATE.view = b.dataset.view;
        document.querySelectorAll('#viewTabs .vtab').forEach(x => x.classList.toggle('active', x === b));
        if (STATE.source !== 'empty') {
          document.querySelectorAll('.view-pane').forEach(p => {
            p.classList.toggle('hidden', p.id !== 'pane-' + STATE.view);
          });
          renderAll();
        }
      });
    });

    // Date filters & presets
    $('fltDateFrom').addEventListener('change', e => {
      STATE.filters.dateFrom = e.target.value;
      STATE.filters.preset = 'custom';
      document.querySelectorAll('#datePresets .chip-btn').forEach(b => b.classList.remove('active'));
      STATE.rawPage = 1; applyFiltersAndRender();
    });
    $('fltDateTo').addEventListener('change', e => {
      STATE.filters.dateTo = e.target.value;
      STATE.filters.preset = 'custom';
      document.querySelectorAll('#datePresets .chip-btn').forEach(b => b.classList.remove('active'));
      STATE.rawPage = 1; applyFiltersAndRender();
    });
    document.querySelectorAll('#datePresets .chip-btn').forEach(b => {
      b.addEventListener('click', () => applyDatePreset(b.dataset.preset));
    });

    // Shift & Work Type
    document.querySelectorAll('#shiftGroup .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        STATE.filters.shift = b.dataset.shift;
        document.querySelectorAll('#shiftGroup .seg-btn').forEach(x => x.classList.toggle('active', x === b));
        STATE.rawPage = 1; applyFiltersAndRender();
      });
    });
    document.querySelectorAll('#workTypeGroup .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        STATE.filters.workType = b.dataset.wtype;
        document.querySelectorAll('#workTypeGroup .seg-btn').forEach(x => x.classList.toggle('active', x === b));
        STATE.rawPage = 1; applyFiltersAndRender();
      });
    });

    // Worker / Machine / Search
    $('fltWorker').addEventListener('change', e => { STATE.filters.worker = e.target.value; STATE.rawPage = 1; applyFiltersAndRender(); });
    $('fltMachine').addEventListener('change', e => { STATE.filters.machine = e.target.value; STATE.rawPage = 1; applyFiltersAndRender(); });
    $('fltSearch').addEventListener('input', e => { STATE.filters.search = e.target.value; STATE.rawPage = 1; applyFiltersAndRender(); });

    // Quick insights
    document.querySelectorAll('#quickFilterNav .alert-btn').forEach(b => {
      b.addEventListener('click', () => {
        const qf = b.dataset.qf;
        STATE.filters.quick = STATE.filters.quick === qf ? '' : qf;
        document.querySelectorAll('#quickFilterNav .alert-btn').forEach(x => x.classList.toggle('active', x.dataset.qf === STATE.filters.quick));
        if (STATE.filters.quick === 'audit') {
          const audTab = document.querySelector('#viewTabs .vtab[data-view="audit"]');
          if (audTab) audTab.click();
        }
        STATE.rawPage = 1; applyFiltersAndRender();
      });
    });

    $('btnResetFilters').addEventListener('click', () => resetFilters(true));

    // Sub-table controls
    $('wkSearch').addEventListener('input', () => renderWorkersView(STATE.filteredRows));
    $('wkSort').addEventListener('change', () => renderWorkersView(STATE.filteredRows));
    $('jobSearch').addEventListener('input', () => renderJobsView(STATE.filteredRows));
    $('jobSort').addEventListener('change', () => renderJobsView(STATE.filteredRows));
    $('rawPageSize').addEventListener('change', e => { STATE.rawPageSize = parseInt(e.target.value, 10) || 100; STATE.rawPage = 1; renderRawView(STATE.filteredRows); });

    // Audit filters
    $('auFilterCat').addEventListener('change', e => { STATE.auditCat = e.target.value; renderAuditView(STATE.filteredRows); });
    document.querySelectorAll('[data-audit-cat]').forEach(card => {
      card.addEventListener('click', () => {
        STATE.auditCat = card.dataset.auditCat;
        $('auFilterCat').value = STATE.auditCat;
        renderAuditView(STATE.filteredRows);
      });
    });

    // Actions
    $('btnExportCsv').addEventListener('click', exportCsv);
    $('btnPrint').addEventListener('click', () => {
      if (window.KSPAuth) KSPAuth.log(APP_ID, 'PRINT_PDF', STATE.site);
      window.print();
    });
    $('btnRefreshTop').addEventListener('click', () => {
      if (window.KSPAuth) KSPAuth.log(APP_ID, 'WL_REFRESH', STATE.site);
      loadSiteData(STATE.site, true);
    });

    // Drawer
    $('btnCloseDrawer').addEventListener('click', closeDrawer);
    $('drawerBackdrop').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
  }

  /* ---------------- Init ---------------- */
  function init() {
    // Session Guard (allow local/open testing if no session or localhost ?demo=1, otherwise enforce KSPAuth)
    const isLocalDemo = new URLSearchParams(location.search).get('demo') === '1';
    if (!isLocalDemo && window.KSPAuth) {
      const g = KSPAuth.requireLogin(APP_ID, LOGIN_PAGE);
      if (!g) return;
      STATE.authMode = g.mode;
      STATE.user = g.mode === 'auth' ? g.session.user : null;
    }

    if (STATE.user) {
      $('userInfoText').innerHTML = `👤 <b>${esc(STATE.user.full_name)}</b> · ${esc(STATE.user.role)} · ${esc(STATE.user.branch || '-')}`;
      $('btnLogout').classList.remove('hidden');
      if (String(STATE.user.branch || '').toUpperCase() === 'HAN') STATE.site = 'HAN';
      if (window.KSPAuth) KSPAuth.log(APP_ID, 'OPEN_APP', STATE.site);
    }

    let savedLang = 'th';
    try { savedLang = localStorage.getItem(LANG_KEY) || 'th'; } catch (e) {}

    bindEvents();
    applyLang(savedLang);
    loadSiteData(STATE.site, false);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
