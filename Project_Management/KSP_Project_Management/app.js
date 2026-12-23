/* KSP Project Management — Overview, Gantt Chart (Planned vs Actual + Sub-Steps + History), Project Items Tracker */
(function () {
  'use strict';

  var APP_ID = 'project_management';
  var LOGIN_PAGE = '../../index.html';
  var LANG_KEY = 'ksp_portal_lang_v1';
  var SITE_KEY = 'ksp_pm_site_v1';
  var PROJ_KEY = 'ksp_pm_last_proj_v1';
  var MON_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DW = { day: 26, week: 10, month: 3.5 };

  var S = {
    mode: 'open',
    session: null,
    lang: 'th',
    site: 'HCM',
    canEdit: true,
    view: 'overview',
    snapshot: null,
    schedules: {},
    dueDates: {},
    cellNotes: {},
    docComments: {},
    ganttDates: {},
    ganttSteps: {},
    projects: [],
    projByKey: {},
    selectedProjKey: '',
    // Overview filters
    qf: 'all',
    ovSearch: '',
    ovStatus: '',
    ovMat: '',
    ovSort: 'due',
    // Gantt state
    gScale: 'day',
    gShow: 'both',
    gDatesCol: window.innerWidth >= 1280,
    gTaskSt: '',
    gTaskQ: '',
    gOpenSteps: {},
    gCur: null,
    // Items state
    itTask: '',
    itStatus: '',
    itSearch: '',
    itGroup: true,
    // Active modals
    editTaskIdx: -1,
    editStepCtx: null,
    editNoteCtx: null,
    editDocCtx: null,
    saving: false
  };

  function $(id) { return document.getElementById(id); }
  function key(v) { return String(v === null || v === undefined ? '' : v).trim().toLowerCase(); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function numFmt(n) {
    if (n === null || n === undefined || n === '') return '—';
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  function t(k) {
    var d = (window.PM_I18N && window.PM_I18N[S.lang]) || (window.PM_I18N && window.PM_I18N.th) || {};
    return d[k] !== undefined ? d[k] : ((window.PM_I18N && window.PM_I18N.th && window.PM_I18N.th[k]) || k);
  }
  function natCmp(a, b) {
    var x = String(a || '').match(/(\d+|\D+)/g) || [];
    var y = String(b || '').match(/(\d+|\D+)/g) || [];
    var n = Math.min(x.length, y.length);
    for (var i = 0; i < n; i++) {
      if (x[i] === y[i]) continue;
      if (/^\d+$/.test(x[i]) && /^\d+$/.test(y[i])) return Number(x[i]) - Number(y[i]);
      return x[i] < y[i] ? -1 : 1;
    }
    return x.length - y.length;
  }

  /* ===== Date helpers (UTC day index) ===== */
  function toDay(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return null;
    var p = s.split('-');
    return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
  }
  function fromDay(n) {
    var d = new Date(n * 86400000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
  }
  function dayStr(n) {
    var o = fromDay(n);
    return o.y + '-' + String(o.m + 1).padStart(2, '0') + '-' + String(o.d).padStart(2, '0');
  }
  function todayDay() {
    var d = new Date();
    return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }
  function wd(n) { return (((n + 3) % 7) + 7) % 7; } // 0=Mon..6=Sun
  function pluralDays(n) { return n + ' ' + (n === 1 ? t('day') : t('days')); }

  function toast(msg, isErr) {
    var el = $('toast');
    el.textContent = msg;
    el.className = isErr ? 'err' : '';
    el.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.style.display = 'none'; }, 3200);
  }

  function setLoading(on, msg) {
    $('loadingBar').classList.toggle('hidden', !on);
    if (msg) $('loadingText').textContent = msg;
  }

  async function api(action, payload) {
    if (S.mode !== 'auth' || !window.KSPAuth) {
      return { ok: false, error: 'NO_API' };
    }
    var res = await window.KSPAuth.call(action, Object.assign({ token: S.session.token, site: S.site }, payload || {}));
    if (!res.ok && res.error === 'UNAUTHORIZED') {
      await window.KSPAuth.logout();
      location.replace(LOGIN_PAGE);
    }
    return res;
  }

  /* ===== Language ===== */
  function applyLang(lang) {
    S.lang = (window.PM_I18N && window.PM_I18N[lang]) ? lang : 'th';
    try { localStorage.setItem(LANG_KEY, S.lang); } catch (e) {}
    document.documentElement.lang = S.lang;
    document.querySelectorAll('.lang-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.lang === S.lang);
    });
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
      el.placeholder = t(el.dataset.i18nPh);
    });
    updateTopBadges();
    renderAll();
  }

  /* ===== Build Project Models from Snapshot + Gantt Data ===== */
  function itemMatStatus(remain, stock, po, pr, w) {
    if (remain <= 1e-9) return 'issued';
    if (stock >= remain - 1e-9) return 'ready';
    if (stock + po + pr + w >= remain - 1e-9) return 'wait';
    return 'shortage';
  }

  function taskStatus(d, today) {
    var ps = toDay(d.ps), pe = toDay(d.pe), as = toDay(d.as), ae = toDay(d.ae);
    var pend = pe !== null ? pe : ps;
    if (ae !== null) {
      return (pend !== null && ae > pend)
        ? { k: 'dlate', l: t('stBadgeDlate') }
        : { k: 'done', l: t('stBadgeDone') };
    }
    if (as !== null) {
      return (pend !== null && today > pend)
        ? { k: 'over', l: t('stBadgeOver') }
        : { k: 'run', l: t('stBadgeRun') };
    }
    if (pend !== null) {
      return today > pend
        ? { k: 'over', l: t('stBadgeOver') }
        : { k: 'plan', l: t('stBadgePlan') };
    }
    return { k: 'none', l: t('stBadgeNone') };
  }

  function rebuildModels() {
    S.projects = [];
    S.projByKey = {};
    var snap = S.snapshot;
    if (!snap || !Array.isArray(snap.projects)) return;

    var snapTasks = Array.isArray(snap.tasks) ? snap.tasks : [];
    var snapItems = Array.isArray(snap.items) ? snap.items : [];
    var today = todayDay();

    // Initialize project buckets
    var byIdx = snap.projects.map(function (p, idx) {
      var pk = key(p.no);
      var sch = S.schedules[pk] || null;
      var due = (sch && sch.due_date) || S.dueDates[pk] || p.due || '';
      var obj = {
        idx: idx,
        no: p.no,
        pk: pk,
        desc: p.desc || '',
        cust: p.cust || '',
        status: p.status || 'Active',
        planStatus: (sch && sch.plan_status) || '',
        priority: (sch && sch.priority) || '',
        due: due,
        taskNames: p.tn || {},
        tasksMap: {},
        tasks: [],
        allItems: [],
        // KPIs
        taskCount: 0,
        doneCount: 0,
        overCount: 0,
        runCount: 0,
        planCount: 0,
        progressPct: 0,
        matShortage: 0,
        matWait: 0,
        matReady: 0,
        matIssued: 0
      };
      S.projects.push(obj);
      S.projByKey[pk] = obj;
      return obj;
    });

    // Distribute items into projects & tasks
    for (var i = 0; i < snapItems.length; i++) {
      var it = snapItems[i];
      var hasTqi = it.tqi && typeof it.tqi === 'object' && Object.keys(it.tqi).length > 0;
      var hasTq = it.tq && typeof it.tq === 'object' && Object.keys(it.tq).length > 0;

      if (hasTqi || hasTq) {
        var srcMap = hasTqi ? it.tqi : it.tq;
        var tKeys = Object.keys(srcMap);
        for (var ti = 0; ti < tKeys.length; ti++) {
          var tIdx = tKeys[ti];
          var tName = snapTasks[tIdx] || ('Task ' + tIdx);
          var pMap = srcMap[tIdx];
          var pKeys = Object.keys(pMap);
          for (var j = 0; j < pKeys.length; j++) {
            var pi = +pKeys[j];
            var proj = byIdx[pi];
            if (!proj) continue;
            var qty = null, iss = null, rem = 0;
            if (hasTqi) {
              var pair = pMap[pKeys[j]];
              qty = Number(pair[0] || 0);
              iss = Number(pair[1] || 0);
              rem = Math.max(0, Math.round((qty - iss) * 1000) / 1000);
            } else {
              rem = Number(pMap[pKeys[j]] || 0);
            }
            addProjectTaskItem(proj, tName, it, qty, iss, rem);
          }
        }
      } else {
        // Fallback: no task breakdown in snapshot
        var hasQi = it.qi && typeof it.qi === 'object' && Object.keys(it.qi).length > 0;
        var qSrc = hasQi ? it.qi : (it.q || {});
        var qKeys = Object.keys(qSrc);
        for (var qk = 0; qk < qKeys.length; qk++) {
          var pi2 = +qKeys[qk];
          var proj2 = byIdx[pi2];
          if (!proj2) continue;
          var qty2 = null, iss2 = null, rem2 = 0;
          if (hasQi) {
            var pair2 = qSrc[qKeys[qk]];
            qty2 = Number(pair2[0] || 0);
            iss2 = Number(pair2[1] || 0);
            rem2 = Math.max(0, Math.round((qty2 - iss2) * 1000) / 1000);
          } else {
            rem2 = Number(qSrc[qKeys[qk]] || 0);
          }
          addProjectTaskItem(proj2, 'General', it, qty2, iss2, rem2);
        }
      }
    }

    // Finalize tasks, attach Gantt dates/steps & calculate KPIs
    S.projects.forEach(function (proj) {
      var pDates = S.ganttDates[proj.pk] || {};
      var pSteps = S.ganttSteps[proj.pk] || {};
      proj.tasks = Object.keys(proj.tasksMap).map(function (tk) {
        var tObj = proj.tasksMap[tk];
        var d = pDates[tk] || { ps: '', pe: '', as: '', ae: '' };
        tObj.d = { ps: d.ps || '', pe: d.pe || '', as: d.as || '', ae: d.ae || '' };
        tObj.steps = (pSteps[tk] || []).slice();
        tObj.seq = tk;
        tObj.desc = (proj.taskNames && proj.taskNames[tk]) || '';
        tObj.name = tObj.desc ? (tk + ' — ' + tObj.desc) : tk;
        return tObj;
      }).sort(function (a, b) { return natCmp(a.seq, b.seq); });

      var done = 0, over = 0, run = 0, plan = 0;
      proj.tasks.forEach(function (tk) {
        var st = taskStatus(tk.d, today);
        if (st.k === 'done' || st.k === 'dlate') done++;
        else if (st.k === 'over') over++;
        else if (st.k === 'run') run++;
        else if (st.k === 'plan') plan++;
      });
      proj.taskCount = proj.tasks.length;
      proj.doneCount = done;
      proj.overCount = over;
      proj.runCount = run;
      proj.planCount = plan;
      proj.progressPct = proj.taskCount ? Math.round((done * 100) / proj.taskCount) : 0;

      // Material readiness summary (unique items per project)
      var seenIt = {};
      proj.allItems.forEach(function (row) {
        var ik = key(row.item);
        if (seenIt[ik]) return;
        seenIt[ik] = true;
        if (row.matSt === 'shortage') proj.matShortage++;
        else if (row.matSt === 'wait') proj.matWait++;
        else if (row.matSt === 'ready') proj.matReady++;
        else proj.matIssued++;
      });
    });

    // Update datalist for Gantt project input
    $('gProjDatalist').innerHTML = S.projects.map(function (p) {
      return '<option value="' + esc(p.no) + '" label="' + esc((p.status ? p.status + ' · ' : '') + p.desc) + '"></option>';
    }).join('');
  }

  function addProjectTaskItem(proj, taskName, it, qty, iss, rem) {
    var tk = String(taskName || '(blank)').trim();
    var tDesc = (proj.taskNames && proj.taskNames[tk]) || '';
    var tLabel = tDesc ? (tk + ' — ' + tDesc) : tk;
    var tObj = proj.tasksMap[tk];
    if (!tObj) {
      tObj = proj.tasksMap[tk] = { k: tk, seq: tk, desc: tDesc, name: tLabel, items: [], d: { ps: '', pe: '', as: '', ae: '' }, steps: [] };
    }
    var st = itemMatStatus(rem, it.s || 0, it.po || 0, it.pr || 0, it.w || 0);
    var rec = {
      task: tk,
      taskLabel: tLabel,
      item: it.c,
      ik: key(it.c),
      desc: it.d || '',
      um: it.u || '',
      qty: qty,
      issued: iss,
      remain: rem,
      stock: it.s || 0,
      po: it.po || 0,
      pr: it.pr || 0,
      w: it.w || 0,
      pol: it.pol || [],
      prl: it.prl || [],
      jbl: it.jbl || [],
      matSt: st
    };
    tObj.items.push(rec);
    proj.allItems.push(rec);
  }

  /* ===== Load Data from Cloud (with IndexedDB fallback) ===== */
  async function loadSiteData(site) {
    S.site = site === 'HAN' ? 'HAN' : 'HCM';
    try { localStorage.setItem(SITE_KEY, S.site); } catch (e) {}
    document.querySelectorAll('#siteGroup .seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.site === S.site);
    });
    updateTopBadges();
    setLoading(true, t('loadingCloud') + ' (' + S.site + ')');

    var loadedFromCloud = false;
    if (S.mode === 'auth') {
      try {
        var r = await api('pmGetOverview', { site: S.site });
        if (r && r.ok) {
          S.canEdit = !!r.can_edit;
          S.snapshot = r.snapshot || null;
          S.schedules = r.schedules || {};
          S.dueDates = r.dueDates || {};
          S.cellNotes = r.cellNotes || {};
          S.docComments = r.docComments || {};
          S.ganttDates = r.ganttDates || {};
          S.ganttSteps = r.ganttSteps || {};
          loadedFromCloud = true;
          if (S.snapshot && window.KSP_MP_PARSER && window.KSP_MP_PARSER.idbSet) {
            window.KSP_MP_PARSER.idbSet('ksp_mp_snap_' + S.site + '_project', S.snapshot);
          }
        } else if (r && r.error) {
          toast('Cloud error: ' + r.error, true);
        }
      } catch (e) {
        toast('Network error loading cloud data', true);
      }
    }

    if (!loadedFromCloud && window.KSP_MP_PARSER && window.KSP_MP_PARSER.idbGet) {
      var cached = await window.KSP_MP_PARSER.idbGet('ksp_mp_snap_' + S.site + '_project');
      if (cached) {
        S.snapshot = cached;
        S.canEdit = true;
      }
    }

    setLoading(false);
    rebuildModels();

    // Restore last selected project if still exists in this site
    if (S.selectedProjKey && !S.projByKey[S.selectedProjKey]) {
      S.selectedProjKey = '';
    }
    if (!S.selectedProjKey) {
      try {
        var lastP = key(localStorage.getItem(PROJ_KEY + '_' + S.site) || '');
        if (lastP && S.projByKey[lastP]) S.selectedProjKey = lastP;
      } catch (e) {}
    }

    updateSyncBox();
    updateTopBadges();
    renderAll();
  }

  function updateSyncBox() {
    var box = $('syncStatusBox');
    if (!S.snapshot) {
      box.innerHTML = '<span style="color:var(--amber)">⚠️ ' + esc(t('noSnapshot')) + '</span>';
      return;
    }
    var ts = S.snapshot.uploadedAt || S.snapshot.generatedAt || '—';
    var by = S.snapshot.uploadedBy || S.snapshot.source || '';
    box.innerHTML = '<b>ERP Snapshot (' + esc(S.site) + ')</b><br>' +
      esc(ts) + (by ? ' · ' + esc(by) : '') + '<br>' +
      'Projects: <b>' + S.projects.length + '</b> · Items: <b>' + (S.snapshot.items ? S.snapshot.items.length : 0) + '</b>';
  }

  function updateTopBadges() {
    $('topSiteBadge').textContent = '🏭 ' + S.site;
    var p = S.projByKey[S.selectedProjKey];
    var pb = $('topProjBadge');
    if (p) {
      pb.textContent = p.no;
      pb.classList.remove('hidden');
    } else {
      pb.classList.add('hidden');
    }
    var perm = $('topPermBadge');
    if (!S.canEdit) {
      perm.textContent = t('readOnlyBadge');
      perm.classList.remove('hidden');
    } else {
      perm.classList.add('hidden');
    }
  }

  function setView(v) {
    S.view = v;
    document.querySelectorAll('#viewTabs .vtab').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === v);
    });
    $('viewOverview').classList.toggle('hidden', v !== 'overview');
    $('viewGantt').classList.toggle('hidden', v !== 'gantt');
    $('viewItems').classList.toggle('hidden', v !== 'items');
    if (v === 'overview') renderOverview();
    else if (v === 'gantt') renderGantt('reset');
    else if (v === 'items') renderItems();
  }

  function selectProject(pno, targetView) {
    var pk = key(pno);
    if (!S.projByKey[pk]) {
      toast('Project not found: ' + pno, true);
      return;
    }
    S.selectedProjKey = pk;
    S.itTask = '';
    try { localStorage.setItem(PROJ_KEY + '_' + S.site, pk); } catch (e) {}
    $('gProjInput').value = S.projByKey[pk].no;
    updateTopBadges();
    renderSidebarProjects();
    setView(targetView || (S.view === 'overview' ? 'gantt' : S.view));
  }

  function renderAll() {
    updateSidebarCounts();
    renderSidebarProjects();
    if (S.view === 'overview') renderOverview();
    else if (S.view === 'gantt') renderGantt('keep');
    else if (S.view === 'items') renderItems();
  }

  /* ===== Sidebar Counts & Quick Project Switcher ===== */
  function updateSidebarCounts() {
    var total = S.projects.length, over = 0, sh = 0, wp = 0, rd = 0, run = 0;
    S.projects.forEach(function (p) {
      if (p.overCount > 0) over++;
      if (p.matShortage > 0) sh++;
      if (p.matWait > 0) wp++;
      if (p.matShortage === 0 && p.matWait === 0) rd++;
      if (p.runCount > 0) run++;
    });
    $('cntAll').textContent = total;
    $('cntOverdue').textContent = over;
    $('cntShortage').textContent = sh;
    $('cntWaitPo').textContent = wp;
    $('cntReady').textContent = rd;
    $('cntRunning').textContent = run;
    $('cntOverdue').parentElement.classList.toggle('has-items', over > 0);
    $('cntShortage').parentElement.classList.toggle('has-items', sh > 0);
    $('cntWaitPo').parentElement.classList.toggle('has-items', wp > 0);
    $('cntReady').parentElement.classList.toggle('has-items', rd > 0);
  }

  function renderSidebarProjects() {
    var q = ($('sbProjSearch').value || '').trim().toLowerCase();
    var list = S.projects.filter(function (p) {
      if (!q) return true;
      return (p.no + ' ' + p.desc + ' ' + p.cust).toLowerCase().indexOf(q) >= 0;
    });
    $('sbProjCount').textContent = list.length;
    $('sbProjList').innerHTML = list.slice(0, 120).map(function (p) {
      var act = p.pk === S.selectedProjKey ? ' active' : '';
      return '<button type="button" class="sb-proj-item' + act + '" data-pno="' + esc(p.no) + '">' +
        '<div style="min-width:0"><span class="p-no">' + esc(p.no) + '</span>' +
        '<span class="p-desc">' + esc(p.desc || p.cust || '—') + '</span></div>' +
        '<span class="p-pct">' + p.progressPct + '%</span></button>';
    }).join('');
  }

  /* ===== VIEW 1: PROJECT OVERVIEW ===== */
  function renderOverview() {
    var total = S.projects.length, run = 0, over = 0, sh = 0, sumPct = 0;
    S.projects.forEach(function (p) {
      if (p.runCount > 0) run++;
      if (p.overCount > 0) over++;
      if (p.matShortage > 0) sh++;
      sumPct += p.progressPct;
    });
    var avgPct = total ? Math.round(sumPct / total) : 0;

    $('ovKpiStrip').innerHTML =
      '<div class="kpi-card"><span class="k-lbl">' + esc(t('kpiTotalProj')) + '</span><span class="k-val">' + total + '</span></div>' +
      '<div class="kpi-card k-accent"><span class="k-lbl">' + esc(t('kpiInProg')) + '</span><span class="k-val">' + run + '</span></div>' +
      '<div class="kpi-card k-red"><span class="k-lbl">' + esc(t('kpiOverdue')) + '</span><span class="k-val">' + over + '</span></div>' +
      '<div class="kpi-card k-amber"><span class="k-lbl">' + esc(t('kpiShortage')) + '</span><span class="k-val">' + sh + '</span></div>' +
      '<div class="kpi-card k-green"><span class="k-lbl">' + esc(t('kpiAvgProg')) + '</span><span class="k-val">' + avgPct + '%</span></div>';

    var q = S.ovSearch.trim().toLowerCase();
    var list = S.projects.filter(function (p) {
      if (S.qf === 'overdue' && p.overCount === 0) return false;
      if (S.qf === 'shortage' && p.matShortage === 0) return false;
      if (S.qf === 'wait_po' && p.matWait === 0) return false;
      if (S.qf === 'ready' && (p.matShortage > 0 || p.matWait > 0)) return false;
      if (S.qf === 'running' && p.runCount === 0) return false;
      if (S.ovStatus && p.status.toLowerCase() !== S.ovStatus.toLowerCase()) return false;
      if (S.ovMat === 'shortage' && p.matShortage === 0) return false;
      if (S.ovMat === 'wait' && p.matWait === 0) return false;
      if (S.ovMat === 'ready' && (p.matShortage > 0 || p.matWait > 0)) return false;
      if (q && (p.no + ' ' + p.desc + ' ' + p.cust).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });

    list.sort(function (a, b) {
      if (S.ovSort === 'no') return natCmp(a.no, b.no);
      if (S.ovSort === 'shortage') return (b.matShortage - a.matShortage) || natCmp(a.no, b.no);
      if (S.ovSort === 'progress') return (b.progressPct - a.progressPct) || natCmp(a.no, b.no);
      // default: due date
      var da = a.due || '9999-12-31', db = b.due || '9999-12-31';
      return da < db ? -1 : (da > db ? 1 : natCmp(a.no, b.no));
    });

    $('ovCount').textContent = list.length + ' / ' + S.projects.length;
    if (!S.snapshot) {
      $('ovTbody').innerHTML = '<tr><td colspan="7" style="text-align:center;padding:32px;color:var(--muted)">' + esc(t('noSnapshot')) + '</td></tr>';
      return;
    }
    if (!list.length) {
      $('ovTbody').innerHTML = '<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--muted)">—</td></tr>';
      return;
    }

    var todayStr = dayStr(todayDay());
    $('ovTbody').innerHTML = list.map(function (p) {
      var stCls = p.status.toLowerCase() === 'active' ? 'b-green' : 'b-slate';
      var dueOver = p.due && p.due < todayStr && p.progressPct < 100;
      var matHtml = '';
      if (p.matShortage > 0) matHtml += '<span class="badge b-red">🔴 ' + esc(t('matShortage')) + ' ' + p.matShortage + '</span>';
      if (p.matWait > 0) matHtml += '<span class="badge b-amber">📦 ' + esc(t('matWait')) + ' ' + p.matWait + '</span>';
      if (p.matReady > 0) matHtml += '<span class="badge b-green">✅ ' + esc(t('matReady')) + ' ' + p.matReady + '</span>';
      if (!matHtml) matHtml = '<span class="badge b-slate">✔️ ' + esc(t('matIssued')) + '</span>';

      return '<tr>' +
        '<td><span class="proj-link" data-open-gantt="' + esc(p.no) + '">' + esc(p.no) + '</span>' +
        (p.planStatus ? '<span class="sub-txt">' + esc(p.planStatus) + '</span>' : '') + '</td>' +
        '<td><b>' + esc(p.desc || '—') + '</b>' + (p.cust ? '<span class="sub-txt">' + esc(p.cust) + '</span>' : '') + '</td>' +
        '<td><span class="badge ' + stCls + '">' + esc(p.status) + '</span></td>' +
        '<td style="white-space:nowrap;' + (dueOver ? 'color:var(--red);font-weight:700' : '') + '">' + esc(p.due || '—') + '</td>' +
        '<td><div class="prog-wrap"><div class="prog-bar"><i style="width:' + p.progressPct + '%"></i></div>' +
        '<div class="prog-meta"><span>' + p.doneCount + '/' + p.taskCount + ' tasks</span><b>' + p.progressPct + '%</b></div></div>' +
        (p.overCount > 0 ? '<span class="badge b-red" style="margin-top:3px">⚠️ Overdue ' + p.overCount + '</span>' : '') + '</td>' +
        '<td><div class="mat-pills">' + matHtml + '</div></td>' +
        '<td style="text-align:right;white-space:nowrap">' +
          '<button type="button" class="btn btn-xs btn-primary" data-open-gantt="' + esc(p.no) + '">📅 Gantt</button> ' +
          '<button type="button" class="btn btn-xs" data-open-items="' + esc(p.no) + '">📦 Items</button>' +
        '</td></tr>';
    }).join('');
  }

  /* ===== VIEW 2: GANTT CHART ===== */
  function gRange(proj, today) {
    var lo = null, hi = null;
    proj.tasks.forEach(function (tk) {
      [tk].concat(tk.steps || []).forEach(function (x) {
        ['ps', 'pe', 'as', 'ae'].forEach(function (k) {
          var n = toDay(x.d[k]);
          if (n === null) return;
          if (lo === null || n < lo) lo = n;
          if (hi === null || n > hi) hi = n;
        });
      });
    });
    var any = lo !== null;
    var a = lo, b = hi;
    if (!any) { a = today - 3; b = today + 27; }
    else if (today >= lo - 365 && today <= hi + 365) {
      if (today < a) a = today;
      if (today > b) b = today;
    }
    var min0 = a - 3;
    var min = min0 - wd(min0);
    var max0 = b + 7;
    var max = max0 + (6 - wd(max0));
    return { any: any, lo: lo, hi: hi, min: min, max: max, total: max - min + 1 };
  }

  function gBuildTimeline(rg, scale, today) {
    var dw = DW[scale], min = rg.min, max = rg.max;
    var topSegs = [], bot = [];
    var lastKey = null, seg = null;
    for (var n = min; n <= max; n++) {
      var o = fromDay(n);
      var k = scale === 'month' ? o.y : (o.y * 100 + o.m);
      if (k !== lastKey) {
        lastKey = k;
        seg = { label: scale === 'month' ? String(o.y) : (MON_NAMES[o.m] + ' ' + o.y), days: 0 };
        topSegs.push(seg);
      }
      seg.days++;
    }
    if (scale === 'day') {
      for (var n1 = min; n1 <= max; n1++) {
        var o1 = fromDay(n1);
        bot.push({ start: n1, days: 1, label: String(o1.d), we: wd(n1) >= 5, td: n1 === today, mo: o1.d === 1 });
      }
    } else if (scale === 'week') {
      for (var n2 = min; n2 <= max; n2 += 7) {
        var o2 = fromDay(n2);
        bot.push({ start: n2, days: Math.min(7, max - n2 + 1), label: o2.d + ' ' + MON_NAMES[o2.m], td: today >= n2 && today < n2 + 7, mo: o2.d <= 7 });
      }
    } else {
      var ms = null, lk = null;
      for (var n3 = min; n3 <= max; n3++) {
        var o3 = fromDay(n3), km = o3.y * 100 + o3.m;
        if (km !== lk) { lk = km; ms = { start: n3, days: 0, label: MON_NAMES[o3.m], td: false, mo: true }; bot.push(ms); }
        ms.days++;
        if (n3 === today) ms.td = true;
      }
    }
    var th = topSegs.map(function (s) {
      return '<div class="g-th" style="width:' + Math.round(s.days * dw) + 'px">' + esc(s.label) + '</div>';
    }).join('');
    var tb = bot.map(function (s) {
      return '<div class="g-tc' + (s.we ? ' we' : '') + (s.td ? ' td' : '') + '" style="width:' + Math.round(s.days * dw) + 'px">' + esc(s.label) + '</div>';
    }).join('');
    var ov = '';
    bot.forEach(function (s, idx) {
      if (idx) ov += '<i class="gv' + (s.mo ? ' m' : '') + '" style="left:' + Math.round((s.start - min) * dw) + 'px"></i>';
    });
    if (scale === 'day') {
      for (var n4 = min; n4 <= max; n4++) {
        if (wd(n4) >= 5) ov += '<i class="gwe" style="left:' + Math.round((n4 - min) * dw) + 'px;width:' + dw + 'px"></i>';
      }
    }
    if (today >= min && today <= max) {
      ov += '<i class="gtl" style="left:' + Math.round((today - min) * dw + Math.floor(dw / 2) - 1) + 'px"></i>';
    }
    return { dw: dw, totalW: Math.round(rg.total * dw), th: th, tb: tb, ov: ov };
  }

  function gBarHtml(cls, s, e, min, dw, title) {
    if (e < s) { var tmp = s; s = e; e = tmp; }
    var w = Math.max(Math.round((e - s + 1) * dw), 6);
    var lbl = w >= 32 ? ((e - s + 1) + 'd') : '';
    return '<div class="gb ' + cls + '" style="left:' + Math.round((s - min) * dw) + 'px;width:' + w + 'px" title="' + esc(title) + '">' + lbl + '</div>';
  }

  function gBarsHtml(item, min, dw, today, show) {
    var h = '';
    var ps = toDay(item.d.ps), pe = toDay(item.d.pe), as = toDay(item.d.as), ae = toDay(item.d.ae);
    var pend = pe !== null ? pe : ps;
    if (show !== 'a') {
      var s = ps !== null ? ps : pe;
      if (s !== null) {
        h += gBarHtml('p', s, pend, min, dw, 'Planned: ' + (item.d.ps || '—') + ' → ' + (item.d.pe || '—') + ' (' + pluralDays(Math.abs(pend - s) + 1) + ')');
      }
    }
    if (show !== 'p') {
      var asStart = as !== null ? as : ae;
      if (asStart !== null) {
        var end, cls = 'a', title;
        if (ae !== null) {
          end = ae;
          if (pend !== null && ae > pend) cls += ' late';
          title = 'Actual: ' + (item.d.as || '—') + ' → ' + item.d.ae + ' (' + pluralDays(Math.abs(end - asStart) + 1) + ')';
        } else {
          end = Math.max(today, asStart);
          cls += ' run' + (pend !== null && today > pend ? ' over' : '');
          title = 'Actual started: ' + item.d.as + ' · in progress (' + pluralDays(end - asStart + 1) + ')';
        }
        h += gBarHtml(cls, asStart, end, min, dw, title);
      }
    }
    return h;
  }

  function gCols() {
    var narrow = window.innerWidth <= 760;
    var c = [];
    if (!narrow) c.push({ k: 'no', w: 46, h: 'Task' });
    c.push({ k: 'task', w: narrow ? 185 : 290, h: 'Task Description / Step' });
    c.push({ k: 'st', w: 92, h: t('colStatus') });
    if (S.gDatesCol) {
      c.push({ k: 'ps', w: 86, h: 'Plan S' }, { k: 'pe', w: 86, h: 'Plan E' },
             { k: 'as', w: 86, h: 'Act S' }, { k: 'ae', w: 86, h: 'Act E' });
    }
    c.push({ k: 'ad', w: 62, h: '' });
    c.push({ k: 'ed', w: 36, h: '' });
    return c;
  }

  function gStatusBadge(st) {
    var map = { done: 'b-green', dlate: 'b-amber', run: 'b-blue', over: 'b-red', plan: 'b-blue', none: 'b-slate' };
    return '<span class="badge ' + (map[st.k] || 'b-slate') + '">' + esc(st.l) + '</span>';
  }

  function gCellHtml(c, tk, idx, st, isStep) {
    var sty = ' style="width:' + c.w + 'px"';
    if (c.k === 'no') return '<div class="g-c c-no"' + sty + '>' + (isStep ? '' : esc(tk.seq || (idx + 1))) + '</div>';
    if (c.k === 'task') {
      if (isStep) {
        return '<div class="g-c c-task stp"' + sty + ' title="' + esc(tk.name) + '"><b>' + esc(tk.name) + '</b><small>Sub-Step</small></div>';
      }
      var titleTxt = tk.desc ? tk.desc : tk.name;
      var subTxt = (tk.desc ? ('Task ' + tk.seq + ' · ') : '') + tk.items.length + ' items';
      return '<div class="g-c c-task"' + sty + ' title="' + esc(tk.name) + '"><b>' + esc(titleTxt) + '</b><small>' + esc(subTxt) + '</small></div>';
    }
    if (c.k === 'st') return '<div class="g-c"' + sty + '>' + gStatusBadge(st) + '</div>';
    if (c.k === 'ad') {
      if (isStep) return '<div class="g-c"' + sty + '></div>';
      var isOpen = S.gOpenSteps[tk.k] !== false;
      return '<div class="g-c c-ad"' + sty + '>' +
        (S.canEdit ? '<button type="button" class="g-ad" data-a="add" title="Add Sub-Step">+</button>' : '') +
        (tk.steps.length ? '<button type="button" class="g-ad" data-a="tog">' + (isOpen ? '▾' : '▸') + ' ' + tk.steps.length + '</button>' : '') +
        '</div>';
    }
    if (c.k === 'ed') return '<div class="g-c c-ed"' + sty + '><button type="button" class="g-ed">✎</button></div>';
    var v = tk.d[c.k];
    return '<div class="g-c c-d' + (v ? '' : ' e') + (c.k === 'ae' && st.k === 'dlate' ? ' late' : '') + '"' + sty + '>' + (v ? esc(v) : '–') + '</div>';
  }

  function renderGanttHero(proj, sts, today) {
    var n = proj.tasks.length;
    var c = { none: 0, plan: 0, run: 0, done: 0, dlate: 0, over: 0 };
    var planned = 0, dueByToday = 0, pLo = null, pHi = null, aLo = null, aHi = null;
    sts.forEach(function (st) { c[st.k]++; });
    proj.tasks.forEach(function (tk) {
      var ps = toDay(tk.d.ps), pe = toDay(tk.d.pe), as = toDay(tk.d.as), ae = toDay(tk.d.ae);
      if (ps !== null || pe !== null) planned++;
      var pend = pe !== null ? pe : ps;
      if (pend !== null && pend <= today) dueByToday++;
      [ps, pe].forEach(function (x) { if (x !== null) { if (pLo === null || x < pLo) pLo = x; if (pHi === null || x > pHi) pHi = x; } });
      [as, ae].forEach(function (x) { if (x !== null) { if (aLo === null || x < aLo) aLo = x; if (aHi === null || x > aHi) aHi = x; } });
    });
    var done = c.done + c.dlate;
    var pct = n ? Math.round((done * 100) / n) : 0;
    var pctPlan = n ? Math.round((dueByToday * 100) / n) : 0;
    var arc = 'M10 60 A50 50 0 0 1 110 60';

    var planTxt = pLo !== null ? ('<b>Plan:</b> ' + dayStr(pLo) + ' → ' + dayStr(pHi) + ' (' + pluralDays(pHi - pLo + 1) + ')') : '<b>Plan:</b> —';
    var actTxt = aLo !== null ? ('<b>Actual:</b> ' + dayStr(aLo) + (done === n && aHi !== null ? ' → ' + dayStr(aHi) : '')) : '<b>Actual:</b> —';

    $('gHero').innerHTML =
      '<div class="g-card g-title-card">' +
        '<div class="pn">' + esc(proj.no) + ' <span class="badge ' + (proj.status === 'Active' ? 'b-green' : 'b-slate') + '">' + esc(proj.status) + '</span>' +
        (proj.due ? ' <span class="badge b-amber">Due: ' + esc(proj.due) + '</span>' : '') + '</div>' +
        '<div class="pd">' + esc(proj.desc || '—') + (proj.cust ? ' · ' + esc(proj.cust) : '') + '</div>' +
        '<div class="pr">' + planTxt + '<br>' + actTxt + '</div>' +
      '</div>' +
      '<div class="g-card g-gauge-card">' +
        '<div class="ggt">Progress</div>' +
        '<svg viewBox="0 0 120 66"><path class="gga" d="' + arc + '" pathLength="100"></path>' +
        '<path class="ggb" d="' + arc + '" pathLength="100" stroke-dasharray="' + pct + ' 100"></path></svg>' +
        '<div class="ggv">' + pct + '%</div>' +
        '<div class="ggr"><div>Done<b>' + done + ' / ' + n + '</b></div><div>Plan by today<b>' + pctPlan + '%</b></div></div>' +
      '</div>' +
      '<div class="g-card g-stats-card">' +
        '<div class="g-stats-row">' +
          '<div class="g-stat"><div class="v">' + n + '</div><div class="l">Tasks</div></div>' +
          '<div class="g-stat"><div class="v">' + planned + '</div><div class="l">Planned</div></div>' +
          '<div class="g-stat run"><div class="v">' + c.run + '</div><div class="l">Running</div></div>' +
          '<div class="g-stat done"><div class="v">' + done + '</div><div class="l">Done</div></div>' +
          '<div class="g-stat over"><div class="v">' + c.over + '</div><div class="l">Overdue</div></div>' +
        '</div>' +
        '<div class="mat-pills" style="cursor:pointer" id="gJumpItems" title="Open Project Items Tracker">' +
          (proj.matShortage > 0 ? '<span class="badge b-red">🔴 ' + esc(t('matShortage')) + ' ' + proj.matShortage + '</span>' : '') +
          (proj.matWait > 0 ? '<span class="badge b-amber">📦 ' + esc(t('matWait')) + ' ' + proj.matWait + '</span>' : '') +
          '<span class="badge b-green">✅ ' + esc(t('matReady')) + ' ' + proj.matReady + '</span>' +
          '<span class="badge b-blue">📦 Items →</span>' +
        '</div>' +
      '</div>' +
      '<div class="g-card g-legend-card">' +
        '<span><i class="legend-bar p"></i>Planned</span>' +
        '<span><i class="legend-bar a"></i>Actual (On time)</span>' +
        '<span><i class="legend-bar l"></i>Actual (Late)</span>' +
        '<span><i class="legend-bar r"></i>Running</span>' +
        '<span><i class="legend-bar o"></i>Overdue</span>' +
        '<span><i class="legend-bar t"></i>Today</span>' +
      '</div>';

    var jump = $('gJumpItems');
    if (jump) jump.onclick = function () { setView('items'); };
  }

  function renderGantt(keepScroll) {
    var proj = S.projByKey[S.selectedProjKey];
    var wrap = $('gWrap');
    if (!proj) {
      $('gHero').innerHTML = '';
      $('gTaskCount').textContent = '';
      wrap.classList.add('hidden');
      $('gEmptyBox').innerHTML = '<div class="empty-card"><h3>📅 KSP Gantt Chart</h3><p>' + esc(t('selectProjectHint')) + '</p></div>';
      return;
    }

    $('gEmptyBox').innerHTML = '';
    $('gProjInput').value = proj.no;
    var sl = wrap.scrollLeft, stp = wrap.scrollTop;
    var today = todayDay();
    var rg = gRange(proj, today);
    if (S.gScale === 'day' && rg.total > 1000) S.gScale = 'week';
    if (S.gScale === 'week' && rg.total > 4500) S.gScale = 'month';

    var tl = gBuildTimeline(rg, S.gScale, today);
    var cols = gCols();
    var LW = cols.reduce(function (a, c) { return a + c.w; }, 0);
    var sts = proj.tasks.map(function (tk) { return taskStatus(tk.d, today); });
    var q = S.gTaskQ.trim().toLowerCase();

    var rows = [];
    proj.tasks.forEach(function (tk, i) {
      var sk = sts[i].k;
      if (S.gTaskSt) {
        if (S.gTaskSt === 'done' ? (sk !== 'done' && sk !== 'dlate') : sk !== S.gTaskSt) return;
      }
      if (q) {
        var hay = (tk.name + ' ' + tk.items.map(function (x) { return x.item + ' ' + x.desc; }).join(' ') + ' ' +
          tk.steps.map(function (s) { return s.name; }).join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) return;
      }
      rows.push(i);
    });

    var h = '<div class="g-in" style="width:' + (LW + tl.totalW) + 'px">' +
      '<div class="g-head"><div class="g-l" style="width:' + LW + 'px">' +
      cols.map(function (c) { return '<div class="g-c" style="width:' + c.w + 'px">' + esc(c.h) + '</div>'; }).join('') +
      '</div><div class="g-r g-hr" style="width:' + tl.totalW + 'px"><div class="g-tr">' + tl.th + '</div><div class="g-br">' + tl.tb + '</div></div></div>' +
      '<div class="g-body"><div class="g-over" style="left:' + LW + 'px;width:' + tl.totalW + 'px">' + tl.ov + '</div>';

    rows.forEach(function (i, n) {
      var tk = proj.tasks[i];
      h += '<div class="g-row' + (n % 2 ? ' alt' : '') + '" data-ti="' + i + '" style="width:' + (LW + tl.totalW) + 'px">' +
        '<div class="g-l" style="width:' + LW + 'px">' + cols.map(function (c) { return gCellHtml(c, tk, i, sts[i], false); }).join('') + '</div>' +
        '<div class="g-r" style="width:' + tl.totalW + 'px">' + gBarsHtml(tk, rg.min, tl.dw, today, S.gShow) + '</div></div>';
      if (S.gOpenSteps[tk.k] !== false) {
        tk.steps.forEach(function (sp, si) {
          var sst = taskStatus(sp.d, today);
          h += '<div class="g-row step" data-ti="' + i + '" data-si="' + si + '" style="width:' + (LW + tl.totalW) + 'px">' +
            '<div class="g-l" style="width:' + LW + 'px">' + cols.map(function (c) { return gCellHtml(c, sp, si, sst, true); }).join('') + '</div>' +
            '<div class="g-r" style="width:' + tl.totalW + 'px">' + gBarsHtml(sp, rg.min, tl.dw, today, S.gShow) + '</div></div>';
        });
      }
    });
    if (!rows.length) {
      h += '<div style="padding:24px;color:var(--muted);position:sticky;left:0;width:420px">No matching tasks.</div>';
    }
    h += '</div></div>';

    wrap.className = 'g-wrap' + (S.gShow === 'p' ? ' only-p' : (S.gShow === 'a' ? ' only-a' : ''));
    wrap.innerHTML = h;
    S.gCur = { min: rg.min, dw: tl.dw, rg: rg };

    renderGanttHero(proj, sts, today);
    $('gTaskCount').textContent = rows.length + ' / ' + proj.tasks.length + ' tasks';
    document.querySelectorAll('#gScaleGroup button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.s === S.gScale);
    });
    document.querySelectorAll('#gShowGroup button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.m === S.gShow);
    });
    $('gBtnToggleDates').classList.toggle('btn-primary', !!S.gDatesCol);

    if (keepScroll === 'keep') { wrap.scrollLeft = sl; wrap.scrollTop = stp; }
    else { wrap.scrollLeft = 0; wrap.scrollTop = 0; }
  }

  /* ===== VIEW 3: PROJECT ITEMS TRACKER ===== */
  function renderItems() {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) {
      $('itHeaderBar').innerHTML = '<span style="color:var(--muted)">' + esc(t('selectProjectHint')) + '</span>';
      $('itTbody').innerHTML = '';
      $('itCount').textContent = '';
      return;
    }

    // Header bar
    $('itHeaderBar').innerHTML =
      '<div><b style="font-size:15px">' + esc(proj.no) + '</b> — ' + esc(proj.desc || '—') +
      (proj.due ? ' <span class="badge b-amber">Due: ' + esc(proj.due) + '</span>' : '') + '</div>' +
      '<div class="mat-pills">' +
        '<span class="badge b-red">🔴 ' + esc(t('matShortage')) + ' ' + proj.matShortage + '</span>' +
        '<span class="badge b-amber">📦 ' + esc(t('matWait')) + ' ' + proj.matWait + '</span>' +
        '<span class="badge b-green">✅ ' + esc(t('matReady')) + ' ' + proj.matReady + '</span>' +
        '<button type="button" class="btn btn-xs btn-primary" id="itBackGantt">📅 Gantt Chart</button>' +
      '</div>';
    $('itBackGantt').onclick = function () { setView('gantt'); };

    // Populate task filter dropdown
    var sel = $('itTaskFilter');
    var curVal = S.itTask;
    sel.innerHTML = '<option value="">' + esc(t('optAllTasks')) + ' (' + proj.tasks.length + ')</option>' +
      proj.tasks.map(function (tk) {
        return '<option value="' + esc(tk.k) + '"' + (tk.k === curVal ? ' selected' : '') + '>' + esc(tk.name) + ' (' + tk.items.length + ')</option>';
      }).join('');

    var pNotes = S.cellNotes[proj.pk] || {};
    var q = S.itSearch.trim().toLowerCase();

    var rows = proj.allItems.filter(function (r) {
      if (S.itTask && r.task !== S.itTask) return false;
      var note = pNotes[r.ik] || '';
      if (S.itStatus === 'note') { if (!note) return false; }
      else if (S.itStatus && r.matSt !== S.itStatus) return false;
      if (q && (r.taskLabel + ' ' + r.item + ' ' + r.desc + ' ' + note).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });

    $('itCount').textContent = rows.length + ' / ' + proj.allItems.length + ' items';
    if (!rows.length) {
      $('itTbody').innerHTML = '<tr><td colspan="13" style="text-align:center;padding:28px;color:var(--muted)">—</td></tr>';
      return;
    }

    var html = '';
    var lastTask = null;
    rows.forEach(function (r) {
      if (S.itGroup && r.task !== lastTask) {
        lastTask = r.task;
        html += '<tr class="it-group-row"><td colspan="13">📌 Task: ' + esc(r.taskLabel || r.task) + '</td></tr>';
      }
      var note = pNotes[r.ik] || '';
      var dc = S.docComments[r.ik] || {};
      var poCmt = dc.po && Object.keys(dc.po).length > 0;
      var prCmt = dc.pr && Object.keys(dc.pr).length > 0;
      var jbCmt = dc.job && Object.keys(dc.job).length > 0;

      var stBadge = r.matSt === 'shortage' ? '<span class="badge b-red">🔴 ' + esc(t('matShortage')) + '</span>' :
                    r.matSt === 'wait' ? '<span class="badge b-amber">📦 ' + esc(t('matWait')) + '</span>' :
                    r.matSt === 'ready' ? '<span class="badge b-green">✅ ' + esc(t('matReady')) + '</span>' :
                    '<span class="badge b-slate">✔️ ' + esc(t('matIssued')) + '</span>';

      html += '<tr>' +
        '<td>' + esc(r.taskLabel || r.task) + '</td>' +
        '<td><b>' + esc(r.item) + '</b></td>' +
        '<td>' + esc(r.desc) + '</td>' +
        '<td>' + esc(r.um) + '</td>' +
        '<td class="num">' + numFmt(r.qty) + '</td>' +
        '<td class="num">' + numFmt(r.issued) + '</td>' +
        '<td class="num' + (r.remain <= 0 ? ' zero' : '') + '"><b>' + numFmt(r.remain) + '</b></td>' +
        '<td class="num' + (r.stock <= 0 ? ' zero' : '') + '">' + numFmt(r.stock) + '</td>' +
        '<td class="num">' + (r.po > 0 ? '<button type="button" class="doc-btn' + (poCmt ? ' has-cmt' : '') + '" data-doc="po" data-item="' + esc(r.item) + '">' + numFmt(r.po) + '</button>' : '<span class="zero">0</span>') + '</td>' +
        '<td class="num">' + (r.pr > 0 ? '<button type="button" class="doc-btn' + (prCmt ? ' has-cmt' : '') + '" data-doc="pr" data-item="' + esc(r.item) + '">' + numFmt(r.pr) + '</button>' : '<span class="zero">0</span>') + '</td>' +
        '<td class="num">' + (r.w > 0 ? '<button type="button" class="doc-btn' + (jbCmt ? ' has-cmt' : '') + '" data-doc="job" data-item="' + esc(r.item) + '">' + numFmt(r.w) + '</button>' : '<span class="zero">0</span>') + '</td>' +
        '<td>' + stBadge + '</td>' +
        '<td><div class="note-cell' + (note ? ' has-note' : '') + '" data-note-item="' + esc(r.item) + '" title="' + esc(note || 'Click to add note') + '">' +
          '<span>' + (note ? '💬' : '✎') + '</span><span class="nt-txt">' + esc(note || '—') + '</span></div></td>' +
        '</tr>';
    });
    $('itTbody').innerHTML = html;
  }

  /* ===== MODAL 1: TASK DATES & ITEMS ===== */
  function openTaskModal(ti) {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj || !proj.tasks[ti]) return;
    var tk = proj.tasks[ti];
    S.editTaskIdx = ti;

    $('mtTitle').textContent = tk.name;
    $('mtSub').textContent = proj.no + ' · ' + tk.items.length + ' items';
    $('mtHistBox').classList.add('hidden');
    $('mtHistBox').innerHTML = '';
    $('mtHistBtn').textContent = t('btnShowHist');

    // Render task items preview table
    var ih = '<table class="mini-tbl"><thead><tr><th>Item</th><th>Description</th><th>U/M</th>' +
      '<th class="num">Qty</th><th class="num">Issued</th><th class="num">Remain</th>' +
      '<th class="num">Stock</th><th class="num">PO</th><th class="num">PR</th><th class="num">Job</th></tr></thead><tbody>';
    tk.items.forEach(function (x) {
      ih += '<tr><td><b>' + esc(x.item) + '</b></td><td>' + esc(x.desc) + '</td><td>' + esc(x.um) + '</td>' +
        '<td class="num">' + numFmt(x.qty) + '</td><td class="num">' + numFmt(x.issued) + '</td><td class="num"><b>' + numFmt(x.remain) + '</b></td>' +
        '<td class="num">' + numFmt(x.stock) + '</td>' +
        '<td class="num">' + (x.po > 0 ? '<button type="button" class="doc-btn" data-doc="po" data-item="' + esc(x.item) + '">' + numFmt(x.po) + '</button>' : '0') + '</td>' +
        '<td class="num">' + (x.pr > 0 ? '<button type="button" class="doc-btn" data-doc="pr" data-item="' + esc(x.item) + '">' + numFmt(x.pr) + '</button>' : '0') + '</td>' +
        '<td class="num">' + (x.w > 0 ? '<button type="button" class="doc-btn" data-doc="job" data-item="' + esc(x.item) + '">' + numFmt(x.w) + '</button>' : '0') + '</td></tr>';
    });
    $('mtItemsWrap').innerHTML = ih + '</tbody></table>';

    $('mtPs').value = tk.d.ps || '';
    $('mtPe').value = tk.d.pe || '';
    $('mtAs').value = tk.d.as || '';
    $('mtAe').value = tk.d.ae || '';

    var ro = !S.canEdit;
    ['mtPs', 'mtPe', 'mtAs', 'mtAe'].forEach(function (id) { $(id).disabled = ro; });
    ['mtSave', 'mtClrP', 'mtClrA', 'mtClrAll'].forEach(function (id) { $(id).classList.toggle('hidden', ro); });
    updateTaskDurHints();
    setModalMsg('mtMsg', ro ? t('viewOnlyMsg') : '', ro ? 'info' : '');
    $('modalTask').classList.add('show');
  }

  function updateTaskDurHints() {
    calcDur('mtPs', 'mtPe', 'mtPd');
    calcDur('mtAs', 'mtAe', 'mtAd');
  }
  function calcDur(idA, idB, outId) {
    var a = toDay($(idA).value), b = toDay($(idB).value);
    var el = $(outId);
    el.classList.remove('bad');
    if (a !== null && b !== null) {
      if (b < a) { el.textContent = t('errDateOrder'); el.classList.add('bad'); }
      else el.textContent = pluralDays(b - a + 1);
    } else if (a !== null || b !== null) {
      el.textContent = t('singleDay');
    } else {
      el.textContent = '';
    }
  }

  async function saveTaskDates() {
    if (S.saving || S.editTaskIdx < 0) return;
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) return;
    var tk = proj.tasks[S.editTaskIdx];
    var d = { ps: $('mtPs').value, pe: $('mtPe').value, as: $('mtAs').value, ae: $('mtAe').value };
    if (d.ps && d.pe && d.ps > d.pe) { setModalMsg('mtMsg', t('errDateOrder'), 'err'); return; }
    if (d.as && d.ae && d.as > d.ae) { setModalMsg('mtMsg', t('errDateOrder'), 'err'); return; }

    S.saving = true;
    $('mtSave').disabled = true;
    setModalMsg('mtMsg', t('savingCloud'), 'info');
    try {
      var r = S.mode === 'auth'
        ? await api('pmSaveTaskDates', { project: proj.no, task_key: tk.k, task_name: tk.name, dates: d })
        : { ok: true, dates: d };
      if (!r.ok) { setModalMsg('mtMsg', 'Error: ' + r.error, 'err'); return; }
      tk.d = { ps: r.dates.ps || '', pe: r.dates.pe || '', as: r.dates.as || '', ae: r.dates.ae || '' };
      (S.ganttDates[proj.pk] = S.ganttDates[proj.pk] || {})[tk.k] = tk.d;
      recalcProjectKPIs(proj);
      $('modalTask').classList.remove('show');
      toast(t('savedOk'));
      renderAll();
    } catch (e) {
      setModalMsg('mtMsg', 'Network error', 'err');
    } finally {
      S.saving = false;
      $('mtSave').disabled = false;
    }
  }

  function recalcProjectKPIs(proj) {
    var today = todayDay(), done = 0, over = 0, run = 0, plan = 0;
    proj.tasks.forEach(function (tk) {
      var st = taskStatus(tk.d, today);
      if (st.k === 'done' || st.k === 'dlate') done++;
      else if (st.k === 'over') over++;
      else if (st.k === 'run') run++;
      else if (st.k === 'plan') plan++;
    });
    proj.doneCount = done; proj.overCount = over; proj.runCount = run; proj.planCount = plan;
    proj.progressPct = proj.taskCount ? Math.round((done * 100) / proj.taskCount) : 0;
  }

  /* ===== MODAL 2: SUB-STEP EDITOR ===== */
  function openStepModal(ti, si) {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj || !proj.tasks[ti]) return;
    var tk = proj.tasks[ti];
    var sp = si >= 0 ? tk.steps[si] : null;
    S.editStepCtx = { ti: ti, si: si };

    $('msTitle').textContent = sp ? sp.name : 'New Sub-Step';
    $('msSub').textContent = proj.no + ' · ' + tk.name;
    $('msName').value = sp ? sp.name : '';
    $('msPs').value = sp ? (sp.d.ps || '') : '';
    $('msPe').value = sp ? (sp.d.pe || '') : '';
    $('msAs').value = sp ? (sp.d.as || '') : '';
    $('msAe').value = sp ? (sp.d.ae || '') : '';

    var ro = !S.canEdit;
    ['msName', 'msPs', 'msPe', 'msAs', 'msAe'].forEach(function (id) { $(id).disabled = ro; });
    $('msSave').classList.toggle('hidden', ro);
    document.querySelectorAll('.ms-clr').forEach(function (b) { b.classList.toggle('hidden', ro); });
    resetDelStepBtn();
    $('msDel').classList.toggle('hidden', ro || !sp);
    setModalMsg('msMsg', ro ? t('viewOnlyMsg') : '', ro ? 'info' : '');
    $('modalStep').classList.add('show');
    if (!ro) $('msName').focus();
  }

  function resetDelStepBtn() {
    var b = $('msDel');
    b.dataset.armed = '';
    b.textContent = t('btnDeleteStep');
    b.style.background = '';
    b.style.color = '';
  }

  async function saveStep() {
    if (S.saving || !S.editStepCtx) return;
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) return;
    var tk = proj.tasks[S.editStepCtx.ti];
    var cur = S.editStepCtx.si >= 0 ? tk.steps[S.editStepCtx.si] : null;
    var name = ($('msName').value || '').trim();
    if (!name) { setModalMsg('msMsg', t('errStepName'), 'err'); return; }
    var d = { ps: $('msPs').value, pe: $('msPe').value, as: $('msAs').value, ae: $('msAe').value };
    if (d.ps && d.pe && d.ps > d.pe) { setModalMsg('msMsg', t('errDateOrder'), 'err'); return; }
    if (d.as && d.ae && d.as > d.ae) { setModalMsg('msMsg', t('errDateOrder'), 'err'); return; }

    S.saving = true;
    $('msSave').disabled = true;
    setModalMsg('msMsg', t('savingCloud'), 'info');
    try {
      var r = S.mode === 'auth'
        ? await api('pmSaveStep', { project: proj.no, task_key: tk.k, step_id: cur ? cur.id : '', step_name: name, dates: d })
        : { ok: true, step: { id: cur ? cur.id : ('S' + Date.now()), name: name, d: d } };
      if (!r.ok) { setModalMsg('msMsg', 'Error: ' + r.error, 'err'); return; }
      if (S.editStepCtx.si >= 0) tk.steps[S.editStepCtx.si] = r.step;
      else tk.steps.push(r.step);
      S.gOpenSteps[tk.k] = true;
      (S.ganttSteps[proj.pk] = S.ganttSteps[proj.pk] || {})[tk.k] = tk.steps.slice();
      $('modalStep').classList.remove('show');
      toast(t('savedOk'));
      renderGantt('keep');
    } catch (e) {
      setModalMsg('msMsg', 'Network error', 'err');
    } finally {
      S.saving = false;
      $('msSave').disabled = false;
    }
  }

  async function deleteStep() {
    if (S.saving || !S.editStepCtx || S.editStepCtx.si < 0) return;
    var b = $('msDel');
    if (!b.dataset.armed) {
      b.dataset.armed = '1';
      b.textContent = t('confirmDelStep');
      b.style.background = '#dc2626';
      b.style.color = '#fff';
      setTimeout(resetDelStepBtn, 4000);
      return;
    }
    var proj = S.projByKey[S.selectedProjKey];
    var tk = proj.tasks[S.editStepCtx.ti];
    var sp = tk.steps[S.editStepCtx.si];
    S.saving = true;
    b.disabled = true;
    try {
      var r = S.mode === 'auth'
        ? await api('pmDeleteStep', { project: proj.no, step_id: sp.id })
        : { ok: true };
      if (!r.ok) { setModalMsg('msMsg', 'Error: ' + r.error, 'err'); return; }
      tk.steps = tk.steps.filter(function (x) { return x.id !== sp.id; });
      (S.ganttSteps[proj.pk] = S.ganttSteps[proj.pk] || {})[tk.k] = tk.steps.slice();
      $('modalStep').classList.remove('show');
      toast(t('deletedOk'));
      renderGantt('keep');
    } finally {
      S.saving = false;
      b.disabled = false;
      resetDelStepBtn();
    }
  }

  /* ===== HISTORY RENDERER (Task & Project) ===== */
  function historyTableHtml(list) {
    if (!list || !list.length) return '<div style="padding:12px;color:var(--muted)">' + esc(t('noHistory')) + '</div>';
    function rg(a, b) { return (a || '–') + ' → ' + (b || '–'); }
    var h = '<table class="mini-tbl"><thead><tr><th>Time</th><th>User</th><th>Type / Name</th><th>Action</th><th>Planned (Old / New)</th><th>Actual (Old / New)</th></tr></thead><tbody>';
    list.forEach(function (x) {
      h += '<tr><td style="white-space:nowrap">' + esc(x.time) + '</td><td>' + esc(x.user) + '</td>' +
        '<td><span class="badge b-slate">' + esc(x.target_type) + '</span> ' + esc(x.name || x.task_key) + '</td>' +
        '<td><b>' + esc(x.action) + '</b></td>' +
        '<td><span style="color:var(--muted)">' + esc(rg(x.o.ps, x.o.pe)) + '</span><br>' + esc(rg(x.n.ps, x.n.pe)) + '</td>' +
        '<td><span style="color:var(--muted)">' + esc(rg(x.o.as, x.o.ae)) + '</span><br>' + esc(rg(x.n.as, x.n.ae)) + '</td></tr>';
    });
    return h + '</tbody></table>';
  }

  async function toggleTaskHistory() {
    var box = $('mtHistBox'), btn = $('mtHistBtn');
    if (!box.classList.contains('hidden')) {
      box.classList.add('hidden');
      btn.textContent = t('btnShowHist');
      return;
    }
    var proj = S.projByKey[S.selectedProjKey];
    var tk = proj && proj.tasks[S.editTaskIdx];
    if (!tk) return;
    box.classList.remove('hidden');
    btn.textContent = t('btnHideHist');
    box.innerHTML = '<div style="padding:12px;color:var(--muted)">Loading...</div>';
    var r = await api('pmGetHistory', { project: proj.no, task_key: tk.k });
    box.innerHTML = r.ok ? historyTableHtml(r.history) : ('<div style="padding:12px;color:var(--red)">' + esc(r.error) + '</div>');
  }

  async function openProjectHistory() {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) return;
    $('mphSub').textContent = proj.no + ' · ' + S.site;
    $('mphBody').innerHTML = '<div style="padding:12px;color:var(--muted)">Loading...</div>';
    $('modalProjHist').classList.add('show');
    var r = await api('pmGetHistory', { project: proj.no });
    $('mphBody').innerHTML = r.ok ? historyTableHtml(r.history) : ('<div style="padding:12px;color:var(--red)">' + esc(r.error) + '</div>');
  }

  /* ===== MODAL 4: ITEM TRACKING NOTE ===== */
  function openNoteModal(itemCode) {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) return;
    var ik = key(itemCode);
    var cur = (S.cellNotes[proj.pk] && S.cellNotes[proj.pk][ik]) || '';
    S.editNoteCtx = { proj: proj, item: itemCode, ik: ik };
    $('mnSub').textContent = proj.no + ' · ' + itemCode;
    $('mnText').value = cur;
    $('mnText').disabled = !S.canEdit;
    $('mnSave').classList.toggle('hidden', !S.canEdit);
    $('mnClear').classList.toggle('hidden', !S.canEdit);
    setModalMsg('mnMsg', S.canEdit ? '' : t('viewOnlyMsg'), S.canEdit ? '' : 'info');
    $('modalNote').classList.add('show');
    if (S.canEdit) $('mnText').focus();
  }

  async function saveItemNote(clearIt) {
    if (S.saving || !S.editNoteCtx) return;
    var ctx = S.editNoteCtx;
    var text = clearIt ? '' : ($('mnText').value || '').trim();
    S.saving = true;
    $('mnSave').disabled = true;
    setModalMsg('mnMsg', t('savingCloud'), 'info');
    try {
      var r = S.mode === 'auth'
        ? await api('pmSaveCellNote', { project: ctx.proj.no, item: ctx.item, note: text })
        : { ok: true, note: text };
      if (!r.ok) { setModalMsg('mnMsg', 'Error: ' + r.error, 'err'); return; }
      var pm = S.cellNotes[ctx.proj.pk] || (S.cellNotes[ctx.proj.pk] = {});
      if (r.note) pm[ctx.ik] = r.note; else delete pm[ctx.ik];
      $('modalNote').classList.remove('show');
      toast(t('savedOk'));
      renderItems();
    } finally {
      S.saving = false;
      $('mnSave').disabled = false;
    }
  }

  /* ===== MODAL 5: PO / PR / JOB DETAILS & COMMENT ===== */
  function openDocModal(kind, itemCode) {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) return;
    var ik = key(itemCode);
    var rec = proj.allItems.find(function (x) { return x.ik === ik; });
    if (!rec) return;
    S.editDocCtx = { kind: kind, item: rec.item, ik: ik };

    var label = kind === 'job' ? 'Job WIP' : kind.toUpperCase();
    $('mdTitle').textContent = label + ' Details — ' + rec.item;
    $('mdSub').textContent = rec.desc + (rec.um ? ' (' + rec.um + ')' : '');
    setModalMsg('mdMsg', '', '');

    var list = kind === 'po' ? rec.pol : (kind === 'pr' ? rec.prl : rec.jbl);
    var cmts = (S.docComments[ik] && S.docComments[ik][kind]) || {};

    if (!list || !list.length) {
      $('mdBody').innerHTML = '<div style="padding:12px;color:var(--muted)">No ' + label + ' records.</div>';
    } else {
      var h = '<table class="mini-tbl"><thead><tr><th>' + label + ' No.</th>';
      if (kind === 'po') h += '<th class="num">Qty</th><th>Promise / Due</th><th>Vendor</th>';
      else if (kind === 'pr') h += '<th class="num">Qty</th><th>Due</th><th>Status</th>';
      else h += '<th class="num">Rel</th><th class="num">Done</th><th class="num">Remain</th><th>Finish / Status</th>';
      h += '<th>Comment</th></tr></thead><tbody>';

      list.forEach(function (r) {
        var docNo = r[0];
        var cmt = cmts[docNo] || '';
        h += '<tr><td><b>' + esc(docNo) + '</b></td>';
        if (kind === 'po') {
          h += '<td class="num">' + numFmt(r[1]) + '</td><td>' + esc(r[2] || r[3] || '—') + '</td><td>' + esc(r[4] || '—') + '</td>';
        } else if (kind === 'pr') {
          h += '<td class="num">' + numFmt(r[1]) + '</td><td>' + esc(r[2] || '—') + '</td><td>' + esc(r[3] || '—') + '</td>';
        } else {
          h += '<td class="num">' + numFmt(r[1]) + '</td><td class="num">' + numFmt(r[2]) + '</td><td class="num"><b>' + numFmt(r[3]) + '</b></td><td>' + esc((r[4] || '—') + (r[5] ? ' · ' + r[5] : '')) + '</td>';
        }
        h += '<td><div class="doc-cmt-row"><input type="text" data-docno="' + esc(docNo) + '" value="' + esc(cmt) + '"' + (S.canEdit ? '' : ' disabled') + ' placeholder="Comment...">' +
          (S.canEdit ? '<button type="button" class="btn btn-xs btn-primary" data-save-doc="' + esc(docNo) + '">💾</button>' : '') + '</div></td></tr>';
      });
      $('mdBody').innerHTML = h + '</tbody></table>';
    }
    $('modalDoc').classList.add('show');
  }

  async function saveDocComment(docNo, noteVal) {
    if (!S.editDocCtx || !S.canEdit) return;
    var ctx = S.editDocCtx;
    setModalMsg('mdMsg', t('savingCloud'), 'info');
    var r = S.mode === 'auth'
      ? await api('pmSaveDocComment', { item: ctx.item, kind: ctx.kind, doc_no: docNo, note: noteVal })
      : { ok: true, note: noteVal };
    if (!r.ok) { setModalMsg('mdMsg', 'Error: ' + r.error, 'err'); return; }
    var d1 = S.docComments[ctx.ik] || (S.docComments[ctx.ik] = {});
    var d2 = d1[ctx.kind] || (d1[ctx.kind] = {});
    if (r.note) d2[docNo] = r.note; else delete d2[docNo];
    setModalMsg('mdMsg', t('savedOk'), 'info');
    renderItems();
  }

  function setModalMsg(id, msg, cls) {
    var el = $(id);
    el.textContent = msg || '';
    el.className = 'modal-msg' + (cls ? ' ' + cls : '');
  }

  /* ===== CSV Export (Zero Cost Columns) ===== */
  function exportItemsCsv() {
    var proj = S.projByKey[S.selectedProjKey];
    if (!proj) { toast(t('selectProjectHint'), true); return; }
    var pNotes = S.cellNotes[proj.pk] || {};
    var cols = ['Site', 'Project', 'Task', 'Item', 'Description', 'U/M', 'Qty', 'Issued', 'Remain', 'Stock', 'PO', 'PR', 'Job WIP', 'Status', 'Note'];
    var lines = [cols.join(',')];
    function csvEsc(v) { return '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"'; }
    proj.allItems.forEach(function (r) {
      lines.push([
        S.site, proj.no, r.taskLabel || r.task, r.item, r.desc, r.um,
        r.qty === null ? '' : r.qty, r.issued === null ? '' : r.issued, r.remain,
        r.stock, r.po, r.pr, r.w, r.matSt, pNotes[r.ik] || ''
      ].map(csvEsc).join(','));
    });
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'KSP_PM_' + S.site + '_' + proj.no.replace(/[^A-Za-z0-9_-]/g, '_') + '_Items.csv';
    a.click();
    if (window.KSPAuth) window.KSPAuth.log(APP_ID, 'PM_EXPORT', S.site + ' | ' + proj.no);
  }

  /* ===== Event Wiring ===== */
  function bindEvents() {
    // Language buttons
    document.querySelectorAll('.lang-btn').forEach(function (b) {
      b.onclick = function () { applyLang(b.dataset.lang); };
    });

    // Portal / Logout
    $('btnPortal').onclick = function () { location.href = LOGIN_PAGE; };
    $('btnLogout').onclick = async function () {
      if (window.KSPAuth) await window.KSPAuth.logout();
      location.replace(LOGIN_PAGE);
    };

    // Sidebar toggle
    $('btnToggleSidebar').onclick = function () {
      $('appShell').classList.toggle('sb-collapsed');
    };

    // Site switch
    document.querySelectorAll('#siteGroup .seg-btn').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.site !== S.site) loadSiteData(b.dataset.site);
      };
    });

    // Quick filters
    document.querySelectorAll('.alert-btn[data-qf]').forEach(function (b) {
      b.onclick = function () {
        S.qf = b.dataset.qf;
        document.querySelectorAll('.alert-btn[data-qf]').forEach(function (x) { x.classList.toggle('active', x === b); });
        setView('overview');
      };
    });
    $('btnClearQuick').onclick = function () {
      S.qf = 'all'; S.ovSearch = ''; S.ovStatus = ''; S.ovMat = '';
      $('ovSearch').value = ''; $('ovStatusFilter').value = ''; $('ovMatFilter').value = '';
      document.querySelectorAll('.alert-btn[data-qf]').forEach(function (x) { x.classList.toggle('active', x.dataset.qf === 'all'); });
      renderOverview();
    };

    // Sidebar project search & click
    $('sbProjSearch').oninput = renderSidebarProjects;
    $('sbProjList').onclick = function (e) {
      var btn = e.target.closest('[data-pno]');
      if (btn) selectProject(btn.dataset.pno, S.view === 'items' ? 'items' : 'gantt');
    };

    // Refresh & Export
    $('btnRefreshCloud').onclick = function () { loadSiteData(S.site); };
    $('btnRefreshTop').onclick = function () { loadSiteData(S.site); };
    $('btnExportCsv').onclick = exportItemsCsv;

    // Top view tabs
    document.querySelectorAll('#viewTabs .vtab').forEach(function (b) {
      b.onclick = function () { setView(b.dataset.view); };
    });

    // Overview controls & table actions
    $('ovSearch').oninput = function (e) { S.ovSearch = e.target.value; renderOverview(); };
    $('ovStatusFilter').onchange = function (e) { S.ovStatus = e.target.value; renderOverview(); };
    $('ovMatFilter').onchange = function (e) { S.ovMat = e.target.value; renderOverview(); };
    $('ovSort').onchange = function (e) { S.ovSort = e.target.value; renderOverview(); };
    $('ovTbody').onclick = function (e) {
      var gBtn = e.target.closest('[data-open-gantt]');
      if (gBtn) { selectProject(gBtn.dataset.openGantt, 'gantt'); return; }
      var iBtn = e.target.closest('[data-open-items]');
      if (iBtn) { selectProject(iBtn.dataset.openItems, 'items'); }
    };

    // Gantt toolbar
    $('gProjForm').onsubmit = function (e) {
      e.preventDefault();
      var v = ($('gProjInput').value || '').trim();
      if (v) selectProject(v, 'gantt');
    };
    $('gScaleGroup').onclick = function (e) {
      var b = e.target.closest('button[data-s]');
      if (!b || b.dataset.s === S.gScale) return;
      S.gScale = b.dataset.s;
      renderGantt('keep');
    };
    $('gShowGroup').onclick = function (e) {
      var b = e.target.closest('button[data-m]');
      if (!b) return;
      S.gShow = b.dataset.m;
      renderGantt('keep');
    };
    $('gTaskStatusFilter').onchange = function (e) { S.gTaskSt = e.target.value; renderGantt('reset'); };
    $('gTaskSearch').oninput = function (e) { S.gTaskQ = e.target.value; renderGantt('reset'); };
    $('gBtnToggleDates').onclick = function () { S.gDatesCol = !S.gDatesCol; renderGantt('keep'); };
    $('gBtnToday').onclick = function () {
      var w = $('gWrap');
      if (!S.gCur) return;
      var td = todayDay();
      if (td < S.gCur.rg.min || td > S.gCur.rg.max) return;
      w.scrollLeft = Math.max(0, Math.round((td - S.gCur.min) * S.gCur.dw - 180));
    };
    $('gBtnHistory').onclick = openProjectHistory;

    // Gantt grid clicks
    $('gWrap').onclick = function (e) {
      var row = e.target.closest('.g-row');
      if (!row) return;
      var ti = +row.dataset.ti;
      var actBtn = e.target.closest('button[data-a]');
      if (actBtn) {
        if (actBtn.dataset.a === 'add') openStepModal(ti, -1);
        else {
          var proj = S.projByKey[S.selectedProjKey];
          var tk = proj.tasks[ti];
          S.gOpenSteps[tk.k] = S.gOpenSteps[tk.k] === false;
          renderGantt('keep');
        }
        return;
      }
      if (row.dataset.si !== undefined) {
        if (e.target.closest('.g-l') || e.target.closest('.gb')) openStepModal(ti, +row.dataset.si);
        return;
      }
      if (e.target.closest('.g-l') || e.target.closest('.gb')) openTaskModal(ti);
    };

    // Items view controls & table clicks
    $('itTaskFilter').onchange = function (e) { S.itTask = e.target.value; renderItems(); };
    $('itStatusFilter').onchange = function (e) { S.itStatus = e.target.value; renderItems(); };
    $('itSearch').oninput = function (e) { S.itSearch = e.target.value; renderItems(); };
    $('itGroupByTask').onchange = function (e) { S.itGroup = e.target.checked; renderItems(); };
    $('itTbody').onclick = function (e) {
      var docBtn = e.target.closest('[data-doc]');
      if (docBtn) { openDocModal(docBtn.dataset.doc, docBtn.dataset.item); return; }
      var noteEl = e.target.closest('[data-note-item]');
      if (noteEl) { openNoteModal(noteEl.dataset.noteItem); }
    };

    // Modal 1: Task Dates
    $('mtClose').onclick = $('mtCancel').onclick = function () { $('modalTask').classList.remove('show'); };
    $('mtSave').onclick = saveTaskDates;
    $('mtClrP').onclick = function () { $('mtPs').value = ''; $('mtPe').value = ''; updateTaskDurHints(); };
    $('mtClrA').onclick = function () { $('mtAs').value = ''; $('mtAe').value = ''; updateTaskDurHints(); };
    $('mtClrAll').onclick = function () { $('mtPs').value = ''; $('mtPe').value = ''; $('mtAs').value = ''; $('mtAe').value = ''; updateTaskDurHints(); };
    ['mtPs', 'mtPe', 'mtAs', 'mtAe'].forEach(function (id) { $(id).oninput = updateTaskDurHints; });
    $('mtHistBtn').onclick = toggleTaskHistory;
    $('mtItemsWrap').onclick = function (e) {
      var b = e.target.closest('[data-doc]');
      if (b) openDocModal(b.dataset.doc, b.dataset.item);
    };

    // Modal 2: Step
    $('msClose').onclick = $('msCancel').onclick = function () { $('modalStep').classList.remove('show'); };
    $('msSave').onclick = saveStep;
    $('msDel').onclick = deleteStep;
    document.querySelectorAll('.ms-clr').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.clr === 'p') { $('msPs').value = ''; $('msPe').value = ''; }
        else { $('msAs').value = ''; $('msAe').value = ''; }
      };
    });

    // Modal 3: Project History
    $('mphClose').onclick = $('mphCancel').onclick = function () { $('modalProjHist').classList.remove('show'); };

    // Modal 4: Item Note
    $('mnClose').onclick = $('mnCancel').onclick = function () { $('modalNote').classList.remove('show'); };
    $('mnSave').onclick = function () { saveItemNote(false); };
    $('mnClear').onclick = function () { saveItemNote(true); };

    // Modal 5: Doc Details
    $('mdClose').onclick = $('mdCancel').onclick = function () { $('modalDoc').classList.remove('show'); };
    $('mdBody').onclick = function (e) {
      var b = e.target.closest('[data-save-doc]');
      if (!b) return;
      var docNo = b.dataset.saveDoc;
      var inp = $('mdBody').querySelector('input[data-docno="' + CSS.escape(docNo) + '"]');
      if (inp) saveDocComment(docNo, inp.value.trim());
    };

    // Backdrop & Escape close
    document.querySelectorAll('.modal-back').forEach(function (m) {
      m.addEventListener('mousedown', function (e) { if (e.target === m) m.classList.remove('show'); });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-back.show').forEach(function (m) { m.classList.remove('show'); });
      }
    });
  }

  /* ===== Boot ===== */
  document.addEventListener('DOMContentLoaded', function () {
    var g = window.KSPAuth ? window.KSPAuth.requireLogin(APP_ID, LOGIN_PAGE) : { mode: 'open' };
    if (!g) return;
    S.mode = g.mode;
    S.session = g.session || null;

    if (S.mode === 'auth' && S.session) {
      var u = S.session.user;
      $('userInfoText').innerHTML = '👤 <b>' + esc(u.full_name) + '</b> · ' + esc(u.role) + (u.branch ? ' · ' + esc(u.branch) : '');
      $('btnLogout').classList.remove('hidden');
      window.KSPAuth.log(APP_ID, 'OPEN_APP', '');
    }

    var savedLang = 'th';
    try { savedLang = localStorage.getItem(LANG_KEY) || 'th'; } catch (e) {}
    var savedSite = 'HCM';
    try { savedSite = localStorage.getItem(SITE_KEY) || 'HCM'; } catch (e) {}

    bindEvents();
    applyLang(savedLang);
    loadSiteData(savedSite);
  });
})();
