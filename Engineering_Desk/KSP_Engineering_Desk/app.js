/* KSP Engineering Work Desk - Main Application Logic (4-Language + Kanban/Table + Drive Deliverables) */
(function () {
  'use strict';

  const APP_ID = 'engineering_desk';
  const LOGIN_PAGE = '../../index.html';
  const LOCAL_DB_KEY = 'ksp_order_requests_local_v1';
  const LOCAL_KITS_KEY = 'ksp_eng_item_kits_local_v1';
  const LOCAL_API_URL_KEY = 'ksp_local_ai_url';
  const CACHE_KEY = 'ksp_eng_desk_cache_v1';
  const LANG_KEY = 'ksp_lang';
  const DIRECT_UPLOAD_LIMIT = 15 * 1024 * 1024;
  const CHUNK_SIZE = 8 * 1024 * 1024;
  const ENG_GROUPS = ['ENG_DRAWING', 'ENG_BOQ', 'ENG_QUOTE', 'ENG_OTHER', 'ITEM_SPEC'];
  const MAIN_STATUSES = ['NEW', 'REVIEWING', 'QUOTED', 'COMPLETED'];

  const state = {
    lang: 'th',
    authMode: 'open',
    role: 'admin',
    user: null,
    session: null,
    company: 'th',
    activeView: 'table',
    rows: [],
    selectedReqNo: null,
    previewRecord: null,
    modalEngItems: [],
    kits: [],
    kitEditor: null,
    erpSite: 'ALL',
    acTarget: 'job',
    acRowIdx: -1,
    acResults: [],
    acActiveIdx: 0,
    acEditable: false,
    acTimer: null,
    localApi: { online: false, total: 0, aiReady: false },
    aiLastResult: null
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  function dict() {
    const all = window.KSP_ED_I18N || {};
    return all[state.lang] || all.th || {};
  }

  function t(key, vars) {
    let val = dict()[key];
    if (val === undefined) val = ((window.KSP_ED_I18N || {}).th || {})[key] || key;
    if (vars && typeof val === 'string') {
      Object.keys(vars).forEach((k) => { val = val.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k])); });
    }
    return val;
  }

  function showToast(msg, type) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast ' + (type || '');
    el.style.display = 'block';
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.style.display = 'none'; }, 4000);
  }

  function formatBytes(b) {
    if (!b) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
  }

  function canManage() {
    return state.role === 'admin' || state.role === 'engineer';
  }

  function currentUserLabel() {
    return state.user ? (state.user.full_name || state.user.username) : 'Engineer (Local)';
  }

  function isAssignedToMe(rec) {
    const a = String(rec.assigned_to || '').trim().toLowerCase();
    if (!a) return false;
    if (!state.user) return a === 'engineer (local)';
    const fn = String(state.user.full_name || '').trim().toLowerCase();
    const un = String(state.user.username || '').trim().toLowerCase();
    return (fn && a === fn) || (un && a === un);
  }

  /* ==================== DUE DATE CALCULATIONS ==================== */
  function getDueInfo(rec) {
    const st = String(rec.status || 'NEW').toUpperCase();
    const dueStr = String(rec.due_date || '').slice(0, 10);
    if (st === 'COMPLETED' || st === 'CANCELLED') {
      return { state: 'done', days: null, label: st === 'COMPLETED' ? t('dueDone') : st, cls: 'due-done-tag', date: dueStr };
    }
    if (!dueStr || !/^\d{4}-\d{2}-\d{2}$/.test(dueStr)) {
      return { state: 'none', days: null, label: t('dueNone'), cls: 'due-ok-tag', date: '' };
    }
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const parts = dueStr.split('-').map(Number);
    const due = new Date(parts[0], parts[1] - 1, parts[2]);
    const diffDays = Math.round((due - today) / 86400000);

    if (diffDays < 0) {
      return { state: 'overdue', days: diffDays, label: t('dueOverdueDays', { n: Math.abs(diffDays) }), cls: 'due-overdue-tag', date: dueStr };
    }
    if (diffDays === 0) {
      return { state: 'soon', days: 0, label: t('dueToday'), cls: 'due-soon-tag', date: dueStr };
    }
    if (diffDays <= 3) {
      return { state: 'soon', days: diffDays, label: t('dueInDays', { n: diffDays }), cls: 'due-soon-tag', date: dueStr };
    }
    return { state: 'ok', days: diffDays, label: t('dueInDays', { n: diffDays }), cls: 'due-ok-tag', date: dueStr };
  }

  /* ==================== INIT & AUTH ==================== */
  function init() {
    const g = window.KSPAuth ? KSPAuth.requireLogin(APP_ID, LOGIN_PAGE) : { mode: 'open' };
    if (!g) return;
    state.authMode = g.mode;
    state.session = g.session || null;
    state.role = g.mode === 'auth' ? g.session.user.role : 'admin';
    state.user = g.mode === 'auth' ? g.session.user : null;

    if (window.KSPAuth && g.mode === 'auth') {
      KSPAuth.log(APP_ID, 'OPEN_APP', '');
    }

    if (state.authMode === 'auth' && state.user) {
      $('userInfoText').innerHTML = `👤 <b>${esc(state.user.full_name)}</b> · ${esc(state.user.role)} · ${esc(state.user.branch || '-')}`;
      $('btnLogout').classList.remove('hidden');
      if (String(state.user.branch || '').toUpperCase() === 'VN') state.company = 'vn';
    } else {
      $('userInfoText').innerHTML = `👤 <b>Local Mode</b> · admin`;
    }

    try { state.lang = localStorage.getItem(LANG_KEY) || 'th'; } catch (e) {}
    applyCompany(state.company);
    applyLanguage(state.lang);
    bindEvents();
    loadQueue(false);
    loadItemKits(false);
    checkLocalApiHealth();
  }

  function getLocalApiUrl() {
    try {
      const saved = localStorage.getItem(LOCAL_API_URL_KEY);
      if (saved) return saved.replace(/\/+$/, '');
    } catch (e) {}
    return String(window.KSP_LOCAL_AI_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
  }

  async function checkLocalApiHealth() {
    const base = getLocalApiUrl();
    if (!base) { state.localApi = { online: false, total: 0, aiReady: false }; updateLocalApiBadge(); return; }
    try {
      const r = await fetch(base + '/api/health', { method: 'GET' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      state.localApi = {
        online: !!data.ok,
        total: (data.db && data.db.total) || 0,
        aiReady: !!data.ai_ready
      };
    } catch (e) {
      state.localApi = { online: false, total: 0, aiReady: false };
    }
    updateLocalApiBadge();
  }

  function updateLocalApiBadge() {
    const el = $('erpCatalogInfo');
    if (!el) return;
    if (state.localApi.online) {
      el.textContent = t('localApiOnline', { n: Number(state.localApi.total || 0).toLocaleString() });
      el.style.color = '#86efac';
    } else {
      el.textContent = t('localApiOffline');
      el.style.color = 'var(--amber)';
    }
  }

  function configureLocalApiUrl() {
    const cur = getLocalApiUrl();
    const val = prompt(t('msgLocalApiPrompt'), cur);
    if (val === null) return;
    const cleaned = val.trim().replace(/\/+$/, '');
    try {
      if (cleaned) localStorage.setItem(LOCAL_API_URL_KEY, cleaned);
      else localStorage.removeItem(LOCAL_API_URL_KEY);
    } catch (e) {}
    showToast(t('msgLocalApiSaved'), 'ok');
    checkLocalApiHealth();
  }

  /* ==================== LANGUAGE & COMPANY ==================== */
  function applyLanguage(lang) {
    state.lang = (window.KSP_ED_I18N && window.KSP_ED_I18N[lang]) ? lang : 'th';
    try { localStorage.setItem(LANG_KEY, state.lang); } catch (e) {}
    document.documentElement.lang = state.lang;
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.toggle('active', b.dataset.lang === state.lang));

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const val = t(el.dataset.i18n);
      if (typeof val === 'string') el.textContent = val;
    });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
      const val = t(el.dataset.i18nPh);
      if (typeof val === 'string') el.placeholder = val;
    });

    renderSyncStatusBox();
    renderAll();
    if (state.selectedReqNo && $('detailModal').style.display === 'flex') {
      openDetailModal(state.selectedReqNo);
    }
  }

  function applyCompany(code) {
    state.company = code === 'vn' ? 'vn' : 'th';
    document.querySelectorAll('[data-company]').forEach((b) => b.classList.toggle('active', b.dataset.company === state.company));
    const prof = (window.KSP_COMPANY_PROFILES && window.KSP_COMPANY_PROFILES[state.company]) || null;
    if (prof && prof.logo) {
      $('uiLogo').src = prof.logo;
      $('uiLogo').classList.remove('hidden');
      $('uiLogoFallback').classList.add('hidden');
    } else {
      $('uiLogo').classList.add('hidden');
      $('uiLogoFallback').classList.remove('hidden');
      $('uiLogoFallback').textContent = state.company === 'vn' ? 'KSP VN' : 'KSP TH';
    }
    if (state.activeView === 'preview') renderA4Preview();
  }

  function renderSyncStatusBox() {
    const permLine = `<div style="margin-top:6px; color:${canManage() ? 'var(--accent)' : 'var(--amber)'}">${esc(canManage() ? t('roleCanEdit') : t('roleReadOnly'))}</div>`;
    if (state.authMode === 'auth' && state.user) {
      $('syncInfoBox').innerHTML = `<span style="color:var(--green)">${esc(t('syncOnlineTitle'))}</span><br>${esc(t('syncOnlineDesc'))}${permLine}`;
      $('mModePill').textContent = t('modeOnline');
      $('mModePill').className = 'pill ok';
    } else {
      $('syncInfoBox').innerHTML = `<span style="color:var(--amber)">${esc(t('syncLocalTitle'))}</span><br>${esc(t('syncLocalDesc'))}${permLine}`;
      $('mModePill').textContent = t('modeLocal');
      $('mModePill').className = 'pill warn';
    }
  }

  /* ==================== DATA LOADING (SHEETS / LOCAL) ==================== */
  function getLocalRequests() {
    try { return JSON.parse(localStorage.getItem(LOCAL_DB_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveLocalRequests(rows) {
    try { localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(rows)); } catch (e) {}
  }

  async function loadQueue(force) {
    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      if (!force && !state.rows.length) {
        try {
          const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
          if (Array.isArray(cached) && cached.length) {
            state.rows = cached;
            renderAll();
          }
        } catch (e) {}
      }
      const btns = [$('btnRefreshTop'), $('btnSyncSidebar')];
      btns.forEach((b) => { if (b) b.disabled = true; });
      try {
        const res = await KSPAuth.call('listRequests', {
          token: state.session.token,
          app: APP_ID,
          force: !!force
        });
        if (res.ok) {
          state.rows = res.requests || [];
          try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.rows)); } catch (e) {}
          const now = new Date();
          $('lastSyncTime').textContent = `Sync ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
        } else if (res.error === 'UNAUTHORIZED') {
          showToast(t('msgSessionExpired'), 'err');
        } else {
          showToast(t('msgLoadErr') + (res.error || 'UNKNOWN'), 'err');
        }
      } catch (e) {
        showToast(t('msgLoadErr') + e.message, 'err');
      } finally {
        btns.forEach((b) => { if (b) b.disabled = false; });
      }
    } else {
      state.rows = getLocalRequests();
    }
    populateAssigneeOptions();
    renderAll();
  }

  function populateAssigneeOptions() {
    const sel = $('fAssignee');
    const currentVal = sel.value;
    const names = new Set();
    if (state.user && state.user.full_name) names.add(state.user.full_name.trim());
    state.rows.forEach((r) => {
      const a = String(r.assigned_to || '').trim();
      if (a) names.add(a);
    });
    const sorted = Array.from(names).sort((a, b) => a.localeCompare(b));

    sel.innerHTML = `
      <option value="">${esc(t('optAllAssignee'))}</option>
      <option value="__UNASSIGNED__">${esc(t('optUnassigned'))}</option>
      <option value="__MINE__">${esc(t('optMine'))}</option>
      ${sorted.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}
    `;
    sel.value = currentVal;

    $('assigneeDatalist').innerHTML = sorted.map((n) => `<option value="${esc(n)}">`).join('');
  }

  /* ==================== FILTERING & SORTING ==================== */
  function getFilteredRows() {
    const q = ($('fSearch').value || '').trim().toLowerCase();
    const cat = $('fCategory').value;
    const st = $('fStatus').value;
    const pri = $('fPriority').value;
    const asg = $('fAssignee').value;
    const due = $('fDue').value;
    const sort = $('fSort').value;
    const showCancelled = $('chkShowCancelled').checked;

    const priRank = { critical: 0, urgent: 1, normal: 2 };

    const out = state.rows.filter((r) => {
      const rSt = String(r.status || 'NEW').toUpperCase();
      if (!showCancelled && !st && rSt === 'CANCELLED') return false;
      if (cat && String(r.category || '').toUpperCase() !== cat) return false;
      if (st && rSt !== st) return false;
      if (pri && String(r.priority || 'normal').toLowerCase() !== pri) return false;
      if (asg === '__UNASSIGNED__' && String(r.assigned_to || '').trim()) return false;
      if (asg === '__MINE__' && !isAssignedToMe(r)) return false;
      if (asg && asg !== '__UNASSIGNED__' && asg !== '__MINE__' && String(r.assigned_to || '').trim() !== asg) return false;

      if (due) {
        const dInfo = getDueInfo(r);
        if (due === 'overdue' && dInfo.state !== 'overdue') return false;
        if (due === 'soon' && dInfo.state !== 'soon') return false;
      }

      if (q) {
        const hay = [
          r.request_no, r.project_name, r.customer_name, r.requester_name,
          r.assigned_to, r.boq_no, r.quotation_no, r.category
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (sort === 'due_asc') {
        const da = String(a.due_date || '9999-12-31').slice(0, 10);
        const db = String(b.due_date || '9999-12-31').slice(0, 10);
        return da.localeCompare(db);
      }
      if (sort === 'priority') {
        const pa = priRank[String(a.priority || 'normal').toLowerCase()] ?? 2;
        const pb = priRank[String(b.priority || 'normal').toLowerCase()] ?? 2;
        if (pa !== pb) return pa - pb;
        return String(a.due_date || '9999-12-31').localeCompare(String(b.due_date || '9999-12-31'));
      }
      if (sort === 'updated') {
        return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
      }
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });

    return out;
  }

  /* ==================== RENDER STATS, ALERTS, BOARD & TABLE ==================== */
  function renderAll() {
    renderMetricsAndSidebar();
    const filtered = getFilteredRows();
    if (state.activeView === 'board') renderKanbanBoard(filtered);
    else if (state.activeView === 'table') renderQueueTable(filtered);
    else if (state.activeView === 'preview') renderA4Preview();
  }

  function renderMetricsAndSidebar() {
    const activeRows = state.rows.filter((r) => String(r.status || 'NEW').toUpperCase() !== 'CANCELLED');
    const cntNew = activeRows.filter((r) => String(r.status || 'NEW').toUpperCase() === 'NEW').length;
    const cntActive = activeRows.filter((r) => ['REVIEWING', 'IN_PROGRESS'].includes(String(r.status || '').toUpperCase())).length;
    const cntDone = activeRows.filter((r) => ['QUOTED', 'COMPLETED'].includes(String(r.status || '').toUpperCase())).length;

    let cntOverdue = 0, cntSoon = 0, cntUnassigned = 0, cntMine = 0;
    const catCounts = { ALL: activeRows.length, FEED: 0, FARM: 0, FOOD: 0, SPECIAL: 0, CO: 0 };

    activeRows.forEach((r) => {
      const c = String(r.category || '').toUpperCase();
      if (catCounts[c] !== undefined) catCounts[c]++;
      const d = getDueInfo(r);
      if (d.state === 'overdue') cntOverdue++;
      if (d.state === 'soon') cntSoon++;
      const st = String(r.status || 'NEW').toUpperCase();
      if (!String(r.assigned_to || '').trim() && st !== 'COMPLETED') cntUnassigned++;
      if (isAssignedToMe(r) && st !== 'COMPLETED') cntMine++;
    });

    $('mTotal').textContent = String(activeRows.length);
    $('mNew').textContent = String(cntNew);
    $('mActive').textContent = String(cntActive);
    $('mDone').textContent = String(cntDone);

    Object.keys(catCounts).forEach((k) => {
      const el = $('cntCat_' + k);
      if (el) el.textContent = String(catCounts[k]);
    });

    $('cntOverdue').textContent = String(cntOverdue);
    $('cntDueSoon').textContent = String(cntSoon);
    $('cntUnassigned').textContent = String(cntUnassigned);
    $('cntMyJobs').textContent = String(cntMine);

    const setHas = (qf, n) => {
      const btn = document.querySelector(`[data-quick-filter="${qf}"]`);
      if (btn) btn.classList.toggle('has-items', n > 0);
    };
    setHas('overdue', cntOverdue);
    setHas('soon', cntSoon);
    setHas('unassigned', cntUnassigned);
    setHas('mine', cntMine);

    // Due Alert Pill & Banner
    const totalDueAlerts = cntOverdue + cntSoon;
    $('mDueAlertPill').classList.toggle('hidden', totalDueAlerts === 0);
    $('mDueAlertText').textContent = `${cntOverdue} / ${cntSoon}`;

    const banner = $('dueBanner');
    if (totalDueAlerts > 0) {
      banner.classList.remove('hidden');
      $('dueBannerText').textContent = t('dueOverdueBanner', { overdue: cntOverdue, soon: cntSoon });
      $('btnBannerOverdue').classList.toggle('hidden', cntOverdue === 0);
      $('btnBannerSoon').classList.toggle('hidden', cntSoon === 0);
    } else {
      banner.classList.add('hidden');
    }

    // Highlight active sidebar category
    const curCat = $('fCategory').value;
    document.querySelectorAll('[data-sb-cat]').forEach((b) => {
      b.classList.toggle('active', b.dataset.sbCat === curCat);
    });
  }

  function renderKanbanBoard(rows) {
    const wrap = $('viewBoard');
    const cols = $('chkShowCancelled').checked ? MAIN_STATUSES.concat(['CANCELLED']) : MAIN_STATUSES.slice();
    const priMap = { normal: t('priShortNormal'), urgent: t('priShortUrgent'), critical: t('priShortCritical') };

    wrap.innerHTML = cols.map((status) => {
      const items = rows.filter((r) => String(r.status || 'NEW').toUpperCase() === status);
      return `
        <div class="kanban-col">
          <div class="kanban-col-head">
            <div class="kanban-col-title">
              <span class="status-badge st-${status}">${status}</span>
            </div>
            <span class="step-badge">${items.length}</span>
          </div>
          <div class="kanban-col-body">
            ${items.length ? items.map((r) => {
              const pri = String(r.priority || 'normal').toLowerCase();
              const due = getDueInfo(r);
              let attCount = 0;
              try { attCount = JSON.parse(r.attachments_json || '[]').length; } catch (e) {}
              const canQuickClaim = canManage() && !String(r.assigned_to || '').trim() && status !== 'COMPLETED' && status !== 'CANCELLED';
              return `
                <div class="job-card pri-${esc(pri)} ${due.state === 'overdue' ? 'due-overdue' : ''}" data-open-req="${esc(r.request_no)}">
                  <div class="jc-row-left">
                    <span class="jc-reqno">${esc(r.request_no)}</span>
                    <span class="cat-pill cat-${esc(r.category)}">${esc(r.category)}</span>
                    <span class="jc-title">${esc(r.project_name || '-')}</span>
                    <span class="jc-cust">🏢 ${esc(r.customer_name || '-')} · 👤 ${esc(r.requester_name || r.requester_username || '-')}</span>
                  </div>
                  <div class="jc-row-mid">
                    <span class="due-tag ${due.cls}">📅 ${esc(due.date || '-')} (${esc(due.label)})</span>
                    <span class="pri-tag pri-tag-${esc(pri)}">${pri === 'critical' ? '🔥 ' : pri === 'urgent' ? '⚡ ' : ''}${esc(priMap[pri] || pri)}</span>
                    ${(r.boq_no || r.quotation_no) ? `<span style="font-size:11.5px; color:#93c5fd;">📑 ${esc([r.boq_no, r.quotation_no].filter(Boolean).join(' · '))}</span>` : ''}
                  </div>
                  <div class="jc-row-right">
                    <span>👷 ${esc(r.assigned_to || t('unassignedLabel'))}</span>
                    ${attCount ? `<span>📎 ${attCount}</span>` : ''}
                    <button type="button" class="btn btn-xs btn-primary" data-open-req="${esc(r.request_no)}">${esc(t('btnOpen'))}</button>
                    ${canQuickClaim ? `<button type="button" class="btn btn-xs btn-success" data-claim-req="${esc(r.request_no)}">${esc(t('btnClaim'))}</button>` : ''}
                  </div>
                </div>
              `;
            }).join('') : `<div class="kanban-empty">${esc(t('colEmpty'))}</div>`}
          </div>
        </div>
      `;
    }).join('');

    wrap.querySelectorAll('[data-open-req]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-claim-req]')) return;
        openDetailModal(card.dataset.openReq);
      });
    });
    wrap.querySelectorAll('[data-claim-req]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        quickClaimJob(btn.dataset.claimReq, btn);
      });
    });
  }

  function renderQueueTable(rows) {
    const tb = $('queueTableBody');
    const priMap = { normal: t('priShortNormal'), urgent: t('priShortUrgent'), critical: t('priShortCritical') };
    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="11" style="text-align:center; padding:26px; color:var(--muted)">${esc(t('tableEmpty'))}</td></tr>`;
      return;
    }

    tb.innerHTML = rows.map((r) => {
      const st = String(r.status || 'NEW').toUpperCase();
      const pri = String(r.priority || 'normal').toLowerCase();
      const due = getDueInfo(r);
      const pct = Math.max(0, Math.min(100, parseInt(r.progress_pct, 10) || (st === 'COMPLETED' ? 100 : 0)));
      const canQuickClaim = canManage() && !String(r.assigned_to || '').trim() && st !== 'COMPLETED' && st !== 'CANCELLED';
      return `
        <tr class="${due.state === 'overdue' ? 'row-overdue' : ''}" data-row-req="${esc(r.request_no)}" style="cursor:pointer">
          <td style="white-space:nowrap">
            <button type="button" class="btn btn-xs btn-primary" data-open-req="${esc(r.request_no)}">${esc(t('btnOpen'))}</button>
            ${canQuickClaim ? `<button type="button" class="btn btn-xs btn-success" data-claim-req="${esc(r.request_no)}" style="margin-left:4px">${esc(t('btnClaim'))}</button>` : ''}
          </td>
          <td><b style="color:var(--accent)">${esc(r.request_no)}</b></td>
          <td><span class="cat-pill cat-${esc(r.category)}">${esc(r.category)}</span></td>
          <td>
            <div style="font-weight:700; color:#fff">${esc(r.project_name)}</div>
            <div style="font-size:11.5px; color:var(--muted)">${esc(r.customer_name)}</div>
          </td>
          <td>${esc(r.requester_name || r.requester_username || '-')}</td>
          <td style="white-space:nowrap">
            <div>${esc(due.date || '-')}</div>
            <span class="due-tag ${due.cls}" style="margin-top:2px">${esc(due.label)}</span>
          </td>
          <td style="white-space:nowrap"><span class="pri-tag pri-tag-${esc(pri)}">${esc(priMap[pri] || pri)}</span></td>
          <td><span class="status-badge st-${esc(st)}">${esc(st)}</span></td>
          <td>${esc(r.assigned_to || t('unassignedLabel'))}</td>
          <td style="min-width:92px">
            <div style="font-size:11px; color:var(--muted); margin-bottom:2px">${pct}%</div>
            <div class="jc-prog-bg"><div class="jc-prog-fill ${pct >= 100 ? 'done' : ''}" style="width:${pct}%"></div></div>
          </td>
          <td style="font-size:11.5px">
            ${r.boq_no ? `<div>BOQ: <b>${esc(r.boq_no)}</b></div>` : ''}
            ${r.quotation_no ? `<div>QT: <b>${esc(r.quotation_no)}</b></div>` : ''}
            ${(!r.boq_no && !r.quotation_no) ? '<span style="color:var(--muted)">-</span>' : ''}
          </td>
        </tr>
      `;
    }).join('');

    tb.querySelectorAll('tr[data-row-req]').forEach((tr) => {
      tr.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        openDetailModal(tr.dataset.rowReq);
      });
    });
    tb.querySelectorAll('[data-open-req]').forEach((el) => {
      el.addEventListener('click', () => openDetailModal(el.dataset.openReq));
    });
    tb.querySelectorAll('[data-claim-req]').forEach((btn) => {
      btn.addEventListener('click', () => quickClaimJob(btn.dataset.claimReq, btn));
    });
  }

  /* ==================== QUICK CLAIM & SAVE ENGINEERING RECORD ==================== */
  async function quickClaimJob(reqNo, triggerBtn) {
    if (!canManage()) return;
    const rec = state.rows.find((r) => r.request_no === reqNo);
    if (!rec) return;
    const me = currentUserLabel();
    const nextStatus = String(rec.status || 'NEW').toUpperCase() === 'NEW' ? 'REVIEWING' : rec.status;
    if (triggerBtn) triggerBtn.disabled = true;

    const ok = await persistEngineeringUpdate(rec, {
      status: nextStatus,
      assigned_to: me,
      progress_pct: parseInt(rec.progress_pct, 10) || (nextStatus === 'REVIEWING' ? 10 : 0)
    });
    if (triggerBtn) triggerBtn.disabled = false;
    if (ok) showToast(t('msgClaimedOk') + reqNo, 'ok');
  }

  async function persistEngineeringUpdate(rec, fields) {
    const payload = {
      status: fields.status || rec.status || 'NEW',
      assigned_to: fields.assigned_to !== undefined ? fields.assigned_to : (rec.assigned_to || ''),
      progress_pct: fields.progress_pct !== undefined ? fields.progress_pct : (parseInt(rec.progress_pct, 10) || 0),
      boq_no: fields.boq_no !== undefined ? fields.boq_no : (rec.boq_no || ''),
      quotation_no: fields.quotation_no !== undefined ? fields.quotation_no : (rec.quotation_no || ''),
      actual_delivery_date: fields.actual_delivery_date !== undefined ? fields.actual_delivery_date : (rec.actual_delivery_date || ''),
      engineering_note: fields.engineering_note !== undefined ? fields.engineering_note : (rec.engineering_note || ''),
      admin_note: fields.admin_note !== undefined ? fields.admin_note : (rec.admin_note || ''),
      engineering_items_json: fields.engineering_items_json !== undefined ? fields.engineering_items_json : (rec.engineering_items_json || '[]')
    };

    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('updateRequestStatus', Object.assign({
          token: state.session.token,
          app: APP_ID,
          request_no: rec.request_no
        }, payload));
        if (!res.ok) throw new Error(res.error || 'UPDATE_FAILED');
        Object.assign(rec, payload, { updated_at: res.updated_at || rec.updated_at });
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.rows)); } catch (e) {}
        populateAssigneeOptions();
        renderAll();
        if (fields.engineering_items_json && fields.engineering_items_json !== '[]' && res.items_saved !== true) {
          showToast('⚠️ บันทึกสถานะแล้ว แต่ Code.gs บน Google Apps Script ยังเป็นเวอร์ชันเก่า (ยังไม่มีคอลัมน์ engineering_items_json) กรุณา Deploy Code.gs ใหม่', 'err');
          return false;
        }
        return true;
      } catch (e) {
        showToast(e.message, 'err');
        return false;
      }
    } else {
      Object.assign(rec, payload, { updated_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
      saveLocalRequests(state.rows);
      populateAssigneeOptions();
      renderAll();
      return true;
    }
  }

  /* ==================== JOB DETAIL & WORK DESK MODAL ==================== */
  function buildCategoryModalHtml(cat, cd) {
    const kv = (lbl, val, span2) => `<div${span2 ? ' class="col-span-2"' : ''}><div class="kv-lbl">${esc(lbl)}</div><div class="kv-val">${esc(val || '-')}</div></div>`;
    if (cat === 'FOOD') {
      return `<div class="grid-2">
        ${kv(t('foodWorkCats'), (cd.work_categories || []).join(', '), true)}
        ${kv(t('foodZone'), cd.zone_type)}
        ${kv(t('foodStd'), cd.temp_and_standard)}
      </div>`;
    }
    if (cat === 'FARM') {
      return `<div class="grid-3">
        ${kv(t('farmAnimal'), cd.animal_type)}
        ${kv(t('farmHouses'), cd.house_count)}
        ${kv(t('farmDim'), cd.house_dimension)}
        ${kv(t('farmCap'), cd.capacity_per_house)}
        ${kv(t('farmPower'), cd.electrical_supply, true)}
      </div>
      <div style="margin-top:8px">${kv(t('farmSys'), (cd.farm_systems || []).join(', '))}</div>`;
    }
    if (cat === 'FEED') {
      return `<div class="grid-3">
        ${kv(t('feedType'), cd.work_nature)}
        ${kv(t('feedTph'), cd.target_capacity_tph)}
        ${kv(t('feedProd'), cd.feed_product)}
      </div>
      <div style="margin-top:8px">${kv(t('feedAreas'), (cd.process_areas || []).join(', '))}</div>`;
    }
    if (cat === 'SPECIAL') {
      return `<div class="grid-2">
        ${kv(t('specGroup'), cd.special_group)}
        ${kv(t('specBudget'), cd.target_budget)}
        ${kv(t('specObj'), cd.objective, true)}
        ${kv(t('specKpi'), cd.key_spec_kpi, true)}
      </div>`;
    }
    if (cat === 'CO') {
      const items = cd.items || [];
      return `<div class="grid-2" style="margin-bottom:8px">
        ${kv(t('coType'), cd.order_type)}
        ${kv(t('coRef'), cd.ref_doc)}
        ${kv(t('coScope'), cd.delivery_scope)}
        ${kv(t('coMethod'), cd.delivery_method)}
        ${kv(t('coAddr'), cd.delivery_address, true)}
      </div>
      <div class="kv-lbl" style="margin-bottom:4px">${esc(t('coItemsTitle'))} (${items.length})</div>
      <div class="items-table-wrap">
        <table class="data-table">
          <thead><tr><th style="width:32px">#</th><th>${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th>${esc(t('thCoQty'))}</th><th>${esc(t('thCoUnit'))}</th><th>${esc(t('thCoRemark'))}</th></tr></thead>
          <tbody>
            ${items.length ? items.map((it, i) => `
              <tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td><td>${esc(it.remark || '-')}</td></tr>
            `).join('') : '<tr><td colspan="6" style="text-align:center; color:var(--muted)">-</td></tr>'}
          </tbody>
        </table>
      </div>`;
    }
    return '<div style="color:var(--muted)">-</div>';
  }

  function renderAttachmentListHtml(list, emptyText) {
    if (!list.length) return `<div style="color:var(--muted); font-size:12px">${esc(emptyText)}</div>`;
    return list.map((a) => {
      const isImg = String(a.mime_type || '').startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(a.name || '');
      const thumb = a.thumbUrl || (isImg && a.id ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(a.id)}&sz=w160` : '');
      const metaExtra = [formatBytes(a.size), a.uploaded_by ? `👤 ${a.uploaded_by}` : '', a.uploaded_at ? String(a.uploaded_at).slice(0, 16) : ''].filter(Boolean).join(' · ');
      return `
        <div class="file-chip">
          <div class="file-chip-left">
            ${thumb ? `<img class="file-thumb" src="${thumb}" alt="" onerror="this.style.display='none'">` : `<span style="font-size:18px">📄</span>`}
            <div style="min-width:0">
              <div class="file-name" title="${esc(a.name)}">[${esc(a.group)}] ${esc(a.name)}</div>
              <div class="file-size">${esc(metaExtra)}</div>
            </div>
          </div>
          ${a.url ? `<a href="${esc(a.url)}" target="_blank" class="btn btn-xs" style="text-decoration:none">${esc(t('btnOpenFile'))}</a>` : ''}
        </div>
      `;
    }).join('');
  }

  function openDetailModal(reqNo) {
    const rec = state.rows.find((r) => r.request_no === reqNo);
    if (!rec) return;
    state.selectedReqNo = reqNo;
    state.previewRecord = rec;

    const due = getDueInfo(rec);
    const st = String(rec.status || 'NEW').toUpperCase();
    $('modalTitle').innerHTML = `
      <span style="color:var(--accent)">${esc(rec.request_no)}</span>
      <span class="cat-pill cat-${esc(rec.category)}">${esc(rec.category)}</span>
      <span class="status-badge st-${esc(st)}">${esc(st)}</span>
      <span class="due-tag ${due.cls}">📅 ${esc(due.date || '-')} (${esc(due.label)})</span>
    `;

    let atts = [];
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    const salesAtts = atts.filter((a) => !ENG_GROUPS.includes(String(a.group || '').toUpperCase()));
    const engAtts = atts.filter((a) => ENG_GROUPS.includes(String(a.group || '').toUpperCase()));

    let catData = {};
    try { catData = JSON.parse(rec.category_data_json || '{}'); } catch (e) {}

    const priMap = { normal: t('priNormal'), urgent: t('priUrgent'), critical: t('priCritical') };
    const meetMap = { none: t('meetNone'), meeting: t('meetMeeting'), survey: t('meetSurvey') };
    const drawMap = { yes: t('drawYes'), partial: t('drawPartial'), no: t('drawNo') };
    const compMap = { complete: t('compComplete'), preliminary: t('compPrelim'), sketch: t('compSketch'), spec_only: t('compSpecOnly'), none: t('compNone') };
    const pct = Math.max(0, Math.min(100, parseInt(rec.progress_pct, 10) || (st === 'COMPLETED' ? 100 : 0)));
    const editable = canManage();
    const dis = editable ? '' : 'disabled';

    // Load Engineering Costing Items
    let parsedItems = [];
    try { parsedItems = JSON.parse(rec.engineering_items_json || '[]'); } catch (e) { parsedItems = []; }
    if (!Array.isArray(parsedItems) || !parsedItems.length) {
      parsedItems = [{
        item: '', desc: '', qty: '1', um: 'Set',
        unit_cost: '', current_cost: '', manual_cost: '',
        purch_price: '', purch_updated_at: '', purch_by: '',
        purch_confirmed: false, site: '', spec_files: []
      }];
    }
    state.modalEngItems = parsedItems.map((it) => ({
      row_type: it.row_type === 'task' ? 'task' : 'item',
      item: it.item || '',
      desc: it.desc || '',
      qty: it.qty != null ? String(it.qty) : '1',
      um: it.um || 'Set',
      unit_cost: it.unit_cost != null ? String(it.unit_cost) : '',
      current_cost: it.current_cost != null ? String(it.current_cost) : '',
      manual_cost: it.manual_cost != null ? String(it.manual_cost) : (it.cost != null ? String(it.cost) : ''),
      purch_price: it.purch_price != null ? String(it.purch_price) : '',
      purch_updated_at: it.purch_updated_at || '',
      purch_by: it.purch_by || '',
      purch_note: it.purch_note || '',
      purch_confirmed: !!it.purch_confirmed,
      site: it.site || '',
      spec_files: Array.isArray(it.spec_files) ? it.spec_files : [],
      purch_files: Array.isArray(it.purch_files) ? it.purch_files : []
    }));

    $('modalBody').innerHTML = `
      <div class="modal-stack">
        <!-- SECTION 1: GENERAL & CUSTOMER INFO (FROM SALES) -->
        <div class="modal-sec">
          <div class="modal-sec-title">${esc(t('secGeneral'))}</div>
          <div class="grid-2">
            <div><div class="kv-lbl">${esc(t('fProjectName'))}</div><div class="kv-val" style="font-weight:700">${esc(rec.project_name || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fCustomerName'))}</div><div class="kv-val" style="font-weight:700">${esc(rec.customer_name || '-')}</div></div>
            <div class="col-span-2"><div class="kv-lbl">${esc(t('fSiteLocation'))}</div><div class="kv-val">${esc(rec.site_location || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fCustomerContact'))}</div><div class="kv-val">${esc(rec.customer_contact || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('mRequester'))}</div><div class="kv-val">${esc(rec.requester_name || rec.requester_username || '-')} (${esc(rec.requester_branch || '-')}) · ${esc(String(rec.created_at || '').slice(0, 16))}</div></div>
            <div class="col-span-2"><div class="kv-lbl">${esc(t('fCustomerStatus'))}</div><div class="kv-val">${esc(rec.customer_status || '-')}</div></div>
          </div>
        </div>

        <!-- SECTION 2: SCHEDULE & SUPPORT SCOPE -->
        <div class="modal-sec">
          <div class="modal-sec-title">${esc(t('secSchedule'))}</div>
          <div class="grid-2">
            <div><div class="kv-lbl">${esc(t('fPriority'))}</div><div class="kv-val">${esc(priMap[rec.priority] || rec.priority || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fDueDate'))}</div><div class="kv-val" style="font-weight:700">${esc(String(rec.due_date || '').slice(0, 10) || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fMeetingType'))}</div><div class="kv-val">${esc(meetMap[rec.meeting_type] || rec.meeting_type || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fMeetingDt'))}</div><div class="kv-val">${esc(rec.meeting_datetime || '-')}</div></div>
            <div class="col-span-2"><div class="kv-lbl">${esc(t('fSupportScope'))}</div><div class="kv-val">${esc(rec.support_scope || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fHasDrawings'))}</div><div class="kv-val">${esc(drawMap[rec.has_drawings] || rec.has_drawings || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fCompleteness'))}</div><div class="kv-val">${esc(compMap[rec.drawing_completeness] || rec.drawing_completeness || '-')}</div></div>
          </div>
        </div>

        <!-- SECTION 3: CATEGORY-SPECIFIC DETAILS -->
        <div class="modal-sec">
          <div class="modal-sec-title">${esc(t('catHead' + rec.category) || rec.category)}</div>
          ${buildCategoryModalHtml(rec.category, catData)}
        </div>

        <!-- SECTION 4: SPECIAL NOTES & SALES ATTACHMENTS -->
        <div class="modal-sec">
          <div class="modal-sec-title">
            <span>${esc(t('secSpecial'))}</span>
            ${rec.drive_folder_url ? `<a href="${esc(rec.drive_folder_url)}" target="_blank" class="btn btn-xs btn-primary" style="text-decoration:none">${esc(t('btnOpenDrive'))}</a>` : ''}
          </div>
          <div style="margin-bottom:10px">
            <div class="kv-lbl">${esc(t('fSpecialNotes'))}</div>
            <div class="kv-val" style="white-space:pre-wrap">${esc(rec.special_notes || '-')}</div>
          </div>
          <div style="font-size:12px; font-weight:700; color:var(--accent); margin-bottom:6px">${esc(t('salesAttTitle'))} (${salesAtts.length})</div>
          <div class="file-list">${renderAttachmentListHtml(salesAtts, t('noSalesAtt'))}</div>
        </div>

        <!-- SECTION 5 (STACKED BELOW): ENGINEERING WORK RECORD & ITEM TABLE -->
        <div class="modal-sec eng-panel">
          <div class="modal-sec-title">
            <span>${esc(t('engPanelTitle'))}</span>
            ${editable ? `<button type="button" class="btn btn-xs btn-primary" id="btnModalClaim">${esc(t('btnClaim'))}</button>` : ''}
          </div>

          <div class="grid-4">
            <div>
              <label class="field-label">${esc(t('lblStatus'))}</label>
              <select id="m_status" ${dis}>
                ${['NEW', 'REVIEWING', 'QUOTED', 'COMPLETED', 'CANCELLED'].map((s) =>
                  `<option value="${s}" ${st === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="field-label">${esc(t('lblAssigned'))}</label>
              <input type="text" id="m_assigned" list="assigneeDatalist" value="${esc(rec.assigned_to || '')}" placeholder="${esc(t('phAssigned'))}" ${dis}>
            </div>
            <div>
              <label class="field-label">${esc(t('lblBoqNo'))}</label>
              <input type="text" id="m_boq_no" value="${esc(rec.boq_no || '')}" placeholder="${esc(t('phBoqNo'))}" ${dis}>
            </div>
            <div>
              <label class="field-label">${esc(t('lblQuoteNo'))}</label>
              <input type="text" id="m_quote_no" value="${esc(rec.quotation_no || '')}" placeholder="${esc(t('phQuoteNo'))}" ${dis}>
            </div>
          </div>

          <!-- FREQUENT ITEM KITS BAR -->
          ${editable ? `
            <div class="kit-bar" style="margin-top:12px;">
              <span style="font-size:12px; font-weight:700; color:#fde68a;">${esc(t('kitBarLabel'))}</span>
              <select id="m_kit_select">${buildKitOptionsHtml(rec.category)}</select>
              <button type="button" class="btn btn-xs btn-amber" id="btnApplyKit">${esc(t('btnApplyKit'))}</button>
              <button type="button" class="btn btn-xs" id="btnSaveTableAsKit">${esc(t('btnSaveAsKit'))}</button>
              <button type="button" class="btn btn-xs" id="btnOpenKitFromJob">${esc(t('btnManageKits'))}</button>
            </div>
          ` : ''}

          <!-- GEMINI AI ANALYSIS OUTPUT BOX -->
          <div id="aiAnalysisBox" class="ai-result-box hidden"></div>

          <!-- ENGINEERING ITEM / COSTING TABLE (EXCEL GRID + TASK GROUPING) -->
          <div class="eng-items-head">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <div class="eng-items-title">${esc(t('engItemsTitle'))}</div>
              ${editable ? `
                <select id="erpPullSite" class="btn btn-xs" style="padding:3px 8px; font-weight:700;" title="เลือกฐานข้อมูลหลัก ERP (หากไม่พบจะอ้างอิงอีกฐานอัตโนมัติ)">
                  <option value="BD" ${state.erpSite !== 'HD' ? 'selected' : ''}>ERP: BD → HD</option>
                  <option value="HD" ${state.erpSite === 'HD' ? 'selected' : ''}>ERP: HD → BD</option>
                </select>
                <button type="button" class="btn btn-xs" id="btnPullErpCosts" title="${esc(t('btnPullErpCosts'))}">${esc(t('btnPullErpCosts'))}</button>
              ` : ''}
            </div>
            ${editable ? `
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <button type="button" class="btn btn-xs" id="btnXlUndo" title="Undo (Ctrl+Z)" disabled>${esc(t('btnXlUndo'))}</button>
                <button type="button" class="btn btn-xs" id="btnXlRedo" title="Redo (Ctrl+Y)" disabled>${esc(t('btnXlRedo'))}</button>
                <button type="button" class="btn btn-xs btn-amber" id="btnAddEngTask">${esc(t('btnAddEngTask'))}</button>
                <button type="button" class="btn btn-xs btn-primary" id="btnAddEngItem">${esc(t('btnAddEngItem'))}</button>
              </div>
            ` : ''}
          </div>
          <div class="xl-bar">
            <span class="xl-hint">
              📊 <b>Excel Grid:</b>
              <span class="xl-kbd">Ctrl+C</span> Copy
              <span class="xl-kbd">Ctrl+V</span> ${esc(t('xlPasteHint'))}
              <span class="xl-kbd">Ctrl+X</span> Cut
              <span class="xl-kbd">Ctrl+Z</span> Undo
              <span class="xl-kbd">Ctrl+A</span> ${esc(t('xlSelectAll'))}
            </span>
          </div>
          <div class="items-table-wrap">
            <table class="eng-items-table xl-table" id="engItemsTable">
              <thead>
                <tr>
                  <th style="width:34px; text-align:center">#</th>
                  <th style="width:170px">${esc(t('thEngItem'))}</th>
                  <th style="min-width:250px">${esc(t('thEngDesc'))}</th>
                  <th style="width:72px">${esc(t('thEngQty'))}</th>
                  <th style="width:68px">${esc(t('thEngUm'))}</th>
                  <th style="width:104px">${esc(t('thEngUnitCost'))}</th>
                  <th style="width:104px">${esc(t('thEngCurrCost'))}</th>
                  <th style="width:104px">${esc(t('thEngManualCost'))}</th>
                  <th style="width:120px">${esc(t('thEngPurchPrice'))}</th>
                  <th style="width:142px">${esc(t('thEngSpecDoc'))}</th>
                  <th style="width:132px; text-align:center">${esc(t('thEngPurchConfirm'))}</th>
                  ${editable ? '<th style="width:36px"></th>' : ''}
                </tr>
              </thead>
              <tbody id="engItemsTbody"></tbody>
            </table>
          </div>
          <div class="eng-items-summary" id="engItemsSummary" data-req-no="${esc(rec.request_no || '')}" data-sell-price="${esc(rec.selling_price || '')}"></div>
          <div class="eng-items-summary" id="engSellTargetBar" style="margin-top:6px;"></div>

          <div class="grid-2" style="margin-top:12px">
            <div>
              <label class="field-label">${esc(t('lblEngNote'))}</label>
              <textarea id="m_eng_note" rows="2" placeholder="${esc(t('phEngNote'))}" ${dis}>${esc(rec.engineering_note || '')}</textarea>
            </div>
            <div>
              <label class="field-label">${esc(t('lblAdminNote'))}</label>
              <textarea id="m_admin_note" rows="2" placeholder="${esc(t('phAdminNote'))}" ${dis}>${esc(rec.admin_note || '')}</textarea>
            </div>
          </div>

          ${editable ? `
            <div style="margin-top:12px; display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
              ${state.role === 'admin' ? `<button type="button" class="btn btn-danger" id="btnModalDelete">${esc(t('btnDeleteReq'))}</button>` : '<span></span>'}
              <button type="button" class="btn btn-success" id="btnSaveEngWork">${esc(t('btnSaveWork'))}</button>
            </div>
          ` : ''}
        </div>

        <!-- SECTION 6: ENGINEERING DELIVERABLES UPLOAD -->
        <div class="modal-sec">
          <div class="modal-sec-title">
            <span>${esc(t('engDelivTitle'))} (${engAtts.length})</span>
          </div>

          ${editable ? `
            <div class="deliverable-drop" id="delivDropZone" style="margin-bottom:10px;">
              <label class="btn btn-primary btn-xs" style="cursor:pointer;">
                ${esc(t('btnPickDeliverable'))}
                <input type="file" multiple id="m_deliv_input" class="hidden">
              </label>
              <div style="font-size:11px; color:var(--muted); margin-top:4px;">${esc(t('dropHint'))}</div>
            </div>
            <div class="progress-wrap" id="delivProgressWrap">
              <div style="font-size:12px; color:#fff;" id="delivProgressText"></div>
              <div class="progress-bar-bg"><div class="progress-bar-fill" id="delivProgressFill"></div></div>
            </div>
          ` : ''}

          <div class="file-list" id="engDelivList">${renderAttachmentListHtml(engAtts, t('noEngAtt'))}</div>
        </div>
      </div>
    `;

    $('detailModal').style.display = 'flex';
    if (state.xlGrid && state.xlGrid.destroy) { state.xlGrid.destroy(); state.xlGrid = null; }
    const makeEmptyEngRow = () => ({
      row_type: 'item', item: '', desc: '', qty: '1', um: 'Set',
      unit_cost: '', current_cost: '', manual_cost: '',
      purch_price: '', purch_updated_at: '', purch_by: '',
      purch_confirmed: false, site: '', spec_files: []
    });
    if (window.KSPExcelGrid && $('engItemsTbody')) {
      state.xlGrid = KSPExcelGrid.attach({
        tbody: $('engItemsTbody'),
        editable: editable,
        btnUndo: $('btnXlUndo'),
        btnRedo: $('btnXlRedo'),
        columns: [
          { field: 'item' },
          { field: 'desc' },
          { field: 'qty', numeric: true },
          { field: 'um' },
          { field: 'unit_cost', numeric: true },
          { field: 'current_cost', numeric: true },
          { field: 'manual_cost', numeric: true }
        ],
        getRows: () => state.modalEngItems,
        setRows: (next) => { state.modalEngItems = next; },
        createEmptyRow: makeEmptyEngRow,
        onMutate: (reason) => {
          renderEngItemsTable(editable);
          if (reason === 'paste') pullErpCostsForRows(editable, true);
        }
      });
    }
    renderEngItemsTable(editable);

    if ($('erpPullSite')) {
      $('erpPullSite').addEventListener('change', (e) => { state.erpSite = e.target.value; });
    }
    if ($('btnPullErpCosts')) {
      $('btnPullErpCosts').addEventListener('click', () => pullErpCostsForRows(editable, false));
    }

    if ($('btnAddEngTask')) {
      $('btnAddEngTask').addEventListener('click', () => {
        if (state.xlGrid) state.xlGrid.pushUndo();
        const taskNum = state.modalEngItems.filter((x) => x.row_type === 'task').length + 1;
        state.modalEngItems.push({
          row_type: 'task', item: '', desc: 'Task ' + taskNum + ': ', qty: '', um: '',
          unit_cost: '', current_cost: '', manual_cost: '',
          purch_price: '', purch_updated_at: '', purch_by: '',
          purch_confirmed: false, site: '', spec_files: []
        });
        state.modalEngItems.push(makeEmptyEngRow());
        renderEngItemsTable(editable);
        const lastTaskInp = $('engItemsTbody').querySelector('input[data-task-idx="' + (state.modalEngItems.length - 2) + '"]');
        if (lastTaskInp) { lastTaskInp.focus(); lastTaskInp.setSelectionRange(lastTaskInp.value.length, lastTaskInp.value.length); }
      });
    }

    if ($('btnAddEngItem')) {
      $('btnAddEngItem').addEventListener('click', () => {
        if (state.xlGrid) state.xlGrid.pushUndo();
        state.modalEngItems.push(makeEmptyEngRow());
        renderEngItemsTable(editable);
      });
    }

    if ($('erpCatalogInfo')) {
      $('erpCatalogInfo').addEventListener('click', configureLocalApiUrl);
      updateLocalApiBadge();
    }
    if ($('btnAiReview')) {
      $('btnAiReview').addEventListener('click', () => runAiSuggestBoq(rec, editable, 'review'));
    }
    if ($('btnAiSuggestBoq')) {
      $('btnAiSuggestBoq').addEventListener('click', () => runAiSuggestBoq(rec, editable, 'boq'));
    }
    renderAiAnalysisBox(rec.request_no);

    document.querySelectorAll('[data-erp-site]').forEach((b) => {
      b.addEventListener('click', () => {
        state.erpSite = b.dataset.erpSite;
        document.querySelectorAll('[data-erp-site]').forEach((x) => x.classList.toggle('active', x.dataset.erpSite === state.erpSite));
        hideErpAc();
      });
    });

    // Bind Frequent Kits bar events
    if ($('btnApplyKit')) {
      $('btnApplyKit').addEventListener('click', () => {
        const kitId = $('m_kit_select') ? $('m_kit_select').value : '';
        if (!kitId) return;
        applyKitToJobTable(kitId, editable);
      });
    }
    if ($('btnSaveTableAsKit')) {
      $('btnSaveTableAsKit').addEventListener('click', () => {
        const curItems = state.modalEngItems.filter((it) =>
          String(it.item || '').trim() || String(it.desc || '').trim()
        );
        if (!curItems.length) { showToast(t('msgKitNeedItems'), 'err'); return; }
        openKitManager({
          kit_id: '',
          kit_name: '',
          category: rec.category || 'ALL',
          description: '',
          items: curItems.map((it) => ({
            site: it.site || '',
            item: it.item || '',
            desc: it.desc || '',
            qty: it.qty || '1',
            um: it.um || 'Set',
            unit_cost: it.unit_cost || '',
            current_cost: it.current_cost || '',
            manual_cost: it.manual_cost || ''
          }))
        });
      });
    }
    if ($('btnOpenKitFromJob')) {
      $('btnOpenKitFromJob').addEventListener('click', () => openKitManager(null));
    }

    // Bind modal interactions
    if ($('btnModalClaim')) {
      $('btnModalClaim').addEventListener('click', () => {
        $('m_assigned').value = currentUserLabel();
        if ($('m_status').value === 'NEW') $('m_status').value = 'REVIEWING';
      });
    }

    if ($('btnSaveEngWork')) {
      $('btnSaveEngWork').addEventListener('click', async () => {
        const btn = $('btnSaveEngWork');
        btn.disabled = true;
        const cleanItems = state.modalEngItems.filter((it) =>
          String(it.item || '').trim() || String(it.desc || '').trim() ||
          String(it.unit_cost || '').trim() || String(it.current_cost || '').trim() || String(it.manual_cost || '').trim()
        );
        const ok = await persistEngineeringUpdate(rec, {
          status: $('m_status').value,
          assigned_to: $('m_assigned').value.trim(),
          boq_no: $('m_boq_no').value.trim(),
          quotation_no: $('m_quote_no').value.trim(),
          engineering_note: $('m_eng_note').value.trim(),
          admin_note: $('m_admin_note').value.trim(),
          engineering_items_json: JSON.stringify(cleanItems)
        });
        btn.disabled = false;
        if (ok) {
          showToast(t('msgSavedOk'), 'ok');
          openDetailModal(rec.request_no);
        }
      });
    }

    if ($('btnModalDelete')) {
      $('btnModalDelete').addEventListener('click', () => handleDeleteRequest(rec.request_no));
    }

    if ($('m_deliv_input')) {
      $('m_deliv_input').addEventListener('change', (e) => {
        handleDeliverableUpload(rec, e.target.files);
        e.target.value = '';
      });
    }
    const dz = $('delivDropZone');
    if (dz) {
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault(); dz.classList.remove('dragover');
        handleDeliverableUpload(rec, e.dataTransfer.files);
      });
    }
  }

  function getEffectiveItemCost(it) {
    if (it.purch_price !== '' && it.purch_price != null && !isNaN(parseFloat(it.purch_price)) && parseFloat(it.purch_price) > 0) {
      return parseFloat(it.purch_price);
    }
    if (it.manual_cost !== '' && it.manual_cost != null && !isNaN(parseFloat(it.manual_cost))) {
      return parseFloat(it.manual_cost);
    }
    const curr = parseFloat(it.current_cost);
    if (!isNaN(curr) && curr > 0) return curr;
    const unit = parseFloat(it.unit_cost);
    if (!isNaN(unit) && unit > 0) return unit;
    const legacy = parseFloat(it.cost);
    return !isNaN(legacy) ? legacy : 0;
  }

  /* ==================== CLOUD SERVER-SIDE ERP AUTOCOMPLETE (PRIVATE GOOGLE DRIVE) ==================== */
  async function fetchLocalErpItems(query, siteFilter, limit) {
    // 1. Primary: Secure Server-Side Search via Code.gs + Private Google Drive (no .bat needed)
    if (state.authMode === 'auth' && state.session && state.session.token && window.KSPAuth && KSPAuth.apiUrl()) {
      const res = await KSPAuth.call('searchErpItems', {
        token: state.session.token,
        q: query,
        site: siteFilter || 'ALL',
        limit: limit || 25
      });
      if (res && res.ok) return Array.isArray(res.items) ? res.items : [];
      if (res && res.error === 'ERP_FILE_NOT_FOUND') {
        throw new Error(res.message || 'ยังไม่พบไฟล์ ksp_erp_items_bd_hd.json ใน Google Drive');
      }
      throw new Error((res && res.error) || 'CLOUD_SEARCH_FAILED');
    }
    // 2. Fallback: Local API (only when running offline without Cloud login)
    const base = getLocalApiUrl();
    if (!base) return [];
    const url = `${base}/api/items/search?q=${encodeURIComponent(query)}&site=${encodeURIComponent(siteFilter || 'ALL')}&limit=${limit || 25}`;
    const r = await fetch(url, { method: 'GET' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    return Array.isArray(data.items) ? data.items : [];
  }

  function hideErpAc() {
    clearTimeout(state.acTimer);
    const menu = $('erpAcMenu');
    if (menu) menu.classList.add('hidden');
    state.acRowIdx = -1;
    state.acResults = [];
  }

  function positionErpAc(inputEl) {
    const menu = $('erpAcMenu');
    if (!menu || !inputEl) return;
    const rect = inputEl.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const menuW = Math.min(620, window.innerWidth - 16);
    let left = rect.left;
    if (left + menuW > window.innerWidth - 8) left = Math.max(8, window.innerWidth - menuW - 8);
    menu.style.left = left + 'px';
    menu.style.width = menuW + 'px';
    if (spaceBelow < 240 && rect.top > 260) {
      menu.style.top = 'auto';
      menu.style.bottom = (window.innerHeight - rect.top + 4) + 'px';
    } else {
      menu.style.bottom = 'auto';
      menu.style.top = (rect.bottom + 4) + 'px';
    }
  }

  function openErpAc(inputEl, rowIdx, editable, target) {
    if (!editable) return;
    const q = inputEl.value.trim();
    if (q.length < 2) { hideErpAc(); return; }
    state.acTarget = target || 'job';
    state.acRowIdx = rowIdx;
    state.acEditable = editable;
    positionErpAc(inputEl);
    clearTimeout(state.acTimer);
    state.acTimer = setTimeout(async () => {
      renderErpAcMenu('⏳ กำลังค้นหา Item จาก ERP Cloud...');
      try {
        const items = await fetchLocalErpItems(q, state.erpSite, 25);
        if (state.acRowIdx !== rowIdx) return;
        state.acResults = items;
        state.acActiveIdx = 0;
        renderErpAcMenu();
      } catch (e) {
        if (state.acRowIdx !== rowIdx) return;
        state.acResults = [];
        renderErpAcMenu(e && e.message ? e.message : 'ไม่สามารถค้นหา ERP ได้');
      }
    }, 260);
  }

  function renderErpAcMenu(errMsg) {
    const menu = $('erpAcMenu');
    if (!menu) return;
    menu.classList.remove('hidden');
    const fmt = (n) => (n && Number(n) > 0) ? Number(n).toLocaleString('en-US') : '-';
    const listHtml = errMsg
      ? `<div class="erp-ac-empty" style="color:var(--amber)">${esc(errMsg)}</div>`
      : (state.acResults.length
        ? state.acResults.map((r, i) => {
            const siteCode = r.site === 'HD' ? 'HD' : 'BD';
            return `
              <div class="erp-ac-item ${i === state.acActiveIdx ? 'active' : ''}" data-ac-pick="${i}">
                <div class="erp-ac-top">
                  <div>
                    <span class="erp-ac-site erp-site-${siteCode}">${siteCode}</span>
                    <span class="erp-ac-code">${esc(r.item)}</span>
                  </div>
                  <span style="font-size:11px; color:var(--muted)">U/M: <b style="color:#fff">${esc(r.um || '-')}</b></span>
                </div>
                <div class="erp-ac-desc">${esc(r.desc)}</div>
                <div class="erp-ac-prices">
                  <span>Unit: <b>${fmt(r.unit_cost)}</b></span>
                  <span>Current: <b>${fmt(r.current_cost)}</b></span>
                </div>
              </div>
            `;
          }).join('')
        : `<div class="erp-ac-empty">${esc(t('erpAcNoMatch'))}</div>`);

    menu.innerHTML = listHtml + `<div class="erp-ac-new-opt" id="btnAcPickNew">${esc(t('erpAcUseNew'))}</div>`;

    menu.querySelectorAll('[data-ac-pick]').forEach((el) => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyErpItemToRow(Number(el.dataset.acPick));
      });
    });
    const newBtn = $('btnAcPickNew');
    if (newBtn) {
      newBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        markRowAsNew(state.acRowIdx, state.acTarget, state.acEditable);
      });
    }
  }

  function markRowAsNew(rowIdx, target, editable) {
    const targetList = target === 'kit'
      ? (state.kitEditor ? state.kitEditor.items : null)
      : state.modalEngItems;
    if (rowIdx < 0 || !targetList || !targetList[rowIdx]) { hideErpAc(); return; }
    const it = targetList[rowIdx];
    it.item = 'NEW';
    it.site = '';
    it.unit_cost = '';
    it.current_cost = '';
    hideErpAc();
    if (target === 'kit') renderKitEditorItems();
    else renderEngItemsTable(editable);
  }

  function applyErpItemToRow(resultIdx) {
    const r = state.acResults[resultIdx];
    const rowIdx = state.acRowIdx;
    const targetList = state.acTarget === 'kit'
      ? (state.kitEditor ? state.kitEditor.items : null)
      : state.modalEngItems;
    if (!r || rowIdx < 0 || !targetList || !targetList[rowIdx]) { hideErpAc(); return; }
    const it = targetList[rowIdx];
    it.site = r.site === 'HD' ? 'HD' : 'BD';
    it.item = r.item || '';
    it.desc = r.desc || '';
    it.um = r.um || it.um || 'Set';
    it.unit_cost = r.unit_cost != null ? String(r.unit_cost) : '0';
    it.current_cost = r.current_cost != null ? String(r.current_cost) : '0';
    hideErpAc();
    if (state.acTarget === 'kit') renderKitEditorItems();
    else renderEngItemsTable(state.acEditable);
  }

  function renderAiAnalysisBox(reqNo) {
    const box = $('aiAnalysisBox');
    if (!box) return;
    const res = state.aiLastResult;
    if (!res || res.request_no !== reqNo || !res.analysis) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const files = Array.isArray(res.files_analyzed) ? res.files_analyzed : [];
    const titleText = res.mode === 'review' ? t('aiReviewTitle') : t('aiBoxTitle');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="ai-result-head">
        <div class="ai-result-title">
          <span>${esc(titleText)}</span>
          ${res.model ? `<span class="ai-meta-pill">${esc(res.model)}</span>` : ''}
          ${res.rules_count ? `<span class="ai-meta-pill">${esc(t('aiRulesUsed', { n: res.rules_count }))}</span>` : ''}
          ${files.length ? `<span class="ai-meta-pill" title="${esc(files.join('\n'))}">${esc(t('aiFilesRead', { n: files.length }))}</span>` : ''}
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          ${res.sales_questions ? `<button type="button" class="btn btn-xs btn-amber" id="btnCopySalesQ">${esc(t('btnCopySalesQ'))}</button>` : ''}
          <button type="button" class="btn btn-xs btn-primary" id="btnCopyAiNote">${esc(t('btnCopyAiToNote'))}</button>
          <button type="button" class="btn btn-xs" id="btnHideAiBox">✕</button>
        </div>
      </div>
      ${files.length ? `<div style="font-size:11px; color:var(--muted); margin-bottom:6px;">📎 ${esc(files.join(' · '))}</div>` : ''}
      <div class="ai-result-text">${esc(res.analysis)}</div>
    `;
    if ($('btnCopySalesQ')) {
      $('btnCopySalesQ').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(res.sales_questions);
          showToast(t('msgSalesQCopied'), 'ok');
        } catch (e) {
          const noteEl = $('m_admin_note');
          if (noteEl) noteEl.value = res.sales_questions;
          showToast(t('msgSalesQCopied'), 'ok');
        }
      });
    }
    if ($('btnCopyAiNote')) {
      $('btnCopyAiNote').addEventListener('click', () => {
        const noteEl = $('m_eng_note');
        if (!noteEl) return;
        const prev = noteEl.value.trim();
        noteEl.value = prev ? (prev + '\n\n--- Gemini AI ---\n' + res.analysis) : res.analysis;
        showToast(t('msgAiCopied'), 'ok');
      });
    }
    if ($('btnHideAiBox')) {
      $('btnHideAiBox').addEventListener('click', () => {
        box.classList.add('hidden');
      });
    }
  }

  async function runAiSuggestBoq(rec, editable, mode) {
    if (!editable || !rec) return;
    if (!(state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl())) {
      showToast(t('msgAiErr') + 'ต้องเข้าสู่ระบบออนไลน์ (Google Apps Script) ก่อนใช้งาน AI', 'err');
      return;
    }
    const aiMode = mode === 'review' ? 'review' : 'boq';
    const btnRev = $('btnAiReview');
    const btnBoq = $('btnAiSuggestBoq');
    if (btnRev) btnRev.disabled = true;
    if (btnBoq) btnBoq.disabled = true;
    const activeBtn = aiMode === 'review' ? btnRev : btnBoq;
    if (activeBtn) activeBtn.textContent = '⏳ AI...';
    showToast(aiMode === 'review' ? t('msgAiReviewRunning') : t('msgAiRunning'), '');

    let catData = {}, atts = [];
    try { catData = JSON.parse(rec.category_data_json || '{}'); } catch (e) {}
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    const engNoteVal = $('m_eng_note') ? $('m_eng_note').value.trim() : (rec.engineering_note || '');

    try {
      const data = await KSPAuth.call('aiAnalyzeRequest', {
        token: state.session.token,
        app: APP_ID,
        mode: aiMode,
        lang: state.lang,
        request: {
          request_no: rec.request_no,
          category: rec.category,
          project_name: rec.project_name,
          customer_name: rec.customer_name,
          site_location: rec.site_location,
          support_scope: rec.support_scope,
          special_notes: rec.special_notes,
          engineering_note: engNoteVal,
          category_data: catData,
          attachments: atts
        }
      });
      if (!data.ok) throw new Error(data.message || data.error || 'AI_FAIL');

      state.aiLastResult = {
        request_no: rec.request_no,
        mode: aiMode,
        analysis: data.analysis || '',
        sales_questions: data.sales_questions || '',
        model: data.model || '',
        files_analyzed: data.files_analyzed || [],
        rules_count: data.rules_count || 0
      };
      renderAiAnalysisBox(rec.request_no);

      if (aiMode === 'review') {
        showToast(t('msgAiReviewDone'), 'ok');
        return;
      }

      const suggested = Array.isArray(data.items) ? data.items : [];
      if (!suggested.length) {
        showToast(t('erpAcNoMatch'), 'err');
        return;
      }

      const isOnlyBlank = state.modalEngItems.length === 1 &&
        !String(state.modalEngItems[0].item || '').trim() &&
        !String(state.modalEngItems[0].desc || '').trim();
      if (isOnlyBlank) state.modalEngItems = [];

      let foundCnt = 0, newCnt = 0;
      suggested.forEach((it) => {
        const isNew = String(it.item || 'NEW').trim().toUpperCase() === 'NEW';
        if (isNew) newCnt++; else foundCnt++;
        state.modalEngItems.push({
          site: it.site || '',
          item: it.item || 'NEW',
          desc: it.desc || '',
          qty: it.qty != null ? String(it.qty) : '1',
          um: it.um || 'Set',
          unit_cost: it.unit_cost != null ? String(it.unit_cost) : '',
          current_cost: it.current_cost != null ? String(it.current_cost) : '',
          manual_cost: '',
          purch_price: '',
          purch_updated_at: '',
          purch_by: '',
          purch_confirmed: false,
          spec_files: []
        });
      });

      renderEngItemsTable(editable);
      showToast(t('msgAiDone', { total: suggested.length, found: foundCnt, newCnt }), 'ok');
    } catch (e) {
      showToast(t('msgAiErr') + e.message, 'err');
    } finally {
      if (btnRev) { btnRev.disabled = false; btnRev.textContent = t('btnAiReview'); }
      if (btnBoq) { btnBoq.disabled = false; btnBoq.textContent = t('btnAiSuggestBoq'); }
    }
  }

  const erpExactCache = {};

  function stripCommaNum(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    const cleaned = s.replace(/[₫$฿,\s]/g, '');
    return isNaN(Number(cleaned)) ? s : cleaned;
  }

  function fmtCommaNum(v) {
    const raw = stripCommaNum(v);
    if (raw === '' || isNaN(Number(raw))) return v == null ? '' : String(v);
    const n = Number(raw);
    return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  }

  async function pullErpCostsForRows(editable, onlyMissing) {
    if (!editable) return;
    const rawSite = ($('erpPullSite') && $('erpPullSite').value) || state.erpSite || 'BD';
    const userBr = String((state.user && state.user.branch) || '').trim().toUpperCase();
    const primarySite = (rawSite === 'HD' || (rawSite === 'ALL' && (userBr === 'HAN' || userBr === 'HD'))) ? 'HD' : 'BD';
    const fallbackSite = primarySite === 'BD' ? 'HD' : 'BD';
    const targets = [];
    state.modalEngItems.forEach((it, idx) => {
      if (!it || it.row_type === 'task') return;
      const code = String(it.item || '').trim();
      if (!code || code.toUpperCase() === 'NEW') return;
      if (onlyMissing) {
        const hasUnit = String(it.unit_cost || '').trim() !== '' && Number(stripCommaNum(it.unit_cost)) > 0;
        const hasCurr = String(it.current_cost || '').trim() !== '' && Number(stripCommaNum(it.current_cost)) > 0;
        if (hasUnit || hasCurr) return;
      }
      targets.push({ idx, code });
    });
    if (!targets.length) {
      if (!onlyMissing) showToast(t('msgErpNoItems'), 'err');
      return;
    }

    const btn = $('btnPullErpCosts');
    const origTxt = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = t('btnPullErpLoading'); }

    const uniqueCodes = Array.from(new Set(targets.map((x) => x.code.toUpperCase())));
    const matchedMap = {};
    const BATCH = 5;

    try {
      for (let i = 0; i < uniqueCodes.length; i += BATCH) {
        const slice = uniqueCodes.slice(i, i + BATCH);
        await Promise.all(slice.map(async (codeUp) => {
          const cacheKey = primarySite + '|' + codeUp;
          if (erpExactCache[cacheKey] !== undefined) {
            if (erpExactCache[cacheKey]) matchedMap[codeUp] = erpExactCache[cacheKey];
            return;
          }
          try {
            // Search ALL sites so we always prefer primarySite first, and only fall back to fallbackSite if missing in primarySite
            const list = await fetchLocalErpItems(codeUp, 'ALL', 12);
            const exacts = (list || []).filter((r) => String(r.item || '').trim().toUpperCase() === codeUp);
            const primMatch = exacts.find((r) => String(r.site || '').trim().toUpperCase() === primarySite);
            const fallMatch = exacts.find((r) => String(r.site || '').trim().toUpperCase() === fallbackSite) || exacts[0] || null;
            const exact = primMatch || fallMatch;
            erpExactCache[cacheKey] = exact;
            if (exact) matchedMap[codeUp] = exact;
          } catch (e) {}
        }));
      }

      let updated = 0;
      let primCnt = 0;
      let fallCnt = 0;
      targets.forEach((tRow) => {
        const m = matchedMap[tRow.code.toUpperCase()];
        if (!m) return;
        const it = state.modalEngItems[tRow.idx];
        if (!it) return;
        if (updated === 0 && state.xlGrid) state.xlGrid.pushUndo();
        if (m.um) it.um = m.um;
        if (m.unit_cost != null && m.unit_cost !== '') it.unit_cost = String(m.unit_cost);
        if (m.current_cost != null && m.current_cost !== '') it.current_cost = String(m.current_cost);
        if (m.site) it.site = m.site;
        if (!String(it.desc || '').trim() && m.desc) it.desc = m.desc;
        updated++;
        if (String(m.site || '').trim().toUpperCase() === primarySite) primCnt++;
        else fallCnt++;
      });

      if (updated > 0) {
        renderEngItemsTable(editable);
        const siteBreakdown = fallCnt > 0 ? ` (${primarySite}: ${primCnt} · ${fallbackSite}: ${fallCnt})` : ` (${primarySite})`;
        showToast(t('msgErpPulled', { ok: updated, total: targets.length }) + siteBreakdown, 'ok');
      } else if (!onlyMissing) {
        showToast(t('msgErpNoMatch', { site: primarySite }), 'err');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = origTxt || t('btnPullErpCosts'); }
    }
  }

  function renderEngItemsTable(editable) {
    const tb = $('engItemsTbody');
    if (!tb) return;
    const dis = editable ? '' : 'disabled';
    const colSpanAll = editable ? 12 : 11;
    const hasTasks = state.modalEngItems.some((x) => x.row_type === 'task');
    let itemSeq = 0;
    let taskSeq = 0;
    let activeTaskIdx = -1;
    let activeTaskCount = 0;
    let activeTaskSum = 0;
    const htmlParts = [];

    const pushSubtotalRow = () => {
      if (!hasTasks || activeTaskIdx < 0) return;
      const tTitle = String((state.modalEngItems[activeTaskIdx] && state.modalEngItems[activeTaskIdx].desc) || '').trim() || ('Task ' + taskSeq);
      htmlParts.push(`
        <tr class="xl-subtotal-row">
          <td colspan="${colSpanAll - 3}" style="text-align:right">
            ${esc(t('taskSubtotalLbl'))} <span data-task-sub-name="${activeTaskIdx}">${esc(tTitle)}</span>
            <span style="font-weight:500; opacity:.8">(${activeTaskCount} ${esc(t('taskItemsUnit'))})</span>
          </td>
          <td colspan="3" style="text-align:right">
            <span class="xl-sub-val" data-task-sub="${activeTaskIdx}">${activeTaskSum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          </td>
        </tr>
      `);
    };

    state.modalEngItems.forEach((it, idx) => {
      if (it.row_type === 'task') {
        pushSubtotalRow();
        taskSeq++;
        activeTaskIdx = idx;
        activeTaskCount = 0;
        activeTaskSum = 0;
        htmlParts.push(`
          <tr class="xl-task-row" data-task-row="${idx}">
            <td colspan="${colSpanAll}">
              <div class="xl-task-wrap">
                <span class="xl-task-badge">📁 Task ${taskSeq}</span>
                ${editable
                  ? `<input type="text" class="xl-task-input" data-task-idx="${idx}" value="${esc(it.desc)}" placeholder="${esc(t('phTaskTitle'))}">`
                  : `<span class="xl-task-title-ro">${esc(it.desc || ('Task ' + taskSeq))}</span>`}
                <span class="xl-task-sub">${esc(t('taskSumShort'))} <b data-task-sub-top="${idx}">0.00</b></span>
                ${editable ? `<button type="button" class="btn btn-xs btn-primary" data-task-add-item="${idx}">${esc(t('btnAddTaskSubItem'))}</button>` : ''}
                ${editable ? `<button type="button" class="btn btn-xs btn-danger" data-ei-del="${idx}" title="${esc(t('tipDelTask'))}">✕</button>` : ''}
              </div>
            </td>
          </tr>
        `);
        return;
      }

      itemSeq++;
      const q = parseFloat(it.qty) || 0;
      const c = getEffectiveItemCost(it);
      if (activeTaskIdx >= 0) { activeTaskCount++; activeTaskSum += q * c; }

      const itemTrim = String(it.item || '').trim();
      const isNew = itemTrim.toUpperCase() === 'NEW';
      const showNewBtn = editable && !itemTrim;
      const specFiles = Array.isArray(it.spec_files) ? it.spec_files : [];
      const rowCls = [it.purch_confirmed ? 'item-confirmed' : '', isNew ? 'item-new-row' : ''].filter(Boolean).join(' ');
      htmlParts.push(`
        <tr class="${rowCls}" data-ei-row="${idx}">
          <td class="xl-row-num">${itemSeq}</td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="0">
            <div class="item-cell-wrap" style="gap:0">
              <input type="text" autocomplete="off" class="xl-inp ${isNew ? 'item-is-new' : ''}" data-ei-idx="${idx}" data-ei-field="item" value="${esc(it.item)}" placeholder="${esc(t('phEngItem'))}" ${dis}>
              ${editable ? `<button type="button" class="btn-new-tag ${showNewBtn ? '' : 'hidden'}" data-ei-new="${idx}" style="margin-right:4px" title="NEW Item">NEW</button>` : ''}
            </div>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="1">
            <input type="text" autocomplete="off" class="xl-inp" data-ei-idx="${idx}" data-ei-field="desc" value="${esc(it.desc)}" placeholder="${esc(t('phEngDesc'))}" ${dis}>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="2">
            <input type="text" inputmode="decimal" class="xl-inp xl-num" data-ei-idx="${idx}" data-ei-field="qty" data-xl-comma="1" value="${esc(fmtCommaNum(it.qty))}" ${dis}>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="3">
            <input type="text" class="xl-inp" data-ei-idx="${idx}" data-ei-field="um" value="${esc(it.um)}" placeholder="${esc(t('phEngUm'))}" ${dis}>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="4">
            <input type="text" inputmode="decimal" class="xl-inp xl-num cost-erp" data-ei-idx="${idx}" data-ei-field="unit_cost" data-xl-comma="1" value="${esc(fmtCommaNum(it.unit_cost))}" placeholder="0" ${dis}>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="5">
            <input type="text" inputmode="decimal" class="xl-inp xl-num cost-erp" data-ei-idx="${idx}" data-ei-field="current_cost" data-xl-comma="1" value="${esc(fmtCommaNum(it.current_cost))}" placeholder="0" ${dis}>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="6">
            <input type="text" inputmode="decimal" class="xl-inp xl-num cost-manual" data-ei-idx="${idx}" data-ei-field="manual_cost" data-xl-comma="1" value="${esc(fmtCommaNum(it.manual_cost))}" placeholder="${esc(t('phManualCost'))}" ${dis}>
          </td>
          <td class="xl-pad">
            ${(it.purch_price !== '' && it.purch_price != null && !isNaN(Number(it.purch_price)) && Number(it.purch_price) > 0)
              ? `<div class="purch-price-box has-price" title="${esc([it.purch_by, it.purch_updated_at, it.purch_note].filter(Boolean).join(' · '))}">
                   <span>${Number(it.purch_price).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
                   ${it.purch_updated_at ? `<span class="purch-price-sub">${esc(String(it.purch_updated_at).slice(0, 10))}</span>` : ''}
                 </div>`
              : `<div class="purch-price-box no-price">${esc(t('purchPriceWait'))}</div>`}
          </td>
          <td class="xl-pad">
            <div class="spec-cell">
              ${specFiles.map((sf, sIdx) => `
                <div class="spec-file-row">
                  ${sf.url
                    ? `<a class="spec-file-link" href="${esc(sf.url)}" target="_blank" title="${esc(sf.name)}">📄 ${esc(sf.name)}</a>`
                    : `<span class="spec-file-link" title="${esc(sf.name)}">📄 ${esc(sf.name)}</span>`}
                  ${editable ? `<button type="button" class="spec-rm-btn" data-spec-rm-row="${idx}" data-spec-rm-idx="${sIdx}">✕</button>` : ''}
                </div>
              `).join('')}
              ${editable ? `
                <label class="btn btn-xs ${isNew && !specFiles.length ? 'btn-amber' : ''}" style="cursor:pointer; width:fit-content;">
                  ${esc(specFiles.length ? t('btnAddMoreSpec') : t('btnAttachSpec'))}
                  <input type="file" multiple data-spec-upload="${idx}" class="hidden">
                </label>
              ` : (!specFiles.length ? '<span style="color:var(--muted); font-size:11px">-</span>' : '')}
            </div>
          </td>
          <td class="xl-pad" style="text-align:center">
            <span class="purch-badge ${it.purch_confirmed ? 'purch-badge-ok' : 'purch-badge-wait'}">
              ${esc(it.purch_confirmed ? t('purchConfirmed') : t('purchPending'))}
            </span>
          </td>
          ${editable ? `
            <td class="xl-pad" style="text-align:center">
              <button type="button" class="btn btn-xs btn-danger" data-ei-del="${idx}" ${state.modalEngItems.length <= 1 ? 'disabled' : ''}>✕</button>
            </td>
          ` : ''}
        </tr>
      `);
    });
    pushSubtotalRow();

    tb.innerHTML = htmlParts.join('');

    tb.querySelectorAll('input[data-task-idx]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const i = Number(e.target.dataset.taskIdx);
        state.modalEngItems[i].desc = e.target.value;
        const lbl = tb.querySelector('[data-task-sub-name="' + i + '"]');
        if (lbl) lbl.textContent = e.target.value.trim() || 'Task';
      });
    });

    tb.querySelectorAll('button[data-task-add-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.xlGrid) state.xlGrid.pushUndo();
        const tIdx = Number(btn.dataset.taskAddItem);
        // Find end of this task group (right before next task row)
        let insAt = tIdx + 1;
        while (insAt < state.modalEngItems.length && state.modalEngItems[insAt].row_type !== 'task') insAt++;
        state.modalEngItems.splice(insAt, 0, {
          row_type: 'item', item: '', desc: '', qty: '1', um: 'Set',
          unit_cost: '', current_cost: '', manual_cost: '',
          purch_price: '', purch_updated_at: '', purch_by: '',
          purch_confirmed: false, site: '', spec_files: []
        });
        renderEngItemsTable(editable);
        if (state.xlGrid) state.xlGrid.focusCell(insAt, 0, false);
      });
    });

    tb.querySelectorAll('input[data-ei-idx]').forEach((inp) => {
      if (inp.dataset.xlComma === '1') {
        inp.addEventListener('focus', (e) => {
          const i = Number(e.target.dataset.eiIdx);
          const f = e.target.dataset.eiField;
          e.target.value = stripCommaNum(state.modalEngItems[i][f]);
        });
        inp.addEventListener('blur', (e) => {
          const i = Number(e.target.dataset.eiIdx);
          const f = e.target.dataset.eiField;
          const clean = stripCommaNum(e.target.value);
          state.modalEngItems[i][f] = clean;
          e.target.value = fmtCommaNum(clean);
          updateEngItemsSummary();
        });
      }
      inp.addEventListener('input', (e) => {
        const i = Number(e.target.dataset.eiIdx);
        const f = e.target.dataset.eiField;
        state.modalEngItems[i][f] = e.target.dataset.xlComma === '1' ? stripCommaNum(e.target.value) : e.target.value;
        if (f === 'item') {
          const valTrim = e.target.value.trim();
          const isNewNow = valTrim.toUpperCase() === 'NEW';
          e.target.classList.toggle('item-is-new', isNewNow);
          const tr = e.target.closest('tr');
          if (tr) tr.classList.toggle('item-new-row', isNewNow);
          const nb = tr ? tr.querySelector('[data-ei-new]') : null;
          if (nb) nb.classList.toggle('hidden', valTrim.length > 0);
        }
        updateEngItemsSummary();
      });
    });

    tb.querySelectorAll('[data-ei-new]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.xlGrid) state.xlGrid.pushUndo();
        markRowAsNew(Number(btn.dataset.eiNew), 'job', editable);
      });
    });

    tb.querySelectorAll('input[data-spec-upload]').forEach((inp) => {
      inp.addEventListener('change', (e) => {
        handleRowSpecUpload(Number(e.target.dataset.specUpload), e.target.files, editable);
        e.target.value = '';
      });
    });

    tb.querySelectorAll('[data-spec-rm-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rIdx = Number(btn.dataset.specRmRow);
        const sIdx = Number(btn.dataset.specRmIdx);
        if (state.modalEngItems[rIdx] && Array.isArray(state.modalEngItems[rIdx].spec_files)) {
          state.modalEngItems[rIdx].spec_files.splice(sIdx, 1);
          renderEngItemsTable(editable);
        }
      });
    });

    tb.querySelectorAll('button[data-ei-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.eiDel);
        if (state.modalEngItems.length > 1) {
          if (state.xlGrid) state.xlGrid.pushUndo();
          state.modalEngItems.splice(i, 1);
          renderEngItemsTable(editable);
        }
      });
    });

    if (state.xlGrid) state.xlGrid.paintSelection();
    updateEngItemsSummary();
  }

  async function handleRowSpecUpload(rowIdx, fileList, editable) {
    const files = Array.from(fileList || []);
    const it = state.modalEngItems[rowIdx];
    const rec = state.rows.find((r) => r.request_no === state.selectedReqNo);
    if (!files.length || !it || !rec || !editable) return;
    if (!Array.isArray(it.spec_files)) it.spec_files = [];

    showToast(t('msgSpecUploading'), '');
    let atts = [];
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}

    try {
      if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          const prefixName = `Row${rowIdx + 1}_${f.name}`;
          if (f.size > DIRECT_UPLOAD_LIMIT) {
            const dummyProg = { textContent: '' };
            const r = await uploadLargeDeliverable(f, 'ITEM_SPEC', rec, i, files.length, dummyProg);
            if (r.file) {
              atts.push(r.file);
              it.spec_files.push({ id: r.file.id, name: f.name, url: r.file.url, size: f.size });
            }
            if (r.drive_folder_id && !rec.drive_folder_id) rec.drive_folder_id = r.drive_folder_id;
            if (r.drive_folder_url && !rec.drive_folder_url) rec.drive_folder_url = r.drive_folder_url;
          } else {
            const b64 = await readFileAsBase64(f);
            const up = await KSPAuth.call('uploadRequestFile', {
              token: state.session.token,
              app: APP_ID,
              request_no: rec.request_no,
              drive_folder_id: rec.drive_folder_id || '',
              group: 'ITEM_SPEC',
              filename: prefixName,
              mime_type: f.type || 'application/octet-stream',
              base64_data: b64
            });
            if (!up.ok) throw new Error(up.error || 'UPLOAD_FAIL');
            if (up.file) {
              atts.push(up.file);
              it.spec_files.push({ id: up.file.id, name: f.name, url: up.file.url, size: f.size });
            }
            if (up.drive_folder_id && !rec.drive_folder_id) rec.drive_folder_id = up.drive_folder_id;
            if (up.drive_folder_url && !rec.drive_folder_url) rec.drive_folder_url = up.drive_folder_url;
          }
        }
        rec.attachments_json = JSON.stringify(atts);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.rows)); } catch (e) {}
      } else {
        files.forEach((f) => {
          it.spec_files.push({ id: '', name: f.name, url: '', size: f.size });
        });
      }
      renderEngItemsTable(editable);
      showToast(t('msgSpecUploaded'), 'ok');
    } catch (err) {
      showToast(t('msgUploadErr') + err.message, 'err');
    }
  }

  function updateEngItemsSummary() {
    const box = $('engItemsSummary');
    if (!box) return;
    let totalCost = 0;
    let validCount = 0;
    let confirmedCount = 0;
    const taskSums = {};
    let curTaskIdx = -1;

    state.modalEngItems.forEach((it, idx) => {
      if (it.row_type === 'task') {
        curTaskIdx = idx;
        taskSums[curTaskIdx] = 0;
        return;
      }
      const hasVal = String(it.item || '').trim() || String(it.desc || '').trim() ||
        String(it.unit_cost || '').trim() || String(it.current_cost || '').trim() || String(it.manual_cost || '').trim();
      if (hasVal) {
        validCount++;
        if (it.purch_confirmed) confirmedCount++;
      }
      const q = parseFloat(it.qty) || 0;
      const c = getEffectiveItemCost(it);
      const lineSum = q * c;
      totalCost += lineSum;
      if (curTaskIdx >= 0) taskSums[curTaskIdx] = (taskSums[curTaskIdx] || 0) + lineSum;
    });

    // Update live per-task subtotals in DOM
    const tb = $('engItemsTbody');
    if (tb) {
      Object.keys(taskSums).forEach((tIdx) => {
        const fmtSub = taskSums[tIdx].toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const b1 = tb.querySelector('[data-task-sub="' + tIdx + '"]');
        const b2 = tb.querySelector('[data-task-sub-top="' + tIdx + '"]');
        if (b1) b1.textContent = fmtSub;
        if (b2) b2.textContent = fmtSub;
      });
    }

    const fmtTotal = totalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    box.innerHTML = `
      <span>${esc(t('engItemsConfirmCount', { ok: confirmedCount, total: validCount }))}</span>
      <span>${esc(t('engItemsTotalLbl'))} <b>${fmtTotal}</b> <small style="color:var(--muted)">${esc(t('erpCostRuleHint'))}</small></span>
    `;

    const stBar = $('engSellTargetBar');
    if (stBar) {
      let sp = Number(String(box.dataset.sellPrice || '').replace(/,/g, '').trim());
      if (!sp || isNaN(sp)) {
        try {
          const lsVal = localStorage.getItem('ksp_req_sell_price_' + (box.dataset.reqNo || ''));
          if (lsVal) sp = Number(String(lsVal).replace(/,/g, '').trim());
        } catch (e) {}
      }
      if (sp > 0) {
        const targetCost = sp * 0.88;
        const fmtSp = sp.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const fmtTarget = targetCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const actualPct = ((sp - totalCost) / sp) * 100;
        const diff = targetCost - totalCost;
        const fmtDiff = Math.abs(diff).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const badgeHtml = diff >= -0.005
          ? `<span class="status-badge st-COMPLETED">✅ ${esc(t('lblProfitActualRo'))}: ${actualPct.toFixed(2)}% · ${esc(t('lblUnderTargetRo'))} ${fmtDiff})</span>`
          : `<span class="status-badge st-CANCELLED">⚠️ ${esc(t('lblProfitActualRo'))}: ${actualPct.toFixed(2)}% · ${esc(t('lblOverTargetRo'))} ${fmtDiff}</span>`;
        stBar.innerHTML = `
          <span>${esc(t('lblSellPriceRo'))} <b>${fmtSp}</b></span>
          <span>${esc(t('lblTargetCost12Ro'))} <b>${fmtTarget}</b></span>
          <span>${badgeHtml}</span>
        `;
      } else {
        stBar.innerHTML = `
          <span>${esc(t('lblSellPriceRo'))} <span style="color:var(--muted)">${esc(t('lblSellPriceNotSet'))}</span></span>
          <span>${esc(t('lblTargetCost12Ro'))} <span style="color:var(--muted)">—</span></span>
        `;
      }
    }
  }

  /* ==================== SHARED FREQUENT ITEM KITS ==================== */
  function getLocalKits() {
    try { return JSON.parse(localStorage.getItem(LOCAL_KITS_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveLocalKits(list) {
    try { localStorage.setItem(LOCAL_KITS_KEY, JSON.stringify(list)); } catch (e) {}
  }

  async function loadItemKits(force) {
    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('listItemKits', { token: state.session.token, force: !!force });
        if (res.ok && Array.isArray(res.kits)) {
          state.kits = res.kits;
          saveLocalKits(state.kits);
        }
      } catch (e) {
        state.kits = getLocalKits();
      }
    } else {
      state.kits = getLocalKits();
    }
    refreshJobKitDropdown();
  }

  function parseKitItems(kit) {
    if (Array.isArray(kit.items)) return kit.items;
    try {
      const arr = JSON.parse(kit.items_json || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function buildKitOptionsHtml(preferredCat) {
    const kits = state.kits || [];
    const sorted = kits.slice().sort((a, b) => {
      const aMatch = preferredCat && String(a.category || '').toUpperCase() === String(preferredCat).toUpperCase() ? 0 : 1;
      const bMatch = preferredCat && String(b.category || '').toUpperCase() === String(preferredCat).toUpperCase() ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return String(a.kit_name || '').localeCompare(String(b.kit_name || ''));
    });
    return `<option value="">${esc(t('optSelectKit'))}</option>` + sorted.map((k) => {
      const cnt = parseKitItems(k).length;
      const cat = k.category || 'ALL';
      const by = k.created_by ? ` · ${k.created_by}` : '';
      return `<option value="${esc(k.kit_id)}">[${esc(cat)}] ${esc(k.kit_name)} (${cnt} items${esc(by)})</option>`;
    }).join('');
  }

  function refreshJobKitDropdown() {
    const sel = $('m_kit_select');
    if (!sel) return;
    const rec = state.rows.find((r) => r.request_no === state.selectedReqNo);
    const cur = sel.value;
    sel.innerHTML = buildKitOptionsHtml(rec ? rec.category : '');
    sel.value = cur;
  }

  function applyKitToJobTable(kitId, editable) {
    const kit = (state.kits || []).find((k) => String(k.kit_id) === String(kitId));
    if (!kit) return;
    const kitItems = parseKitItems(kit);
    if (!kitItems.length) return;
    const today = new Date().toISOString().slice(0, 10);

    // If current table only has 1 empty placeholder row, replace it cleanly
    const isOnlyBlank = state.modalEngItems.length === 1 &&
      !String(state.modalEngItems[0].item || '').trim() &&
      !String(state.modalEngItems[0].desc || '').trim();
    if (isOnlyBlank) state.modalEngItems = [];

    kitItems.forEach((it) => {
      state.modalEngItems.push({
        site: it.site || '',
        item: it.item || '',
        desc: it.desc || '',
        qty: it.qty != null ? String(it.qty) : '1',
        um: it.um || 'Set',
        unit_cost: it.unit_cost != null ? String(it.unit_cost) : '',
        current_cost: it.current_cost != null ? String(it.current_cost) : '',
        manual_cost: it.manual_cost != null ? String(it.manual_cost) : '',
        date: today,
        purch_confirmed: false,
        spec_files: []
      });
    });

    renderEngItemsTable(editable);
    showToast(t('msgKitApplied', { name: kit.kit_name, n: kitItems.length }), 'ok');
  }

  function openKitManager(prefillEditor) {
    state.kitEditor = prefillEditor || null;
    $('kitModal').style.display = 'flex';
    renderKitModal();
  }

  function renderKitModal() {
    const body = $('kitModalBody');
    if (!body) return;
    const jobOpen = $('detailModal') && $('detailModal').style.display === 'flex' && canManage();

    if (state.kitEditor) {
      const ed = state.kitEditor;
      const isEdit = Boolean(ed.kit_id);
      body.innerHTML = `
        <div class="modal-sec eng-panel">
          <div class="modal-sec-title">
            <span>${esc(isEdit ? (t('kitFormTitleEdit') + ' ' + ed.kit_name) : t('kitFormTitleNew'))}</span>
          </div>
          <div class="grid-3">
            <div>
              <label class="field-label">${esc(t('lblKitName'))}</label>
              <input type="text" id="k_name" value="${esc(ed.kit_name || '')}" placeholder="${esc(t('phKitName'))}">
            </div>
            <div>
              <label class="field-label">${esc(t('lblKitCat'))}</label>
              <select id="k_cat">
                ${['ALL', 'FEED', 'FARM', 'FOOD', 'SPECIAL', 'CO'].map((c) =>
                  `<option value="${c}" ${(ed.category || 'ALL') === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="field-label">${esc(t('lblKitDesc'))}</label>
              <input type="text" id="k_desc" value="${esc(ed.description || '')}" placeholder="${esc(t('phKitDesc'))}">
            </div>
          </div>

          <div class="eng-items-head">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <div class="eng-items-title">${esc(t('engItemsTitle'))}</div>
              <div class="erp-site-bar">
                <button type="button" class="erp-site-btn ${state.erpSite === 'ALL' ? 'active' : ''}" data-kit-erp-site="ALL">${esc(t('erpSiteAll'))}</button>
                <button type="button" class="erp-site-btn ${state.erpSite === 'BD' ? 'active' : ''}" data-kit-erp-site="BD">BD</button>
                <button type="button" class="erp-site-btn ${state.erpSite === 'HD' ? 'active' : ''}" data-kit-erp-site="HD">HD</button>
              </div>
            </div>
            <button type="button" class="btn btn-xs btn-primary" id="btnAddKitItem">${esc(t('btnAddEngItem'))}</button>
          </div>

          <div class="items-table-wrap">
            <table class="eng-items-table">
              <thead>
                <tr>
                  <th style="width:34px; text-align:center">#</th>
                  <th style="width:155px">${esc(t('thEngItem'))}</th>
                  <th style="min-width:300px">${esc(t('thEngDesc'))}</th>
                  <th style="width:74px">${esc(t('thEngQty'))}</th>
                  <th style="width:74px">${esc(t('thEngUm'))}</th>
                  <th style="width:115px">${esc(t('thEngUnitCost'))}</th>
                  <th style="width:115px">${esc(t('thEngCurrCost'))}</th>
                  <th style="width:115px">${esc(t('thEngManualCost'))}</th>
                  <th style="width:38px"></th>
                </tr>
              </thead>
              <tbody id="kitItemsTbody"></tbody>
            </table>
          </div>

          <div style="margin-top:12px; display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" class="btn" id="btnCancelKitEdit">${esc(t('btnCancelEdit'))}</button>
            <button type="button" class="btn btn-success" id="btnSaveKitNow">${esc(t('btnSaveKit'))}</button>
          </div>
        </div>
      `;

      document.querySelectorAll('[data-kit-erp-site]').forEach((b) => {
        b.addEventListener('click', () => {
          state.erpSite = b.dataset.kitErpSite;
          document.querySelectorAll('[data-kit-erp-site]').forEach((x) => x.classList.toggle('active', x.dataset.kitErpSite === state.erpSite));
          hideErpAc();
        });
      });
      $('btnAddKitItem').addEventListener('click', () => {
        state.kitEditor.items.push({ site: '', item: '', desc: '', qty: '1', um: 'Set', unit_cost: '', current_cost: '', manual_cost: '' });
        renderKitEditorItems();
      });
      $('btnCancelKitEdit').addEventListener('click', () => {
        hideErpAc();
        state.kitEditor = null;
        renderKitModal();
      });
      $('btnSaveKitNow').addEventListener('click', saveCurrentKit);
      renderKitEditorItems();
      return;
    }

    // List all shared kits
    const kits = state.kits || [];
    if (!kits.length) {
      body.innerHTML = `<div style="text-align:center; padding:34px 16px; color:var(--muted);">${esc(t('kitEmpty'))}</div>`;
      return;
    }
    body.innerHTML = `
      <div class="kit-cards-grid">
        ${kits.map((k) => {
          const items = parseKitItems(k);
          const total = items.reduce((sum, it) => sum + (parseFloat(it.qty) || 0) * getEffectiveItemCost(it), 0);
          return `
            <div class="kit-card">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                <span class="cat-pill cat-${esc(k.category || 'ALL')}">${esc(k.category || 'ALL')}</span>
                <span style="font-size:11px; color:var(--muted)">${items.length} items · <b>${total.toLocaleString('en-US', { maximumFractionDigits: 2 })}</b></span>
              </div>
              <div class="kit-card-title">${esc(k.kit_name)}</div>
              ${k.description ? `<div class="kit-card-meta">${esc(k.description)}</div>` : ''}
              <div class="kit-card-meta">👤 ${esc(k.created_by || '-')} · ${esc(String(k.updated_at || k.created_at || '').slice(0, 16))}</div>
              <div class="kit-card-acts">
                ${jobOpen ? `<button type="button" class="btn btn-xs btn-amber" data-kit-use="${esc(k.kit_id)}">${esc(t('btnKitUse'))}</button>` : ''}
                <button type="button" class="btn btn-xs btn-primary" data-kit-edit="${esc(k.kit_id)}">${esc(t('btnKitEdit'))}</button>
                <button type="button" class="btn btn-xs btn-danger" data-kit-del="${esc(k.kit_id)}">${esc(t('btnDeleteReq'))}</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    body.querySelectorAll('[data-kit-use]').forEach((b) => {
      b.addEventListener('click', () => {
        applyKitToJobTable(b.dataset.kitUse, canManage());
        $('kitModal').style.display = 'none';
      });
    });
    body.querySelectorAll('[data-kit-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = state.kits.find((x) => String(x.kit_id) === String(b.dataset.kitEdit));
        if (!k) return;
        const items = parseKitItems(k);
        state.kitEditor = {
          kit_id: k.kit_id,
          kit_name: k.kit_name || '',
          category: k.category || 'ALL',
          description: k.description || '',
          items: items.length ? items.map((it) => ({
            site: it.site || '', item: it.item || '', desc: it.desc || '',
            qty: it.qty != null ? String(it.qty) : '1', um: it.um || 'Set',
            unit_cost: it.unit_cost != null ? String(it.unit_cost) : '',
            current_cost: it.current_cost != null ? String(it.current_cost) : '',
            manual_cost: it.manual_cost != null ? String(it.manual_cost) : ''
          })) : [{ site: '', item: '', desc: '', qty: '1', um: 'Set', unit_cost: '', current_cost: '', manual_cost: '' }]
        };
        renderKitModal();
      });
    });
    body.querySelectorAll('[data-kit-del]').forEach((b) => {
      b.addEventListener('click', () => deleteKitById(b.dataset.kitDel));
    });
  }

  function renderKitEditorItems() {
    const tb = $('kitItemsTbody');
    if (!tb || !state.kitEditor) return;
    const list = state.kitEditor.items;
    tb.innerHTML = list.map((it, idx) => `
      <tr>
        <td style="text-align:center; color:var(--muted)">${idx + 1}</td>
        <td><input type="text" autocomplete="off" data-ki-idx="${idx}" data-ki-field="item" data-ki-ac="1" value="${esc(it.item)}" placeholder="${esc(t('phEngItem'))}"></td>
        <td><input type="text" autocomplete="off" data-ki-idx="${idx}" data-ki-field="desc" data-ki-ac="1" value="${esc(it.desc)}" placeholder="${esc(t('phEngDesc'))}"></td>
        <td><input type="number" min="0" step="any" data-ki-idx="${idx}" data-ki-field="qty" value="${esc(it.qty)}"></td>
        <td><input type="text" data-ki-idx="${idx}" data-ki-field="um" value="${esc(it.um)}" placeholder="${esc(t('phEngUm'))}"></td>
        <td><input type="number" min="0" step="any" class="cost-erp" data-ki-idx="${idx}" data-ki-field="unit_cost" value="${esc(it.unit_cost)}" placeholder="0"></td>
        <td><input type="number" min="0" step="any" class="cost-erp" data-ki-idx="${idx}" data-ki-field="current_cost" value="${esc(it.current_cost)}" placeholder="0"></td>
        <td><input type="number" min="0" step="any" class="cost-manual" data-ki-idx="${idx}" data-ki-field="manual_cost" value="${esc(it.manual_cost)}" placeholder="${esc(t('phManualCost'))}"></td>
        <td style="text-align:center">
          <button type="button" class="btn btn-xs btn-danger" data-ki-del="${idx}" ${list.length <= 1 ? 'disabled' : ''}>✕</button>
        </td>
      </tr>
    `).join('');

    tb.querySelectorAll('input[data-ki-idx]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const i = Number(e.target.dataset.kiIdx);
        const f = e.target.dataset.kiField;
        state.kitEditor.items[i][f] = e.target.value;
        if (e.target.dataset.kiAc === '1') openErpAc(e.target, i, true, 'kit');
      });
      if (inp.dataset.kiAc === '1') {
        inp.addEventListener('focus', (e) => {
          if (e.target.value.trim().length >= 2) openErpAc(e.target, Number(e.target.dataset.kiIdx), true, 'kit');
        });
        inp.addEventListener('blur', () => { setTimeout(hideErpAc, 160); });
        inp.addEventListener('keydown', (e) => {
          const menu = $('erpAcMenu');
          if (!menu || menu.classList.contains('hidden') || !state.acResults.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            state.acActiveIdx = (state.acActiveIdx + 1) % state.acResults.length;
            renderErpAcMenu();
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            state.acActiveIdx = (state.acActiveIdx - 1 + state.acResults.length) % state.acResults.length;
            renderErpAcMenu();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            applyErpItemToRow(state.acActiveIdx);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            hideErpAc();
          }
        });
      }
    });
    tb.querySelectorAll('[data-ki-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.kiDel);
        if (state.kitEditor.items.length > 1) {
          state.kitEditor.items.splice(i, 1);
          renderKitEditorItems();
        }
      });
    });
  }

  async function saveCurrentKit() {
    if (!state.kitEditor) return;
    const name = ($('k_name').value || '').trim();
    if (!name) { showToast(t('msgKitNeedName'), 'err'); return; }
    const cat = $('k_cat').value || 'ALL';
    const desc = ($('k_desc').value || '').trim();
    const cleanItems = state.kitEditor.items.filter((it) =>
      String(it.item || '').trim() || String(it.desc || '').trim()
    );
    if (!cleanItems.length) { showToast(t('msgKitNeedItems'), 'err'); return; }

    const btn = $('btnSaveKitNow');
    btn.disabled = true;
    const kitPayload = {
      kit_id: state.kitEditor.kit_id || '',
      kit_name: name,
      category: cat,
      description: desc,
      items_json: JSON.stringify(cleanItems)
    };

    try {
      if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
        const res = await KSPAuth.call('saveItemKit', { token: state.session.token, kit: kitPayload });
        if (!res.ok) throw new Error(res.error || 'SAVE_KIT_FAIL');
        await loadItemKits(true);
      } else {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const list = getLocalKits();
        if (kitPayload.kit_id) {
          const idx = list.findIndex((x) => x.kit_id === kitPayload.kit_id);
          if (idx >= 0) Object.assign(list[idx], kitPayload, { updated_by: currentUserLabel(), updated_at: now });
        } else {
          kitPayload.kit_id = 'KIT-LOCAL-' + Date.now();
          list.unshift(Object.assign(kitPayload, { created_by: currentUserLabel(), created_at: now, updated_by: currentUserLabel(), updated_at: now }));
        }
        saveLocalKits(list);
        state.kits = list;
        refreshJobKitDropdown();
      }
      showToast(t('msgKitSaved', { name }), 'ok');
      state.kitEditor = null;
      renderKitModal();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteKitById(kitId) {
    const k = state.kits.find((x) => String(x.kit_id) === String(kitId));
    if (!k) return;
    if (!confirm(t('msgKitDeleteConfirm', { name: k.kit_name }))) return;
    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('deleteItemKit', { token: state.session.token, kit_id: kitId });
        if (!res.ok) throw new Error(res.error || 'DELETE_KIT_FAIL');
        await loadItemKits(true);
        showToast(t('msgKitDeleted'), 'ok');
        renderKitModal();
      } catch (e) {
        showToast(e.message, 'err');
      }
    } else {
      state.kits = state.kits.filter((x) => String(x.kit_id) !== String(kitId));
      saveLocalKits(state.kits);
      refreshJobKitDropdown();
      showToast(t('msgKitDeleted'), 'ok');
      renderKitModal();
    }
  }

  /* ==================== DELIVERABLE FILE UPLOAD (UNLIMITED SIZE) ==================== */
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('READ_FAIL'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadLargeDeliverable(file, group, rec, idx, totalFiles, progText) {
    const initRes = await KSPAuth.call('initResumableUpload', {
      token: state.session.token,
      app: APP_ID,
      request_no: rec.request_no,
      drive_folder_id: rec.drive_folder_id || '',
      group,
      filename: file.name,
      mime_type: file.type || 'application/octet-stream',
      size: file.size,
      origin: location.origin
    });
    if (!initRes.ok || !initRes.upload_url) throw new Error(initRes.error || 'RESUMABLE_INIT_FAIL');

    const total = file.size;
    let offset = 0;
    let driveFile = null;
    while (offset < total) {
      const end = Math.min(offset + CHUNK_SIZE, total);
      const chunk = file.slice(offset, end);
      const pct = Math.round((end / total) * 100);
      progText.textContent = t('msgUploadChunk', { i: idx + 1, n: totalFiles, name: file.name, pct });

      const resp = await fetch(initRes.upload_url, {
        method: 'PUT',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'Content-Range': `bytes ${offset}-${end - 1}/${total}`
        },
        body: chunk
      });
      if (resp.status === 200 || resp.status === 201) {
        driveFile = await resp.json();
        break;
      } else if (resp.status === 308) {
        offset = end;
      } else {
        throw new Error('DRIVE_CHUNK_HTTP_' + resp.status);
      }
    }
    if (!driveFile || !driveFile.id) throw new Error('DRIVE_NO_FILE_ID');

    const reg = await KSPAuth.call('registerUploadedFile', {
      token: state.session.token,
      app: APP_ID,
      request_no: rec.request_no,
      drive_folder_id: initRes.drive_folder_id || rec.drive_folder_id || '',
      drive_folder_url: initRes.drive_folder_url || rec.drive_folder_url || '',
      file_id: driveFile.id,
      file_url: driveFile.webViewLink || ('https://drive.google.com/file/d/' + driveFile.id + '/view'),
      group,
      filename: file.name,
      mime_type: file.type || 'application/octet-stream',
      size: file.size
    });
    if (!reg.ok) throw new Error(reg.error || 'REGISTER_FAIL');
    return { file: reg.file, drive_folder_id: initRes.drive_folder_id, drive_folder_url: initRes.drive_folder_url };
  }

  async function handleDeliverableUpload(rec, fileList) {
    const files = Array.from(fileList || []);
    if (!files.length || !canManage()) return;
    const group = $('m_deliv_group') ? $('m_deliv_group').value : 'ENG_OTHER';
    const progWrap = $('delivProgressWrap');
    const progText = $('delivProgressText');
    const progFill = $('delivProgressFill');
    progWrap.style.display = 'block';
    progFill.style.width = '10%';

    let atts = [];
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    let uploaded = 0;

    try {
      if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          if (f.size > DIRECT_UPLOAD_LIMIT) {
            const r = await uploadLargeDeliverable(f, group, rec, i, files.length, progText);
            if (r.file) atts.push(r.file);
            if (r.drive_folder_id && !rec.drive_folder_id) rec.drive_folder_id = r.drive_folder_id;
            if (r.drive_folder_url && !rec.drive_folder_url) rec.drive_folder_url = r.drive_folder_url;
            uploaded++;
          } else {
            progText.textContent = t('msgUploading', { i: i + 1, n: files.length, name: f.name });
            const b64 = await readFileAsBase64(f);
            const up = await KSPAuth.call('uploadRequestFile', {
              token: state.session.token,
              app: APP_ID,
              request_no: rec.request_no,
              drive_folder_id: rec.drive_folder_id || '',
              group,
              filename: f.name,
              mime_type: f.type || 'application/octet-stream',
              base64_data: b64
            });
            if (!up.ok) throw new Error(up.error || 'UPLOAD_FAIL');
            if (up.file) atts.push(up.file);
            if (up.drive_folder_id && !rec.drive_folder_id) rec.drive_folder_id = up.drive_folder_id;
            if (up.drive_folder_url && !rec.drive_folder_url) rec.drive_folder_url = up.drive_folder_url;
            uploaded++;
          }
          progFill.style.width = Math.round(((i + 1) / files.length) * 100) + '%';
        }
        rec.attachments_json = JSON.stringify(atts);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.rows)); } catch (e) {}
      } else {
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        files.forEach((f) => {
          atts.push({
            id: '', name: f.name, group, mime_type: f.type || 'application/octet-stream',
            size: f.size, url: '', uploaded_by: currentUserLabel(), uploaded_at: now
          });
          uploaded++;
        });
        rec.attachments_json = JSON.stringify(atts);
        saveLocalRequests(state.rows);
        progFill.style.width = '100%';
      }
      showToast(t('msgUploadOk', { n: uploaded }), 'ok');
      renderAll();
      openDetailModal(rec.request_no);
    } catch (err) {
      showToast(t('msgUploadErr') + err.message, 'err');
      progText.textContent = '❌ ' + err.message;
    }
  }

  async function handleDeleteRequest(reqNo) {
    if (state.role !== 'admin') return;
    if (!confirm(t('msgDeleteConfirm', { no: reqNo }))) return;
    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('deleteRequest', { token: state.session.token, app: APP_ID, request_no: reqNo });
        if (!res.ok) throw new Error(res.error || 'DELETE_FAILED');
        state.rows = state.rows.filter((r) => r.request_no !== reqNo);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.rows)); } catch (e) {}
        $('detailModal').style.display = 'none';
        renderAll();
        showToast(t('msgDeletedOk') + reqNo, 'ok');
      } catch (e) {
        showToast(e.message, 'err');
      }
    } else {
      state.rows = state.rows.filter((r) => r.request_no !== reqNo);
      saveLocalRequests(state.rows);
      $('detailModal').style.display = 'none';
      renderAll();
      showToast(t('msgDeletedOk') + reqNo, 'ok');
    }
  }

  /* ==================== A4 WORK ORDER PRINT PREVIEW ==================== */
  function renderA4Preview() {
    const rec = state.previewRecord || getFilteredRows()[0] || null;
    if (!rec) {
      $('pdfSheet').innerHTML = `<div style="text-align:center; padding:60px 20px; color:#64748b; font-size:14px;">${esc(t('msgSelectForPreview'))}</div>`;
      return;
    }
    const prof = (window.KSP_COMPANY_PROFILES && window.KSP_COMPANY_PROFILES[state.company || rec.company_form || 'th']) || {
      companyName: 'K.S.P. EQUIPMENT CO., LTD.', addrFull: ''
    };
    let catData = {}, atts = [], engItems = [];
    try { catData = JSON.parse(rec.category_data_json || '{}'); } catch (e) {}
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    try { engItems = JSON.parse(rec.engineering_items_json || '[]'); } catch (e) {}
    const salesAtts = atts.filter((a) => !ENG_GROUPS.includes(String(a.group || '').toUpperCase()));
    const engAtts = atts.filter((a) => ENG_GROUPS.includes(String(a.group || '').toUpperCase()));
    const today = new Date().toISOString().slice(0, 10);
    const engTotal = engItems.reduce((sum, it) => sum + (parseFloat(it.qty) || 0) * getEffectiveItemCost(it), 0);
    const fmtN = (v) => (v !== '' && v != null && !isNaN(Number(v)) && Number(v) > 0)
      ? Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '-';

    $('pdfSheet').innerHTML = `
      <div class="doc-header">
        <div style="display:flex; align-items:center; gap:10px">
          ${prof.logo ? `<img class="doc-logo" src="${prof.logo}" alt="Logo">` : `<div style="font-weight:900; font-size:20px; color:#0284c7">KSP</div>`}
          <div>
            <div class="doc-co-name">${esc(prof.companyName)}</div>
            <div class="doc-co-addr">${esc(prof.addrFull || '')}</div>
          </div>
        </div>
        <div class="doc-meta-box">
          <div><b>Request No:</b> ${esc(rec.request_no)}</div>
          <div><b>Category:</b> <span style="background:#0284c7; color:#fff; padding:1px 7px; border-radius:3px; font-weight:700">${esc(rec.category)}</span></div>
          <div><b>Status:</b> ${esc(rec.status || 'NEW')} · <b>${esc(t('docDate'))}:</b> ${today}</div>
        </div>
      </div>

      <div class="doc-title">${esc(t('docTitle'))}</div>

      <div class="doc-sec-title">${esc(t('docSecSales'))}</div>
      <table class="doc-table">
        <tr><th>${esc(t('fProjectName'))}</th><td>${esc(rec.project_name || '-')}</td><th>${esc(t('fCustomerName'))}</th><td>${esc(rec.customer_name || '-')}</td></tr>
        <tr><th>${esc(t('fSiteLocation'))}</th><td colspan="3">${esc(rec.site_location || '-')}</td></tr>
        <tr><th>${esc(t('fCustomerContact'))}</th><td>${esc(rec.customer_contact || '-')}</td><th>${esc(t('thRequester'))}</th><td>${esc(rec.requester_name || '-')} (${esc(rec.requester_branch || '-')})</td></tr>
        <tr><th>${esc(t('fPriority'))}</th><td>${esc(rec.priority || '-')}</td><th>${esc(t('fDueDate'))}</th><td><b>${esc(String(rec.due_date || '').slice(0, 10) || '-')}</b></td></tr>
        <tr><th>${esc(t('fSupportScope'))}</th><td colspan="3">${esc(rec.support_scope || '-')}</td></tr>
        <tr><th>${esc(t('fSpecialNotes'))}</th><td colspan="3">${esc(rec.special_notes || '-')}</td></tr>
      </table>

      <div class="doc-sec-title">${esc(t('docSecCat'))} ${esc(rec.category)}</div>
      ${buildCategoryPrintHtml(rec.category, catData)}

      <div class="doc-sec-title eng">${esc(t('docSecEng'))}</div>
      <table class="doc-table">
        <tr><th>${esc(t('lblAssigned'))}</th><td><b>${esc(rec.assigned_to || '-')}</b></td><th>${esc(t('lblProgress'))}</th><td>${esc(rec.progress_pct || '0')}%</td></tr>
        <tr><th>${esc(t('lblBoqNo'))}</th><td>${esc(rec.boq_no || '-')}</td><th>${esc(t('lblQuoteNo'))}</th><td>${esc(rec.quotation_no || '-')}</td></tr>
        <tr><th>${esc(t('lblActualDelivery'))}</th><td>${esc(String(rec.actual_delivery_date || '').slice(0, 10) || '-')}</td><th>Updated</th><td>${esc(String(rec.updated_at || '').slice(0, 16) || '-')}</td></tr>
        <tr><th>${esc(t('lblEngNote'))}</th><td colspan="3" style="white-space:pre-wrap">${esc(rec.engineering_note || '-')}</td></tr>
        <tr><th>${esc(t('lblAdminNote'))}</th><td colspan="3" style="white-space:pre-wrap">${esc(rec.admin_note || '-')}</td></tr>
      </table>

      ${engItems.length ? `
        <div class="doc-sec-title eng">${esc(t('docSecItems'))}</div>
        <table class="doc-table">
          <thead>
            <tr>
              <th style="width:4%">#</th>
              <th style="width:13%">${esc(t('thEngItem'))}</th>
              <th>${esc(t('thEngDesc'))}</th>
              <th style="width:6%">${esc(t('thEngQty'))}</th>
              <th style="width:6%">${esc(t('thEngUm'))}</th>
              <th style="width:10%">${esc(t('thEngUnitCost'))}</th>
              <th style="width:10%">${esc(t('thEngCurrCost'))}</th>
              <th style="width:10%">${esc(t('thEngManualCost'))}</th>
              <th style="width:10%">${esc(t('thEngPurchPrice'))}</th>
              <th style="width:10%">${esc(t('thEngPurchConfirm'))}</th>
            </tr>
          </thead>
          <tbody>
            ${engItems.map((it, i) => `
              <tr>
                <td>${i + 1}</td>
                <td>${esc(it.item || '-')}</td>
                <td>${esc(it.desc || '-')}</td>
                <td>${esc(it.qty || '-')}</td>
                <td>${esc(it.um || '-')}</td>
                <td>${fmtN(it.unit_cost)}</td>
                <td>${fmtN(it.current_cost)}</td>
                <td>${fmtN(it.manual_cost != null ? it.manual_cost : it.cost)}</td>
                <td>${fmtN(it.purch_price)}</td>
                <td>${esc(it.purch_confirmed ? t('purchConfirmed') : t('purchPending'))}</td>
              </tr>
            `).join('')}
            <tr>
              <th colspan="7" style="text-align:right">${esc(t('engItemsTotalLbl'))}</th>
              <td colspan="3"><b>${engTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></td>
            </tr>
          </tbody>
        </table>
      ` : ''}

      <div class="doc-sec-title">${esc(t('docSecFiles'))}</div>
      <table class="doc-table">
        <tr><th>Sales Files (${salesAtts.length})</th><td>${salesAtts.length ? salesAtts.map((f) => `[${esc(f.group)}] ${esc(f.name)}`).join(' , ') : '-'}</td></tr>
        <tr><th>Engineering Files (${engAtts.length})</th><td>${engAtts.length ? engAtts.map((f) => `[${esc(f.group)}] ${esc(f.name)}`).join(' , ') : '-'}</td></tr>
      </table>

      <div class="doc-sign-grid">
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSignSales'))}</div>
          <div class="doc-sign-line"></div>
          <div>(${esc(rec.requester_name || '..............................')})</div>
        </div>
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSignEng'))}</div>
          <div class="doc-sign-line"></div>
          <div>(${esc(rec.assigned_to || '..............................')})</div>
        </div>
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSignMgr'))}</div>
          <div class="doc-sign-line"></div>
          <div>(..............................)</div>
        </div>
      </div>
    `;
  }

  function buildCategoryPrintHtml(cat, cd) {
    if (cat === 'FOOD') {
      return `<table class="doc-table">
        <tr><th>${esc(t('foodWorkCats'))}</th><td colspan="3">${esc((cd.work_categories || []).join(', ') || '-')}</td></tr>
        <tr><th>${esc(t('foodZone'))}</th><td>${esc(cd.zone_type || '-')}</td><th>${esc(t('foodStd'))}</th><td>${esc(cd.temp_and_standard || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'FARM') {
      return `<table class="doc-table">
        <tr><th>${esc(t('farmAnimal'))}</th><td>${esc(cd.animal_type || '-')}</td><th>${esc(t('farmHouses'))}</th><td>${esc(cd.house_count || '-')}</td></tr>
        <tr><th>${esc(t('farmDim'))}</th><td>${esc(cd.house_dimension || '-')}</td><th>${esc(t('farmCap'))}</th><td>${esc(cd.capacity_per_house || '-')}</td></tr>
        <tr><th>${esc(t('farmSys'))}</th><td colspan="3">${esc((cd.farm_systems || []).join(', ') || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'FEED') {
      return `<table class="doc-table">
        <tr><th>${esc(t('feedType'))}</th><td>${esc(cd.work_nature || '-')}</td><th>${esc(t('feedTph'))}</th><td>${esc(cd.target_capacity_tph || '-')}</td></tr>
        <tr><th>${esc(t('feedAreas'))}</th><td colspan="3">${esc((cd.process_areas || []).join(', ') || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'SPECIAL') {
      return `<table class="doc-table">
        <tr><th>${esc(t('specGroup'))}</th><td>${esc(cd.special_group || '-')}</td><th>${esc(t('specBudget'))}</th><td>${esc(cd.target_budget || '-')}</td></tr>
        <tr><th>${esc(t('specObj'))}</th><td colspan="3">${esc(cd.objective || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'CO') {
      const items = cd.items || [];
      return `<table class="doc-table">
        <tr><th>${esc(t('coType'))}</th><td>${esc(cd.order_type || '-')}</td><th>${esc(t('coRef'))}</th><td>${esc(cd.ref_doc || '-')}</td></tr>
        <tr><th>${esc(t('coScope'))}</th><td>${esc(cd.delivery_scope || '-')}</td><th>${esc(t('coAddr'))}</th><td>${esc(cd.delivery_address || '-')}</td></tr>
      </table>
      <table class="doc-table">
        <thead><tr><th style="width:6%">#</th><th style="width:18%">${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th style="width:10%">${esc(t('thCoQty'))}</th><th style="width:10%">${esc(t('thCoUnit'))}</th></tr></thead>
        <tbody>
          ${items.length ? items.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center">-</td></tr>'}
        </tbody>
      </table>`;
    }
    return '<table class="doc-table"><tr><td>-</td></tr></table>';
  }

  /* ==================== EXPORT & VIEW SWITCHING ==================== */
  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function exportCsv() {
    const rows = getFilteredRows();
    const cols = [
      'request_no', 'created_at', 'updated_at', 'status', 'category', 'priority', 'due_date',
      'project_name', 'customer_name', 'requester_name', 'assigned_to', 'progress_pct',
      'boq_no', 'quotation_no', 'actual_delivery_date', 'engineering_note', 'admin_note'
    ];
    const csvCell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [cols.join(',')].concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')));
    downloadBlob(`KSP_Engineering_Queue_${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(t('msgExportCsv'), 'ok');
  }

  function exportJson() {
    const rows = getFilteredRows();
    downloadBlob(`KSP_Engineering_Queue_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(rows, null, 2), 'application/json');
    if (window.KSPAuth) KSPAuth.log(APP_ID, 'EXPORT_JSON', `count=${rows.length}`);
    showToast(t('msgExportJson'), 'ok');
  }

  function switchView(view) {
    state.activeView = view;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $('viewBoard').classList.toggle('hidden', view !== 'board');
    $('viewTable').classList.toggle('hidden', view !== 'table');
    $('viewPreview').classList.toggle('hidden', view !== 'preview');
    $('filterBar').classList.toggle('hidden', view === 'preview');
    $('wrapShowCancelled').classList.toggle('hidden', view === 'preview');
    $('workspaceScroll').classList.toggle('preview-bg', view === 'preview');
    renderAll();
  }

  function clearFilters() {
    $('fSearch').value = '';
    $('fCategory').value = '';
    $('fStatus').value = '';
    $('fPriority').value = '';
    $('fAssignee').value = '';
    $('fDue').value = '';
    document.querySelectorAll('[data-quick-filter]').forEach((b) => b.classList.remove('active'));
    renderAll();
  }

  function applyQuickFilter(type) {
    clearFilters();
    if (type === 'overdue') $('fDue').value = 'overdue';
    else if (type === 'soon') $('fDue').value = 'soon';
    else if (type === 'unassigned') $('fAssignee').value = '__UNASSIGNED__';
    else if (type === 'mine') $('fAssignee').value = '__MINE__';
    const btn = document.querySelector(`[data-quick-filter="${type}"]`);
    if (btn) btn.classList.add('active');
    if (state.activeView === 'preview') switchView('table');
    else renderAll();
  }

  function bindEvents() {
    document.querySelectorAll('.lang-btn').forEach((b) => b.addEventListener('click', () => applyLanguage(b.dataset.lang)));
    document.querySelectorAll('[data-company]').forEach((b) => b.addEventListener('click', () => applyCompany(b.dataset.company)));
    document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));

    document.querySelectorAll('[data-sb-cat]').forEach((b) => {
      b.addEventListener('click', () => {
        $('fCategory').value = b.dataset.sbCat;
        if (state.activeView === 'preview') switchView('table');
        else renderAll();
      });
    });

    document.querySelectorAll('[data-quick-filter]').forEach((b) => {
      b.addEventListener('click', () => applyQuickFilter(b.dataset.quickFilter));
    });
    $('btnClearFilters').addEventListener('click', clearFilters);
    $('btnBannerOverdue').addEventListener('click', () => applyQuickFilter('overdue'));
    $('btnBannerSoon').addEventListener('click', () => applyQuickFilter('soon'));

    ['fSearch', 'fCategory', 'fStatus', 'fPriority', 'fAssignee', 'fDue', 'fSort', 'chkShowCancelled'].forEach((id) => {
      $(id).addEventListener('input', renderAll);
      $(id).addEventListener('change', renderAll);
    });

    $('btnSyncSidebar').addEventListener('click', () => { loadQueue(true); loadItemKits(true); });
    $('btnRefreshTop').addEventListener('click', () => { loadQueue(true); loadItemKits(true); });
    $('btnOpenKitManagerSidebar').addEventListener('click', () => openKitManager(null));
    $('btnKitNew').addEventListener('click', () => {
      state.kitEditor = {
        kit_id: '', kit_name: '', category: 'ALL', description: '',
        items: [{ site: '', item: '', desc: '', qty: '1', um: 'Set', unit_cost: '', current_cost: '', manual_cost: '' }]
      };
      renderKitModal();
    });
    $('btnCloseKitModal').addEventListener('click', () => { hideErpAc(); $('kitModal').style.display = 'none'; });
    $('kitModal').addEventListener('click', (e) => {
      if (e.target === $('kitModal')) { hideErpAc(); $('kitModal').style.display = 'none'; }
    });
    $('btnExportCsv').addEventListener('click', exportCsv);
    $('btnExportJson').addEventListener('click', exportJson);

    $('btnPrintPdf').addEventListener('click', () => {
      switchView('preview');
      if (window.KSPAuth) KSPAuth.log(APP_ID, 'PRINT_PDF', state.previewRecord ? state.previewRecord.request_no : '');
      setTimeout(() => window.print(), 150);
    });

    $('btnModalPreviewTop').addEventListener('click', () => {
      $('detailModal').style.display = 'none';
      switchView('preview');
    });
    $('btnCloseModal').addEventListener('click', () => { hideErpAc(); $('detailModal').style.display = 'none'; });
    $('detailModal').addEventListener('click', (e) => {
      if (e.target === $('detailModal')) { hideErpAc(); $('detailModal').style.display = 'none'; }
    });

    $('btnPortal').addEventListener('click', () => { location.href = LOGIN_PAGE; });
    $('btnLogout').addEventListener('click', async () => {
      if (window.KSPAuth) await KSPAuth.logout();
      location.href = LOGIN_PAGE;
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
