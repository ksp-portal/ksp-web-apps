/* KSP Purchasing Price Desk - Main Application Logic (4-Language + Price Verification + PURCH_QUOTE Upload) */
(function () {
  'use strict';

  const APP_ID = 'purchasing_desk';
  const LOGIN_PAGE = '../../index.html';
  const LOCAL_DB_KEY = 'ksp_order_requests_local_v1';
  const CACHE_KEY = 'ksp_purch_desk_cache_v1';
  const LANG_KEY = 'ksp_lang';
  const DIRECT_UPLOAD_LIMIT = 15 * 1024 * 1024;
  const CHUNK_SIZE = 8 * 1024 * 1024;
  const PURCH_GROUP = 'PURCH_QUOTE';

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
    modalItems: []
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  function dict() {
    const all = window.KSP_PP_I18N || {};
    return all[state.lang] || all.th || {};
  }

  function t(key, vars) {
    let val = dict()[key];
    if (val === undefined) val = ((window.KSP_PP_I18N || {}).th || {})[key] || key;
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
    el._timer = setTimeout(() => { el.style.display = 'none'; }, 4200);
  }

  function formatBytes(b) {
    if (!b) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
  }

  function fmtCost(v) {
    if (v === '' || v == null || isNaN(Number(v)) || Number(v) <= 0) return '-';
    return Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function nowTimestamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function currentUserLabel() {
    return state.user ? (state.user.full_name || state.user.username) : 'Purchasing (Local)';
  }

  /* ==================== ITEM PARSING & STATS ==================== */
  function isValidEngItem(it) {
    if (!it || typeof it !== 'object' || it.row_type === 'task') return false;
    return Boolean(
      String(it.item || '').trim() ||
      String(it.desc || '').trim() ||
      String(it.unit_cost || '').trim() ||
      String(it.current_cost || '').trim() ||
      String(it.manual_cost || '').trim() ||
      String(it.purch_price || '').trim()
    );
  }

  function parseEngItems(rec) {
    let arr = [];
    try { arr = JSON.parse((rec && rec.engineering_items_json) || '[]'); } catch (e) { arr = []; }
    return Array.isArray(arr) ? arr : [];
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

  function getPurchStats(rec) {
    const raw = parseEngItems(rec);
    const valid = raw.filter(isValidEngItem);
    let confirmed = 0;
    let newCount = 0;
    valid.forEach((it) => {
      if (it.purch_confirmed) confirmed++;
      if (String(it.item || '').trim().toUpperCase() === 'NEW') newCount++;
    });
    const total = valid.length;
    const pending = Math.max(0, total - confirmed);
    return {
      raw,
      valid,
      total,
      confirmed,
      pending,
      newCount,
      allConfirmed: total > 0 && pending === 0,
      hasPending: pending > 0,
      hasNew: newCount > 0
    };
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
      $('userInfoText').innerHTML = `👤 <b>Local Mode</b> · purchasing`;
    }

    try { state.lang = localStorage.getItem(LANG_KEY) || 'th'; } catch (e) {}
    applyCompany(state.company);
    applyLanguage(state.lang);
    bindEvents();
    loadQueue(false);
  }

  /* ==================== LANGUAGE & COMPANY ==================== */
  function applyLanguage(lang) {
    state.lang = (window.KSP_PP_I18N && window.KSP_PP_I18N[lang]) ? lang : 'th';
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
    const permLine = `<div style="margin-top:6px; color:var(--accent)">${esc(t('roleCanEdit'))}</div>`;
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
    renderAll();
  }

  /* ==================== FILTERING & SORTING ==================== */
  function getPurchasingEligibleRows(includeCancelled) {
    return state.rows.filter((r) => {
      const st = String(r.status || 'NEW').toUpperCase();
      if (!includeCancelled && st === 'CANCELLED') return false;
      return getPurchStats(r).total > 0;
    });
  }

  function getFilteredRows() {
    const q = ($('fSearch').value || '').trim().toLowerCase();
    const cat = $('fCategory').value;
    const pSt = $('fPurchStatus').value;
    const pri = $('fPriority').value;
    const due = $('fDue').value;
    const sort = $('fSort').value;
    const showCancelled = $('chkShowCancelled').checked;
    const priRank = { critical: 0, urgent: 1, normal: 2 };

    const base = getPurchasingEligibleRows(showCancelled);
    const out = base.filter((r) => {
      const stats = getPurchStats(r);
      if (cat && String(r.category || '').toUpperCase() !== cat) return false;
      if (pSt === 'pending' && !stats.hasPending) return false;
      if (pSt === 'has_new' && !stats.hasNew) return false;
      if (pSt === 'done' && !stats.allConfirmed) return false;
      if (pri && String(r.priority || 'normal').toLowerCase() !== pri) return false;

      if (due) {
        const dInfo = getDueInfo(r);
        if (due === 'overdue' && dInfo.state !== 'overdue') return false;
        if (due === 'soon' && dInfo.state !== 'soon') return false;
      }

      if (q) {
        const itemsText = stats.valid.map((it) => `${it.item || ''} ${it.desc || ''} ${it.purch_note || ''}`).join(' ');
        const hay = [
          r.request_no, r.project_name, r.customer_name, r.requester_name,
          r.assigned_to, r.boq_no, r.quotation_no, r.category, itemsText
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
      if (sort === 'pending_desc') {
        const pa = getPurchStats(a).pending;
        const pb = getPurchStats(b).pending;
        if (pb !== pa) return pb - pa;
        return String(a.due_date || '9999-12-31').localeCompare(String(b.due_date || '9999-12-31'));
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

  /* ==================== RENDER METRICS, SIDEBAR & QUEUE TABLE ==================== */
  function renderAll() {
    renderMetricsAndSidebar();
    const filtered = getFilteredRows();
    if (state.activeView === 'table') renderQueueTable(filtered);
    else if (state.activeView === 'preview') renderA4Preview();
  }

  function renderMetricsAndSidebar() {
    const activeRows = getPurchasingEligibleRows(false);
    let cntPending = 0, cntHasNew = 0, cntDone = 0, cntOverdue = 0, cntSoon = 0;
    const catCounts = { ALL: activeRows.length, FEED: 0, FARM: 0, FOOD: 0, SPECIAL: 0, CO: 0 };

    activeRows.forEach((r) => {
      const c = String(r.category || '').toUpperCase();
      if (catCounts[c] !== undefined) catCounts[c]++;
      const stats = getPurchStats(r);
      if (stats.hasPending) cntPending++;
      if (stats.hasNew) cntHasNew++;
      if (stats.allConfirmed) cntDone++;
      const d = getDueInfo(r);
      if (d.state === 'overdue') cntOverdue++;
      if (d.state === 'soon') cntSoon++;
    });

    $('mTotal').textContent = String(activeRows.length);
    $('mPending').textContent = String(cntPending);
    $('mHasNew').textContent = String(cntHasNew);
    $('mDone').textContent = String(cntDone);

    Object.keys(catCounts).forEach((k) => {
      const el = $('cntCat_' + k);
      if (el) el.textContent = String(catCounts[k]);
    });

    $('cntOverdue').textContent = String(cntOverdue);
    $('cntDueSoon').textContent = String(cntSoon);
    $('cntPending').textContent = String(cntPending);
    $('cntHasNew').textContent = String(cntHasNew);
    $('cntDone').textContent = String(cntDone);

    const setHas = (qf, n) => {
      const btn = document.querySelector(`[data-quick-filter="${qf}"]`);
      if (btn) btn.classList.toggle('has-items', n > 0);
    };
    setHas('overdue', cntOverdue);
    setHas('soon', cntSoon);
    setHas('pending', cntPending);
    setHas('has_new', cntHasNew);
    setHas('done', cntDone);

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

    const curCat = $('fCategory').value;
    document.querySelectorAll('[data-sb-cat]').forEach((b) => {
      b.classList.toggle('active', b.dataset.sbCat === curCat);
    });
  }

  function renderQueueTable(rows) {
    const tb = $('queueTableBody');
    const priMap = { normal: t('priShortNormal'), urgent: t('priShortUrgent'), critical: t('priShortCritical') };
    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:28px; color:var(--muted)">${esc(t('tableEmpty'))}</td></tr>`;
      return;
    }

    tb.innerHTML = rows.map((r) => {
      const st = String(r.status || 'NEW').toUpperCase();
      const pri = String(r.priority || 'normal').toLowerCase();
      const due = getDueInfo(r);
      const stats = getPurchStats(r);
      const pct = stats.total ? Math.round((stats.confirmed / stats.total) * 100) : 0;
      const rowCls = [
        due.state === 'overdue' ? 'row-overdue' : '',
        stats.hasNew ? 'row-has-new' : ''
      ].filter(Boolean).join(' ');

      return `
        <tr class="${rowCls}" data-row-req="${esc(r.request_no)}" style="cursor:pointer">
          <td style="white-space:nowrap">
            <button type="button" class="btn btn-xs btn-primary" data-open-req="${esc(r.request_no)}">${esc(t('btnOpen'))}</button>
          </td>
          <td style="white-space:nowrap">
            <div><b style="color:var(--accent)">${esc(r.request_no)}</b></div>
            <span class="status-badge st-${esc(st)}" style="margin-top:2px">${esc(st)}</span>
          </td>
          <td><span class="cat-pill cat-${esc(r.category)}">${esc(r.category)}</span></td>
          <td>
            <div style="font-weight:700; color:#fff">${esc(r.project_name || '-')}</div>
            <div style="font-size:11.5px; color:var(--muted)">🏢 ${esc(r.customer_name || '-')} ${r.assigned_to ? `· 👷 ${esc(r.assigned_to)}` : ''}</div>
          </td>
          <td style="white-space:nowrap">
            <div>${esc(due.date || '-')}</div>
            <span class="due-tag ${due.cls}" style="margin-top:2px">${esc(due.label)}</span>
          </td>
          <td style="white-space:nowrap"><span class="pri-tag pri-tag-${esc(pri)}">${pri === 'critical' ? '🔥 ' : pri === 'urgent' ? '⚡ ' : ''}${esc(priMap[pri] || pri)}</span></td>
          <td style="font-size:11.5px; white-space:nowrap">
            ${r.boq_no ? `<div>BOQ: <b>${esc(r.boq_no)}</b></div>` : ''}
            ${r.quotation_no ? `<div>QT: <b>${esc(r.quotation_no)}</b></div>` : ''}
            ${(!r.boq_no && !r.quotation_no) ? '<span style="color:var(--muted)">-</span>' : ''}
          </td>
          <td style="min-width:165px">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:11.5px; margin-bottom:4px;">
              <span style="color:${stats.allConfirmed ? '#86efac' : '#fde68a'}; font-weight:700;">
                ${esc(t('confirmedRatio', { ok: stats.confirmed, total: stats.total }))}
              </span>
              <span style="font-size:10.5px; color:${stats.allConfirmed ? '#86efac' : 'var(--muted)'}">
                ${esc(stats.allConfirmed ? t('allConfirmedTag') : t('pendingLeft', { n: stats.pending }))}
              </span>
            </div>
            <div class="prog-bg"><div class="prog-fill ${stats.allConfirmed ? 'done' : ''}" style="width:${pct}%"></div></div>
          </td>
          <td style="white-space:nowrap">
            ${stats.hasNew ? `<span class="new-item-badge">${esc(t('newItemsTag', { n: stats.newCount }))}</span>` : '<span style="color:var(--muted)">-</span>'}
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
    tb.querySelectorAll('[data-open-req]').forEach((btn) => {
      btn.addEventListener('click', () => openDetailModal(btn.dataset.openReq));
    });
  }

  /* ==================== FULL-WIDTH STACKED DETAIL MODAL ==================== */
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
    const priMap = { normal: t('priShortNormal'), urgent: t('priShortUrgent'), critical: t('priShortCritical') };

    const rawItems = parseEngItems(rec);
    state.modalItems = rawItems.map((it) => Object.assign({}, it, {
      purch_price: it.purch_price != null ? String(it.purch_price) : '',
      purch_note: it.purch_note != null ? String(it.purch_note) : '',
      purch_confirmed: !!it.purch_confirmed,
      purch_by: it.purch_by || '',
      purch_updated_at: it.purch_updated_at || '',
      spec_files: Array.isArray(it.spec_files) ? it.spec_files : [],
      purch_files: Array.isArray(it.purch_files) ? it.purch_files : []
    }));

    const stats = getPurchStats(rec);
    $('modalTitle').innerHTML = `
      <span style="color:var(--accent)">${esc(rec.request_no)}</span>
      <span class="cat-pill cat-${esc(rec.category)}">${esc(rec.category)}</span>
      <span class="status-badge st-${esc(st)}">${esc(st)}</span>
      <span class="due-tag ${due.cls}">📅 ${esc(due.date || '-')} (${esc(due.label)})</span>
      ${stats.hasNew ? `<span class="new-item-badge">${esc(t('newItemsTag', { n: stats.newCount }))}</span>` : ''}
    `;

    let atts = [];
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    const purchAtts = atts.filter((a) => String(a.group || '').toUpperCase() === PURCH_GROUP);
    const refAtts = atts.filter((a) => String(a.group || '').toUpperCase() !== PURCH_GROUP);

    $('modalBody').innerHTML = `
      <div class="modal-stack">
        <!-- SECTION 1: PROJECT & REFERENCE SUMMARY -->
        <div class="modal-sec">
          <div class="modal-sec-title">
            <span>${esc(t('secProjectSummary'))}</span>
            ${rec.drive_folder_url ? `<a href="${esc(rec.drive_folder_url)}" target="_blank" class="btn btn-xs btn-primary" style="text-decoration:none">${esc(t('btnOpenDrive'))}</a>` : ''}
          </div>
          <div class="grid-4">
            <div class="col-span-2">
              <div class="kv-lbl">${esc(t('fProjectName'))}</div>
              <div class="kv-val" style="font-weight:700; font-size:14px">${esc(rec.project_name || '-')}</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fCustomerName'))}</div>
              <div class="kv-val" style="font-weight:700">${esc(rec.customer_name || '-')}</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fDueDate'))}</div>
              <div class="kv-val" style="font-weight:700">${esc(due.date || '-')} <span class="due-tag ${due.cls}" style="margin-left:4px">${esc(due.label)}</span></div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fBoqNo'))}</div>
              <div class="kv-val" style="color:#93c5fd; font-weight:700">${esc(rec.boq_no || '-')}</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fQuoteNo'))}</div>
              <div class="kv-val" style="color:#93c5fd; font-weight:700">${esc(rec.quotation_no || '-')}</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fAssignedEng'))}</div>
              <div class="kv-val">${esc(rec.assigned_to || '-')}</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fPriority'))}</div>
              <div class="kv-val">${esc(priMap[String(rec.priority || 'normal').toLowerCase()] || rec.priority || '-')}</div>
            </div>
            <div class="col-span-2">
              <div class="kv-lbl">${esc(t('fSiteLocation'))}</div>
              <div class="kv-val">${esc(rec.site_location || '-')}</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fRequester'))}</div>
              <div class="kv-val">${esc(rec.requester_name || rec.requester_username || '-')} (${esc(rec.requester_branch || '-')})</div>
            </div>
            <div>
              <div class="kv-lbl">${esc(t('fEngNote'))}</div>
              <div class="kv-val" style="white-space:pre-wrap">${esc(rec.engineering_note || '-')}</div>
            </div>
          </div>
        </div>

        <!-- SECTION 2: PURCHASING PRICE VERIFICATION TABLE -->
        <div class="modal-sec purch-panel">
          <div class="modal-sec-title">
            <span>${esc(t('secPriceTable'))}</span>
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              <button type="button" class="btn btn-xs" id="btnPurchUndo" title="Undo (Ctrl+Z)" disabled>${esc(t('btnXlUndo'))}</button>
              <button type="button" class="btn btn-xs" id="btnPurchRedo" title="Redo (Ctrl+Y)" disabled>${esc(t('btnXlRedo'))}</button>
              <button type="button" class="btn btn-xs btn-amber" id="btnConfirmAll">${esc(t('btnConfirmAll'))}</button>
              <button type="button" class="btn btn-xs" id="btnUnconfirmAll">${esc(t('btnUnconfirmAll'))}</button>
              <button type="button" class="btn btn-xs btn-success" id="btnSavePricesTop">${esc(t('btnSavePrices'))}</button>
            </div>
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
            <table class="purch-items-table xl-table" id="purchItemsTable">
              <thead>
                <tr>
                  <th style="width:30px; text-align:center">#</th>
                  <th style="width:112px">${esc(t('thItem'))}</th>
                  <th style="min-width:165px">${esc(t('thDesc'))}</th>
                  <th style="width:48px; text-align:right">${esc(t('thQty'))}</th>
                  <th style="width:48px">${esc(t('thUm'))}</th>
                  <th style="width:86px; text-align:right">${esc(t('thUnitCost'))}</th>
                  <th style="width:86px; text-align:right">${esc(t('thCurrCost'))}</th>
                  <th style="width:82px; text-align:right">${esc(t('thEngManual'))}</th>
                  <th style="width:112px">${esc(t('thSpecDoc'))}</th>
                  <th style="width:104px">${esc(t('thPurchPrice'))}</th>
                  <th style="min-width:130px">${esc(t('thPurchNote'))}</th>
                  <th style="width:116px">${esc(t('thPurchDoc'))}</th>
                  <th style="width:116px; text-align:center">${esc(t('thPurchConfirm'))}</th>
                </tr>
              </thead>
              <tbody id="purchItemsTbody"></tbody>
            </table>
          </div>

          <div class="items-summary-bar" id="purchItemsSummary" data-req-no="${esc(rec.request_no || '')}" data-sell-price="${esc(rec.selling_price || '')}"></div>
          <div class="items-summary-bar" id="purchSellTargetBar" style="margin-top:6px;"></div>

          <div style="margin-top:12px; display:flex; justify-content:flex-end; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-success" id="btnSavePricesBottom">${esc(t('btnSavePrices'))}</button>
          </div>
        </div>

        <!-- SECTION 3: SUPPLIER QUOTATION UPLOAD (PURCH_QUOTE) -->
        <div class="modal-sec">
          <div class="modal-sec-title">
            <span>${esc(t('secPurchQuotes'))} (${purchAtts.length})</span>
          </div>
          <div class="deliverable-drop" id="quoteDropZone" style="margin-bottom:10px;">
            <label class="btn btn-primary btn-xs" style="cursor:pointer;">
              ${esc(t('btnPickQuote'))}
              <input type="file" multiple id="m_quote_input" class="hidden">
            </label>
            <div style="font-size:11px; color:var(--muted); margin-top:5px;">${esc(t('dropHint'))}</div>
          </div>
          <div class="progress-wrap" id="quoteProgressWrap" style="margin-bottom:10px;">
            <div style="font-size:12px; color:#fff;" id="quoteProgressText"></div>
            <div class="progress-bar-bg"><div class="progress-bar-fill" id="quoteProgressFill"></div></div>
          </div>
          <div class="file-list" id="purchQuoteList">${renderAttachmentListHtml(purchAtts, t('noPurchQuote'))}</div>
        </div>

        <!-- SECTION 4: REFERENCE ATTACHMENTS (SALES & ENGINEERING) -->
        <div class="modal-sec">
          <div class="modal-sec-title">
            <span>${esc(t('secRefFiles'))} (${refAtts.length})</span>
          </div>
          <div class="file-list">${renderAttachmentListHtml(refAtts, t('noRefFiles'))}</div>
        </div>
      </div>
    `;

    $('detailModal').style.display = 'flex';
    if (state.xlGrid && state.xlGrid.destroy) { state.xlGrid.destroy(); state.xlGrid = null; }
    if (window.KSPExcelGrid && $('purchItemsTbody')) {
      state.xlGrid = KSPExcelGrid.attach({
        tbody: $('purchItemsTbody'),
        editable: true,
        btnUndo: $('btnPurchUndo'),
        btnRedo: $('btnPurchRedo'),
        columns: [
          { field: 'item', readonly: true },
          { field: 'desc', readonly: true },
          { field: 'qty', readonly: true, numeric: true },
          { field: 'um', readonly: true },
          { field: 'unit_cost', readonly: true, numeric: true },
          { field: 'current_cost', readonly: true, numeric: true },
          { field: 'manual_cost', readonly: true, numeric: true },
          { field: 'purch_price', numeric: true },
          { field: 'purch_note' }
        ],
        getRows: () => state.modalItems,
        setRows: (next) => { state.modalItems = next; },
        createEmptyRow: null,
        onMutate: () => { renderPurchItemsTable(); }
      });
    }
    renderPurchItemsTable();

    $('btnConfirmAll').addEventListener('click', () => {
      const who = currentUserLabel();
      const ts = nowTimestamp();
      state.modalItems.forEach((it) => {
        if (!isValidEngItem(it)) return;
        it.purch_confirmed = true;
        it.purch_by = who;
        it.purch_updated_at = ts;
      });
      renderPurchItemsTable();
      showToast(t('msgConfirmAllDone'), 'ok');
    });

    $('btnUnconfirmAll').addEventListener('click', () => {
      state.modalItems.forEach((it) => { it.purch_confirmed = false; });
      renderPurchItemsTable();
    });

    const handleSaveClick = async () => {
      const b1 = $('btnSavePricesTop');
      const b2 = $('btnSavePricesBottom');
      if (b1) b1.disabled = true;
      if (b2) b2.disabled = true;
      const ok = await savePurchasingPrices(rec);
      if (b1) b1.disabled = false;
      if (b2) b2.disabled = false;
      if (ok) {
        showToast(t('msgSavedOk'), 'ok');
        openDetailModal(rec.request_no);
      }
    };
    $('btnSavePricesTop').addEventListener('click', handleSaveClick);
    $('btnSavePricesBottom').addEventListener('click', handleSaveClick);

    $('m_quote_input').addEventListener('change', (e) => {
      handlePurchQuoteUpload(rec, e.target.files);
      e.target.value = '';
    });
    const dz = $('quoteDropZone');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault(); dz.classList.remove('dragover');
      handlePurchQuoteUpload(rec, e.dataTransfer.files);
    });
  }

  function stripCommaNum(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    const cleaned = s.replace(/[₫$฿,\s]/g, '');
    return isNaN(Number(cleaned)) ? s : cleaned;
  }

  function fmtCommaNum(v) {
    const raw = stripCommaNum(v);
    if (raw === '' || isNaN(Number(raw))) return v == null ? '' : String(v);
    return Number(raw).toLocaleString('en-US', { maximumFractionDigits: 4 });
  }

  function renderPurchItemsTable() {
    const tb = $('purchItemsTbody');
    if (!tb) return;

    const hasTasks = state.modalItems.some((x) => x.row_type === 'task');
    let itemSeq = 0;
    let taskSeq = 0;
    let activeTaskIdx = -1;
    let activeTaskCount = 0;
    let activeTaskSum = 0;
    const htmlParts = [];

    const pushSubtotalRow = () => {
      if (!hasTasks || activeTaskIdx < 0) return;
      const tTitle = String((state.modalItems[activeTaskIdx] && state.modalItems[activeTaskIdx].desc) || '').trim() || ('Task ' + taskSeq);
      htmlParts.push(`
        <tr class="xl-subtotal-row">
          <td colspan="10" style="text-align:right">
            ${esc(t('taskSubtotalLbl'))} ${esc(tTitle)}
            <span style="font-weight:500; opacity:.8">(${activeTaskCount} ${esc(t('taskItemsUnit'))})</span>
          </td>
          <td colspan="3" style="text-align:right">
            <span class="xl-sub-val" data-task-sub="${activeTaskIdx}">${activeTaskSum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          </td>
        </tr>
      `);
    };

    state.modalItems.forEach((it, idx) => {
      if (it.row_type === 'task') {
        pushSubtotalRow();
        taskSeq++;
        activeTaskIdx = idx;
        activeTaskCount = 0;
        activeTaskSum = 0;
        htmlParts.push(`
          <tr class="xl-task-row" data-task-row="${idx}">
            <td colspan="13">
              <div class="xl-task-wrap">
                <span class="xl-task-badge">📁 Task ${taskSeq}</span>
                <span class="xl-task-title-ro">${esc(it.desc || ('Task ' + taskSeq))}</span>
                <span class="xl-task-sub">${esc(t('taskSumShort'))} <b data-task-sub-top="${idx}">0.00</b></span>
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

      const isNew = String(it.item || '').trim().toUpperCase() === 'NEW';
      const specFiles = Array.isArray(it.spec_files) ? it.spec_files : [];
      const rowCls = [it.purch_confirmed ? 'item-confirmed' : '', isNew ? 'item-new-row' : ''].filter(Boolean).join(' ');
      const hasPurchPrice = it.purch_price !== '' && it.purch_price != null && !isNaN(Number(it.purch_price)) && Number(it.purch_price) > 0;
      const siteTag = it.site ? `<span class="erp-site-tag erp-site-${esc(it.site)}">${esc(it.site)}</span>` : '';
      const metaSub = [it.purch_by, it.purch_updated_at ? String(it.purch_updated_at).slice(0, 16) : ''].filter(Boolean).join(' · ');

      htmlParts.push(`
        <tr class="${rowCls}" data-pi-row="${idx}">
          <td class="xl-row-num">${itemSeq}</td>
          <td class="xl-cell xl-pad" data-xl-r="${idx}" data-xl-c="0">
            ${isNew
              ? `<span class="item-code-new">🆕 NEW</span>`
              : `<div class="item-code-pill">${siteTag}${esc(it.item || '-')}</div>`}
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="1"><span class="xl-ro xl-wrap" style="color:#f8fafc">${esc(it.desc || '-')}</span></td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="2"><span class="xl-ro xl-num" style="font-weight:700">${esc(it.qty || '-')}</span></td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="3"><span class="xl-ro">${esc(it.um || '-')}</span></td>
          <td class="xl-cell cost-ref" data-xl-r="${idx}" data-xl-c="4"><span class="xl-ro xl-num">${fmtCost(it.unit_cost)}</span></td>
          <td class="xl-cell cost-ref" data-xl-r="${idx}" data-xl-c="5"><span class="xl-ro xl-num">${fmtCost(it.current_cost)}</span></td>
          <td class="xl-cell cost-manual-ref" data-xl-r="${idx}" data-xl-c="6"><span class="xl-ro xl-num">${fmtCost(it.manual_cost != null ? it.manual_cost : it.cost)}</span></td>
          <td class="xl-pad">
            <div class="spec-cell">
              ${specFiles.length ? specFiles.map((sf) => (
                sf.url
                  ? `<a class="spec-file-link" href="${esc(sf.url)}" target="_blank" title="${esc(sf.name)}">📄 ${esc(sf.name)}</a>`
                  : `<span class="spec-file-link" title="${esc(sf.name)}">📄 ${esc(sf.name)}</span>`
              )).join('') : '<span style="color:var(--muted); font-size:11px">-</span>'}
            </div>
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="7">
            <input type="text" inputmode="decimal" class="xl-inp xl-num purch-price-input ${hasPurchPrice ? 'has-val' : ''}"
              data-pi-idx="${idx}" data-pi-field="purch_price" data-xl-comma="1"
              value="${esc(fmtCommaNum(it.purch_price))}" placeholder="${esc(t('phPurchPrice'))}">
          </td>
          <td class="xl-cell" data-xl-r="${idx}" data-xl-c="8">
            <input type="text" class="xl-inp purch-note-input"
              data-pi-idx="${idx}" data-pi-field="purch_note"
              value="${esc(it.purch_note)}" placeholder="${esc(t('phPurchNote'))}">
          </td>
          <td class="xl-pad">
            <div class="spec-cell">
              ${(Array.isArray(it.purch_files) ? it.purch_files : []).map((pf, pIdx) => `
                <div class="purch-doc-row">
                  ${pf.url
                    ? `<a class="spec-file-link" href="${esc(pf.url)}" target="_blank" title="${esc(pf.name)}">📄 ${esc(pf.name)}</a>`
                    : `<span class="spec-file-link" title="${esc(pf.name)}">📄 ${esc(pf.name)}</span>`}
                  <button type="button" class="purch-doc-rm" data-pdoc-rm-row="${idx}" data-pdoc-rm-idx="${pIdx}" title="Remove">✕</button>
                </div>
              `).join('')}
              <label class="btn btn-xs" style="cursor:pointer; width:fit-content;">
                ${esc((Array.isArray(it.purch_files) && it.purch_files.length) ? t('btnAddMorePurchDoc') : t('btnAttachPurchDoc'))}
                <input type="file" multiple data-pdoc-upload="${idx}" class="hidden">
              </label>
            </div>
          </td>
          <td class="xl-pad" style="text-align:center">
            <label class="purch-toggle ${it.purch_confirmed ? 'checked' : ''}">
              <input type="checkbox" data-pi-confirm="${idx}" ${it.purch_confirmed ? 'checked' : ''}>
              <span>${esc(it.purch_confirmed ? t('lblConfirmed') : t('lblWaitConfirm'))}</span>
            </label>
            ${metaSub ? `<div class="purch-meta-sub" title="${esc(metaSub)}">${esc(metaSub)}</div>` : ''}
          </td>
        </tr>
      `);
    });
    pushSubtotalRow();

    tb.innerHTML = htmlParts.join('');

    tb.querySelectorAll('input[data-pi-idx]').forEach((inp) => {
      if (inp.dataset.xlComma === '1') {
        inp.addEventListener('focus', (e) => {
          const i = Number(e.target.dataset.piIdx);
          const f = e.target.dataset.piField;
          e.target.value = stripCommaNum(state.modalItems[i][f]);
        });
        inp.addEventListener('blur', (e) => {
          const i = Number(e.target.dataset.piIdx);
          const f = e.target.dataset.piField;
          const clean = stripCommaNum(e.target.value);
          state.modalItems[i][f] = clean;
          e.target.value = fmtCommaNum(clean);
          updatePurchItemsSummary();
        });
      }
      inp.addEventListener('input', (e) => {
        const i = Number(e.target.dataset.piIdx);
        const f = e.target.dataset.piField;
        const cleanVal = e.target.dataset.xlComma === '1' ? stripCommaNum(e.target.value) : e.target.value;
        state.modalItems[i][f] = cleanVal;
        if (f === 'purch_price') {
          const v = Number(cleanVal);
          e.target.classList.toggle('has-val', cleanVal !== '' && !isNaN(v) && v > 0);
        }
        updatePurchItemsSummary();
      });
    });

    tb.querySelectorAll('input[data-pi-confirm]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const i = Number(e.target.dataset.piConfirm);
        const checked = e.target.checked;
        state.modalItems[i].purch_confirmed = checked;
        if (checked) {
          state.modalItems[i].purch_by = currentUserLabel();
          state.modalItems[i].purch_updated_at = nowTimestamp();
        }
        renderPurchItemsTable();
      });
    });

    tb.querySelectorAll('input[data-pdoc-upload]').forEach((inp) => {
      inp.addEventListener('change', (e) => {
        handlePurchRowDocUpload(Number(e.target.dataset.pdocUpload), e.target.files);
        e.target.value = '';
      });
    });

    tb.querySelectorAll('button[data-pdoc-rm-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rIdx = Number(btn.dataset.pdocRmRow);
        const pIdx = Number(btn.dataset.pdocRmIdx);
        if (state.modalItems[rIdx] && Array.isArray(state.modalItems[rIdx].purch_files)) {
          state.modalItems[rIdx].purch_files.splice(pIdx, 1);
          renderPurchItemsTable();
        }
      });
    });

    if (state.xlGrid) state.xlGrid.paintSelection();
    updatePurchItemsSummary();
  }

  async function handlePurchRowDocUpload(rowIdx, fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const it = state.modalItems[rowIdx];
    const rec = state.rows.find((r) => r.request_no === state.selectedReqNo);
    if (!it || !rec) return;
    if (!Array.isArray(it.purch_files)) it.purch_files = [];

    showToast('⏳ ' + files.length + ' file(s)...', 'ok');
    try {
      if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          const itemLabel = String(it.item || 'ITEM').trim().replace(/[^A-Za-z0-9._-]/g, '_');
          const uploadName = `[PURCH_${itemLabel}]_${f.name}`;
          if (f.size <= DIRECT_UPLOAD_LIMIT) {
            const b64 = await readFileAsBase64(f);
            const res = await KSPAuth.call('uploadRequestAttachment', {
              token: state.session.token,
              app: APP_ID,
              request_no: rec.request_no,
              drive_folder_id: rec.drive_folder_id || '',
              group: 'PURCH_ITEM_DOC',
              filename: uploadName,
              mime_type: f.type || 'application/octet-stream',
              data_base64: b64
            });
            if (!res.ok) throw new Error(res.error || 'UPLOAD_FAIL');
            if (res.drive_folder_id) rec.drive_folder_id = res.drive_folder_id;
            if (res.drive_folder_url) rec.drive_folder_url = res.drive_folder_url;
            const uploaded = res.file || { id: '', name: f.name, url: '', size: f.size };
            it.purch_files.push({ id: uploaded.id || '', name: f.name, url: uploaded.url || '', size: f.size });
          } else {
            const dummyEl = { textContent: '' };
            const df = await uploadLargeQuoteFile(f, rec, i, files.length, dummyEl);
            it.purch_files.push({ id: (df && df.id) || '', name: f.name, url: (df && df.id) ? ('https://drive.google.com/file/d/' + df.id + '/view') : '', size: f.size });
          }
        }
      } else {
        files.forEach((f) => {
          it.purch_files.push({ id: '', name: f.name, url: '', size: f.size });
        });
      }
      renderPurchItemsTable();
      showToast(t('msgPurchDocUploaded'), 'ok');
    } catch (err) {
      showToast(t('msgUploadErr') + err.message, 'err');
    }
  }

  function updatePurchItemsSummary() {
    const box = $('purchItemsSummary');
    if (!box) return;
    let totalCost = 0;
    let validCount = 0;
    let confirmedCount = 0;
    let newCount = 0;
    const taskSums = {};
    let curTaskIdx = -1;

    state.modalItems.forEach((it, idx) => {
      if (it.row_type === 'task') {
        curTaskIdx = idx;
        taskSums[curTaskIdx] = 0;
        return;
      }
      if (isValidEngItem(it)) {
        validCount++;
        if (it.purch_confirmed) confirmedCount++;
        if (String(it.item || '').trim().toUpperCase() === 'NEW') newCount++;
      }
      const q = parseFloat(it.qty) || 0;
      const c = getEffectiveItemCost(it);
      const lineSum = q * c;
      totalCost += lineSum;
      if (curTaskIdx >= 0) taskSums[curTaskIdx] = (taskSums[curTaskIdx] || 0) + lineSum;
    });

    const tb = $('purchItemsTbody');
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
      <span>${esc(t('summaryConfirmCount', { ok: confirmedCount, total: validCount, newCnt: newCount }))}</span>
      <span>${esc(t('summaryTotalLbl'))} <b>${fmtTotal}</b> <small style="color:var(--muted)">${esc(t('costRuleHint'))}</small></span>
    `;

    const stBar = $('purchSellTargetBar');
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

  /* ==================== SAVE PURCHASING PRICES ==================== */
  async function savePurchasingPrices(rec) {
    const who = currentUserLabel();
    const now = nowTimestamp();
    const origItems = parseEngItems(rec);

    // Prepare merged items preserving ALL original engineering fields
    const mergedItems = state.modalItems.map((it, idx) => {
      const orig = (origItems[idx] && typeof origItems[idx] === 'object') ? origItems[idx] : {};
      const nextPrice = it.purch_price != null ? String(it.purch_price).trim() : '';
      const nextNote = it.purch_note != null ? String(it.purch_note).trim() : '';
      const nextConf = !!it.purch_confirmed;
      const nextPurchFiles = Array.isArray(it.purch_files) ? it.purch_files : [];
      const changed = (nextPrice !== String(orig.purch_price || '')) ||
                      (nextNote !== String(orig.purch_note || '')) ||
                      (nextConf !== !!orig.purch_confirmed) ||
                      (JSON.stringify(nextPurchFiles) !== JSON.stringify(orig.purch_files || []));

      return Object.assign({}, orig, {
        purch_price: nextPrice,
        purch_note: nextNote,
        purch_confirmed: nextConf,
        purch_files: nextPurchFiles,
        purch_by: (changed || (nextConf && !orig.purch_by)) ? who : (it.purch_by || orig.purch_by || ''),
        purch_updated_at: (changed || (nextConf && !orig.purch_updated_at)) ? now : (it.purch_updated_at || orig.purch_updated_at || '')
      });
    });

    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('updatePurchasingPrices', {
          token: state.session.token,
          app: APP_ID,
          request_no: rec.request_no,
          items: mergedItems
        });
        if (!res.ok) throw new Error(res.error || 'UPDATE_FAILED');
        rec.engineering_items_json = res.engineering_items_json || JSON.stringify(mergedItems);
        rec.updated_at = res.updated_at || now;
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.rows)); } catch (e) {}
        renderAll();
        return true;
      } catch (e) {
        showToast(t('msgSaveErr') + e.message, 'err');
        return false;
      }
    } else {
      rec.engineering_items_json = JSON.stringify(mergedItems);
      rec.updated_at = now;
      saveLocalRequests(state.rows);
      renderAll();
      return true;
    }
  }

  /* ==================== SUPPLIER QUOTATION UPLOAD (PURCH_QUOTE) ==================== */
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

  async function uploadLargeQuoteFile(file, rec, idx, totalFiles, progText) {
    const initRes = await KSPAuth.call('initResumableUpload', {
      token: state.session.token,
      app: APP_ID,
      request_no: rec.request_no,
      drive_folder_id: rec.drive_folder_id || '',
      group: PURCH_GROUP,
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
      group: PURCH_GROUP,
      filename: file.name,
      mime_type: file.type || 'application/octet-stream',
      size: file.size
    });
    if (!reg.ok) throw new Error(reg.error || 'REGISTER_FAIL');
    return { file: reg.file, drive_folder_id: initRes.drive_folder_id, drive_folder_url: initRes.drive_folder_url };
  }

  async function handlePurchQuoteUpload(rec, fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const progWrap = $('quoteProgressWrap');
    const progText = $('quoteProgressText');
    const progFill = $('quoteProgressFill');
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
            const r = await uploadLargeQuoteFile(f, rec, i, files.length, progText);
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
              group: PURCH_GROUP,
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
        const now = nowTimestamp();
        files.forEach((f) => {
          atts.push({
            id: '', name: f.name, group: PURCH_GROUP,
            mime_type: f.type || 'application/octet-stream',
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

  /* ==================== A4 PRICE SUMMARY PREVIEW ==================== */
  function renderA4Preview() {
    const rec = state.previewRecord || getFilteredRows()[0] || null;
    if (!rec) {
      $('pdfSheet').innerHTML = `<div style="text-align:center; padding:60px 20px; color:#64748b; font-size:14px;">${esc(t('msgSelectForPreview'))}</div>`;
      return;
    }
    const prof = (window.KSP_COMPANY_PROFILES && window.KSP_COMPANY_PROFILES[state.company || rec.company_form || 'th']) || {
      companyName: 'K.S.P. EQUIPMENT CO., LTD.', addrFull: ''
    };
    const items = parseEngItems(rec).filter(isValidEngItem);
    let atts = [];
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    const purchAtts = atts.filter((a) => String(a.group || '').toUpperCase() === PURCH_GROUP);
    const today = new Date().toISOString().slice(0, 10);
    const grandTotal = items.reduce((sum, it) => sum + (parseFloat(it.qty) || 0) * getEffectiveItemCost(it), 0);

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
          <div><b>${esc(t('docDate'))}:</b> ${today}</div>
        </div>
      </div>

      <div class="doc-title">${esc(t('docTitle'))}</div>

      <div class="doc-sec-title">${esc(t('docSecProject'))}</div>
      <table class="doc-table">
        <tr><th style="width:18%">${esc(t('fProjectName'))}</th><td style="width:32%">${esc(rec.project_name || '-')}</td><th style="width:18%">${esc(t('fCustomerName'))}</th><td>${esc(rec.customer_name || '-')}</td></tr>
        <tr><th>${esc(t('fBoqNo'))}</th><td>${esc(rec.boq_no || '-')}</td><th>${esc(t('fQuoteNo'))}</th><td>${esc(rec.quotation_no || '-')}</td></tr>
        <tr><th>${esc(t('fAssignedEng'))}</th><td>${esc(rec.assigned_to || '-')}</td><th>${esc(t('fDueDate'))}</th><td><b>${esc(String(rec.due_date || '').slice(0, 10) || '-')}</b></td></tr>
      </table>

      <div class="doc-sec-title purch">${esc(t('docSecItems'))} (${items.length})</div>
      <table class="doc-table">
        <thead>
          <tr>
            <th style="width:4%">#</th>
            <th style="width:12%">${esc(t('thItem'))}</th>
            <th>${esc(t('thDesc'))}</th>
            <th style="width:6%; text-align:right">${esc(t('thQty'))}</th>
            <th style="width:6%">${esc(t('thUm'))}</th>
            <th style="width:9%; text-align:right">${esc(t('thUnitCost'))}</th>
            <th style="width:9%; text-align:right">${esc(t('thCurrCost'))}</th>
            <th style="width:9%; text-align:right">${esc(t('thEngManual'))}</th>
            <th style="width:10%; text-align:right">${esc(t('thPurchPrice'))}</th>
            <th style="width:14%">${esc(t('thPurchNote'))}</th>
            <th style="width:9%">${esc(t('thPurchConfirm'))}</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((it, i) => `
            <tr>
              <td>${i + 1}</td>
              <td><b>${esc(it.item || '-')}</b></td>
              <td>${esc(it.desc || '-')}</td>
              <td style="text-align:right">${esc(it.qty || '-')}</td>
              <td>${esc(it.um || '-')}</td>
              <td style="text-align:right">${fmtCost(it.unit_cost)}</td>
              <td style="text-align:right">${fmtCost(it.current_cost)}</td>
              <td style="text-align:right">${fmtCost(it.manual_cost != null ? it.manual_cost : it.cost)}</td>
              <td style="text-align:right; font-weight:700">${fmtCost(it.purch_price)}</td>
              <td>${esc(it.purch_note || '-')}</td>
              <td>${esc(it.purch_confirmed ? t('lblConfirmed') : t('lblWaitConfirm'))}</td>
            </tr>
          `).join('')}
          <tr>
            <th colspan="8" style="text-align:right">${esc(t('summaryTotalLbl'))}</th>
            <td colspan="3"><b>${grandTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></td>
          </tr>
        </tbody>
      </table>

      <div class="doc-sec-title">${esc(t('docSecFiles'))} (${purchAtts.length})</div>
      <table class="doc-table">
        <tr><td>${purchAtts.length ? purchAtts.map((f) => `[${esc(f.group)}] ${esc(f.name)}`).join(' , ') : '-'}</td></tr>
      </table>

      <div class="doc-sign-grid">
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSignEng'))}</div>
          <div class="doc-sign-line"></div>
          <div>(${esc(rec.assigned_to || '..............................')})</div>
        </div>
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSignPurch'))}</div>
          <div class="doc-sign-line"></div>
          <div>(${esc(currentUserLabel())})</div>
        </div>
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSignMgr'))}</div>
          <div class="doc-sign-line"></div>
          <div>(..............................)</div>
        </div>
      </div>
    `;
  }

  /* ==================== EXPORT & NAVIGATION ==================== */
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
      'request_no', 'category', 'project_name', 'customer_name', 'due_date', 'priority',
      'boq_no', 'quotation_no', 'item_no', 'item', 'desc', 'qty', 'um',
      'unit_cost', 'current_cost', 'manual_cost', 'purch_price', 'purch_note', 'purch_confirmed', 'purch_by', 'purch_updated_at'
    ];
    const csvCell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [cols.join(',')];
    rows.forEach((r) => {
      const items = parseEngItems(r).filter(isValidEngItem);
      items.forEach((it, idx) => {
        lines.push([
          r.request_no, r.category, r.project_name, r.customer_name, String(r.due_date || '').slice(0, 10), r.priority,
          r.boq_no, r.quotation_no, idx + 1, it.item, it.desc, it.qty, it.um,
          it.unit_cost, it.current_cost, it.manual_cost, it.purch_price, it.purch_note, it.purch_confirmed ? 'TRUE' : 'FALSE', it.purch_by, it.purch_updated_at
        ].map(csvCell).join(','));
      });
    });
    downloadBlob(`KSP_Purchasing_Prices_${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(t('msgExportCsv'), 'ok');
  }

  function exportJson() {
    const rows = getFilteredRows();
    downloadBlob(`KSP_Purchasing_Queue_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(rows, null, 2), 'application/json');
    if (window.KSPAuth) KSPAuth.log(APP_ID, 'EXPORT_JSON', `count=${rows.length}`);
    showToast(t('msgExportJson'), 'ok');
  }

  function switchView(view) {
    state.activeView = view;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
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
    $('fPurchStatus').value = '';
    $('fPriority').value = '';
    $('fDue').value = '';
    document.querySelectorAll('[data-quick-filter]').forEach((b) => b.classList.remove('active'));
    renderAll();
  }

  function applyQuickFilter(type) {
    clearFilters();
    if (type === 'overdue') $('fDue').value = 'overdue';
    else if (type === 'soon') $('fDue').value = 'soon';
    else if (type === 'pending') $('fPurchStatus').value = 'pending';
    else if (type === 'has_new') $('fPurchStatus').value = 'has_new';
    else if (type === 'done') $('fPurchStatus').value = 'done';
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

    ['fSearch', 'fCategory', 'fPurchStatus', 'fPriority', 'fDue', 'fSort', 'chkShowCancelled'].forEach((id) => {
      $(id).addEventListener('input', renderAll);
      $(id).addEventListener('change', renderAll);
    });

    $('btnSyncSidebar').addEventListener('click', () => loadQueue(true));
    $('btnRefreshTop').addEventListener('click', () => loadQueue(true));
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
    $('btnCloseModal').addEventListener('click', () => { $('detailModal').style.display = 'none'; });
    $('detailModal').addEventListener('click', (e) => {
      if (e.target === $('detailModal')) $('detailModal').style.display = 'none';
    });

    $('btnPortal').addEventListener('click', () => { location.href = LOGIN_PAGE; });
    $('btnLogout').addEventListener('click', async () => {
      if (window.KSPAuth) await KSPAuth.logout();
      location.href = LOGIN_PAGE;
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
