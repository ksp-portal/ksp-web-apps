/* KSP Master Plan — Main Application Logic */
(function () {
  var APP_ID = 'master_plan';
  var LOGIN_PAGE = '../../index.html';
  var LOCAL_ANN_KEY = 'ksp_mp_local_annotations_v1';
  var BLANK = '(blank)';
  var ROW_H = 26;
  var OVERSCAN = 14;
  // Item, Desc, U/M, Source, Stock, AllowProd, PO, PR, Job, Total, OrderNeed, NotEnough
  var FIXED_W = [96, 190, 44, 78, 58, 60, 52, 50, 54, 58, 64, 66];
  var FIXED_NAMES = ['Item', 'Description', 'U/M', 'Source', 'Stock', 'Allow Prod', 'PO', 'PR', 'Job', 'Total', 'Order Need', 'Not Enough'];
  var PRJ_W_STEPS = [96, 115, 145, 185, 230];
  var PRJ_W = parseInt(localStorage.getItem('ksp_mp_prj_w'), 10) || 115;
  var freezeEndIdx = (function () {
    var v = parseInt(localStorage.getItem('ksp_mp_freeze_idx'), 10);
    return (isFinite(v) && v >= 0 && v < FIXED_W.length) ? v : (FIXED_W.length - 1);
  })();
  var expandProjects = freezeEndIdx <= 1;

  var authMode = 'open';
  var session = null;
  var userRole = 'admin';
  var curLang = localStorage.getItem('ksp_lang') || 'th';
  var curCompany = 'vn';
  var curSite = localStorage.getItem('ksp_mp_site') || 'HCM'; // HCM | HAN
  var mode = 'project'; // project | co | ci
  var SITE_NAMES = { HCM: 'HCM (Binh Duong)', HAN: 'HAN (Hai Duong)' };

  var D = null;          // current snapshot + merged annotations
  var selSt = new Set(), selPj = new Set(), selDue = new Set();
  var projTk = {}, projTkIdx = {}, projPct = {}, projPcIdx = {};
  var quickFilter = '';  // '' | shortage | not_enough | wait_po | wait_pr | in_job | has_note
  var curCat = 0;
  var colF = {}, sortKey = '', sortDir = 1;
  var vis = [], rows = [], disp = [];
  var cntByCat = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  var lastRange = '';
  var freezeAll = true;
  var sortByDue = true;
  var activeView = 'matrix'; // matrix | schedule
  var schFilter = 'all';     // all | missing | overdue | soon | active | closed
  var editingSchPi = -1;

  var cfSt = null, tkSt = null, edState = null, tipCell = null;
  var importFileMap = {}, builtImportSnap = null;

  var $ = function (id) { return document.getElementById(id); };
  function t(key) {
    var dict = (window.KSP_MP_I18N && window.KSP_MP_I18N[curLang]) || window.KSP_MP_I18N.th;
    return dict[key] || (window.KSP_MP_I18N.th && window.KSP_MP_I18N.th[key]) || key;
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/\n/g, '&#10;');
  }
  function fmt(n) { return Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
  function norm(s) {
    return String(s === null || s === undefined ? '' : s)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  }
  function branchToSite(branch) {
    var b = String(branch || '').trim().toUpperCase();
    if (!b || b === 'ALL' || b === 'TH' || b === 'VN') return 'ALL';
    if (b.indexOf('HAN') >= 0 || b.indexOf('HD') >= 0 || b.indexOf('HN') >= 0 || b.indexOf('HAI DUONG') >= 0 || b.indexOf('NORTH') >= 0) return 'HAN';
    if (b.indexOf('HCM') >= 0 || b.indexOf('BD') >= 0 || b.indexOf('BINH DUONG') >= 0 || b.indexOf('SOUTH') >= 0) return 'HCM';
    return 'ALL';
  }
  function canEdit() {
    if (userRole === 'admin') return true;
    if (userRole !== 'engineer') return false;
    var allow = session ? branchToSite(session.user.branch) : 'ALL';
    return allow === 'ALL' || allow === curSite;
  }
  function editDeniedMsg() {
    return userRole === 'engineer' ? t('siteReadOnlyMsg') : t('readOnlyMsg');
  }
  function key(v) { return String(v === null || v === undefined ? '' : v).trim().toLowerCase(); }
  function numEq(a, b) { return Math.abs(a - b) < 1e-9; }

  function setStatus(msg) { $('statusLine').textContent = msg || ''; }
  function showBanner(msg, isErr) {
    var b = $('msgBanner');
    if (!msg) { b.classList.add('hidden'); return; }
    b.textContent = msg;
    b.classList.toggle('err', !!isErr);
    b.classList.remove('hidden');
  }

  /* ---------------- Auth & Portal Setup ---------------- */
  function initAuth() {
    var g = window.KSPAuth ? KSPAuth.requireLogin(APP_ID, LOGIN_PAGE) : { mode: 'open' };
    if (!g) return false;
    authMode = g.mode;
    session = g.mode === 'auth' ? g.session : null;
    userRole = session ? session.user.role : 'admin';

    if (session) {
      var u = session.user;
      $('userInfoText').innerHTML = '👤 <b>' + esc(u.full_name || u.username) + '</b> · ' + esc(u.role) + (u.branch ? ' · ' + esc(u.branch) : '');
      $('btnLogout').classList.remove('hidden');
      // Default site to user's branch if not manually chosen yet
      if (!localStorage.getItem('ksp_mp_site')) {
        var bs = branchToSite(u.branch);
        if (bs === 'HCM' || bs === 'HAN') curSite = bs;
      }
      KSPAuth.log(APP_ID, 'OPEN_APP', 'role=' + u.role + ' site=' + curSite);
    } else {
      $('userInfoText').innerHTML = '👤 <b>Local Mode</b> · admin';
    }

    syncSiteUI();
    return true;
  }

  function syncSiteUI() {
    document.querySelectorAll('#siteGroup [data-site]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.site === curSite);
    });
    $('btnOpenImport').classList.toggle('hidden', !canEdit());
  }

  /* ---------------- Language & Company Profile ---------------- */
  function applyLang(lang) {
    curLang = (window.KSP_MP_I18N && window.KSP_MP_I18N[lang]) ? lang : 'th';
    localStorage.setItem('ksp_lang', curLang);
    document.querySelectorAll('.lang-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.lang === curLang);
    });
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      var k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      var k = el.getAttribute('data-i18n-placeholder');
      if (k) el.placeholder = t(k);
    });
    if ($('btnExpandProjects')) {
      $('btnExpandProjects').textContent = expandProjects ? t('btnExpandSummary') : t('btnExpandProjects');
    }
    var schTabLbl = document.querySelector('#viewTabs [data-view="schedule"] [data-i18n="tabSchedule"]');
    if (schTabLbl && mode === 'co') schTabLbl.textContent = t('tabCoBoard');
    if (D) {
      render(true);
      if (activeView === 'schedule') renderScheduleBoard();
    }
  }

  function applyCompany() {
    var profiles = window.KSP_COMPANY_PROFILES || {};
    curCompany = profiles.vn ? 'vn' : 'th';
    var p = profiles[curCompany];
    if (p && p.logo) {
      $('uiLogo').src = p.logo;
      $('uiLogo').classList.remove('hidden');
      $('uiLogoFallback').classList.add('hidden');
    } else {
      $('uiLogo').classList.add('hidden');
      $('uiLogoFallback').classList.remove('hidden');
    }
  }

  /* ---------------- Local Annotations Fallback ---------------- */
  function loadLocalAnn() {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_ANN_KEY + '_' + curSite) || '{}');
    } catch (e) { return {}; }
  }
  function saveLocalAnn(ann) {
    try { localStorage.setItem(LOCAL_ANN_KEY + '_' + curSite, JSON.stringify(ann)); } catch (e) {}
  }

  function mergeAnnotations(snap, ann) {
    ann = ann || {};
    var pre = mode === 'project' ? '' : (mode.toUpperCase() + ':');
    var itemNotes = ann.itemNotes || {};
    var cellNotes = ann.cellNotes || {};
    var docComments = ann.docComments || {};
    var dueDates = ann.dueDates || {};
    var schedules = ann.schedules || {};
    var projectTasks = ann.projectTasks || {};
    var orderDates = ann.orderDates || {};

    var projects = (snap.projects || []).map(function (p) {
      var cp = Object.assign({}, p);
      var schKey = key(pre + cp.no);
      var sc = schedules[schKey] || (mode === 'project' ? schedules[key(cp.no)] : null) || null;
      var legacyDue = (mode === 'project' ? (dueDates[key(cp.no)] || '') : (orderDates[key(cp.no)] || '')) || cp.due || '';
      cp.sch = sc ? Object.assign({}, sc) : {
        plan_status: /^\d{4}-\d{2}-\d{2}$/.test(legacyDue) ? 'CONFIRMED' : 'PENDING_DATE',
        due_date: /^\d{4}-\d{2}-\d{2}$/.test(legacyDue) ? legacyDue : '',
        priority: 'NORMAL',
        owner: '',
        remark: (!/^\d{4}-\d{2}-\d{2}$/.test(legacyDue) && legacyDue) ? legacyDue : '',
        history: [],
        updated_at: '',
        updated_by: ''
      };
      cp.due = cp.sch.due_date || legacyDue || '';
      if (mode === 'project') {
        var te = projectTasks[key(cp.no)];
        cp.ts = te ? (te.t || []) : [];
        cp.tp = te ? (te.p || {}) : {};
      } else {
        cp.plan = cp.sch.due_date || orderDates[key(cp.no)] || cp.plan || '';
      }
      cp._s = norm(cp.no + ' ' + (cp.desc || '') + ' ' + (cp.cust || '') + ' ' + (cp.custPo || '') + ' ' + (cp.est || '') + ' ' + ((cp.sch && cp.sch.owner) || ''));
      return cp;
    });

    var withNotes = [];
    projects.forEach(function (p, i) {
      var m = cellNotes[key(pre + p.no)];
      if (m) withNotes.push([i, m]);
    });

    var items = (snap.items || []).map(function (it) {
      var ci = Object.assign({}, it);
      var ik = key(ci.c);
      ci.n = itemNotes[ik] || '';
      ci.dc = docComments[ik] ? JSON.parse(JSON.stringify(docComments[ik])) : {};
      ci.cn = {};
      withNotes.forEach(function (x) {
        if (x[1][ik]) ci.cn[x[0]] = x[1][ik];
      });
      ci._s = norm(ci.c + ' ' + ci.d + ' ' + ci.n);
      return ci;
    });

    return {
      mode: mode,
      pre: pre,
      projects: projects,
      items: items,
      tasks: snap.tasks || [],
      jobs: snap.jobs || {},
      stats: snap.stats || { resourceRows: 0, resourceShown: 0, items: items.length },
      generatedAt: snap.generatedAt || '',
      uploadedAt: snap.uploadedAt || '',
      uploadedBy: snap.uploadedBy || '',
      source: snap.source || ''
    };
  }

  /* ---------------- Load Data (Cloud -> IndexedDB -> Default Snapshot) ---------------- */
  async function loadData(forceCloud) {
    closeAllPopups();
    showBanner('', false);
    setStatus('Loading...');
    var snap = null, ann = null, dataSourceLabel = '';

    // 1. Try Cloud API if logged in
    if (authMode === 'auth' && session && window.KSPAuth) {
      try {
        var res = await KSPAuth.call('mpGetData', { token: session.token, site: curSite, mode: mode, force: !!forceCloud });
        if (res && res.ok) {
          ann = res.annotations || {};
          if (res.snapshot && Array.isArray(res.snapshot.items)) {
            snap = res.snapshot;
            dataSourceLabel = '☁️ Google Drive [' + curSite + ']' + (snap.uploadedBy ? ' (' + snap.uploadedBy + ')' : '');
          }
        }
      } catch (e) {
        setStatus('Cloud unavailable — using local data');
      }
    }

    // 2. Fallback to IndexedDB cache (per site)
    if (!snap && window.KSP_MP_PARSER) {
      var cached = await KSP_MP_PARSER.idbGet('snapshot_' + curSite + '_' + mode);
      if (cached && Array.isArray(cached.items)) {
        snap = cached;
        dataSourceLabel = '💻 Local Imported CSV [' + curSite + ']';
      } else if (mode === 'co') {
        var prjCached = await KSP_MP_PARSER.idbGet('snapshot_' + curSite + '_project');
        if (prjCached && prjCached.coSnap && Array.isArray(prjCached.coSnap.items)) {
          snap = prjCached.coSnap;
          dataSourceLabel = '💻 Local Imported CSV [' + curSite + ' / CO]';
        }
      }
    }

    // 3. Fallback to pre-generated default_snapshot.js (only if present locally for HCM)
    if (!snap && curSite === 'HCM' && mode === 'project' && window.KSP_MP_DEFAULT_SNAPSHOT) {
      snap = window.KSP_MP_DEFAULT_SNAPSHOT;
      dataSourceLabel = '📦 Built-in ERP Snapshot [HCM]';
    }

    if (!ann) ann = loadLocalAnn();

    if (!snap) {
      D = null;
      $('mpTable').innerHTML = '';
      showBanner(t('noDataMode'), false);
      updateSyncBox(null, '');
      setStatus('');
      return;
    }

    D = mergeAnnotations(snap, ann);
    updateSyncBox(D, dataSourceLabel);
    initAfterLoad();
  }

  function updateSyncBox(data, srcLabel) {
    var box = $('syncStatusBox');
    var siteTxt = SITE_NAMES[curSite] || curSite;
    var permTxt = canEdit() ? '✏️ Edit + Sync' : '👁️ Read-Only';
    if (!data) {
      box.innerHTML = '<div><b>Site:</b> ' + esc(siteTxt) + ' (' + permTxt + ')</div>' +
        '<div>No snapshot loaded for <b>' + esc(curSite + ' / ' + mode.toUpperCase()) + '</b></div>';
      return;
    }
    var ts = data.uploadedAt || data.generatedAt || '-';
    box.innerHTML =
      '<div><b>Site:</b> ' + esc(siteTxt) + ' · <span style="color:var(--accent)">' + permTxt + '</span></div>' +
      '<div><b>Source:</b> ' + esc(srcLabel || data.source || 'Local') + '</div>' +
      '<div><b>Updated:</b> ' + esc(ts) + '</div>' +
      '<div><b>Data:</b> ' + data.projects.length + ' ' + esc(mode.toUpperCase()) + ' · ' + data.items.length + ' items</div>' +
      '<div style="color:#86efac;margin-top:2px">🔒 Cost Policy: 0 ERP cost fields</div>';
  }

  function initAfterLoad() {
    var stSet = new Set();
    D.projects.forEach(function (p) { (p.st || []).forEach(function (s) { stSet.add(s); }); });
    var sts = Array.from(stSet).sort();
    selSt = new Set(Array.from(selSt).filter(function (s) { return stSet.has(s); }));
    var knownPj = new Set(D.projects.map(function (p) { return p.no; }));
    selPj = new Set(Array.from(selPj).filter(function (p) { return knownPj.has(p); }));

    tkFromData();
    $('stList').innerHTML = sts.map(function (s) {
      return '<label><input type="checkbox" data-st="' + esc(s) + '"' + (selSt.has(s) ? ' checked' : '') + '> ' + esc(s) + '</label>';
    }).join('');
    drawDueList();
    drawProjectList();
    applyFilter(false);
    syncScrollToFreeze();
  }

  function syncScrollToFreeze() {
    var wrap = $('tableWrap');
    if (!wrap) return;
    if (freezeEndIdx >= FIXED_W.length - 1) {
      wrap.scrollLeft = 0;
    } else {
      var skipW = FIXED_W.slice(freezeEndIdx + 1).reduce(function (a, b) { return a + b; }, 0);
      wrap.scrollLeft = skipW;
    }
  }

  /* ---------------- Project / Due / Task Filters ---------------- */
  function dueOf(p) { return p.due ? p.due : BLANK; }
  function pjGroupOf(p) {
    var m = /^([^-\s]+)/.exec(String(p.no).trim());
    return m ? m[1] : String(p.no);
  }
  function pjShown() {
    var q = norm($('pqSearch').value.trim());
    return D ? D.projects.filter(function (p) { return !q || p._s.indexOf(q) >= 0; }) : [];
  }

  function drawProjectList() {
    if (!D) return;
    var list = pjShown();
    $('pjList').innerHTML = list.length ? list.map(function (p) {
      return '<label title="' + esc(p.no + ' - ' + p.desc) + '"><input type="checkbox" data-pj="' + esc(p.no) + '"' +
        (selPj.has(p.no) ? ' checked' : '') + '> <b>' + esc(p.no) + '</b>' +
        (p.desc ? ' <span style="color:var(--muted)">- ' + esc(p.desc) + '</span>' : '') + '</label>';
    }).join('') : '<div style="color:var(--muted);padding:4px">No matching project</div>';

    var g = {};
    D.projects.forEach(function (p) {
      var k = pjGroupOf(p);
      var o = g[k] || (g[k] = { n: 0, on: 0 });
      o.n++;
      if (selPj.has(p.no)) o.on++;
    });
    $('pjGroups').innerHTML = Object.keys(g).sort().map(function (k) {
      return '<button type="button" data-pg="' + esc(k) + '" class="' + (g[k].on === g[k].n ? 'on' : '') + '">' +
        esc(k) + ' (' + g[k].n + ')</button>';
    }).join('');
  }

  var duOpenY = {}, duOpenM = {};
  var MONTH_NAMES = {
    th: ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'],
    en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    vi: ['Th1', 'Th2', 'Th3', 'Th4', 'Th5', 'Th6', 'Th7', 'Th8', 'Th9', 'Th10', 'Th11', 'Th12'],
    zh: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']
  };
  function monthLabel(ym) {
    var parts = ym.split('-');
    var mIdx = parseInt(parts[1], 10) - 1;
    var arr = MONTH_NAMES[curLang] || MONTH_NAMES.th;
    return (arr[mIdx] || parts[1]) + ' ' + parts[0];
  }

  function getAllDueCounts() {
    var cnt = {};
    if (!D) return cnt;
    D.projects.forEach(function (p) { var k = dueOf(p); cnt[k] = (cnt[k] || 0) + 1; });
    return cnt;
  }

  function drawDueList() {
    if (!D) return;
    var q = $('dqSearch').value.trim().toLowerCase();
    var cnt = getAllDueCounts();
    selDue = new Set(Array.from(selDue).filter(function (k) { return k in cnt; }));
    var keys = Object.keys(cnt).sort(function (a, b) {
      return a === BLANK ? 1 : (b === BLANK ? -1 : a.localeCompare(b, undefined, { numeric: true }));
    });

    // Build Year -> Month -> Day tree for ISO dates (YYYY-MM-DD)
    var years = {}, otherKeys = [];
    keys.forEach(function (k) {
      var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
      if (!match) {
        if (!q || k.toLowerCase().indexOf(q) >= 0) otherKeys.push(k);
        return;
      }
      var y = match[1], ym = match[1] + '-' + match[2];
      var mLbl = monthLabel(ym).toLowerCase();
      if (q && k.toLowerCase().indexOf(q) < 0 && mLbl.indexOf(q) < 0 && y.indexOf(q) < 0) return;
      var yObj = years[y] || (years[y] = { months: {}, dates: [], total: 0 });
      var mObj = yObj.months[ym] || (yObj.months[ym] = { dates: [], total: 0 });
      yObj.dates.push(k); yObj.total += cnt[k];
      mObj.dates.push(k); mObj.total += cnt[k];
    });

    var html = [];
    Object.keys(years).sort().forEach(function (y) {
      var yObj = years[y];
      var ySelCnt = yObj.dates.filter(function (d) { return selDue.has(d); }).length;
      var yAll = ySelCnt === yObj.dates.length;
      var yPart = ySelCnt > 0 && !yAll;
      // Auto-expand year by default so months are 1 click away!
      var yExp = (duOpenY[y] !== false) || !!q;
      html.push(
        '<div class="du-node du-year">' +
          '<button type="button" class="du-exp" data-du-exp-y="' + esc(y) + '">' + (yExp ? '▾' : '▸') + '</button>' +
          '<label><input type="checkbox" data-du-y="' + esc(y) + '"' + (yAll ? ' checked' : '') + (yPart ? ' data-indet="1"' : '') + '> 📅 ' + esc(y) + '</label>' +
          '<span class="du-cnt">(' + yObj.total + ')</span>' +
        '</div>'
      );
      if (yExp) {
        Object.keys(yObj.months).sort().forEach(function (ym) {
          var mObj = yObj.months[ym];
          var mSelCnt = mObj.dates.filter(function (d) { return selDue.has(d); }).length;
          var mAll = mSelCnt === mObj.dates.length;
          var mPart = mSelCnt > 0 && !mAll;
          var mExp = !!duOpenM[ym] || !!q;
          html.push(
            '<div class="du-node du-month">' +
              '<button type="button" class="du-exp" data-du-exp-m="' + esc(ym) + '">' + (mExp ? '▾' : '▸') + '</button>' +
              '<label><input type="checkbox" data-du-m="' + esc(ym) + '"' + (mAll ? ' checked' : '') + (mPart ? ' data-indet="1"' : '') + '> ' + esc(monthLabel(ym)) + '</label>' +
              '<span class="du-cnt">(' + mObj.total + ')</span>' +
            '</div>'
          );
          if (mExp) {
            mObj.dates.forEach(function (d) {
              html.push(
                '<div class="du-node du-day">' +
                  '<label><input type="checkbox" data-du="' + esc(d) + '"' + (selDue.has(d) ? ' checked' : '') + '> ' + esc(d) + '</label>' +
                  '<span class="du-cnt">(' + cnt[d] + ')</span>' +
                '</div>'
              );
            });
          }
        });
      }
    });

    otherKeys.forEach(function (k) {
      html.push(
        '<div class="du-node">' +
          '<span style="width:16px;display:inline-block"></span>' +
          '<label><input type="checkbox" data-du="' + esc(k) + '"' + (selDue.has(k) ? ' checked' : '') + '> ' + esc(k) + '</label>' +
          '<span class="du-cnt">(' + cnt[k] + ')</span>' +
        '</div>'
      );
    });

    $('duList').innerHTML = html.join('') || '<div style="color:var(--muted);padding:6px">No matching dates</div>';
    $('duList').querySelectorAll('input[data-indet="1"]').forEach(function (cb) { cb.indeterminate = true; });
  }

  function updateFilterLabels() {
    var plbl = mode === 'project' ? 'Project' : mode.toUpperCase();
    [['sumStatus', 'Status', selSt], ['sumDue', 'Due Date', selDue], ['sumProj', plbl, selPj]].forEach(function (x) {
      $(x[0]).textContent = x[1] + (x[2].size ? ' (' + x[2].size + ')' : '') + ' ▾';
      $(x[0]).classList.toggle('act', x[2].size > 0);
    });
  }

  function tkFromData() {
    projTk = {}; projPct = {};
    if (!D) return;
    D.projects.forEach(function (p, i) {
      var a = (p.ts || []).filter(function (n) { return D.tasks.indexOf(n) >= 0; });
      if (a.length) projTk[i] = new Set(a);
      var o = {};
      Object.keys(p.tp || {}).forEach(function (n) { if (D.tasks.indexOf(n) >= 0) o[n] = p.tp[n]; });
      if (Object.keys(o).length) projPct[i] = o;
    });
  }

  function qv(it, pi) {
    var sel = projTkIdx[pi], pc = projPcIdx[pi];
    if ((!sel || !sel.length) && !pc) return it.q[pi] || 0;
    var list = (sel && sel.length) ? sel : Object.keys(it.tq || {});
    var s = 0;
    list.forEach(function (ti) {
      var m = it.tq && it.tq[ti];
      if (m && m[pi] !== undefined) {
        var f = (pc && pc[ti] !== undefined) ? pc[ti] / 100 : 1;
        s += m[pi] * f;
      }
    });
    return Math.round(s * 1000) / 1000;
  }

  function getActionCode(r) {
    if (r.J < -1e-9) return r.it.pr > 0 ? 'pr' : 'short';
    if (r.M < -1e-9) return 'wait';
    return 'ok';
  }

  function hasAnyNote(it) {
    if (it.n) return true;
    if (it.cn && Object.keys(it.cn).length) return true;
    if (it.dc && (Object.keys(it.dc.po || {}).length || Object.keys(it.dc.pr || {}).length || Object.keys(it.dc.job || {}).length)) return true;
    return false;
  }

  /* ---------------- Apply Project/Task Filter & Recompute Rows ---------------- */
  function applyFilter(keepScroll) {
    if (!D) return;
    vis = [];
    D.projects.forEach(function (p, i) {
      var okS = !selSt.size || (p.st || []).some(function (s) { return selSt.has(s); });
      var okD = !selDue.size || selDue.has(dueOf(p));
      var okP = !selPj.size || selPj.has(p.no);
      if (okS && okD && okP) vis.push(i);
    });
    if (mode === 'project' && sortByDue) {
      vis.sort(function (a, b) { return projectUrgencyRank(D.projects[a]) - projectUrgencyRank(D.projects[b]); });
    }

    projTkIdx = {};
    Object.keys(projTk).forEach(function (k) {
      var idx = [];
      D.tasks.forEach(function (n, i) { if (projTk[k].has(n)) idx.push(i); });
      if (idx.length) projTkIdx[k] = idx;
    });
    projPcIdx = {};
    Object.keys(projPct).forEach(function (k) {
      var o = {}, any = false;
      D.tasks.forEach(function (n, i) {
        var v = projPct[k][n];
        if (v !== undefined && v !== 100) { o[i] = v; any = true; }
      });
      if (any) projPcIdx[k] = o;
    });

    var tkProjs = vis.filter(function (i) { return projTkIdx[i]; });
    rows = [];
    D.items.forEach(function (it, idx) {
      if (tkProjs.length) {
        var has = vis.some(function (i) { return qv(it, i) > 0; });
        if (!has) return;
      }
      var K = 0, L = 0;
      Object.keys(it.q).forEach(function (k) { K += it.q[k]; });
      vis.forEach(function (i) { L += qv(it, i); });
      var row = { it: it, i: idx, J: it.s + it.po + it.w - K, K: K, L: L, M: it.s - L };
      row.act = getActionCode(row);
      rows.push(row);
    });

    document.querySelectorAll('.dd').forEach(function (d) { d.open = false; });
    updateFilterLabels();
    render(keepScroll === true);
  }

  /* ---------------- Column Filter & Sort Definitions ---------------- */
  var COLS = {
    act: { t: 'set',  get: function (r) { return r.act; } },
    c:   { t: 'text', get: function (r) { return r.it.c; } },
    d:   { t: 'text', get: function (r) { return r.it.d; } },
    u:   { t: 'set',  get: function (r) { return r.it.u || BLANK; } },
    src: { t: 'set',  get: function (r) { return r.it.src || BLANK; } },
    s:   { t: 'num',  get: function (r) { return r.it.s; } },
    f:   { t: 'num',  get: function (r) { return r.it.f; } },
    po:  { t: 'num',  get: function (r) { return r.it.po; } },
    pr:  { t: 'num',  get: function (r) { return r.it.pr; } },
    w:   { t: 'num',  get: function (r) { return r.it.w; } },
    J:   { t: 'num',  get: function (r) { return r.J; } },
    K:   { t: 'num',  get: function (r) { return r.K; } },
    L:   { t: 'num',  get: function (r) { return r.L; } },
    M:   { t: 'num',  get: function (r) { return r.M; } }
  };

  function passCol(r, k, f) {
    var v = COLS[k].get(r);
    if (f.type === 'text') return norm(v).indexOf(norm(f.v)) >= 0;
    if (f.type === 'set') return f.sel.has(v);
    var a = f.a, b = f.b;
    switch (f.op) {
      case 'eq': return numEq(v, a);
      case 'ne': return !numEq(v, a);
      case 'gt': return v > a + 1e-9;
      case 'ge': return v >= a - 1e-9;
      case 'lt': return v < a - 1e-9;
      case 'le': return v <= a + 1e-9;
      case 'bt': return v >= Math.min(a, b) - 1e-9 && v <= Math.max(a, b) + 1e-9;
    }
    return true;
  }
  function passAllCols(r) {
    var ks = Object.keys(colF);
    for (var i = 0; i < ks.length; i++) if (!passCol(r, ks[i], colF[ks[i]])) return false;
    return true;
  }
  function passQuickFilter(r) {
    if (!quickFilter) return true;
    if (quickFilter === 'shortage') return r.J < -1e-9;
    if (quickFilter === 'not_enough') return r.M < -1e-9;
    if (quickFilter === 'wait_po') return r.it.po > 0 && r.M < -1e-9;
    if (quickFilter === 'wait_pr') return r.it.pr > 0;
    if (quickFilter === 'in_job') return r.it.w > 0;
    if (quickFilter === 'has_note') return hasAnyNote(r.it);
    return true;
  }
  function sortRows(list) {
    if (!sortKey) return list;
    var dir = sortDir;
    if (sortKey.charAt(0) === 'P' && !COLS[sortKey]) {
      var pi = +sortKey.slice(1);
      return list.slice().sort(function (x, y) {
        var d = qv(x.it, pi) - qv(y.it, pi);
        return d !== 0 ? d * dir : x.i - y.i;
      });
    }
    var c = COLS[sortKey];
    return list.slice().sort(function (x, y) {
      var a = c.get(x), b = c.get(y);
      var d = c.t === 'num' ? (a - b) : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
      return d !== 0 ? d * dir : x.i - y.i;
    });
  }

  /* ---------------- Render Table Header & Virtual Rows ---------------- */
  function getEffectiveFixedW() {
    return FIXED_W;
  }

  function calcFreezeOffsets() {
    var fw = getEffectiveFixedW();
    var maxIdx = Math.max(0, Math.min(fw.length - 1, freezeEndIdx));
    var offsets = [], acc = 0;
    for (var i = 0; i < fw.length; i++) {
      offsets.push(i <= maxIdx ? acc : null);
      acc += fw[i];
    }
    return { offsets: offsets, lastFz: maxIdx, fw: fw };
  }

  function hdrCell(k, label, title, idx, fz) {
    var isSort = sortKey === k;
    var on = !!colF[k] || isSort;
    var isFz = fz.offsets[idx] !== null;
    var st = isFz ? ' style="left:' + fz.offsets[idx] + 'px"' : '';
    var cls = 'hc' + (isFz ? ' fz' : '') + (idx === fz.lastFz ? ' fz-shadow' : '');
    var handle = (idx === fz.lastFz) ? '<span class="fz-drag-handle" title="' + esc(t('tipDragFreeze')) + '"></span>' : '';
    return '<th class="' + cls + '"' + st + (title ? ' title="' + esc(title) + '"' : '') + '>' +
      '<span>' + label + (isSort ? (sortDir > 0 ? ' ▲' : ' ▼') : '') + '</span>' +
      '<span class="fb' + (on ? ' on' : '') + '" data-col="' + k + '">▾</span>' + handle + '</th>';
  }

  function dueLabel(p) {
    if (mode !== 'project') return p.due ? '📅 ' + esc(p.due) : '📅 -';
    return p.due ? '📅 ' + esc(p.due) : '📅 + Due';
  }
  function tkLabel(pi) {
    var s = projTk[pi];
    var base = s && s.size ? '☰ Task (' + s.size + ')' : '☰ Task: All';
    return (projPct[pi] && Object.keys(projPct[pi]).length) ? base + ' · %' : base;
  }

  function render(keepScroll) {
    if (!D) return;
    var q = norm($('qSearch').value.trim());

    // Update quick-filter sidebar counts from rows (before quickFilter & category)
    var cShort = 0, cNotE = 0, cWpo = 0, cWpr = 0, cJob = 0, cNote = 0;
    rows.forEach(function (r) {
      if (r.J < -1e-9) cShort++;
      if (r.M < -1e-9) cNotE++;
      if (r.it.po > 0 && r.M < -1e-9) cWpo++;
      if (r.it.pr > 0) cWpr++;
      if (r.it.w > 0) cJob++;
      if (hasAnyNote(r.it)) cNote++;
    });
    updateAlertPill('cntShortage', cShort);
    updateAlertPill('cntNotEnough', cNotE);
    updateAlertPill('cntWaitPO', cWpo);
    updateAlertPill('cntWaitPR', cWpr);
    updateAlertPill('cntInJob', cJob);
    updateAlertPill('cntHasNote', cNote);

    var found = rows.filter(function (r) {
      return (!q || r.it._s.indexOf(q) >= 0) && passQuickFilter(r) && passAllCols(r);
    });

    cntByCat = { 0: found.length, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    found.forEach(function (r) { cntByCat[r.it.cat]++; });
    for (var ci = 0; ci <= 5; ci++) {
      var el = $('cntCat' + ci);
      if (el) el.textContent = cntByCat[ci];
    }

    var list = curCat ? found.filter(function (r) { return r.it.cat === curCat; }) : found;
    list = sortRows(list);

    // Update top KPI pills
    var kShort = 0, kWait = 0, kReady = 0;
    list.forEach(function (r) {
      if (r.act === 'short' || r.act === 'pr') kShort++;
      else if (r.act === 'wait') kWait++;
      else kReady++;
    });
    $('kpiItems').textContent = list.length;
    $('kpiProjects').textContent = vis.length + '/' + D.projects.length;
    $('kpiShort').textContent = kShort;
    $('kpiWait').textContent = kWait;
    $('kpiReady').textContent = kReady;

    disp = [];
    var lastCat = 0;
    list.forEach(function (r) {
      if (!curCat && !sortKey && r.it.cat !== lastCat) { lastCat = r.it.cat; disp.push({ g: r.it.cat }); }
      disp.push({ r: r });
    });

    var fz = calcFreezeOffsets();
    var cols = fz.fw.map(function (w) { return '<col style="width:' + w + 'px">'; }).join('');
    vis.forEach(function () { cols += '<col style="width:' + PRJ_W + 'px">'; });
    var totalW = fz.fw.reduce(function (a, b) { return a + b; }, 0) + vis.length * PRJ_W;

    var h = '<colgroup>' + cols + '</colgroup><thead><tr>' +
      hdrCell('c', t('colItem'), '', 0, fz) +
      hdrCell('d', t('colDesc'), '', 1, fz) +
      hdrCell('u', t('colUm'), '', 2, fz) +
      hdrCell('src', t('colSrc'), '', 3, fz) +
      hdrCell('s', t('colStock'), 'Location On Hand', 4, fz) +
      hdrCell('f', 'Allow<br>Prod', 'Allocated To Prod', 5, fz) +
      hdrCell('po', t('colPO'), 'Click cell to inspect PO & Promise Date', 6, fz) +
      hdrCell('pr', t('colPR'), 'Click cell to inspect PR', 7, fz) +
      hdrCell('w', t('colJob'), 'Click cell to inspect WIP Job', 8, fz) +
      hdrCell('K', t('colTotal'), 'Total demand (all projects)', 9, fz) +
      hdrCell('L', 'Order<br>Need', 'Order Need (shown projects)', 10, fz) +
      hdrCell('M', 'Not<br>Enough', 'Stock - Order Need', 11, fz);

    vis.forEach(function (pi) {
      var p = D.projects[pi];
      var psOn = sortKey === 'P' + pi;
      var urg = mode === 'project' ? projectUrgencyInfo(p) : null;
      var prjCls = 'prj' + (urg ? (urg.cls === 'urg-over' ? ' prj-over' : (urg.cls === 'urg-soon' ? ' prj-soon' : (urg.closed ? ' prj-closed' : ''))) : '');
      h += '<th class="' + prjCls + '" title="' + esc(p.no + ' — ' + p.desc + (p.cust ? ' (' + p.cust + ')' : '')) + '"><div class="ph">' +
        '<span class="psb' + (psOn ? ' on' : '') + '" data-ps="' + pi + '" title="Sort by quantity">' + (psOn ? (sortDir > 0 ? '▲' : '▼') : '⇅') + '</span>' +
        '<div class="pno">' + esc(p.no) + '</div>' +
        '<small>' + esc(p.status) + (p.sch && p.sch.owner ? ' · ' + esc(p.sch.owner) : '') + '</small><small class="pd">' + esc(p.desc) + '</small>' +
        '<div class="chip-btn due" data-p="' + pi + '">' + dueLabel(p) + '</div>' +
        (mode !== 'project' ? '<div class="chip-btn plan" data-p="' + pi + '">' + (p.plan ? '✏️ ' + esc(p.plan) : '✏️ + Plan') + '</div>' : '') +
        (mode === 'project' && D.tasks.length ? '<div class="chip-btn tkb' + (projTkIdx[pi] ? ' on' : '') + '" data-p="' + pi + '">' + tkLabel(pi) + '</div>' : '') +
        (canEdit() ? '<div class="chip-btn bnb" data-p="' + pi + '">📝 Bulk note</div>' : '') +
        '</div></th>';
    });
    h += '</tr></thead><tbody id="tb"></tbody>';

    var tbl = $('mpTable');
    tbl.style.width = totalW + 'px';
    tbl.innerHTML = h;
    if (!keepScroll) $('tableWrap').scrollTop = 0;
    lastRange = '';
    paint();

    var nF = Object.keys(colF).length;
    setStatus((nF ? 'Col Filters: ' + nF + ' · ' : '') + (sortKey ? 'Sorted · ' : '') + 'Data: ' + (D.uploadedAt || D.generatedAt));
    updateScheduleBadge();
    if (activeView === 'schedule') renderScheduleBoard();
  }

  function updateAlertPill(id, cnt) {
    var el = $(id);
    if (!el) return;
    el.textContent = cnt;
    if (el.parentElement) el.parentElement.classList.toggle('has-items', cnt > 0);
  }

  function actBadgeHtml(act) {
    if (act === 'short') return '<span class="act-badge act-short">' + esc(t('actShort')) + '</span>';
    if (act === 'pr')    return '<span class="act-badge act-pr">' + esc(t('actPR')) + '</span>';
    if (act === 'wait')  return '<span class="act-badge act-wait">' + esc(t('actWait')) + '</span>';
    return '<span class="act-badge act-ok">' + esc(t('actOk')) + '</span>';
  }

  function paint() {
    var wrap = $('tableWrap'), tb = $('tb');
    if (!tb || !D) return;
    var vh = wrap.clientHeight || 800;
    var first = Math.max(0, Math.floor(wrap.scrollTop / ROW_H) - OVERSCAN);
    var last = Math.min(disp.length, Math.ceil((wrap.scrollTop + vh) / ROW_H) + OVERSCAN);
    var rk = first + '-' + last + '-' + disp.length + '-' + freezeEndIdx + '-' + expandProjects + '-' + PRJ_W;
    if (rk === lastRange) return;
    lastRange = rk;

    var fz = calcFreezeOffsets();
    function fzAttr(idx) {
      var isFz = fz.offsets[idx] !== null;
      return {
        cls: (isFz ? ' fz' : '') + (idx === fz.lastFz ? ' fz-shadow' : ''),
        st: isFz ? ' style="left:' + fz.offsets[idx] + 'px"' : ''
      };
    }
    function nCell(val, redNeg, idx) {
      var fa = fzAttr(idx);
      var c = 'n' + fa.cls + (redNeg && val < -1e-9 ? ' neg' : (val === 0 ? ' zero' : ''));
      return '<td class="' + c + '"' + fa.st + '>' + fmt(val) + '</td>';
    }
    function docCell(r, kind, val, idx) {
      var fa = fzAttr(idx);
      var hasDc = r.it.dc && r.it.dc[kind] && Object.keys(r.it.dc[kind]).length > 0;
      var hasTip = (kind === 'po' && r.it.pol && r.it.pol.length) ||
                   (kind === 'pr' && r.it.prl && r.it.prl.length) ||
                   (kind === 'job' && r.it.jbl && r.it.jbl.length);
      var c = 'n fc' + fa.cls + (val === 0 ? ' zero' : '') + (hasTip ? ' cmt' : '') + (hasDc ? ' has-dc' : '');
      return '<td class="' + c + '"' + fa.st + (hasTip ? ' data-tip="' + kind + '" data-i="' + r.i + '"' : '') + '>' + fmt(val) + '</td>';
    }

    var span = FIXED_W.length + vis.length;
    var catNames = { 1: t('cat1'), 2: t('cat2'), 3: t('cat3'), 4: t('cat4'), 5: t('cat5') };
    var h = '';
    if (first > 0) h += '<tr class="sp" style="height:' + (first * ROW_H) + 'px"><td colspan="' + span + '"></td></tr>';

    for (var n = first; n < last; n++) {
      var d = disp[n];
      if (d.g) {
        h += '<tr class="grp"><td colspan="' + span + '"><span>' + esc(catNames[d.g] || d.g) + ' (' + cntByCat[d.g] + ')</span></td></tr>';
        continue;
      }
      var r = d.r, it = r.it;
      var f0 = fzAttr(0), f1 = fzAttr(1), f2 = fzAttr(2), f3 = fzAttr(3);
      h += '<tr>' +
        '<td class="item' + f0.cls + (it.n ? ' note' : '') + '"' + f0.st + ' data-i="' + r.i + '" title="' + esc(it.n || 'Click to add note') + '">' + esc(it.c) + '</td>' +
        '<td class="' + f1.cls.trim() + '"' + f1.st + ' title="' + esc(it.d) + '">' + esc(it.d) + '</td>' +
        '<td class="c-um' + f2.cls + '"' + f2.st + '>' + esc(it.u) + '</td>' +
        '<td class="' + f3.cls.trim() + '"' + f3.st + '>' + esc(it.src) + '</td>' +
        nCell(it.s, false, 4) +
        nCell(it.f, false, 5) +
        docCell(r, 'po', it.po, 6) +
        docCell(r, 'pr', it.pr, 7) +
        docCell(r, 'job', it.w, 8) +
        nCell(r.K, false, 9) +
        nCell(r.L, false, 10) +
        nCell(r.M, true, 11);

      for (var k = 0; k < vis.length; k++) {
        var pi = vis[k];
        var v = qv(it, pi);
        var cn = it.cn && it.cn[pi];
        h += '<td class="n pc' + (cn ? ' pnote' : '') + (v === 0 ? ' zero' : '') + '" data-i="' + r.i + '" data-p="' + pi + '" title="' +
          esc(cn || (v ? 'Click to add project note' : '')) + '">' + (v ? fmt(v) : '') + '</td>';
      }
      h += '</tr>';
    }
    if (last < disp.length) h += '<tr class="sp" style="height:' + ((disp.length - last) * ROW_H) + 'px"><td colspan="' + span + '"></td></tr>';
    tb.innerHTML = h;
  }

  /* ---------------- Popups: PO / PR / Job Inspector + Auto-Save Comments ---------------- */
  function closeAllPopups() {
    hideTip(); closeCF(); closeTkp(); closeEditor();
  }
  function hideTip() {
    var tip = $('tipBox');
    var a = document.activeElement;
    if (a && tip.contains(a)) a.blur();
    tipCell = null;
    tip.style.display = 'none';
  }
  function dcInput(it, kind, no, idx) {
    var v = (it.dc && it.dc[kind] && it.dc[kind][no]) || '';
    if (!canEdit()) return '<td>' + esc(v) + '</td>';
    return '<td><input type="text" class="dc" maxlength="500" placeholder="Add follow-up note..." value="' + esc(v) +
      '" data-v="' + esc(v) + '" data-i="' + idx + '" data-k="' + kind + '" data-n="' + esc(no) + '"><span class="dcs"></span></td>';
  }
  function openTip(cell) {
    closeEditor(); closeCF(); closeTkp();
    var kind = cell.dataset.tip, idx = +cell.dataset.i, it = D.items[idx];
    tipCell = cell;
    var h = '';
    if (kind === 'po') {
      h = '<b class="pop-h">📦 PO Details — ' + esc(it.c) + ' (' + esc(it.d) + ')</b>' +
        '<table><thead><tr><th>PO No.</th><th>Vendor</th><th>Qty</th><th>Due Date</th><th>Promise Date</th><th>Follow-up Comment</th></tr></thead><tbody>';
      (it.pol || []).forEach(function (x) {
        h += '<tr><td><b>' + esc(x[0]) + '</b></td><td>' + esc(x[4] || '-') + '</td><td class="r">' + fmt(x[1]) +
          '</td><td>' + esc(x[3] || '-') + '</td><td style="color:#fde68a">' + esc(x[2] || '-') + '</td>' + dcInput(it, 'po', x[0], idx) + '</tr>';
      });
      h += '<tr class="tot"><td colspan="2">Total PO</td><td class="r">' + fmt(it.po) + '</td><td colspan="3"></td></tr></tbody></table>';
    } else if (kind === 'pr') {
      h = '<b class="pop-h">📝 PR Details — ' + esc(it.c) + ' (' + esc(it.d) + ')</b>' +
        '<table><thead><tr><th>PR No.</th><th>Status</th><th>Due Date</th><th>Qty</th><th>Follow-up Comment</th></tr></thead><tbody>';
      (it.prl || []).forEach(function (x) {
        h += '<tr><td><b>' + esc(x[0]) + '</b></td><td>' + esc(x[3] || '-') + '</td><td>' + esc(x[2] || '-') +
          '</td><td class="r">' + fmt(x[1]) + '</td>' + dcInput(it, 'pr', x[0], idx) + '</tr>';
      });
      h += '<tr class="tot"><td colspan="3">Total PR</td><td class="r">' + fmt(it.pr) + '</td><td></td></tr></tbody></table>';
    } else if (kind === 'job') {
      h = '<b class="pop-h">⚙️ Production Job WIP — ' + esc(it.c) + ' (' + esc(it.d) + ')</b>' +
        '<table><thead><tr><th>Job No.</th><th>Status</th><th>Finish Date</th><th>Released</th><th>Complete</th><th>Remain</th><th>Follow-up Comment</th></tr></thead><tbody>';
      (it.jbl || []).forEach(function (x) {
        h += '<tr><td><b>' + esc(x[0]) + '</b></td><td>' + esc(x[5] || '-') + '</td><td>' + esc(x[4] || '-') +
          '</td><td class="r">' + fmt(x[1]) + '</td><td class="r">' + fmt(x[2]) + '</td><td class="r"><b>' + fmt(x[3]) + '</b></td>' + dcInput(it, 'job', x[0], idx) + '</tr>';
      });
      h += '<tr class="tot"><td colspan="5">Total Job WIP</td><td class="r">' + fmt(it.w) + '</td><td></td></tr></tbody></table>';
      h += '<div class="wl-pop-sec" id="wlPopWrap"><div class="wl-empty">⏳ กำลังโหลดข้อมูลบันทึกเวลาไลน์ผลิต (Worklog)...</div></div>';
    }
    var tip = $('tipBox');
    tip.innerHTML = h;
    tip.style.display = 'block';
    positionTip(cell, tip);
    if (kind === 'job') {
      renderJobWorklogInTip(it, cell, tip);
    }
  }

  function positionTip(cell, tip) {
    if (!cell || !tip || tip.style.display === 'none') return;
    var rc = cell.getBoundingClientRect();
    var top = rc.bottom + 2;
    if (top + tip.offsetHeight > window.innerHeight - 10) top = Math.max(10, rc.top - tip.offsetHeight - 2);
    tip.style.top = top + 'px';
    tip.style.left = Math.max(10, Math.min(rc.left, window.innerWidth - tip.offsetWidth - 10)) + 'px';
  }

  /* ---------------- Production Worklog Integration (Read-Only) inside Job WIP Popup ---------------- */
  var wlCache = {};

  function wlExtractCoreNum(jobStr) {
    var s = String(jobStr || '').trim();
    if (!s) return null;
    // Match trailing number after '-' or '/' (e.g. 9026-01556 -> 1556) or standalone digits (1556 -> 1556)
    var m = s.match(/(?:[-/])0*(\d{3,6})$/) || s.match(/^0*(\d{3,6})(?:\b|$)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function wlBuildIndex(payload) {
    var employees = (payload && payload.employees) || {};
    var rawRows = (payload && payload.rows) || [];
    var byExact = {};
    var byCore = {};
    var coreNums = [];
    var seenCore = {};

    for (var i = 0; i < rawRows.length; i++) {
      var r = rawRows[i];
      if (!r) continue;
      var job = String(r[1] || '').trim();
      if (!job || job.toLowerCase() === 'mẫu') continue;
      var rec = {
        date: String(r[0] || '').trim(),
        job: job,
        start: String(r[2] || '').trim(),
        end: String(r[3] || '').trim(),
        shift: String(r[4] || '').trim(),
        hc: Number(r[5] || 0) || 0,
        tc: Number(r[6] || 0) || 0,
        total: Number(r[7] || 0) || 0,
        machine: String(r[8] || '').trim(),
        part: String(r[10] || '').trim(),
        task: String(r[11] || '').trim(),
        worker: String(r[12] || '').trim(),
        workerFull: employees[String(r[12] || '').trim()] || String(r[12] || '').trim(),
        qty: Number(r[13] || 0) || 0
      };
      var ek = job.toLowerCase();
      if (!byExact[ek]) byExact[ek] = [];
      byExact[ek].push(rec);

      var cn = wlExtractCoreNum(job);
      if (cn !== null) {
        if (!byCore[cn]) byCore[cn] = [];
        byCore[cn].push(rec);
        if (!seenCore[cn]) { seenCore[cn] = true; coreNums.push(cn); }
      }
    }
    coreNums.sort(function (a, b) { return a - b; });
    return {
      source: (payload && payload.source) || 'sample',
      sourceLabel: (payload && payload.sheetName) || (payload && payload.sourceName) || '',
      byExact: byExact,
      byCore: byCore,
      coreNums: coreNums
    };
  }

  async function loadWorklogIndex(site) {
    if (wlCache[site]) return wlCache[site];
    // Try Live Google Sheets via Code.gs when authenticated
    if (authMode === 'auth' && session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        var res = await KSPAuth.call('wlGetData', { token: session.token, site: site });
        if (res && res.ok && res.source === 'live' && Array.isArray(res.rows)) {
          wlCache[site] = wlBuildIndex(res);
          return wlCache[site];
        }
      } catch (e) {}
    }
    // Fallback to HCM sample dataset when offline/local or before live sheet is deployed
    if (site === 'HCM' && window.KSP_WORKLOG_SAMPLE_HCM) {
      wlCache[site] = wlBuildIndex(window.KSP_WORKLOG_SAMPLE_HCM);
      return wlCache[site];
    }
    wlCache[site] = wlBuildIndex({ source: 'empty', rows: [] });
    return wlCache[site];
  }

  function wlSortChrono(rows) {
    return rows.slice().sort(function (a, b) {
      var da = a.date || '9999-99-99', db = b.date || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      var sa = a.start || '99:99', sb = b.start || '99:99';
      return sa < sb ? -1 : (sa > sb ? 1 : 0);
    });
  }

  async function renderJobWorklogInTip(it, cell, tip) {
    var wrap = $('wlPopWrap');
    if (!wrap) return;
    var idx = await loadWorklogIndex(curSite);
    // Abort if popover was closed or switched to another cell
    if (tipCell !== cell || !$('wlPopWrap')) return;
    wrap = $('wlPopWrap');

    if (idx.source === 'empty') {
      wrap.innerHTML = '<div class="wl-empty">🏭 สาขา ' + esc(curSite) + ' ยังไม่ได้เชื่อมต่อข้อมูลบันทึกเวลาไลน์ผลิต (Worklog)</div>';
      positionTip(cell, tip);
      return;
    }

    var mpJobs = (it.jbl || []).map(function (x) { return String(x[0] || '').trim(); }).filter(Boolean);
    var directGroups = [];   // ONLY exact match or same core job number (ignoring prefix like 9026- and leading zeros)

    mpJobs.forEach(function (jNo) {
      var ek = jNo.toLowerCase();
      var cn = wlExtractCoreNum(jNo);
      var rows = [];
      var matchType = '';
      var matchedLabel = '';
      if (idx.byExact[ek] && idx.byExact[ek].length) {
        rows = idx.byExact[ek];
        matchType = 'exact';
        matchedLabel = jNo;
      } else if (cn !== null && idx.byCore[cn] && idx.byCore[cn].length) {
        rows = idx.byCore[cn];
        matchType = 'suffix';
        matchedLabel = String(cn);
      }
      if (rows.length) {
        directGroups.push({ mpJob: jNo, wlJob: matchedLabel, matchType: matchType, rows: wlSortChrono(rows) });
      }
    });

    var srcBadge = idx.source === 'live'
      ? '<span class="wl-src-tag live">🟢 Live Google Sheets</span>'
      : '<span class="wl-src-tag">🟡 HCM Sample</span>';

    function renderRowsTable(rows) {
      var totH = 0, totQ = 0, wSet = {};
      rows.forEach(function (r) { totH += r.total; totQ += r.qty; if (r.worker) wSet[r.worker] = 1; });
      var wCnt = Object.keys(wSet).length;
      return '<div style="font-size:11.5px;color:var(--muted);margin-bottom:5px">' +
        'รวม <b>' + rows.length + '</b> รายการ · <b>' + totH.toFixed(2) + ' ชม.</b> · <b>' + wCnt + ' คน</b>' +
        (totQ > 0 ? ' · ผลผลิต <b>' + fmt(totQ) + '</b>' : '') + ' (เรียงตามวันที่)</div>' +
        '<div class="wl-scroll"><table><thead><tr>' +
        '<th>วันที่</th><th>เวลา</th><th>Job (WL)</th><th>พนักงาน</th><th>ชิ้นส่วน / ขั้นตอน</th><th>เครื่องจักร</th><th class="r">ชม.</th><th class="r">จำนวน</th>' +
        '</tr></thead><tbody>' +
        rows.map(function (r) {
          var pt = [r.part, r.task].filter(Boolean).join(' · ') || '-';
          var tm = (r.start || r.end) ? (r.start + '–' + r.end) : '-';
          return '<tr>' +
            '<td>' + esc(r.date || '-') + '</td>' +
            '<td>' + esc(tm) + '</td>' +
            '<td><b>' + esc(r.job) + '</b></td>' +
            '<td title="' + esc(r.workerFull) + '">' + esc(r.worker || '-') + '</td>' +
            '<td>' + esc(pt) + '</td>' +
            '<td>' + esc(r.machine || '-') + '</td>' +
            '<td class="r"><b>' + r.total.toFixed(2) + '</b></td>' +
            '<td class="r">' + (r.qty > 0 ? fmt(r.qty) : '-') + '</td>' +
            '</tr>';
        }).join('') +
        '</tbody></table></div>';
    }

    var allDirectRows = [];
    directGroups.forEach(function (g) { allDirectRows = allDirectRows.concat(g.rows); });
    allDirectRows = wlSortChrono(allDirectRows);

    var headHtml = '<div class="wl-pop-head"><span class="wl-pop-title">⏱️ บันทึกเวลาทำงานไลน์ผลิต (Production Worklog)</span>' + srcBadge + '</div>';
    var chipsHtml = '';
    if (directGroups.length) {
      chipsHtml = '<div class="wl-chips" id="wlPopChips">';
      if (directGroups.length > 1) {
        chipsHtml += '<button type="button" class="wl-chip active" data-wl-key="ALL">ทั้งหมด (' + allDirectRows.length + ')</button>';
      }
      directGroups.forEach(function (g, gi) {
        var act = (directGroups.length === 1 && gi === 0) ? ' active' : '';
        var tag = g.matchType === 'exact' ? '' : ' ↔ ' + g.wlJob;
        chipsHtml += '<button type="button" class="wl-chip' + act + '" data-wl-key="D' + gi + '">' +
          esc(g.mpJob + tag) + ' (' + g.rows.length + ')</button>';
      });
      chipsHtml += '</div>';
    }

    var bodyHtml = directGroups.length
      ? renderRowsTable(allDirectRows)
      : '<div class="wl-empty">ยังไม่มีประวัติการบันทึกเวลาใน Worklog สำหรับ Job: <b>' + esc(mpJobs.join(', ')) + '</b></div>';

    wrap.innerHTML = headHtml + chipsHtml + '<div id="wlPopTableArea">' + bodyHtml + '</div>';
    positionTip(cell, tip);

    var chipsEl = $('wlPopChips');
    if (chipsEl) {
      chipsEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest('[data-wl-key]');
        if (!btn) return;
        chipsEl.querySelectorAll('.wl-chip').forEach(function (b) { b.classList.toggle('active', b === btn); });
        var k = btn.dataset.wlKey;
        var area = $('wlPopTableArea');
        if (!area) return;
        if (k === 'ALL') {
          area.innerHTML = renderRowsTable(allDirectRows);
        } else if (k.charAt(0) === 'D') {
          var g = directGroups[parseInt(k.slice(1), 10)];
          if (g) area.innerHTML = renderRowsTable(g.rows);
        }
        positionTip(cell, tip);
      });
    }
  }

  async function saveDocComment(inp) {
    var val = inp.value.trim();
    if (val === inp.dataset.v) return;
    var idx = +inp.dataset.i, kind = inp.dataset.k, no = inp.dataset.n;
    var it = D.items[idx];
    var st = inp.parentNode.querySelector('.dcs');
    st.textContent = 'Saving…'; st.style.color = '#94a3b8';
    try {
      if (authMode === 'auth' && session) {
        var res = await KSPAuth.call('mpSaveDocComment', { token: session.token, site: curSite, item: it.c, kind: kind, doc_no: no, note: val });
        if (!res.ok) throw new Error(res.error);
      } else {
        var ann = loadLocalAnn();
        ann.docComments = ann.docComments || {};
        var ik = key(it.c);
        ann.docComments[ik] = ann.docComments[ik] || {};
        ann.docComments[ik][kind] = ann.docComments[ik][kind] || {};
        if (val) ann.docComments[ik][kind][no] = val; else delete ann.docComments[ik][kind][no];
        saveLocalAnn(ann);
      }
      it.dc = it.dc || {}; it.dc[kind] = it.dc[kind] || {};
      if (val) it.dc[kind][no] = val; else delete it.dc[kind][no];
      inp.dataset.v = val;
      st.textContent = '✓'; st.style.color = '#22c55e';
      lastRange = ''; paint();
    } catch (e) {
      st.textContent = '!'; st.style.color = '#ef4444';
    }
  }

  /* ---------------- Popups: Note / Due Date / Bulk Note Editor ---------------- */
  function closeEditor() { $('edBox').style.display = 'none'; edState = null; }
  function openEditor(o) {
    if (!canEdit()) { setStatus(editDeniedMsg()); return; }
    closeAllPopups();
    $('edTitle').textContent = o.title;
    $('edContent').innerHTML = o.multiline
      ? '<textarea id="edIn" rows="5" placeholder="Type note..."></textarea>'
      : '<input type="text" id="edIn" maxlength="100" placeholder="e.g. 2026-12-20 or W50/2026">';
    var inp = $('edIn');
    inp.value = o.value || '';
    inp.onkeydown = function (e) {
      if (e.key === 'Escape') closeEditor();
      if (e.key === 'Enter' && (!o.multiline || e.ctrlKey)) { e.preventDefault(); doEdSave(false); }
    };
    $('edDelBtn').classList.toggle('hidden', !(o.allowDelete && o.value));
    $('edMsg').textContent = '';
    ['edSaveBtn', 'edDelBtn', 'edCancelBtn'].forEach(function (id) { $(id).disabled = false; });
    var box = $('edBox');
    box.style.display = 'block';
    box.style.left = Math.max(10, Math.min(o.x, window.innerWidth - 360)) + 'px';
    box.style.top = Math.max(10, Math.min(o.y + 8, window.innerHeight - 250)) + 'px';
    edState = o;
    inp.focus();
  }
  async function doEdSave(isDel) {
    if (!edState) return;
    var val = isDel ? '' : $('edIn').value.trim();
    ['edSaveBtn', 'edDelBtn', 'edCancelBtn'].forEach(function (id) { $(id).disabled = true; });
    $('edMsg').textContent = 'Saving...';
    try {
      await edState.save(val);
      closeEditor();
    } catch (e) {
      ['edSaveBtn', 'edDelBtn', 'edCancelBtn'].forEach(function (id) { $(id).disabled = false; });
      $('edMsg').textContent = 'Error: ' + (e.message || e);
    }
  }

  /* ---------------- Popups: Column Filter / Sort ---------------- */
  function closeCF() { $('cfBox').style.display = 'none'; cfSt = null; }
  function openCF(k, anchor) {
    closeAllPopups();
    var c = COLS[k], f = colF[k];
    cfSt = { k: k };
    var isNum = c.t === 'num';
    var h = '<b class="pop-h">' + esc(k.toUpperCase()) + '</b><div class="cfs">' +
      '<button type="button" class="btn btn-xs' + (sortKey === k && sortDir === 1 ? ' cur' : '') + '" data-a="asc">' + (isNum ? '↑ Smallest → Largest' : '↑ Sort A → Z') + '</button>' +
      '<button type="button" class="btn btn-xs' + (sortKey === k && sortDir === -1 ? ' cur' : '') + '" data-a="desc">' + (isNum ? '↓ Largest → Smallest' : '↓ Sort Z → A') + '</button>' +
      '<button type="button" class="btn btn-xs" data-a="nosort"' + (sortKey ? '' : ' disabled') + '>Clear Sort</button></div>';

    if (c.t === 'text') {
      h += '<input type="text" id="cfT" placeholder="Contains..." value="' + esc(f ? f.v : '') + '" style="margin-bottom:8px">';
    } else if (c.t === 'num') {
      var op = f ? f.op : 'lt';
      var ops = [['lt', '< less than'], ['le', '≤ less or equal'], ['gt', '> greater than'], ['ge', '≥ greater or equal'], ['eq', '= equals'], ['ne', '≠ not equal'], ['bt', 'between']];
      h += '<select id="cfOp">' + ops.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === op ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
        '<div class="cfq"><input type="text" id="cfA" placeholder="Value" value="' + (f && !isNaN(f.a) ? f.a : '') + '">' +
        '<input type="text" id="cfB" placeholder="To" value="' + (f && !isNaN(f.b) ? f.b : '') + '" style="' + (op === 'bt' ? '' : 'display:none') + '"></div>';
    } else {
      var cnt = {};
      rows.forEach(function (r) { var v = c.get(r); cnt[v] = (cnt[v] || 0) + 1; });
      var vals = Object.keys(cnt).sort().map(function (v) { return { v: v, n: cnt[v] }; });
      cfSt.vals = vals;
      cfSt.sel = new Set(f ? Array.from(f.sel) : vals.map(function (x) { return x.v; }));
      h += '<input type="text" id="cfS" placeholder="Search...">' +
        '<div class="cfb" style="margin-top:5px"><button type="button" class="btn btn-xs" data-a="all">All</button><button type="button" class="btn btn-xs" data-a="none">None</button></div>' +
        '<div class="cfl" id="cfL"></div>';
    }
    h += '<div class="cfb"><button type="button" class="btn btn-primary btn-xs" data-a="apply">OK</button>' +
      '<button type="button" class="btn btn-xs" data-a="clearf">Clear</button>' +
      '<button type="button" class="btn btn-xs" data-a="close">Close</button></div>';

    var box = $('cfBox');
    box.innerHTML = h;
    box.style.display = 'block';
    var rc = anchor.getBoundingClientRect();
    box.style.left = Math.max(10, Math.min(rc.left, window.innerWidth - 285)) + 'px';
    box.style.top = Math.max(10, Math.min(rc.bottom + 4, window.innerHeight - box.offsetHeight - 10)) + 'px';
    if (c.t === 'set') { drawCFList(); $('cfS').focus(); }
    else if (c.t === 'text') $('cfT').focus();
    else $('cfA').focus();
  }
  function drawCFList() {
    var q = norm(($('cfS') && $('cfS').value) || '');
    var shown = cfSt.vals.filter(function (x) { return !q || norm(x.v).indexOf(q) >= 0; });
    $('cfL').innerHTML = shown.map(function (x) {
      return '<label><input type="checkbox" data-vi="' + cfSt.vals.indexOf(x) + '"' + (cfSt.sel.has(x.v) ? ' checked' : '') + '> ' + esc(x.v) + ' <span style="color:var(--muted)">(' + x.n + ')</span></label>';
    }).join('') || '<div style="color:var(--muted)">No match</div>';
  }
  function applyCF() {
    if (!cfSt) return;
    var k = cfSt.k, c = COLS[k];
    if (c.t === 'text') {
      var v = $('cfT').value.trim();
      if (v) colF[k] = { type: 'text', v: v }; else delete colF[k];
    } else if (c.t === 'num') {
      var op = $('cfOp').value;
      var a = parseFloat(String($('cfA').value).replace(/,/g, ''));
      var b = parseFloat(String($('cfB').value).replace(/,/g, ''));
      if (isNaN(a) || (op === 'bt' && isNaN(b))) delete colF[k];
      else colF[k] = { type: 'num', op: op, a: a, b: b };
    } else {
      if (cfSt.sel.size >= cfSt.vals.length) delete colF[k];
      else colF[k] = { type: 'set', sel: new Set(cfSt.sel) };
    }
    closeCF();
    render(false);
  }

  /* ---------------- Popups: Per-Project Task & % Picker ---------------- */
  function closeTkp() { $('tkpBox').style.display = 'none'; tkSt = null; }
  function openTkp(pi, anchor) {
    closeAllPopups();
    var p = D.projects[pi], cnt = {};
    D.items.forEach(function (it) {
      Object.keys(it.tq || {}).forEach(function (ti) {
        if (it.tq[ti][pi] !== undefined) cnt[ti] = (cnt[ti] || 0) + 1;
      });
    });
    var list = Object.keys(cnt).map(function (ti) { return { n: D.tasks[ti], c: cnt[ti] }; })
      .sort(function (a, b) { return a.n.localeCompare(b.n, undefined, { numeric: true }); });
    tkSt = { pi: pi, list: list, sel: new Set(projTk[pi] ? Array.from(projTk[pi]) : []), pct: Object.assign({}, projPct[pi] || {}) };
    var box = $('tkpBox');
    box.innerHTML = '<b class="pop-h">☰ Task Filter: ' + esc(p.no) + '</b>' +
      '<input type="text" id="tkS" placeholder="Search Task...">' +
      '<div class="cfb" style="margin-top:5px"><button type="button" class="btn btn-xs" data-a="all">All</button><button type="button" class="btn btn-xs" data-a="none">None</button></div>' +
      '<div class="cfl" id="tkL"></div>' +
      '<div style="font-size:11px;color:var(--muted);margin-bottom:6px">Unchecked = All Tasks. % = share needed (blank = 100%)</div>' +
      '<div class="cfb"><button type="button" class="btn btn-primary btn-xs" data-a="apply">OK</button>' +
      '<button type="button" class="btn btn-xs" data-a="clear">Show All</button>' +
      '<button type="button" class="btn btn-xs" data-a="close">Close</button></div>';
    box.style.display = 'block';
    drawTkList();
    var rc = anchor.getBoundingClientRect();
    box.style.left = Math.max(10, Math.min(rc.left, window.innerWidth - 355)) + 'px';
    box.style.top = Math.max(10, Math.min(rc.bottom + 4, window.innerHeight - box.offsetHeight - 10)) + 'px';
  }
  function drawTkList() {
    var q = norm(($('tkS') && $('tkS').value) || '');
    var shown = tkSt.list.filter(function (x) { return !q || norm(x.n).indexOf(q) >= 0; });
    $('tkL').innerHTML = shown.map(function (x) {
      var v = tkSt.pct[x.n];
      return '<div class="tkr"><label><input type="checkbox" data-tkn="' + esc(x.n) + '"' + (tkSt.sel.has(x.n) ? ' checked' : '') + '> ' +
        esc(x.n) + ' <span style="color:var(--muted)">(' + x.c + ')</span></label>' +
        '<input type="text" class="tkpc" data-tkp="' + esc(x.n) + '" value="' + (v !== undefined ? v : '') + '" placeholder="100"><span style="color:var(--muted)">%</span></div>';
    }).join('') || '<div style="color:var(--muted)">No matching task</div>';
  }
  async function applyTkp() {
    if (!tkSt) return;
    var pi = tkSt.pi, p = D.projects[pi];
    var arr = Array.from(tkSt.sel), pcts = {};
    Object.keys(tkSt.pct).forEach(function (n) {
      var raw = String(tkSt.pct[n]).replace(/[,%]/g, '').trim();
      if (!raw) return;
      var v = Number(raw);
      if (isFinite(v) && v >= 0 && v <= 1000 && v !== 100) pcts[n] = v;
    });
    if (arr.length) projTk[pi] = new Set(arr); else delete projTk[pi];
    if (Object.keys(pcts).length) projPct[pi] = pcts; else delete projPct[pi];
    closeTkp();
    applyFilter(true);

    if (!canEdit()) return;
    try {
      if (authMode === 'auth' && session) {
        await KSPAuth.call('mpSaveProjectTasks', { token: session.token, site: curSite, project: p.no, tasks: arr, percents: pcts });
      } else {
        var ann = loadLocalAnn();
        ann.projectTasks = ann.projectTasks || {};
        if (arr.length || Object.keys(pcts).length) ann.projectTasks[key(p.no)] = { t: arr, p: pcts };
        else delete ann.projectTasks[key(p.no)];
        saveLocalAnn(ann);
      }
      p.ts = arr; p.tp = pcts;
      setStatus('Saved Task selection for ' + p.no);
    } catch (e) { setStatus('Task save failed: ' + e.message); }
  }

  /* ---------------- ERP CSV Import & Cloud Sync Modal ---------------- */
  var SLOTS = [
    { key: 'project',      base: 'Z_Project',     req: true  },
    { key: 'project_meta', base: 'Z_KSPProjects', req: false },
    { key: 'stock',        base: 'Z_ItemStock',   req: false },
    { key: 'item',         base: 'Z_KSPItem',     req: false },
    { key: 'po',           base: 'Z_KSPPO',       req: false },
    { key: 'pr',           base: 'Z_KSPPR',       req: false },
    { key: 'job',          base: 'Z_KSPJob',      req: false },
    { key: 'co_header',    base: 'Z_KSPCO',       req: false },
    { key: 'co_line',      base: 'Z_KSPCOLine',   req: false }
  ];

  function detectFileSite(filename) {
    var n = String(filename || '').toUpperCase();
    if (/_HAN\.CSV$|_HN\.CSV$|_HD\.CSV$/.test(n)) return 'HAN';
    if (/_HCM\.CSV$|_BD\.CSV$/.test(n)) return 'HCM';
    return null;
  }

  function renderImportSiteHeader() {
    $('impSiteBadge').textContent = SITE_NAMES[curSite] || curSite;
    $('impExpectHint').textContent = t('impExpectSuffix').replace('{site}', curSite);
    $('impDropHint').textContent = SLOTS.map(function (s) { return s.base + '_' + curSite + '.csv'; }).join(' · ');
  }

  function renderImportSlots() {
    renderImportSiteHeader();
    $('fileSlots').innerHTML = SLOTS.map(function (s) {
      var f = importFileMap[s.key];
      var expected = s.base + '_' + curSite + '.csv';
      return '<div class="fslot' + (f ? ' ok' : '') + '">' +
        '<div class="fs-name">' + (f ? '✅ ' : (s.req ? '🔴 ' : '⚪ ')) + esc(expected) + '</div>' +
        '<div class="fs-meta">' + (f ? esc(f.name) + ' (' + (f.size / 1024).toFixed(0) + ' KB)' : (s.req ? 'Required' : 'Optional')) + '</div></div>';
    }).join('');
  }

  function checkImportSiteMismatch() {
    var warnEl = $('impSiteWarn');
    var mismatched = [];
    var otherSite = curSite === 'HCM' ? 'HAN' : 'HCM';
    Object.keys(importFileMap).forEach(function (k) {
      var f = importFileMap[k];
      if (!f) return;
      var fs = detectFileSite(f.name);
      if (fs && fs !== curSite) mismatched.push(f.name);
    });
    if (mismatched.length) {
      warnEl.innerHTML = '<div>' + esc(t('impMismatchWarn').replace('{cur}', SITE_NAMES[curSite]).replace('{other}', otherSite)) +
        ' ' + esc(mismatched.join(', ')) + '</div>' +
        '<button type="button" class="btn btn-primary btn-xs" id="btnSwitchSiteFix">' + esc(t('impSwitchSiteBtn').replace('{other}', otherSite)) + '</button>';
      warnEl.classList.remove('hidden');
      var swBtn = $('btnSwitchSiteFix');
      if (swBtn) swBtn.onclick = function () {
        curSite = otherSite;
        localStorage.setItem('ksp_mp_site', curSite);
        syncSiteUI();
        renderImportSlots();
        checkImportSiteMismatch();
        if (builtImportSnap) {
          $('btnPublishCloud').disabled = !(authMode === 'auth' && session && canEdit());
        }
      };
      return true;
    }
    warnEl.classList.add('hidden');
    warnEl.innerHTML = '';
    return false;
  }

  async function handleIncomingFiles(fileList) {
    var csvs = Array.from(fileList || []).filter(function (f) { return /\.csv$/i.test(f.name); });
    var hasCurSite = csvs.some(function (f) { return detectFileSite(f.name) === curSite; });
    var skippedOther = 0;

    csvs.forEach(function (f) {
      var fs = detectFileSite(f.name);
      // If user selected the whole folder containing both HCM & HAN files, auto-filter to current site
      if (hasCurSite && fs && fs !== curSite) {
        skippedOther++;
        return;
      }
      var role = KSP_MP_PARSER.detectFileRole(f.name);
      if (role) importFileMap[role] = f;
    });
    renderImportSlots();
    var hasMismatch = checkImportSiteMismatch();
    if (!importFileMap.project) return;

    var prog = $('impProgress');
    prog.classList.remove('hidden');
    $('btnLoadLocalOnly').disabled = true;
    $('btnPublishCloud').disabled = true;
    try {
      builtImportSnap = await KSP_MP_PARSER.buildSnapshotFromFiles(importFileMap, function (msg) {
        prog.textContent = '⏳ ' + msg;
      });
      var kb = (JSON.stringify(builtImportSnap).length / 1024).toFixed(1);
      var coCnt = (builtImportSnap.stats && builtImportSnap.stats.coOrders) || 0;
      var prjOnly = builtImportSnap.projects.length;
      var skipNote = skippedOther ? (' · ' + t('impSkippedOther').replace('{n}', skippedOther)) : '';
      prog.innerHTML = '✅ <b>Ready [' + esc(curSite) + ']!</b> ' + prjOnly + ' Projects' +
        (coCnt ? (' + ' + coCnt + ' CO') : '') + ' · ' + builtImportSnap.items.length +
        ' Items · ' + builtImportSnap.tasks.length + ' Tasks · Compact size: <b>' + kb + ' KB</b> (0 cost columns)' + esc(skipNote);
      $('btnLoadLocalOnly').disabled = false;
      $('btnPublishCloud').disabled = hasMismatch || !(authMode === 'auth' && session && canEdit());
    } catch (e) {
      prog.textContent = '❌ Error: ' + e.message;
      builtImportSnap = null;
    }
  }

  /* ---------------- Structured Project Schedule Board & Modal ---------------- */
  var STATUS_LABELS = {
    PENDING_DATE: '⚪ Pending Date',
    CONFIRMED: '🔵 Confirmed',
    IN_PRODUCTION: '🟡 In Production',
    READY: '🟢 Ready',
    DELIVERED: '✅ Delivered',
    HOLD: '⏸️ On Hold',
    CANCELLED: '⛔ Cancelled'
  };
  var PRIO_LABELS = { URGENT: '🔴 Urgent', HIGH: '🟠 High', NORMAL: '🔵 Normal', LOW: '⚪ Low' };

  function daysUntil(yyyyMmDd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd || '')) return null;
    var parts = yyyyMmDd.split('-');
    var target = new Date(+parts[0], +parts[1] - 1, +parts[2]);
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86400000);
  }

  function projectUrgencyInfo(p) {
    var sc = p.sch || { plan_status: 'PENDING_DATE', due_date: '' };
    var st = sc.plan_status || 'PENDING_DATE';
    if (st === 'DELIVERED') return { cls: 'urg-done', label: '✅ Delivered', days: 99999, closed: true, cat: 'closed' };
    if (st === 'CANCELLED') return { cls: 'urg-done', label: '⛔ Cancelled', days: 99999, closed: true, cat: 'closed' };
    if (st === 'HOLD') return { cls: 'urg-miss', label: '⏸️ On Hold', days: 99990, closed: false, cat: 'active' };
    var d = daysUntil(sc.due_date);
    if (d === null) return { cls: 'urg-miss', label: '⚠️ Missing Date', days: 50000, closed: false, cat: 'missing' };
    if (d < 0) return { cls: 'urg-over', label: '🔴 Overdue ' + Math.abs(d) + 'd', days: d, closed: false, cat: 'overdue' };
    if (d <= 14) return { cls: 'urg-soon', label: '🟠 Due in ' + d + 'd', days: d, closed: false, cat: 'soon' };
    return { cls: 'urg-ok', label: '🟢 ' + d + 'd left', days: d, closed: false, cat: 'active' };
  }

  function projectUrgencyRank(p) {
    var u = projectUrgencyInfo(p);
    var prBonus = (p.sch && p.sch.priority === 'URGENT') ? -0.4 : ((p.sch && p.sch.priority === 'HIGH') ? -0.2 : 0);
    return u.days + prBonus;
  }

  function computeProjectReadiness() {
    var map = {};
    if (!D) return map;
    D.items.forEach(function (it) {
      var K = 0;
      Object.keys(it.q).forEach(function (k) { K += it.q[k]; });
      var J = it.s + it.po + it.w - K;
      Object.keys(it.q).forEach(function (pi) {
        var qty = it.q[pi];
        if (qty <= 0) return;
        var o = map[pi] || (map[pi] = { total: 0, short: 0, wait: 0, ok: 0 });
        o.total++;
        if (J < -1e-9) o.short++;
        else if (it.s < qty - 1e-9) o.wait++;
        else o.ok++;
      });
    });
    return map;
  }

  function updateScheduleBadge() {
    if (!D) { $('badgeMissingDue').classList.add('hidden'); return; }
    var miss = 0, over = 0, soon = 0;
    D.projects.forEach(function (p) {
      var u = projectUrgencyInfo(p);
      if (u.cat === 'missing') miss++;
      else if (u.cat === 'overdue') over++;
      else if (u.cat === 'soon') soon++;
    });
    $('badgeMissingDue').textContent = miss;
    $('badgeMissingDue').classList.toggle('hidden', miss === 0);
    $('sfCntMissing').textContent = miss;
    $('sfCntOverdue').textContent = over;
    $('sfCntSoon').textContent = soon;
  }

  function switchView(v) {
    activeView = v;
    document.querySelectorAll('#viewTabs .vtab').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === v);
    });
    var isSch = v === 'schedule';
    $('filterBar').classList.toggle('hidden', isSch);
    $('tableWrap').classList.toggle('hidden', isSch);
    $('lblFreezeWrap').classList.toggle('hidden', isSch);
    $('lblSortByDueWrap').classList.toggle('hidden', isSch);
    if ($('btnExpandProjects')) $('btnExpandProjects').classList.toggle('hidden', isSch);
    if ($('prjWCtrl')) $('prjWCtrl').classList.toggle('hidden', isSch);
    $('scheduleView').classList.toggle('hidden', !isSch);
    if (isSch) renderScheduleBoard();
    else { lastRange = ''; paint(); }
  }

  function renderScheduleBoard() {
    if (!D) return;
    updateScheduleBadge();
    var q = norm($('schSearch').value.trim());
    var rMap = computeProjectReadiness();

    var list = D.projects.map(function (p, pi) {
      return { p: p, pi: pi, u: projectUrgencyInfo(p), r: rMap[pi] || { total: 0, short: 0, wait: 0, ok: 0 } };
    }).filter(function (x) {
      if (q && x.p._s.indexOf(q) < 0) return false;
      if (schFilter === 'missing') return x.u.cat === 'missing';
      if (schFilter === 'overdue') return x.u.cat === 'overdue';
      if (schFilter === 'soon') return x.u.cat === 'soon';
      if (schFilter === 'active') return !x.u.closed && x.u.cat !== 'missing';
      if (schFilter === 'closed') return x.u.closed;
      return true;
    }).sort(function (a, b) {
      return projectUrgencyRank(a.p) - projectUrgencyRank(b.p);
    });

    $('schTbody').innerHTML = list.map(function (x) {
      var p = x.p, sc = p.sch || {}, u = x.u, r = x.r;
      var st = sc.plan_status || 'PENDING_DATE';
      var pr = sc.priority || 'NORMAL';
      var coProgHtml = '';
      if (mode === 'co' && p.qtyTotal > 0) {
        var readyPct = Math.min(100, Math.round((p.qtyReady / p.qtyTotal) * 100));
        coProgHtml = '<div style="font-size:11px;color:var(--accent);margin-top:2px">' + esc(t('coReadyLbl')) + ' <b>' +
          fmt(p.qtyReady) + '/' + fmt(p.qtyTotal) + '</b> (' + readyPct + '%)</div>';
      }
      return '<tr class="' + (u.closed ? 'row-closed' : '') + '">' +
        '<td><span class="urg-pill ' + u.cls + '">' + esc(u.label) + '</span></td>' +
        '<td><b>' + esc(p.no) + '</b><div style="font-size:11px;color:var(--muted)">' + esc(p.status) +
          (p.orderDate ? ' · ' + esc(p.orderDate) : '') + '</div></td>' +
        '<td><div style="font-weight:600;color:#fff">' + esc(p.desc || '-') + '</div>' +
          (p.cust ? '<div style="font-size:11.5px;color:var(--muted)">' + esc(p.cust) + '</div>' : '') + '</td>' +
        '<td><span class="st-tag st-' + esc(st) + '">' + esc(STATUS_LABELS[st] || st) + '</span></td>' +
        '<td style="font-weight:700;color:' + (sc.due_date ? '#fff' : '#94a3b8') + '">' + esc(sc.due_date || '-') + '</td>' +
        '<td>' + esc(PRIO_LABELS[pr] || pr) + '</td>' +
        '<td>' + esc(sc.owner || '-') + '</td>' +
        '<td><div class="ready-bar"><span>' + r.total + ' items</span>' +
          (r.short ? '<span class="rb-s">🔴 ' + r.short + '</span>' : '') +
          (r.wait ? '<span class="rb-w">🟡 ' + r.wait + '</span>' : '') +
          '<span class="rb-o">🟢 ' + r.ok + '</span></div>' + coProgHtml + '</td>' +
        '<td style="font-size:12px;color:#cbd5e1">' + esc(sc.remark || '-') +
          (sc.updated_by ? '<div style="font-size:10.5px;color:var(--muted)">' + esc(sc.updated_by) + ' · ' + esc(sc.updated_at || '') + '</div>' : '') + '</td>' +
        '<td><div style="display:flex;gap:4px">' +
          '<button type="button" class="btn btn-primary btn-xs" data-sch-edit="' + x.pi + '">' + esc(mode === 'co' ? t('btnManageCo') : t('btnEditSch')) + '</button>' +
          '<button type="button" class="btn btn-xs" data-sch-jump="' + x.pi + '">' + esc(t('btnViewShort')) + '</button>' +
        '</div></td></tr>';
    }).join('') || '<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:20px">No matching records</td></tr>';
  }

  function openScheduleModal(pi) {
    if (!canEdit() && mode !== 'co') { setStatus(editDeniedMsg()); return; }
    closeAllPopups();
    editingSchPi = pi;
    var p = D.projects[pi];
    var sc = p.sch || { plan_status: 'PENDING_DATE', due_date: '', priority: 'NORMAL', owner: '', remark: '', history: [] };
    $('schModTitle').textContent = (mode === 'co' ? '📦 CO: ' : '📅 ') + p.no;
    $('schModSub').textContent = (p.desc || '') + (p.cust ? ' — ' + p.cust : '');
    $('schInStatus').value = sc.plan_status || 'PENDING_DATE';
    $('schInDue').value = sc.due_date || '';
    $('schInPrio').value = sc.priority || 'NORMAL';
    $('schInOwner').value = sc.owner || '';
    $('schInRemark').value = sc.remark || '';
    $('schModMsg').textContent = '';

    // Render CO Line Details if in CO mode
    var coWrap = $('coLinesWrap');
    if (coWrap) {
      if (mode === 'co' && Array.isArray(p.lines) && p.lines.length) {
        var itemMap = {};
        (D.items || []).forEach(function (it) { itemMap[key(it.c)] = it; });
        var rowsHtml = p.lines.map(function (ln) {
          var it = itemMap[key(ln.item)];
          var stk = it ? it.s : 0;
          var poJob = it ? (it.po + it.w) : 0;
          var stBadge = ln.rem <= 0
            ? '<span style="color:#4ade80;font-weight:700">' + esc(t('coStReady')) + '</span>'
            : (stk >= ln.rem
              ? '<span style="color:#4ade80;font-weight:700">' + esc(t('coStStockOk')) + '</span>'
              : (stk + poJob >= ln.rem
                ? '<span style="color:#fbbf24;font-weight:700">' + esc(t('coStWaitPo')) + '</span>'
                : '<span style="color:#f87171;font-weight:700">' + esc(t('coStShort')) + ' ' + fmt(ln.rem - stk - poJob) + '</span>'));
          return '<tr>' +
            '<td>' + esc(ln.ln) + '</td>' +
            '<td style="font-family:monospace;font-weight:700;color:var(--accent)">' + esc(ln.item) + '</td>' +
            '<td>' + esc(ln.desc) + '</td>' +
            '<td style="text-align:right">' + fmt(ln.qty) + ' ' + esc(ln.um) + '</td>' +
            '<td style="text-align:right">' + fmt(ln.ready) + '</td>' +
            '<td style="text-align:right;font-weight:700">' + fmt(ln.rem) + '</td>' +
            '<td style="text-align:right">' + fmt(stk) + '</td>' +
            '<td>' + stBadge + '</td></tr>';
        }).join('');
        coWrap.innerHTML =
          '<div class="co-lines-head"><span>' + esc(t('coLinesTitle')) + ' (' + p.lines.length + ' ' + esc(t('coItemsUnit')) + ')</span>' +
          '<span style="color:var(--muted);font-weight:500">Order Date: ' + esc(p.orderDate || '-') + '</span></div>' +
          '<div class="co-lines-scroll"><table class="co-lines-tbl">' +
          '<thead><tr><th>#</th><th>Item</th><th>Description</th><th style="text-align:right">' + esc(t('coColOrder')) + '</th><th style="text-align:right">' + esc(t('coColReady')) + '</th><th style="text-align:right">' + esc(t('coColRemain')) + '</th><th style="text-align:right">Stock</th><th>' + esc(t('coColStatus')) + '</th></tr></thead>' +
          '<tbody>' + rowsHtml + '</tbody></table></div>';
        coWrap.classList.remove('hidden');
      } else {
        coWrap.classList.add('hidden');
        coWrap.innerHTML = '';
      }
    }

    var hist = sc.history || [];
    $('schHistWrap').classList.toggle('hidden', !hist.length);
    $('schHistList').innerHTML = hist.map(function (h) {
      return '<div class="sch-hist-item"><b>' + esc(h.at) + '</b> · ' + esc(h.by) + ' · ' +
        esc(h.from_due) + ' → <b>' + esc(h.to_due) + '</b> (' + esc(h.status) + ')' +
        (h.reason ? '<div style="color:#fde68a">↳ ' + esc(h.reason) + '</div>' : '') + '</div>';
    }).join('');

    $('btnSaveSchMod').disabled = !canEdit();
    $('scheduleModal').classList.remove('hidden');
  }

  async function saveScheduleModal() {
    if (editingSchPi < 0 || !D) return;
    var p = D.projects[editingSchPi];
    var oldDue = (p.sch && p.sch.due_date) || '';
    var st = $('schInStatus').value;
    var due = $('schInDue').value.trim();
    var pr = $('schInPrio').value;
    var owner = $('schInOwner').value.trim();
    var remark = $('schInRemark').value.trim();
    var reason = '';

    if (due && st === 'PENDING_DATE') st = 'CONFIRMED';

    $('btnSaveSchMod').disabled = true;
    $('schModMsg').textContent = 'Saving...';
    var schProjectKey = (mode === 'co' ? 'CO:' : '') + p.no;
    try {
      var savedSch = null;
      if (authMode === 'auth' && session) {
        var res = await KSPAuth.call('mpSaveProjectSchedule', {
          token: session.token, site: curSite, project: schProjectKey, plan_status: st, due_date: due,
          priority: pr, owner: owner, remark: remark, reason: reason
        });
        if (!res.ok) throw new Error(res.error);
        savedSch = res.schedule;
      } else {
        var ann = loadLocalAnn();
        ann.schedules = ann.schedules || {};
        var prev = ann.schedules[key(schProjectKey)] || { history: [] };
        var hist = Array.isArray(prev.history) ? prev.history.slice() : [];
        var nowStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
        if (oldDue !== due || (prev.plan_status || '') !== st || reason) {
          hist.unshift({ at: nowStr, by: 'Local Admin', from_due: oldDue || '-', to_due: due || '-', status: st, reason: reason || remark });
          if (hist.length > 20) hist = hist.slice(0, 20);
        }
        savedSch = { plan_status: st, due_date: due, priority: pr, owner: owner, remark: remark, history: hist, updated_at: nowStr, updated_by: 'Local Admin' };
        ann.schedules[key(schProjectKey)] = savedSch;
        saveLocalAnn(ann);
      }
      p.sch = savedSch;
      p.due = savedSch.due_date || '';
      p._s = norm(p.no + ' ' + p.desc + ' ' + (p.cust || '') + ' ' + (savedSch.owner || ''));
      $('scheduleModal').classList.add('hidden');
      drawDueList();
      applyFilter(true);
      if (activeView === 'schedule') renderScheduleBoard();
      setStatus('Saved schedule for ' + p.no);
    } catch (e) {
      $('btnSaveSchMod').disabled = false;
      $('schModMsg').textContent = 'Error: ' + (e.message || e);
    }
  }

  function copyMissingDueList() {
    if (!D) return;
    var missing = D.projects.filter(function (p) { return projectUrgencyInfo(p).cat === 'missing'; });
    if (!missing.length) { setStatus(t('schAllDatesSet')); return; }
    var lines = [
      '📅 แจ้งขอวันกำหนดส่งงาน (KSP Master Plan — ' + (SITE_NAMES[curSite] || curSite) + ') — พบ ' + missing.length + ' โปรเจกต์ที่ยังไม่มีวันส่ง:',
      ''
    ];
    missing.forEach(function (p, i) {
      lines.push((i + 1) + '. ' + p.no + ' | ' + (p.desc || '-') + (p.cust ? ' (' + p.cust + ')' : ''));
    });
    lines.push('', 'รบกวน Sales / PM ช่วยยืนยันวันส่ง (YYYY-MM-DD) หรือแจ้งสถานะในระบบ KSP Master Plan ด้วยครับ');
    var txt = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        setStatus(t('schCopiedMissing').replace('{n}', missing.length));
      });
    } else {
      prompt('Copy list:', txt);
    }
  }

  function exportScheduleCSV() {
    if (!D) return;
    var rMap = computeProjectReadiness();
    var lines = [['Urgency', 'Project', 'ERP Status', 'Description', 'Customer', 'Plan Status', 'Due Date', 'Priority', 'Owner', 'Items', 'Shortage', 'Wait PO/Job', 'Ready', 'Remark', 'Updated By', 'Updated At'].map(csvEsc).join(',')];
    D.projects.slice().sort(function (a, b) { return projectUrgencyRank(a) - projectUrgencyRank(b); }).forEach(function (p) {
      var pi = D.projects.indexOf(p);
      var u = projectUrgencyInfo(p), sc = p.sch || {}, r = rMap[pi] || { total: 0, short: 0, wait: 0, ok: 0 };
      lines.push([u.label, p.no, p.status, p.desc, p.cust || '', sc.plan_status || 'PENDING_DATE', sc.due_date || '', sc.priority || 'NORMAL', sc.owner || '', r.total, r.short, r.wait, r.ok, sc.remark || '', sc.updated_by || '', sc.updated_at || ''].map(csvEsc).join(','));
    });
    downloadCSV('KSP_Project_Schedule_' + curSite + '_' + new Date().toISOString().slice(0, 10) + '.csv', lines);
  }

  /* ---------------- Exports & A4 Landscape Print Report ---------------- */
  function csvEsc(v) {
    var s = String(v === null || v === undefined ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function downloadCSV(filename, lines) {
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function getVisibleRows() {
    return disp.filter(function (d) { return d.r; }).map(function (d) { return d.r; });
  }
  function exportCSV(fullMatrix) {
    if (!D) return;
    var list = getVisibleRows();
    var hdr = ['Action', 'Item', 'Description', 'U/M', 'Source', 'Stock', 'Allow Prod', 'PO', 'PR', 'Job', 'PO/Job (Not E)', 'Total', 'Order Need', 'Not Enough', 'Item Note', 'PO Details'];
    if (fullMatrix) vis.forEach(function (pi) { hdr.push(D.projects[pi].no); });
    var lines = [hdr.map(csvEsc).join(',')];
    list.forEach(function (r) {
      var it = r.it;
      var poTxt = (it.pol || []).map(function (x) { return x[0] + '(' + x[1] + (x[2] ? ' @' + x[2] : '') + ')'; }).join('; ');
      var row = [r.act.toUpperCase(), it.c, it.d, it.u, it.src, it.s, it.f, it.po, it.pr, it.w, r.J, r.K, r.L, r.M, it.n || '', poTxt];
      if (fullMatrix) vis.forEach(function (pi) { row.push(qv(it, pi) || ''); });
      lines.push(row.map(csvEsc).join(','));
    });
    var dStr = new Date().toISOString().slice(0, 10);
    downloadCSV((fullMatrix ? 'KSP_MasterPlan_Full_' : 'KSP_MasterPlan_Action_') + curSite + '_' + dStr + '.csv', lines);
    if (window.KSPAuth) KSPAuth.log(APP_ID, 'EXPORT_BOM', curSite + ' ' + (fullMatrix ? 'FULL' : 'SHORTAGE') + ' rows=' + list.length);
  }

  function printReport() {
    if (!D) return;
    var prof = (window.KSP_COMPANY_PROFILES && window.KSP_COMPANY_PROFILES[curCompany]) || {};
    var list = getVisibleRows().slice(0, 400); // cap print sheet at 400 rows for crisp PDF
    var who = session ? (session.user.full_name || session.user.username) : 'Planner (Local)';
    var nowStr = new Date().toLocaleString();

    var rowsHtml = list.map(function (r, idx) {
      var it = r.it;
      var poTxt = (it.pol || []).map(function (x) { return x[0] + ' (' + fmt(x[1]) + (x[2] ? ', ' + x[2] : '') + ')'; }).join(' | ');
      return '<tr><td>' + (idx + 1) + '</td><td><b>' + esc(it.c) + '</b></td><td>' + esc(it.d) + '</td><td>' + esc(it.u) +
        '</td><td class="r">' + fmt(it.s) + '</td><td class="r">' + fmt(it.po) + '</td><td class="r">' + fmt(it.pr) +
        '</td><td class="r">' + fmt(it.w) + '</td><td class="r' + (r.J < 0 ? ' neg' : '') + '">' + fmt(r.J) +
        '</td><td class="r">' + fmt(r.L) + '</td><td class="r' + (r.M < 0 ? ' neg' : '') + '">' + fmt(r.M) +
        '</td><td>' + esc(it.n || poTxt) + '</td></tr>';
    }).join('');

    $('printReport').innerHTML =
      '<div class="pr-head"><div style="display:flex;align-items:center;gap:12px">' +
        (prof.logo ? '<img class="pr-logo" src="' + prof.logo + '">' : '') +
        '<div><div class="pr-company">' + esc(prof.companyName || 'K.S.P. EQUIPMENT') + '</div>' +
        '<div class="pr-addr">' + esc(prof.addrFull || '') + '</div></div></div>' +
        '<div class="pr-title"><h2>' + esc(t('printReportTitle')) + '</h2>' +
        '<div>' + esc(t('printGenerated')) + ' ' + esc(nowStr) + ' | ' + esc(t('printBy')) + ' ' + esc(who) + '</div></div></div>' +
      '<div class="pr-meta"><span><b>Site:</b> ' + esc(SITE_NAMES[curSite] || curSite) + '</span><span><b>Mode:</b> ' + esc(mode.toUpperCase()) + '</span><span><b>Projects:</b> ' + vis.length + '/' + D.projects.length +
        '</span><span><b>Items Shown:</b> ' + list.length + '</span><span><b>ERP Snapshot:</b> ' + esc(D.uploadedAt || D.generatedAt) + '</span></div>' +
      '<table class="pr-tbl"><thead><tr><th>#</th><th>Item</th><th>Description</th><th>U/M</th><th>Stock</th><th>PO</th><th>PR</th><th>Job</th><th>PO/Job</th><th>Need</th><th>Not E</th><th>Note / PO Info</th></tr></thead><tbody>' +
      rowsHtml + '</tbody></table>';

    if (window.KSPAuth) KSPAuth.log(APP_ID, 'PRINT_PDF', 'rows=' + list.length + ' company=' + curCompany);
    window.print();
  }

  /* ---------------- Event Wiring ---------------- */
  function bindEvents() {
    document.querySelectorAll('.lang-btn').forEach(function (b) {
      b.onclick = function () { applyLang(b.dataset.lang); };
    });
    document.querySelectorAll('[data-company]').forEach(function (b) {
      b.onclick = function () { applyCompany(b.dataset.company); };
    });
    $('btnPortal').onclick = function () { location.href = LOGIN_PAGE; };
    $('btnLogout').onclick = async function () { await KSPAuth.logout(); location.href = LOGIN_PAGE; };

    $('btnToggleSidebar').onclick = function () {
      var collapsed = $('appShell').classList.toggle('sb-collapsed');
      $('btnToggleSidebar').textContent = collapsed ? '▶' : '◀';
    };
    function applyFreezeEnd(nextIdx, autoScrollToProjects) {
      freezeEndIdx = Math.max(0, Math.min(FIXED_W.length - 1, nextIdx));
      localStorage.setItem('ksp_mp_freeze_idx', String(freezeEndIdx));
      expandProjects = freezeEndIdx <= 1;
      freezeAll = freezeEndIdx >= FIXED_W.length - 1;
      $('chkFreezeAll').checked = freezeAll;
      if ($('btnExpandProjects')) {
        $('btnExpandProjects').classList.toggle('active', expandProjects);
        $('btnExpandProjects').textContent = expandProjects ? t('btnExpandSummary') : t('btnExpandProjects');
      }
      render(false);
      if (autoScrollToProjects) syncScrollToFreeze();
    }

    $('chkFreezeAll').checked = freezeEndIdx >= FIXED_W.length - 1;
    $('chkFreezeAll').onchange = function () {
      applyFreezeEnd(this.checked ? (FIXED_W.length - 1) : 1, true);
    };
    $('chkSortByDue').onchange = function () { sortByDue = this.checked; applyFilter(true); };

    // 1-click Expand Project Area + Project Column Width (+/-)
    if ($('prjWLabel')) $('prjWLabel').textContent = PRJ_W + 'px';
    if ($('btnExpandProjects')) {
      $('btnExpandProjects').classList.toggle('active', expandProjects);
      $('btnExpandProjects').textContent = expandProjects ? t('btnExpandSummary') : t('btnExpandProjects');
      $('btnExpandProjects').onclick = function () {
        applyFreezeEnd(expandProjects ? (FIXED_W.length - 1) : 1, true);
      };
    }

    // Draggable blue vertical freeze divider line (like Excel Split/Freeze)
    $('mpTable').addEventListener('pointerdown', function (e) {
      var handle = e.target.closest('.fz-drag-handle');
      if (!handle) return;
      e.preventDefault();
      e.stopPropagation();
      var wrap = $('tableWrap');
      var z = parseFloat(getComputedStyle(document.body).zoom) || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      var wrapRect = wrap.getBoundingClientRect();
      var wLeft = wrapRect.left / z;
      var wTop = wrapRect.top / z;
      var wHeight = wrapRect.height / z;
      var fw = getEffectiveFixedW();
      var edges = [];
      var acc = 0;
      for (var i = 0; i < fw.length; i++) { acc += fw[i]; edges.push(acc); }

      var guide = $('fzDragGuide');
      var tip = $('fzDragTip');
      var snapped = freezeEndIdx;
      document.body.classList.add('fz-dragging');

      function updateGuide(clientX) {
        var cx = clientX / z;
        var relX = cx - wLeft;
        var bestIdx = 0, bestDist = Infinity;
        for (var j = 0; j < edges.length; j++) {
          var dist = Math.abs(relX - edges[j]);
          if (dist < bestDist) { bestDist = dist; bestIdx = j; }
        }
        snapped = bestIdx;
        var maxW = window.innerWidth / z;
        var lineX = Math.max(wLeft + 80, Math.min(maxW - 20, wLeft + edges[bestIdx]));
        guide.style.left = lineX + 'px';
        guide.style.top = wTop + 'px';
        guide.style.height = wHeight + 'px';
        guide.style.display = 'block';
        tip.textContent = t('dragFreezeTo') + ' ' + FIXED_NAMES[bestIdx] + ' (' + (bestIdx + 1) + ' ' + t('dragColsUnit') + ')';
        tip.style.left = Math.max(120, Math.min(maxW - 120, lineX)) + 'px';
        tip.style.top = Math.max(8, wTop + 8) + 'px';
        tip.style.display = 'block';
      }

      updateGuide(e.clientX);
      function onMove(ev) { updateGuide(ev.clientX); }
      function onUp() {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.classList.remove('fz-dragging');
        guide.style.display = 'none';
        tip.style.display = 'none';
        if (snapped !== freezeEndIdx) applyFreezeEnd(snapped, true);
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
    function setPrjWidth(nextW) {
      PRJ_W = nextW;
      localStorage.setItem('ksp_mp_prj_w', String(PRJ_W));
      if ($('prjWLabel')) $('prjWLabel').textContent = PRJ_W + 'px';
      render(true);
    }
    if ($('btnPrjWMinus')) {
      $('btnPrjWMinus').onclick = function () {
        var idx = PRJ_W_STEPS.findIndex(function (w) { return w >= PRJ_W; });
        if (idx < 0) idx = PRJ_W_STEPS.length - 1;
        setPrjWidth(PRJ_W_STEPS[Math.max(0, idx - 1)]);
      };
    }
    if ($('btnPrjWPlus')) {
      $('btnPrjWPlus').onclick = function () {
        var idx = PRJ_W_STEPS.findIndex(function (w) { return w > PRJ_W; });
        setPrjWidth(idx >= 0 ? PRJ_W_STEPS[idx] : PRJ_W_STEPS[PRJ_W_STEPS.length - 1]);
      };
    }

    // View tabs (Matrix vs Project Schedule Board)
    document.querySelectorAll('#viewTabs .vtab').forEach(function (b) {
      b.onclick = function () { switchView(b.dataset.view); };
    });
    $('schSearch').oninput = renderScheduleBoard;
    document.querySelectorAll('#schFilterPills [data-sf]').forEach(function (b) {
      b.onclick = function () {
        schFilter = b.dataset.sf;
        document.querySelectorAll('#schFilterPills [data-sf]').forEach(function (x) { x.classList.toggle('active', x.dataset.sf === schFilter); });
        renderScheduleBoard();
      };
    });
    $('btnCopyMissing').onclick = copyMissingDueList;
    $('btnExportSchedule').onclick = exportScheduleCSV;
    $('schTbody').onclick = function (e) {
      var ed = e.target.closest('[data-sch-edit]');
      if (ed) { openScheduleModal(+ed.dataset.schEdit); return; }
      var jp = e.target.closest('[data-sch-jump]');
      if (jp) {
        var pi = +jp.dataset.schJump, p = D.projects[pi];
        selPj = new Set([p.no]);
        quickFilter = 'not_enough';
        document.querySelectorAll('[data-qf]').forEach(function (x) { x.classList.toggle('active', x.dataset.qf === quickFilter); });
        drawProjectList();
        switchView('matrix');
        applyFilter(false);
      }
    };
    $('btnCloseSchMod').onclick = $('btnCancelSchMod').onclick = function () { $('scheduleModal').classList.add('hidden'); };
    $('btnSaveSchMod').onclick = saveScheduleModal;
    $('schInDue').onchange = function () {
      if (this.value && $('schInStatus').value === 'PENDING_DATE') $('schInStatus').value = 'CONFIRMED';
    };

    // Site switch (HCM / HAN)
    document.querySelectorAll('#siteGroup [data-site]').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.site === curSite) return;
        curSite = b.dataset.site;
        localStorage.setItem('ksp_mp_site', curSite);
        syncSiteUI();
        selSt.clear(); selPj.clear(); selDue.clear(); colF = {}; sortKey = ''; quickFilter = ''; curCat = 0;
        document.querySelectorAll('[data-qf]').forEach(function (x) { x.classList.remove('active'); });
        document.querySelectorAll('#sbCatNav [data-cat]').forEach(function (x) { x.classList.toggle('active', +x.dataset.cat === 0); });
        loadData(false);
      };
    });

    // Mode switch (Project vs CO)
    document.querySelectorAll('#modeGroup [data-mode]').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.mode === mode) return;
        mode = b.dataset.mode;
        document.querySelectorAll('#modeGroup [data-mode]').forEach(function (x) { x.classList.toggle('active', x.dataset.mode === mode); });
        var schTabLbl = document.querySelector('#viewTabs [data-view="schedule"] [data-i18n="tabSchedule"]');
        if (schTabLbl) schTabLbl.textContent = mode === 'co' ? t('tabCoBoard') : t('tabSchedule');
        selSt.clear(); selPj.clear(); selDue.clear(); colF = {}; sortKey = ''; quickFilter = ''; curCat = 0;
        loadData(false).then(function () {
          if (mode === 'co' && D) switchView('schedule');
        });
      };
    });

    // Quick filters
    document.querySelectorAll('[data-qf]').forEach(function (b) {
      b.onclick = function () {
        quickFilter = (quickFilter === b.dataset.qf) ? '' : b.dataset.qf;
        document.querySelectorAll('[data-qf]').forEach(function (x) { x.classList.toggle('active', x.dataset.qf === quickFilter); });
        render(false);
      };
    });
    $('btnClearQuick').onclick = function () {
      quickFilter = '';
      document.querySelectorAll('[data-qf]').forEach(function (x) { x.classList.remove('active'); });
      render(false);
    };

    // Categories
    document.querySelectorAll('#sbCatNav [data-cat]').forEach(function (b) {
      b.onclick = function () {
        curCat = +b.dataset.cat;
        document.querySelectorAll('#sbCatNav [data-cat]').forEach(function (x) { x.classList.toggle('active', +x.dataset.cat === curCat); });
        render(false);
      };
    });

    // Search & filter bar
    var debT = null;
    $('qSearch').oninput = function () { clearTimeout(debT); debT = setTimeout(function () { render(false); }, 160); };
    $('dqSearch').oninput = drawDueList;
    $('pqSearch').oninput = drawProjectList;

    // Due Date Tree expand/collapse, Quick Presets & Date Range Picker
    $('duList').onclick = function (e) {
      var ey = e.target.closest('[data-du-exp-y]');
      if (ey) {
        var y = ey.dataset.duExpY;
        duOpenY[y] = (duOpenY[y] === false);
        drawDueList();
        return;
      }
      var em = e.target.closest('[data-du-exp-m]');
      if (em) {
        var ym = em.dataset.duExpM;
        duOpenM[ym] = !duOpenM[ym];
        drawDueList();
      }
    };
    function applyDueRange() {
      if (!D) return;
      var f = ($('duFrom') && $('duFrom').value) || '';
      var to = ($('duTo') && $('duTo').value) || '';
      if (!f && !to) return;
      var cnt = getAllDueCounts();
      selDue.clear();
      Object.keys(cnt).forEach(function (k) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
        if ((!f || k >= f) && (!to || k <= to)) selDue.add(k);
      });
      updateFilterLabels(); drawDueList(); applyFilter(false);
    }
    if ($('duFrom')) $('duFrom').onchange = applyDueRange;
    if ($('duTo')) $('duTo').onchange = applyDueRange;
    if ($('duePresets')) {
      $('duePresets').onclick = function (e) {
        var b = e.target.closest('[data-du-pre]');
        if (!b || !D) return;
        var kind = b.dataset.duPre;
        var cnt = getAllDueCounts();
        var now = new Date();
        var pad = function (n) { return String(n).padStart(2, '0'); };
        var todayStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
        var curYM = now.getFullYear() + '-' + pad(now.getMonth() + 1);
        var nm = new Date(now.getFullYear(), now.getMonth() + 1, 1);
        var nextYM = nm.getFullYear() + '-' + pad(nm.getMonth() + 1);
        var d30 = new Date(now.getTime() + 30 * 86400000);
        var d30Str = d30.getFullYear() + '-' + pad(d30.getMonth() + 1) + '-' + pad(d30.getDate());
        selDue.clear();
        if ($('duFrom')) $('duFrom').value = '';
        if ($('duTo')) $('duTo').value = '';
        Object.keys(cnt).forEach(function (k) {
          if (kind === 'blank') { if (k === BLANK) selDue.add(k); return; }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
          if (kind === 'overdue' && k < todayStr) selDue.add(k);
          else if (kind === 'this_month' && k.slice(0, 7) === curYM) selDue.add(k);
          else if (kind === 'next_month' && k.slice(0, 7) === nextYM) selDue.add(k);
          else if (kind === 'next_30' && k >= todayStr && k <= d30Str) selDue.add(k);
        });
        updateFilterLabels(); drawDueList(); applyFilter(false);
        $('ddDue').open = false;
      };
    }
    if ($('btnDuAll')) $('btnDuAll').onclick = function () {
      Object.keys(getAllDueCounts()).forEach(function (k) { selDue.add(k); });
      updateFilterLabels(); drawDueList();
    };
    if ($('btnDuNone')) $('btnDuNone').onclick = function () {
      selDue.clear();
      if ($('duFrom')) $('duFrom').value = '';
      if ($('duTo')) $('duTo').value = '';
      updateFilterLabels(); drawDueList();
    };
    if ($('btnDuApply')) $('btnDuApply').onclick = function () {
      applyFilter(false);
      $('ddDue').open = false;
    };
    $('btnPjAll').onclick = function () { pjShown().forEach(function (p) { selPj.add(p.no); }); updateFilterLabels(); drawProjectList(); };
    $('btnPjNone').onclick = function () { pjShown().forEach(function (p) { selPj.delete(p.no); }); updateFilterLabels(); drawProjectList(); };
    $('pjGroups').onclick = function (e) {
      var b = e.target.closest('button[data-pg]');
      if (!b || !D) return;
      var members = D.projects.filter(function (p) { return pjGroupOf(p) === b.dataset.pg; });
      var all = members.every(function (p) { return selPj.has(p.no); });
      members.forEach(function (p) { all ? selPj.delete(p.no) : selPj.add(p.no); });
      updateFilterLabels(); drawProjectList();
    };
    $('btnApplyFilter').onclick = function () { applyFilter(false); };
    $('btnClearFilter').onclick = function () {
      selSt.clear(); selPj.clear(); selDue.clear(); colF = {}; sortKey = ''; sortDir = 1; quickFilter = ''; curCat = 0;
      $('qSearch').value = ''; $('dqSearch').value = ''; $('pqSearch').value = '';
      if ($('duFrom')) $('duFrom').value = '';
      if ($('duTo')) $('duTo').value = '';
      document.querySelectorAll('[data-qf]').forEach(function (x) { x.classList.remove('active'); });
      document.querySelectorAll('#sbCatNav [data-cat]').forEach(function (x) { x.classList.toggle('active', +x.dataset.cat === 0); });
      tkFromData(); drawDueList(); drawProjectList(); applyFilter(false);
    };
    $('btnResetAll').onclick = function () {
      applyFreezeEnd(FIXED_W.length - 1, true);
      $('btnClearFilter').click();
    };

    document.addEventListener('change', function (e) {
      var ds = e.target.dataset;
      if (!ds) return;
      if (ds.st !== undefined) { e.target.checked ? selSt.add(ds.st) : selSt.delete(ds.st); updateFilterLabels(); }
      if (ds.pj !== undefined) { e.target.checked ? selPj.add(ds.pj) : selPj.delete(ds.pj); updateFilterLabels(); }
      if (ds.du !== undefined) { e.target.checked ? selDue.add(ds.du) : selDue.delete(ds.du); updateFilterLabels(); drawDueList(); }
      if (ds.duY !== undefined) {
        var yPref = ds.duY + '-';
        Object.keys(getAllDueCounts()).forEach(function (k) {
          if (k.indexOf(yPref) === 0) e.target.checked ? selDue.add(k) : selDue.delete(k);
        });
        updateFilterLabels(); drawDueList();
      }
      if (ds.duM !== undefined) {
        var mPref = ds.duM + '-';
        Object.keys(getAllDueCounts()).forEach(function (k) {
          if (k.indexOf(mPref) === 0) e.target.checked ? selDue.add(k) : selDue.delete(k);
        });
        updateFilterLabels(); drawDueList();
      }
    });

    // Virtual scroll
    var rafId = 0;
    $('tableWrap').addEventListener('scroll', function () {
      hideTip(); closeCF(); closeTkp();
      if (!rafId) rafId = requestAnimationFrame(function () { rafId = 0; paint(); });
    });
    window.addEventListener('resize', function () { lastRange = ''; paint(); });

    // Table clicks: Column filter, Project sort, Task picker, Due Date, Bulk note, Item note, Cell note, PO/PR/Job tip
    $('mpTable').addEventListener('click', function (e) {
      var fb = e.target.closest('.fb[data-col]');
      if (fb) { e.stopPropagation(); openCF(fb.dataset.col, fb); return; }

      var ps = e.target.closest('.psb[data-ps]');
      if (ps) {
        e.stopPropagation();
        var pk = 'P' + ps.dataset.ps;
        if (sortKey !== pk) { sortKey = pk; sortDir = -1; }
        else if (sortDir === -1) { sortDir = 1; }
        else { sortKey = ''; sortDir = 1; }
        render(false); return;
      }

      var tkb = e.target.closest('.tkb[data-p]');
      if (tkb) { e.stopPropagation(); openTkp(+tkb.dataset.p, tkb); return; }

      var due = e.target.closest('.due[data-p]');
      if (due && mode === 'project') {
        openScheduleModal(+due.dataset.p);
        return;
      }

      var bnb = e.target.closest('.bnb[data-p]');
      if (bnb) {
        var pi2 = +bnb.dataset.p, p2 = D.projects[pi2];
        var codes = disp.filter(function (d) { return d.r && qv(d.r.it, pi2) > 0; }).map(function (d) { return d.r.it.c; });
        if (!codes.length) { setStatus('No shown items with qty > 0 in ' + p2.no); return; }
        openEditor({
          title: '📝 Bulk Note — ' + p2.no + ' (' + codes.length + ' items)', value: '', multiline: true, allowDelete: false, x: e.clientX, y: e.clientY,
          save: async function (val) {
            if (!val) throw new Error('Please type a note');
            var ov = !!($('bnOv') && $('bnOv').checked);
            if (authMode === 'auth' && session) {
              var res = await KSPAuth.call('mpSaveBulkCellNotes', { token: session.token, site: curSite, project: D.pre + p2.no, items: codes, note: val, overwrite: ov });
              if (!res.ok) throw new Error(res.error);
            } else {
              var ann = loadLocalAnn(); ann.cellNotes = ann.cellNotes || {};
              var pk = key(D.pre + p2.no); ann.cellNotes[pk] = ann.cellNotes[pk] || {};
              codes.forEach(function (c) { if (ov || !ann.cellNotes[pk][key(c)]) ann.cellNotes[pk][key(c)] = val; });
              saveLocalAnn(ann);
            }
            var map = {}; D.items.forEach(function (it) { map[key(it.c)] = it; });
            codes.forEach(function (c) {
              var it = map[key(c)];
              if (it) { it.cn = it.cn || {}; if (ov || !it.cn[pi2]) it.cn[pi2] = val; }
            });
            lastRange = ''; paint();
          }
        });
        $('edContent').insertAdjacentHTML('beforeend', '<label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;color:var(--muted)"><input type="checkbox" id="bnOv"> Overwrite existing notes</label>');
        return;
      }

      var tipTd = e.target.closest('td[data-tip]');
      if (tipTd) {
        if (tipTd === tipCell && $('tipBox').style.display === 'block') hideTip();
        else openTip(tipTd);
        return;
      }

      var itemTd = e.target.closest('td.item[data-i]');
      if (itemTd) {
        var idx = +itemTd.dataset.i, it = D.items[idx];
        openEditor({
          title: '💬 Item Note: ' + it.c, value: it.n, multiline: true, allowDelete: true, x: e.clientX, y: e.clientY,
          save: async function (val) {
            if (authMode === 'auth' && session) {
              var res = await KSPAuth.call('mpSaveItemNote', { token: session.token, site: curSite, item: it.c, note: val });
              if (!res.ok) throw new Error(res.error);
            } else {
              var ann = loadLocalAnn(); ann.itemNotes = ann.itemNotes || {};
              if (val) ann.itemNotes[key(it.c)] = val; else delete ann.itemNotes[key(it.c)];
              saveLocalAnn(ann);
            }
            it.n = val; it._s = norm(it.c + ' ' + it.d + ' ' + it.n);
            lastRange = ''; paint();
          }
        });
        return;
      }

      var pcTd = e.target.closest('td.pc[data-i]');
      if (pcTd) {
        var idx2 = +pcTd.dataset.i, pi3 = +pcTd.dataset.p, it2 = D.items[idx2], p3 = D.projects[pi3];
        openEditor({
          title: '📝 Cell Note: ' + p3.no + ' / ' + it2.c, value: (it2.cn && it2.cn[pi3]) || '', multiline: true, allowDelete: true, x: e.clientX, y: e.clientY,
          save: async function (val) {
            if (authMode === 'auth' && session) {
              var res = await KSPAuth.call('mpSaveCellNote', { token: session.token, site: curSite, project: D.pre + p3.no, item: it2.c, note: val });
              if (!res.ok) throw new Error(res.error);
            } else {
              var ann = loadLocalAnn(); ann.cellNotes = ann.cellNotes || {};
              var pk = key(D.pre + p3.no); ann.cellNotes[pk] = ann.cellNotes[pk] || {};
              if (val) ann.cellNotes[pk][key(it2.c)] = val; else delete ann.cellNotes[pk][key(it2.c)];
              saveLocalAnn(ann);
            }
            it2.cn = it2.cn || {};
            if (val) it2.cn[pi3] = val; else delete it2.cn[pi3];
            lastRange = ''; paint();
          }
        });
      }
    });

    // Editor buttons
    $('edSaveBtn').onclick = function () { doEdSave(false); };
    $('edDelBtn').onclick = function () { doEdSave(true); };
    $('edCancelBtn').onclick = closeEditor;

    // Doc comment auto-save in tipBox
    $('tipBox').addEventListener('focusout', function (e) {
      if (e.target.classList && e.target.classList.contains('dc')) saveDocComment(e.target);
    });
    $('tipBox').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('dc')) { e.preventDefault(); saveDocComment(e.target); }
      if (e.key === 'Escape') hideTip();
    });

    // Column filter popup events
    $('cfBox').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-a]');
      if (!b || !cfSt || b.disabled) return;
      var a = b.dataset.a, k = cfSt.k;
      if (a === 'asc' || a === 'desc') { sortKey = k; sortDir = a === 'asc' ? 1 : -1; closeCF(); render(false); }
      else if (a === 'nosort') { sortKey = ''; sortDir = 1; closeCF(); render(false); }
      else if (a === 'apply') applyCF();
      else if (a === 'clearf') { delete colF[k]; closeCF(); render(false); }
      else if (a === 'close') closeCF();
      else if (a === 'all') { cfSt.vals.forEach(function (x) { cfSt.sel.add(x.v); }); drawCFList(); }
      else if (a === 'none') { cfSt.sel.clear(); drawCFList(); }
    });
    $('cfBox').addEventListener('change', function (e) {
      if (!cfSt) return;
      if (e.target.dataset && e.target.dataset.vi !== undefined) {
        var v = cfSt.vals[+e.target.dataset.vi].v;
        e.target.checked ? cfSt.sel.add(v) : cfSt.sel.delete(v);
      }
      if (e.target.id === 'cfOp') $('cfB').style.display = e.target.value === 'bt' ? '' : 'none';
    });
    $('cfBox').addEventListener('input', function (e) { if (e.target.id === 'cfS') drawCFList(); });

    // Task picker popup events
    $('tkpBox').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-a]');
      if (!b || !tkSt) return;
      var a = b.dataset.a;
      if (a === 'apply') applyTkp();
      else if (a === 'clear') { tkSt.sel.clear(); tkSt.pct = {}; applyTkp(); }
      else if (a === 'close') closeTkp();
      else if (a === 'all') { tkSt.list.forEach(function (x) { tkSt.sel.add(x.n); }); drawTkList(); }
      else if (a === 'none') { tkSt.sel.clear(); drawTkList(); }
    });
    $('tkpBox').addEventListener('change', function (e) {
      if (tkSt && e.target.dataset && e.target.dataset.tkn !== undefined) {
        e.target.checked ? tkSt.sel.add(e.target.dataset.tkn) : tkSt.sel.delete(e.target.dataset.tkn);
      }
    });
    $('tkpBox').addEventListener('input', function (e) {
      if (e.target.id === 'tkS') drawTkList();
      if (tkSt && e.target.dataset && e.target.dataset.tkp !== undefined) tkSt.pct[e.target.dataset.tkp] = e.target.value;
    });

    // Click outside popups closes them
    document.addEventListener('mousedown', function (e) {
      if (!e.target.closest('.dd')) document.querySelectorAll('.dd').forEach(function (d) { d.open = false; });
      if (tipCell && !e.target.closest('#tipBox') && !e.target.closest('td[data-tip]')) hideTip();
      if (cfSt && !e.target.closest('#cfBox') && !e.target.closest('.fb[data-col]')) closeCF();
      if (tkSt && !e.target.closest('#tkpBox') && !e.target.closest('.tkb[data-p]')) closeTkp();
      if (edState && !e.target.closest('#edBox') && !e.target.closest('td.item') && !e.target.closest('td.pc') && !e.target.closest('.due') && !e.target.closest('.bnb')) closeEditor();
    });

    // Import & Sync Modal
    $('btnOpenImport').onclick = function () {
      importFileMap = {}; builtImportSnap = null;
      $('impProgress').classList.add('hidden');
      $('impSiteWarn').classList.add('hidden');
      $('btnLoadLocalOnly').disabled = true; $('btnPublishCloud').disabled = true;
      renderImportSlots();
      $('importModal').classList.remove('hidden');
    };
    $('btnCloseImport').onclick = $('btnCancelImport').onclick = function () { $('importModal').classList.add('hidden'); };
    $('btnRefreshCloud').onclick = function () { loadData(true); };
    $('inFolder').onchange = function () { handleIncomingFiles(this.files); this.value = ''; };
    $('inFiles').onchange = function () { handleIncomingFiles(this.files); this.value = ''; };

    var dz = $('dropZone');
    dz.ondragover = function (e) { e.preventDefault(); dz.classList.add('over'); };
    dz.ondragleave = function () { dz.classList.remove('over'); };
    dz.ondrop = function (e) { e.preventDefault(); dz.classList.remove('over'); handleIncomingFiles(e.dataTransfer.files); };

    $('btnLoadLocalOnly').onclick = async function () {
      if (!builtImportSnap) return;
      await KSP_MP_PARSER.idbSet('snapshot_' + curSite + '_project', builtImportSnap);
      if (builtImportSnap.coSnap) {
        await KSP_MP_PARSER.idbSet('snapshot_' + curSite + '_co', builtImportSnap.coSnap);
      }
      var targetSnap = (mode === 'co' && builtImportSnap.coSnap) ? builtImportSnap.coSnap : builtImportSnap;
      if (mode === 'co' && !builtImportSnap.coSnap) mode = 'project';
      $('importModal').classList.add('hidden');
      D = mergeAnnotations(targetSnap, loadLocalAnn());
      updateSyncBox(D, '💻 Local Imported CSV [' + curSite + ']');
      initAfterLoad();
      if (mode === 'co') switchView('schedule');
    };
    $('btnPublishCloud').onclick = async function () {
      if (!builtImportSnap || !session) return;
      if (checkImportSiteMismatch()) return;
      var prog = $('impProgress');
      prog.textContent = '☁️ Uploading compact snapshot [' + curSite + '] to Google Drive...';
      $('btnPublishCloud').disabled = true;
      try {
        var res = await KSPAuth.call('mpSaveSnapshot', { token: session.token, site: curSite, mode: 'project', snapshot: builtImportSnap });
        if (!res.ok) throw new Error(res.error);
        builtImportSnap.uploadedAt = res.uploadedAt;
        builtImportSnap.uploadedBy = res.uploadedBy;
        await KSP_MP_PARSER.idbSet('snapshot_' + curSite + '_project', builtImportSnap);

        if (builtImportSnap.coSnap) {
          prog.textContent = '☁️ Uploading CO snapshot [' + curSite + '] to Google Drive...';
          var resCo = await KSPAuth.call('mpSaveSnapshot', { token: session.token, site: curSite, mode: 'co', snapshot: builtImportSnap.coSnap });
          if (resCo && resCo.ok) {
            builtImportSnap.coSnap.uploadedAt = resCo.uploadedAt;
            builtImportSnap.coSnap.uploadedBy = resCo.uploadedBy;
          }
          await KSP_MP_PARSER.idbSet('snapshot_' + curSite + '_co', builtImportSnap.coSnap);
        }
        $('importModal').classList.add('hidden');
        loadData(true);
      } catch (e) {
        prog.textContent = '❌ Cloud upload failed: ' + e.message;
        $('btnPublishCloud').disabled = false;
      }
    };

    // Exports & Print
    $('btnExportShortage').onclick = function () { exportCSV(false); };
    $('btnExportMatrix').onclick = function () { exportCSV(true); };
    $('btnPrintPdf').onclick = printReport;
  }

  /* ---------------- Boot ---------------- */
  document.addEventListener('DOMContentLoaded', function () {
    if (!initAuth()) return;
    applyCompany(curCompany);
    applyLang(curLang);
    bindEvents();
    loadData(false);
  });
})();
