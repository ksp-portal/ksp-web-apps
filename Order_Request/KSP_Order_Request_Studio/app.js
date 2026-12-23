/* KSP Order Request Studio - Main Application Logic (Full 4-Language + Unlimited Drive Resumable Upload) */
(function () {
  'use strict';

  const APP_ID = 'order_request';
  const LOGIN_PAGE = '../../index.html';
  const DRAFT_KEY = 'ksp_order_request_draft_v1';
  const LOCAL_DB_KEY = 'ksp_order_requests_local_v1';
  const LANG_KEY = 'ksp_lang';
  const DIRECT_UPLOAD_LIMIT = 15 * 1024 * 1024; // <= 15 MB via Apps Script, > 15 MB via Drive Resumable Upload (unlimited)
  const CHUNK_SIZE = 8 * 1024 * 1024;           // 8 MB chunks (multiple of 256 KB required by Google Drive API)

  const state = {
    lang: 'th',
    authMode: 'open',
    role: 'admin',
    user: null,
    session: null,
    company: 'th',
    category: 'FOOD',
    activeView: 'form',
    requestNo: '',
    files: { TOR: [], DRAWING: [], PHOTO: [], OTHER: [] },
    coItems: [{ code: '', desc: '', qty: '1', unit: 'Set', remark: '' }],
    assetItems: [{ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' }],
    extraItems: [{ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' }],
    categoryData: {},
    dashboardRows: [],
    previewRecord: null
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  function dict() {
    const all = window.KSP_OR_I18N || {};
    return all[state.lang] || all.th || {};
  }

  function t(key, vars) {
    let val = dict()[key];
    if (val === undefined) val = ((window.KSP_OR_I18N || {}).th || {})[key] || key;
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

  function genTempRequestNo(cat) {
    const d = new Date();
    const ym = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0');
    const rand = String(Math.floor(100 + Math.random() * 900));
    return `DRAFT-${cat}-${ym}-${rand}`;
  }

  function formatBytes(b) {
    if (!b) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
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
      $('inRequester').value = state.user.full_name || state.user.username;
      if (String(state.user.branch || '').toUpperCase() === 'VN') state.company = 'vn';
    } else {
      $('userInfoText').innerHTML = `👤 <b>Local Mode</b> · admin`;
    }

    try { state.lang = localStorage.getItem(LANG_KEY) || 'th'; } catch (e) {}
    applyCompany(state.company);

    const due = new Date(Date.now() + 5 * 86400000);
    $('f_due_date').value = due.toISOString().slice(0, 10);

    // Build initial checkboxes in current language
    renderCheckboxGroup('grpCustomerStatus', t('optsCustomerStatus'), 'custStatus', 3, 'f_customer_status_other');
    renderCheckboxGroup('grpSupportScope', t('optsSupportScope'), 'suppScope', 0, 'f_support_scope_other');

    loadDraft(true);
    if (!state.requestNo) {
      state.requestNo = genTempRequestNo(state.category);
      $('inReqNo').value = state.requestNo;
    }

    applyLanguage(state.lang, true);
    selectCategory(state.category, true);
    bindEvents();
    updateProgressBadges();
    loadDashboard();
  }

  /* ==================== LANGUAGE & COMPANY ==================== */
  function renderSyncStatusBox() {
    if (state.authMode === 'auth' && state.user) {
      $('syncInfoBox').innerHTML = `<span style="color:var(--green)">${esc(t('syncOnlineTitle'))}</span><br>${esc(t('syncOnlineDesc'))}`;
      $('mModePill').textContent = t('modeOnline');
      $('mModePill').className = 'pill ok';
    } else {
      $('syncInfoBox').innerHTML = `<span style="color:var(--amber)">${esc(t('syncLocalTitle'))}</span><br>${esc(t('syncLocalDesc'))}`;
      $('mModePill').textContent = t('modeLocal');
      $('mModePill').className = 'pill warn';
    }
  }

  function getCheckedIndices(containerId) {
    const wrap = $(containerId);
    if (!wrap) return [];
    return Array.from(wrap.querySelectorAll('input[type="checkbox"]:checked')).map((c) => Number(c.dataset.idx));
  }

  function applyCheckedIndices(containerId, indices, otherInputId) {
    const wrap = $(containerId);
    if (!wrap) return;
    const set = new Set(indices || []);
    wrap.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = set.has(Number(cb.dataset.idx));
      cb.closest('.check-item').classList.toggle('checked', cb.checked);
    });
    if (otherInputId) {
      const total = wrap.querySelectorAll('input[type="checkbox"]').length;
      const lastChecked = set.has(total - 1);
      $(otherInputId).classList.toggle('hidden', !lastChecked);
    }
  }

  function applyLanguage(lang, isInit) {
    // Preserve current checkbox indices and category values before re-rendering text
    const custIdx = isInit ? null : getCheckedIndices('grpCustomerStatus');
    const suppIdx = isInit ? null : getCheckedIndices('grpSupportScope');
    const foodIdx = (!isInit && state.category === 'FOOD') ? getCheckedIndices('grpFoodCats') : null;
    const farmIdx = (!isInit && state.category === 'FARM') ? getCheckedIndices('grpFarmSystems') : null;
    const feedIdx = (!isInit && state.category === 'FEED') ? getCheckedIndices('grpFeedAreas') : null;
    if (!isInit) state.categoryData[state.category] = collectCategoryData(state.category);

    state.lang = (window.KSP_OR_I18N && window.KSP_OR_I18N[lang]) ? lang : 'th';
    try { localStorage.setItem(LANG_KEY, state.lang); } catch (e) {}
    document.documentElement.lang = state.lang;
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.toggle('active', b.dataset.lang === state.lang));

    // Translate all static text & placeholders
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.dataset.i18n;
      const val = t(k);
      if (typeof val === 'string') el.textContent = val;
    });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
      const k = el.dataset.i18nPh;
      const val = t(k);
      if (typeof val === 'string') el.placeholder = val;
    });

    // Re-render common checkbox groups preserving selections
    if (!isInit) {
      const custOther = $('f_customer_status_other').value;
      const suppOther = $('f_support_scope_other').value;
      renderCheckboxGroup('grpCustomerStatus', t('optsCustomerStatus'), 'custStatus', 3, 'f_customer_status_other');
      renderCheckboxGroup('grpSupportScope', t('optsSupportScope'), 'suppScope', 0, 'f_support_scope_other');
      applyCheckedIndices('grpCustomerStatus', custIdx, 'f_customer_status_other');
      applyCheckedIndices('grpSupportScope', suppIdx, 'f_support_scope_other');
      $('f_customer_status_other').value = custOther;
      $('f_support_scope_other').value = suppOther;

      // Re-render current category dynamic fields in new language
      $('catDetailHeading').textContent = t('catHead' + state.category);
      renderCategoryFields(state.category);
      restoreCategoryData(state.category, state.categoryData[state.category] || {});
      if (foodIdx) applyCheckedIndices('grpFoodCats', foodIdx, 'cd_food_other');
      if (farmIdx) applyCheckedIndices('grpFarmSystems', farmIdx, 'cd_farm_other');
      if (feedIdx) applyCheckedIndices('grpFeedAreas', feedIdx, 'cd_feed_other');
      renumberVisibleSections();
    }

    renderSyncStatusBox();
    updateProgressBadges();
    renderDashboardTable();
    if (state.activeView === 'preview') renderA4Preview();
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

  /* ==================== CHECKBOX GROUP HELPER ==================== */
  function renderCheckboxGroup(containerId, options, name, maxSelect, otherInputId) {
    const wrap = $(containerId);
    if (!wrap || !Array.isArray(options)) return;
    wrap.innerHTML = options.map((opt, idx) => `
      <label class="check-item">
        <input type="checkbox" name="${name}" value="${esc(opt)}" data-idx="${idx}">
        <span>${esc(opt)}</span>
      </label>
    `).join('');

    wrap.onchange = (e) => {
      if (e.target.type !== 'checkbox') return;
      const checked = Array.from(wrap.querySelectorAll('input[type="checkbox"]:checked'));
      if (maxSelect > 0 && checked.length > maxSelect) {
        e.target.checked = false;
        showToast(t('msgMaxSelect', { n: maxSelect }), 'err');
        return;
      }
      wrap.querySelectorAll('.check-item').forEach((lbl) => {
        lbl.classList.toggle('checked', lbl.querySelector('input').checked);
      });
      if (otherInputId) {
        const lastIdx = options.length - 1;
        const hasOther = checked.some((c) => Number(c.dataset.idx) === lastIdx);
        $(otherInputId).classList.toggle('hidden', !hasOther);
      }
      updateProgressBadges();
    };
  }

  function getCheckedValues(containerId, otherInputId) {
    const wrap = $(containerId);
    if (!wrap) return [];
    const vals = Array.from(wrap.querySelectorAll('input[type="checkbox"]:checked')).map((c) => c.value);
    if (otherInputId && !$(otherInputId).classList.contains('hidden')) {
      const txt = $(otherInputId).value.trim();
      if (txt) vals.push('Other: ' + txt);
    }
    return vals;
  }

  function setCheckedValues(containerId, values, otherInputId) {
    const list = Array.isArray(values) ? values : [];
    const wrap = $(containerId);
    if (!wrap) return;
    let otherTxt = '';
    list.forEach((v) => { if (String(v).startsWith('Other: ')) otherTxt = String(v).slice(7); });
    const cbs = Array.from(wrap.querySelectorAll('input[type="checkbox"]'));
    cbs.forEach((cb) => {
      cb.checked = list.includes(cb.value);
      cb.closest('.check-item').classList.toggle('checked', cb.checked);
    });
    if (otherInputId) {
      const lastCb = cbs[cbs.length - 1];
      const hasOther = (lastCb && lastCb.checked) || Boolean(otherTxt);
      $(otherInputId).classList.toggle('hidden', !hasOther);
      $(otherInputId).value = otherTxt;
    }
  }

  /* ==================== AUTO-RENUMBER VISIBLE SECTIONS (ALL 7 CATEGORIES, 4 LANGUAGES) ==================== */
  function replaceSectionNum(text, newNum) {
    return String(text || '')
      .replace(/(หมวดที่\s*)\d+/, '$1' + newNum)
      .replace(/(Section\s*)\d+/i, '$1' + newNum)
      .replace(/(Phần\s*)\d+/i, '$1' + newNum)
      .replace(/(第\s*)\d+(\s*部分)/, '$1' + newNum + '$2');
  }

  function renumberVisibleSections() {
    const secIds = ['secCategory', 'secGeneral', 'secSchedule', 'secCategoryDetail', 'secAttachments'];
    let stepNo = 0;
    let groupNo = 0;
    secIds.forEach((id) => {
      const sec = $(id);
      if (!sec || sec.classList.contains('hidden')) return;
      stepNo++;
      const badge = sec.querySelector('.step-num');
      if (badge) badge.textContent = String(stepNo);

      if (id !== 'secCategory') {
        groupNo++;
        const titleSpan = id === 'secCategoryDetail'
          ? $('catDetailHeading')
          : sec.querySelector('.section-title [data-i18n]');
        if (titleSpan) {
          const baseTxt = id === 'secCategoryDetail'
            ? t('catHead' + state.category)
            : t(titleSpan.getAttribute('data-i18n'));
          titleSpan.textContent = replaceSectionNum(baseTxt, groupNo);
        }
      }

      const navBtn = document.querySelector(`.step-link[data-jump="${id}"]`);
      if (navBtn && !navBtn.classList.contains('hidden')) {
        const navSpan = navBtn.querySelector('[data-i18n]');
        if (navSpan) {
          const baseNav = t(navSpan.getAttribute('data-i18n'));
          navSpan.textContent = baseNav.replace(/^\d+\.\s*/, `${stepNo}. `);
        }
      }
    });
  }

  /* ==================== CATEGORY-SPECIFIC DYNAMIC FIELDS ==================== */
  function selectCategory(cat, silent) {
    if (!silent) state.categoryData[state.category] = collectCategoryData(state.category);
    state.category = cat;

    document.querySelectorAll('.cat-card').forEach((c) => c.classList.toggle('active', c.dataset.cat === cat));
    document.querySelectorAll('[data-cat-quick]').forEach((b) => b.classList.toggle('active', b.dataset.catQuick === cat));
    $('catBadgeLabel').textContent = cat;
    $('catDetailPill').textContent = cat;
    $('mCat').textContent = cat;
    $('chkStep1').textContent = cat;

    if (state.requestNo.startsWith('DRAFT-')) {
      state.requestNo = genTempRequestNo(cat);
      $('inReqNo').value = state.requestNo;
    }

    $('catDetailHeading').textContent = t('catHead' + cat);
    // For ASSET & EXTRA, hide both General & Schedule; for CO, hide Schedule (หมวดที่ 2)
    const isSimpleCat = (cat === 'ASSET' || cat === 'EXTRA');
    const hideSchedule = isSimpleCat || cat === 'CO';
    $('secGeneral').classList.toggle('hidden', isSimpleCat);
    $('secSchedule').classList.toggle('hidden', hideSchedule);
    document.querySelectorAll('[data-jump="secGeneral"]').forEach((el) => {
      el.classList.toggle('hidden', isSimpleCat);
    });
    document.querySelectorAll('[data-jump="secSchedule"]').forEach((el) => {
      el.classList.toggle('hidden', hideSchedule);
    });
    renderCategoryFields(cat);
    restoreCategoryData(cat, state.categoryData[cat] || {});
    renumberVisibleSections();
    updateProgressBadges();
    if (state.activeView === 'preview') renderA4Preview();
  }

  function renderCategoryFields(cat) {
    const box = $('catDetailContainer');
    if (cat === 'FOOD') {
      box.innerHTML = `
        <div class="grid-2">
          <div class="col-span-2">
            <label class="field-label">${esc(t('foodWorkCats'))} <span class="req">*</span></label>
            <div class="check-grid" id="grpFoodCats"></div>
            <input type="text" id="cd_food_other" class="hidden" style="margin-top:8px" placeholder="${esc(t('phFoodOther'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('foodZone'))}</label>
            <select id="cd_food_zone">
              <option value="">${esc(t('foodZonePh'))}</option>
              <option value="Food Processing Plant">${esc(t('foodZone1'))}</option>
              <option value="Slaughterhouse">${esc(t('foodZone2'))}</option>
              <option value="Cold Storage / Chiller">${esc(t('foodZone3'))}</option>
              <option value="Cleanroom / High Care">${esc(t('foodZone4'))}</option>
              <option value="Office / Utility Building">${esc(t('foodZone5'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('foodStd'))}</label>
            <input type="text" id="cd_food_std" placeholder="${esc(t('phFoodStd'))}">
          </div>
        </div>
      `;
      renderCheckboxGroup('grpFoodCats', t('optsFoodCats'), 'foodCats', 0, 'cd_food_other');
    } else if (cat === 'FARM') {
      box.innerHTML = `
        <div class="grid-3">
          <div>
            <label class="field-label">${esc(t('farmAnimal'))} <span class="req">*</span></label>
            <select id="cd_farm_animal">
              <option value="">${esc(t('farmAnimalPh'))}</option>
              <option value="Broiler">${esc(t('farmA1'))}</option>
              <option value="Layer">${esc(t('farmA2'))}</option>
              <option value="Breeder">${esc(t('farmA3'))}</option>
              <option value="Swine">${esc(t('farmA4'))}</option>
              <option value="Aqua">${esc(t('farmA5'))}</option>
              <option value="Other">${esc(t('farmA6'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('farmHouses'))}</label>
            <input type="number" id="cd_farm_houses" min="1" placeholder="${esc(t('phFarmHouses'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('farmDim'))}</label>
            <input type="text" id="cd_farm_dim" placeholder="${esc(t('phFarmDim'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('farmCap'))}</label>
            <input type="text" id="cd_farm_cap" placeholder="${esc(t('phFarmCap'))}">
          </div>
          <div class="col-span-2">
            <label class="field-label">${esc(t('farmPower'))}</label>
            <select id="cd_farm_power">
              <option value="3-Phase 380V">${esc(t('farmP1'))}</option>
              <option value="1-Phase 220V">${esc(t('farmP2'))}</option>
              <option value="No Grid / Generator">${esc(t('farmP3'))}</option>
            </select>
          </div>
        </div>
        <div style="margin-top:14px">
          <label class="field-label">${esc(t('farmSys'))} <span class="req">*</span></label>
          <div class="check-grid" id="grpFarmSystems"></div>
          <input type="text" id="cd_farm_other" class="hidden" style="margin-top:8px" placeholder="${esc(t('phFarmOther'))}">
        </div>
      `;
      renderCheckboxGroup('grpFarmSystems', t('optsFarmSys'), 'farmSys', 0, 'cd_farm_other');
    } else if (cat === 'FEED') {
      box.innerHTML = `
        <div class="grid-3">
          <div>
            <label class="field-label">${esc(t('feedType'))} <span class="req">*</span></label>
            <select id="cd_feed_type">
              <option value="">${esc(t('feedTypePh'))}</option>
              <option value="New Plant">${esc(t('feedT1'))}</option>
              <option value="Expansion">${esc(t('feedT2'))}</option>
              <option value="Modify / Retrofit">${esc(t('feedT3'))}</option>
              <option value="Spare Parts / Service">${esc(t('feedT4'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('feedTph'))}</label>
            <input type="text" id="cd_feed_tph" placeholder="${esc(t('phFeedTph'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('feedProd'))}</label>
            <select id="cd_feed_product">
              <option value="Livestock Pellet">${esc(t('feedPr1'))}</option>
              <option value="Mash Feed">${esc(t('feedPr2'))}</option>
              <option value="Aqua / Extruded">${esc(t('feedPr3'))}</option>
              <option value="Premix / Other">${esc(t('feedPr4'))}</option>
            </select>
          </div>
        </div>
        <div style="margin-top:14px">
          <label class="field-label">${esc(t('feedAreas'))} <span class="req">*</span></label>
          <div class="check-grid" id="grpFeedAreas"></div>
          <input type="text" id="cd_feed_other" class="hidden" style="margin-top:8px" placeholder="${esc(t('phFeedOther'))}">
        </div>
      `;
      renderCheckboxGroup('grpFeedAreas', t('optsFeedAreas'), 'feedAreas', 0, 'cd_feed_other');
    } else if (cat === 'SPECIAL') {
      box.innerHTML = `
        <div class="grid-2">
          <div>
            <label class="field-label">${esc(t('specGroup'))} <span class="req">*</span></label>
            <select id="cd_spec_group">
              <option value="">${esc(t('specGroupPh'))}</option>
              <option value="Solar Rooftop / Energy">${esc(t('specG1'))}</option>
              <option value="Biogas / Wastewater">${esc(t('specG2'))}</option>
              <option value="Automation / Robot">${esc(t('specG3'))}</option>
              <option value="IoT / SCADA">${esc(t('specG4'))}</option>
              <option value="Custom Machine">${esc(t('specG5'))}</option>
              <option value="Other">${esc(t('specG6'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('specBudget'))}</label>
            <input type="text" id="cd_spec_budget" placeholder="${esc(t('phSpecBudget'))}">
          </div>
          <div class="col-span-2">
            <label class="field-label">${esc(t('specObj'))} <span class="req">*</span></label>
            <textarea id="cd_spec_objective" rows="2" placeholder="${esc(t('phSpecObj'))}"></textarea>
          </div>
          <div class="col-span-2">
            <label class="field-label">${esc(t('specKpi'))}</label>
            <input type="text" id="cd_spec_kpi" placeholder="${esc(t('phSpecKpi'))}">
          </div>
        </div>
      `;
    } else if (cat === 'CO') {
      box.innerHTML = `
        <div class="grid-3">
          <div>
            <label class="field-label">${esc(t('coType'))} <span class="req">*</span></label>
            <select id="cd_co_order_type">
              <option value="">${esc(t('coTypePh'))}</option>
              <option value="Standard Equipment">${esc(t('coT1'))}</option>
              <option value="Spare Parts">${esc(t('coT2'))}</option>
              <option value="Made-to-Order / Panel">${esc(t('coT3'))}</option>
              <option value="Service / Installation">${esc(t('coT4'))}</option>
              <option value="Additional / Extra Order">${esc(t('coT5'))}</option>
              <option value="Other">${esc(t('coT6'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('coRef'))}</label>
            <input type="text" id="cd_co_ref" placeholder="${esc(t('phCoRef'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('coRefReq'))}</label>
            <input type="text" id="cd_co_ref_req" placeholder="${esc(t('phCoRefReq'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('coScope'))} <span class="req">*</span></label>
            <select id="cd_co_delivery_scope">
              <option value="Supply Only">${esc(t('coS1'))}</option>
              <option value="Supply & Install">${esc(t('coS2'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('coMethod'))}</label>
            <select id="cd_co_delivery_method">
              <option value="Site Delivery">${esc(t('coM1'))}</option>
              <option value="Customer Pickup">${esc(t('coM2'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('coAddr'))}</label>
            <input type="text" id="cd_co_delivery_addr" placeholder="${esc(t('phCoAddr'))}">
          </div>
        </div>

        <div style="margin-top:16px">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <label class="field-label" style="margin:0">${esc(t('coItemsTitle'))} <span class="req">*</span></label>
            <button type="button" class="btn btn-xs btn-primary" id="btnAddCoItem">${esc(t('btnAddCoItem'))}</button>
          </div>
          <div class="items-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:40px">#</th>
                  <th style="width:150px">${esc(t('thCoCode'))}</th>
                  <th>${esc(t('thCoDesc'))}</th>
                  <th style="width:85px">${esc(t('thCoQty'))}</th>
                  <th style="width:85px">${esc(t('thCoUnit'))}</th>
                  <th style="width:160px">${esc(t('thCoRemark'))}</th>
                  <th style="width:46px"></th>
                </tr>
              </thead>
              <tbody id="coItemsTbody"></tbody>
            </table>
          </div>
        </div>
      `;
      renderCoItemsTable();
      $('btnAddCoItem').addEventListener('click', () => {
        state.coItems.push({ code: '', desc: '', qty: '1', unit: 'Set', remark: '' });
        renderCoItemsTable();
      });
    } else if (cat === 'ASSET') {
      box.innerHTML = `
        <div class="grid-2">
          <div>
            <label class="field-label">${esc(t('assetType'))} <span class="req">*</span></label>
            <select id="cd_asset_type">
              <option value="">${esc(t('assetTypePh'))}</option>
              <option value="Machinery & Tools">${esc(t('assetT1'))}</option>
              <option value="Office Equipment & Furniture">${esc(t('assetT2'))}</option>
              <option value="IT & Computer">${esc(t('assetT3'))}</option>
              <option value="Safety & PPE">${esc(t('assetT4'))}</option>
              <option value="Factory Consumables & Supplies">${esc(t('assetT5'))}</option>
              <option value="Vehicle & Forklift">${esc(t('assetT6'))}</option>
              <option value="Other">${esc(t('assetT7'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('assetDept'))} <span class="req">*</span></label>
            <input type="text" id="cd_asset_dept" placeholder="${esc(t('phAssetDept'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('assetReason'))} <span class="req">*</span></label>
            <select id="cd_asset_reason">
              <option value="">${esc(t('assetReasonPh'))}</option>
              <option value="Replacement">${esc(t('assetR1'))}</option>
              <option value="Expansion">${esc(t('assetR2'))}</option>
              <option value="Replenishment">${esc(t('assetR3'))}</option>
              <option value="Safety / Compliance">${esc(t('assetR4'))}</option>
              <option value="Other">${esc(t('assetR5'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('assetBudget'))}</label>
            <input type="text" id="cd_asset_budget" placeholder="${esc(t('phAssetBudget'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('fPriority'))}</label>
            <select id="cd_asset_priority">
              <option value="normal">${esc(t('priNormal'))}</option>
              <option value="urgent">${esc(t('priUrgent'))}</option>
              <option value="critical">${esc(t('priCritical'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('fDueDate'))}</label>
            <input type="date" id="cd_asset_due_date" value="${esc($('f_due_date').value || '')}">
          </div>
        </div>

        <div style="margin-top:16px">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <label class="field-label" style="margin:0">${esc(t('assetItemsTitle'))} <span class="req">*</span></label>
            <button type="button" class="btn btn-xs btn-primary" id="btnAddAssetItem">${esc(t('btnAddAssetItem'))}</button>
          </div>
          <div class="items-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:40px">#</th>
                  <th style="width:150px">${esc(t('thCoCode'))}</th>
                  <th>${esc(t('thCoDesc'))}</th>
                  <th style="width:85px">${esc(t('thCoQty'))}</th>
                  <th style="width:85px">${esc(t('thCoUnit'))}</th>
                  <th style="width:160px">${esc(t('thCoRemark'))}</th>
                  <th style="width:46px"></th>
                </tr>
              </thead>
              <tbody id="assetItemsTbody"></tbody>
            </table>
          </div>
        </div>
      `;
      renderAssetItemsTable();
      $('btnAddAssetItem').addEventListener('click', () => {
        state.assetItems.push({ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' });
        renderAssetItemsTable();
      });
      if ($('cd_asset_priority')) $('cd_asset_priority').addEventListener('change', updateProgressBadges);
    } else if (cat === 'EXTRA') {
      box.innerHTML = `
        <div class="grid-3">
          <div>
            <label class="field-label">${esc(t('extraOrigCat'))} <span class="req">*</span></label>
            <select id="cd_extra_orig_cat">
              <option value="">${esc(t('extraOrigCatPh'))}</option>
              <option value="FEED">FEED</option>
              <option value="FARM">FARM</option>
              <option value="FOOD">FOOD</option>
              <option value="SPECIAL">SPECIAL</option>
              <option value="CO">CO</option>
            </select>
          </div>
          <div class="ac-wrap">
            <label class="field-label">${esc(t('extraProject'))} <span class="req">*</span></label>
            <input type="text" id="cd_extra_project" autocomplete="off" placeholder="${esc(t('phExtraProject'))}">
            <div class="ac-list" id="extraProjAcList"></div>
          </div>
          <div>
            <label class="field-label">${esc(t('extraRefNo'))}</label>
            <input type="text" id="cd_extra_ref" placeholder="${esc(t('phExtraRefNo'))}">
          </div>
          <div>
            <label class="field-label">${esc(t('extraReason'))} <span class="req">*</span></label>
            <select id="cd_extra_reason">
              <option value="">${esc(t('extraReasonPh'))}</option>
              <option value="Site Shortage">${esc(t('extraR1'))}</option>
              <option value="Customer Add-on / VO">${esc(t('extraR2'))}</option>
              <option value="Damaged / Replace">${esc(t('extraR3'))}</option>
              <option value="Site Modification">${esc(t('extraR4'))}</option>
              <option value="Other">${esc(t('extraR5'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('fPriority'))}</label>
            <select id="cd_extra_priority">
              <option value="normal">${esc(t('priNormal'))}</option>
              <option value="urgent">${esc(t('priUrgent'))}</option>
              <option value="critical">${esc(t('priCritical'))}</option>
            </select>
          </div>
          <div>
            <label class="field-label">${esc(t('fDueDate'))}</label>
            <input type="date" id="cd_extra_due_date" value="${esc($('f_due_date').value || '')}">
          </div>
          <div class="col-span-2">
            <label class="field-label">${esc(t('extraSite'))}</label>
            <input type="text" id="cd_extra_site" placeholder="${esc(t('phExtraSite'))}">
          </div>
        </div>

        <div style="margin-top:16px">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <label class="field-label" style="margin:0">${esc(t('extraItemsTitle'))} <span class="req">*</span></label>
            <button type="button" class="btn btn-xs btn-primary" id="btnAddExtraItem">${esc(t('btnAddExtraItem'))}</button>
          </div>
          <div class="items-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:40px">#</th>
                  <th style="width:150px">${esc(t('thCoCode'))}</th>
                  <th>${esc(t('thCoDesc'))}</th>
                  <th style="width:85px">${esc(t('thCoQty'))}</th>
                  <th style="width:85px">${esc(t('thCoUnit'))}</th>
                  <th style="width:160px">${esc(t('thCoRemark'))}</th>
                  <th style="width:46px"></th>
                </tr>
              </thead>
              <tbody id="extraItemsTbody"></tbody>
            </table>
          </div>
        </div>
      `;
      renderExtraItemsTable();
      $('btnAddExtraItem').addEventListener('click', () => {
        state.extraItems.push({ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' });
        renderExtraItemsTable();
      });
      if ($('cd_extra_priority')) $('cd_extra_priority').addEventListener('change', updateProgressBadges);
      bindExtraProjectAutocomplete();
    }
  }

  function bindExtraProjectAutocomplete() {
    const inp = $('cd_extra_project');
    const listEl = $('extraProjAcList');
    const catSel = $('cd_extra_orig_cat');
    if (!inp || !listEl) return;

    const renderMatches = () => {
      const q = inp.value.trim().toLowerCase();
      const selCat = catSel ? catSel.value : '';
      const validCats = ['FEED', 'FARM', 'FOOD', 'SPECIAL', 'CO'];
      const source = (state.dashboardRows || []).filter((r) => {
        const c = String(r.category || '').toUpperCase();
        if (!validCats.includes(c)) return false;
        if (selCat && c !== selCat) return false;
        if (!q) return true;
        const hay = `${r.project_name || ''} ${r.customer_name || ''} ${r.request_no || ''} ${r.site_location || ''}`.toLowerCase();
        return hay.includes(q);
      }).slice(0, 15);

      if (!source.length) {
        listEl.style.display = 'none';
        return;
      }
      listEl.innerHTML = source.map((r, idx) => `
        <div class="ac-item" data-ac-idx="${idx}">
          <div class="ac-item-top">
            <span>${esc(r.project_name || '-')}</span>
            <span class="cat-pill">${esc(r.category)}</span>
          </div>
          <div class="ac-item-sub">${esc(r.request_no)} · ${esc(r.customer_name || '-')}${r.site_location ? ' · ' + esc(String(r.site_location).slice(0, 45)) : ''}</div>
        </div>
      `).join('');
      listEl.style.display = 'block';

      listEl.querySelectorAll('.ac-item').forEach((item) => {
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const r = source[Number(item.dataset.acIdx)];
          if (!r) return;
          inp.value = r.customer_name ? `${r.project_name} (${r.customer_name})` : (r.project_name || '');
          if (catSel && validCats.includes(String(r.category || '').toUpperCase())) {
            catSel.value = String(r.category).toUpperCase();
          }
          if ($('cd_extra_ref')) $('cd_extra_ref').value = r.request_no || '';
          if ($('cd_extra_site') && r.site_location) $('cd_extra_site').value = r.site_location;
          listEl.style.display = 'none';
          updateProgressBadges();
        });
      });
    };

    inp.addEventListener('focus', renderMatches);
    inp.addEventListener('input', renderMatches);
    if (catSel) catSel.addEventListener('change', () => { if (document.activeElement === inp) renderMatches(); });
    inp.addEventListener('blur', () => { setTimeout(() => { listEl.style.display = 'none'; }, 150); });
  }

  /* ==================== ERP ITEM AUTOCOMPLETE + NEW BUTTON (CO / ASSET / EXTRA) ==================== */
  function searchErpItems(query) {
    const raw = String(query || '').trim().toLowerCase();
    if (!raw || raw === 'new') return [];
    const tokens = raw.split(/\s+/).filter(Boolean);
    const items = Array.isArray(window.KSP_ERP_ITEMS) ? window.KSP_ERP_ITEMS : [];
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const r = items[i];
      // Format: [site(0=BD,1=HD), item_code, description, uom, unit_cost, current_unit_cost, is_boq]
      // STRICT POLICY: Never expose unit_cost / current_unit_cost!
      const code = String(r[1] || '');
      const desc = String(r[2] || '');
      const hay = (code + ' ' + desc).toLowerCase();
      let ok = true;
      for (let k = 0; k < tokens.length; k++) {
        if (hay.indexOf(tokens[k]) < 0) { ok = false; break; }
      }
      if (ok) {
        out.push({ site: r[0] === 1 ? 'HD' : 'BD', code, desc, uom: String(r[3] || 'PCS') });
        if (out.length >= 15) break;
      }
    }
    return out;
  }

  let _itemAcTimer = null;
  let _itemAcSeq = 0;

  function hideItemAcFloat() {
    clearTimeout(_itemAcTimer);
    _itemAcSeq++;
    const fl = $('itemAcFloat');
    if (fl) fl.style.display = 'none';
  }

  function renderItemAcMatches(fl, q, matches, itemsArr, idx, rerenderFn, tbodyId, statusMsg) {
    const newRowHtml = `
      <div class="ac-item" data-ac-new="1" style="background:rgba(245,158,11,.1);">
        <div class="ac-item-top" style="color:#fcd34d;">
          <span>${esc(t('acNewTitle'))}</span>
          <span class="cat-pill" style="background:#f59e0b; color:#0f172a; border:none">NEW</span>
        </div>
        <div class="ac-item-sub">${esc(t('acNewSub'))}</div>
      </div>
    `;

    const bodyHtml = statusMsg
      ? `<div class="ac-item" style="cursor:default; color:var(--accent); font-size:12px;">${esc(statusMsg)}</div>`
      : (matches.length ? matches.map((m, mi) => `
        <div class="ac-item" data-ac-m="${mi}">
          <div class="ac-item-top">
            <span style="color:#38bdf8">${esc(m.code)}</span>
            <span class="cat-pill">${esc(m.site)} · ${esc(m.uom)}</span>
          </div>
          <div class="ac-item-sub">${esc(m.desc)}</div>
        </div>
      `).join('') : `<div class="ac-item" style="cursor:default; color:var(--muted); font-size:12px;">${esc(t('acNoMatch'))} "${esc(q)}"</div>`);

    fl.innerHTML = bodyHtml + newRowHtml;
    fl.style.display = 'block';

    fl.querySelectorAll('.ac-item[data-ac-m]').forEach((el) => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const m = matches[Number(el.dataset.acM)];
        if (!m) return;
        itemsArr[idx].code = m.code;
        itemsArr[idx].desc = m.desc;
        if (m.uom) itemsArr[idx].unit = m.uom;
        hideItemAcFloat();
        rerenderFn();
        updateProgressBadges();
      });
    });

    const newBtn = fl.querySelector('.ac-item[data-ac-new]');
    if (newBtn) {
      newBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        itemsArr[idx].code = 'NEW';
        hideItemAcFloat();
        rerenderFn();
        const tb = $(tbodyId);
        const descInp = tb && tb.querySelector(`input[data-it-idx="${idx}"][data-it-field="desc"]`);
        if (descInp) descInp.focus();
        updateProgressBadges();
      });
    }
  }

  function showItemAcFloat(anchorEl, query, itemsArr, idx, rerenderFn, tbodyId) {
    const fl = $('itemAcFloat');
    if (!fl || !anchorEl) return;
    const q = String(query || '').trim();
    if (q.length < 2 || q.toUpperCase() === 'NEW') {
      hideItemAcFloat();
      return;
    }

    const rect = anchorEl.getBoundingClientRect();
    const width = Math.max(rect.width, 380);
    const left = Math.min(rect.left, window.innerWidth - width - 12);
    fl.style.left = Math.max(8, left) + 'px';
    fl.style.top = (rect.bottom + 4) + 'px';
    fl.style.width = width + 'px';

    // Cloud Server-Side Search (cost-free: server strips unit_cost & current_cost)
    if (state.authMode === 'auth' && state.session && state.session.token && window.KSPAuth && KSPAuth.apiUrl()) {
      clearTimeout(_itemAcTimer);
      const seq = ++_itemAcSeq;
      renderItemAcMatches(fl, q, [], itemsArr, idx, rerenderFn, tbodyId, t('acSearching'));
      _itemAcTimer = setTimeout(async () => {
        try {
          const res = await KSPAuth.call('searchErpItems', {
            token: state.session.token,
            app: 'order_request',
            q,
            site: 'ALL',
            limit: 20
          });
          if (seq !== _itemAcSeq) return;
          if (!res || !res.ok) {
            renderItemAcMatches(fl, q, [], itemsArr, idx, rerenderFn, tbodyId, (res && res.message) || 'ไม่สามารถค้นหา ERP ได้');
            return;
          }
          const matches = (res.items || []).map((r) => ({
            site: r.site === 'HD' ? 'HD' : 'BD',
            code: String(r.item || ''),
            desc: String(r.desc || ''),
            uom: String(r.um || 'PCS')
          }));
          renderItemAcMatches(fl, q, matches, itemsArr, idx, rerenderFn, tbodyId, '');
        } catch (e) {
          if (seq !== _itemAcSeq) return;
          renderItemAcMatches(fl, q, [], itemsArr, idx, rerenderFn, tbodyId, t('acConnErr'));
        }
      }, 240);
      return;
    }

    // Local fallback
    const matches = searchErpItems(q);
    renderItemAcMatches(fl, q, matches, itemsArr, idx, rerenderFn, tbodyId, '');
  }

  function renderEditableItemsTable(tbodyId, itemsArr, rerenderFn) {
    const tb = $(tbodyId);
    if (!tb) return;
    tb.innerHTML = itemsArr.map((it, idx) => {
      const isNew = String(it.code || '').trim().toUpperCase() === 'NEW';
      return `
      <tr>
        <td style="text-align:center; color:var(--muted)">${idx + 1}</td>
        <td>
          <div class="code-cell-wrap">
            <input type="text" class="${isNew ? 'input-is-new' : ''}" data-it-idx="${idx}" data-it-field="code" value="${esc(it.code)}" autocomplete="off" placeholder="${esc(t('phCoCode'))}">
            <button type="button" class="btn-new-item ${isNew ? 'active' : ''}" data-it-new="${idx}" title="Item ใหม่ ไม่มี Item Code">NEW</button>
          </div>
        </td>
        <td><input type="text" data-it-idx="${idx}" data-it-field="desc" value="${esc(it.desc)}" autocomplete="off" placeholder="${esc(t('phCoDesc'))}"></td>
        <td><input type="number" min="0" step="any" data-it-idx="${idx}" data-it-field="qty" value="${esc(it.qty)}"></td>
        <td><input type="text" data-it-idx="${idx}" data-it-field="unit" value="${esc(it.unit)}" placeholder="${esc(t('phCoUnit'))}"></td>
        <td><input type="text" data-it-idx="${idx}" data-it-field="remark" value="${esc(it.remark)}" placeholder="${esc(t('phCoRemark'))}"></td>
        <td style="text-align:center">
          <button type="button" class="btn btn-xs btn-danger" data-it-del="${idx}" ${itemsArr.length <= 1 ? 'disabled' : ''}>✕</button>
        </td>
      </tr>`;
    }).join('');

    tb.querySelectorAll('input[data-it-idx]').forEach((inp) => {
      const i = Number(inp.dataset.itIdx);
      const f = inp.dataset.itField;
      inp.addEventListener('input', (e) => {
        itemsArr[i][f] = e.target.value;
        if (f === 'code' || f === 'desc') {
          showItemAcFloat(inp, e.target.value, itemsArr, i, rerenderFn, tbodyId);
        }
        updateProgressBadges();
      });
      if (f === 'code' || f === 'desc') {
        inp.addEventListener('focus', (e) => {
          if (e.target.value.trim().length >= 2) {
            showItemAcFloat(inp, e.target.value, itemsArr, i, rerenderFn, tbodyId);
          }
        });
        inp.addEventListener('blur', () => { setTimeout(hideItemAcFloat, 160); });
      }
    });

    tb.querySelectorAll('button[data-it-new]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.itNew);
        const curIsNew = String(itemsArr[i].code || '').trim().toUpperCase() === 'NEW';
        itemsArr[i].code = curIsNew ? '' : 'NEW';
        hideItemAcFloat();
        rerenderFn();
        const targetField = curIsNew ? 'code' : 'desc';
        const nextInp = $(tbodyId) && $(tbodyId).querySelector(`input[data-it-idx="${i}"][data-it-field="${targetField}"]`);
        if (nextInp) nextInp.focus();
        updateProgressBadges();
      });
    });

    tb.querySelectorAll('button[data-it-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.itDel);
        if (itemsArr.length > 1) {
          itemsArr.splice(i, 1);
          rerenderFn();
        }
      });
    });
  }

  function renderExtraItemsTable() { renderEditableItemsTable('extraItemsTbody', state.extraItems, renderExtraItemsTable); }
  function renderAssetItemsTable() { renderEditableItemsTable('assetItemsTbody', state.assetItems, renderAssetItemsTable); }
  function renderCoItemsTable() { renderEditableItemsTable('coItemsTbody', state.coItems, renderCoItemsTable); }

  function collectCategoryData(cat) {
    if (cat === 'FOOD') {
      return {
        work_categories: $('grpFoodCats') ? getCheckedValues('grpFoodCats', 'cd_food_other') : [],
        zone_type: $('cd_food_zone') ? $('cd_food_zone').value : '',
        temp_and_standard: $('cd_food_std') ? $('cd_food_std').value.trim() : ''
      };
    }
    if (cat === 'FARM') {
      return {
        animal_type: $('cd_farm_animal') ? $('cd_farm_animal').value : '',
        house_count: $('cd_farm_houses') ? $('cd_farm_houses').value : '',
        house_dimension: $('cd_farm_dim') ? $('cd_farm_dim').value.trim() : '',
        capacity_per_house: $('cd_farm_cap') ? $('cd_farm_cap').value.trim() : '',
        electrical_supply: $('cd_farm_power') ? $('cd_farm_power').value : '',
        farm_systems: $('grpFarmSystems') ? getCheckedValues('grpFarmSystems', 'cd_farm_other') : []
      };
    }
    if (cat === 'FEED') {
      return {
        work_nature: $('cd_feed_type') ? $('cd_feed_type').value : '',
        target_capacity_tph: $('cd_feed_tph') ? $('cd_feed_tph').value.trim() : '',
        feed_product: $('cd_feed_product') ? $('cd_feed_product').value : '',
        process_areas: $('grpFeedAreas') ? getCheckedValues('grpFeedAreas', 'cd_feed_other') : []
      };
    }
    if (cat === 'SPECIAL') {
      return {
        special_group: $('cd_spec_group') ? $('cd_spec_group').value : '',
        target_budget: $('cd_spec_budget') ? $('cd_spec_budget').value.trim() : '',
        objective: $('cd_spec_objective') ? $('cd_spec_objective').value.trim() : '',
        key_spec_kpi: $('cd_spec_kpi') ? $('cd_spec_kpi').value.trim() : ''
      };
    }
    if (cat === 'CO') {
      return {
        order_type: $('cd_co_order_type') ? $('cd_co_order_type').value : '',
        ref_doc: $('cd_co_ref') ? $('cd_co_ref').value.trim() : '',
        ref_request_no: $('cd_co_ref_req') ? $('cd_co_ref_req').value.trim() : '',
        delivery_scope: $('cd_co_delivery_scope') ? $('cd_co_delivery_scope').value : '',
        delivery_method: $('cd_co_delivery_method') ? $('cd_co_delivery_method').value : '',
        delivery_address: $('cd_co_delivery_addr') ? $('cd_co_delivery_addr').value.trim() : '',
        items: state.coItems.filter((it) => it.desc.trim() || it.code.trim())
      };
    }
    if (cat === 'ASSET') {
      return {
        asset_type: $('cd_asset_type') ? $('cd_asset_type').value : '',
        asset_dept: $('cd_asset_dept') ? $('cd_asset_dept').value.trim() : '',
        asset_reason: $('cd_asset_reason') ? $('cd_asset_reason').value : '',
        asset_budget: $('cd_asset_budget') ? $('cd_asset_budget').value.trim() : '',
        items: state.assetItems.filter((it) => it.desc.trim() || it.code.trim())
      };
    }
    if (cat === 'EXTRA') {
      return {
        orig_category: $('cd_extra_orig_cat') ? $('cd_extra_orig_cat').value : '',
        project_or_farm: $('cd_extra_project') ? $('cd_extra_project').value.trim() : '',
        ref_no: $('cd_extra_ref') ? $('cd_extra_ref').value.trim() : '',
        reason: $('cd_extra_reason') ? $('cd_extra_reason').value : '',
        delivery_site: $('cd_extra_site') ? $('cd_extra_site').value.trim() : '',
        items: state.extraItems.filter((it) => it.desc.trim() || it.code.trim())
      };
    }
    return {};
  }

  function restoreCategoryData(cat, data) {
    if (!data) return;
    if (cat === 'FOOD') {
      setCheckedValues('grpFoodCats', data.work_categories || [], 'cd_food_other');
      if ($('cd_food_zone')) $('cd_food_zone').value = data.zone_type || '';
      if ($('cd_food_std')) $('cd_food_std').value = data.temp_and_standard || '';
    } else if (cat === 'FARM') {
      if ($('cd_farm_animal')) $('cd_farm_animal').value = data.animal_type || '';
      if ($('cd_farm_houses')) $('cd_farm_houses').value = data.house_count || '';
      if ($('cd_farm_dim')) $('cd_farm_dim').value = data.house_dimension || '';
      if ($('cd_farm_cap')) $('cd_farm_cap').value = data.capacity_per_house || '';
      if ($('cd_farm_power')) $('cd_farm_power').value = data.electrical_supply || '3-Phase 380V';
      setCheckedValues('grpFarmSystems', data.farm_systems || [], 'cd_farm_other');
    } else if (cat === 'FEED') {
      if ($('cd_feed_type')) $('cd_feed_type').value = data.work_nature || '';
      if ($('cd_feed_tph')) $('cd_feed_tph').value = data.target_capacity_tph || '';
      if ($('cd_feed_product')) $('cd_feed_product').value = data.feed_product || 'Livestock Pellet';
      setCheckedValues('grpFeedAreas', data.process_areas || [], 'cd_feed_other');
    } else if (cat === 'SPECIAL') {
      if ($('cd_spec_group')) $('cd_spec_group').value = data.special_group || '';
      if ($('cd_spec_budget')) $('cd_spec_budget').value = data.target_budget || '';
      if ($('cd_spec_objective')) $('cd_spec_objective').value = data.objective || '';
      if ($('cd_spec_kpi')) $('cd_spec_kpi').value = data.key_spec_kpi || '';
    } else if (cat === 'CO') {
      if ($('cd_co_order_type')) $('cd_co_order_type').value = data.order_type || '';
      if ($('cd_co_ref')) $('cd_co_ref').value = data.ref_doc || '';
      if ($('cd_co_ref_req')) $('cd_co_ref_req').value = data.ref_request_no || '';
      if ($('cd_co_delivery_scope')) $('cd_co_delivery_scope').value = data.delivery_scope || 'Supply Only';
      if ($('cd_co_delivery_method')) $('cd_co_delivery_method').value = data.delivery_method || 'Site Delivery';
      if ($('cd_co_delivery_addr')) $('cd_co_delivery_addr').value = data.delivery_address || '';
      if (Array.isArray(data.items) && data.items.length) {
        state.coItems = data.items.map((x) => Object.assign({ code: '', desc: '', qty: '1', unit: 'Set', remark: '' }, x));
        renderCoItemsTable();
      }
    } else if (cat === 'ASSET') {
      if ($('cd_asset_type')) $('cd_asset_type').value = data.asset_type || '';
      if ($('cd_asset_dept')) $('cd_asset_dept').value = data.asset_dept || '';
      if ($('cd_asset_reason')) $('cd_asset_reason').value = data.asset_reason || '';
      if ($('cd_asset_budget')) $('cd_asset_budget').value = data.asset_budget || '';
      if (Array.isArray(data.items) && data.items.length) {
        state.assetItems = data.items.map((x) => Object.assign({ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' }, x));
        renderAssetItemsTable();
      }
    } else if (cat === 'EXTRA') {
      if ($('cd_extra_orig_cat')) $('cd_extra_orig_cat').value = data.orig_category || '';
      if ($('cd_extra_project')) $('cd_extra_project').value = data.project_or_farm || '';
      if ($('cd_extra_ref')) $('cd_extra_ref').value = data.ref_no || '';
      if ($('cd_extra_reason')) $('cd_extra_reason').value = data.reason || '';
      if ($('cd_extra_site')) $('cd_extra_site').value = data.delivery_site || '';
      if (Array.isArray(data.items) && data.items.length) {
        state.extraItems = data.items.map((x) => Object.assign({ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' }, x));
        renderExtraItemsTable();
      }
    }
  }

  /* ==================== FILE & IMAGE ATTACHMENTS (NO SIZE LIMIT) ==================== */
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve({ dataUrl: res, base64: idx >= 0 ? res.slice(idx + 1) : res });
      };
      reader.onerror = () => reject(new Error('READ_FAIL'));
      reader.readAsDataURL(file);
    });
  }

  function compressImage(file, maxDim) {
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        const base64 = dataUrl.split(',')[1];
        resolve({ dataUrl, base64, mime: 'image/jpeg', size: Math.round(base64.length * 0.75) });
      };
      img.onerror = async () => {
        URL.revokeObjectURL(url);
        const raw = await readFileAsBase64(file);
        resolve({ dataUrl: raw.dataUrl, base64: raw.base64, mime: file.type || 'image/jpeg', size: file.size });
      };
      img.src = url;
    });
  }

  async function addFilesToGroup(group, fileList) {
    const arr = Array.from(fileList || []);
    for (const file of arr) {
      const isImg = (file.type || '').startsWith('image/') && group === 'PHOTO';
      let entry;
      if (isImg) {
        const c = await compressImage(file, 1600);
        entry = {
          id: Math.random().toString(36).slice(2, 10),
          group, name: file.name, mime_type: c.mime, size: c.size,
          isImage: true, thumbUrl: c.dataUrl, base64: c.base64, rawFile: null
        };
      } else {
        // Keep raw File reference — no size limit, no RAM blow-up for large DWG/ZIP/Video files!
        entry = {
          id: Math.random().toString(36).slice(2, 10),
          group, name: file.name, mime_type: file.type || 'application/octet-stream', size: file.size,
          isImage: false, thumbUrl: '', base64: null, rawFile: file
        };
      }
      state.files[group].push(entry);
    }
    renderFileGroup(group);
    updateProgressBadges();
  }

  function renderFileGroup(group) {
    const box = $('fileList_' + group);
    if (!box) return;
    const list = state.files[group];
    box.innerHTML = list.map((f, idx) => `
      <div class="file-chip">
        <div class="file-chip-left">
          ${f.isImage ? `<img class="file-thumb" src="${f.thumbUrl}" alt="">` : `<span style="font-size:18px">📄</span>`}
          <div style="min-width:0">
            <div class="file-name" title="${esc(f.name)}">${esc(f.name)}</div>
            <div class="file-size">${formatBytes(f.size)}${f.size > DIRECT_UPLOAD_LIMIT ? ' · Resumable Drive' : ''}</div>
          </div>
        </div>
        <button type="button" class="btn btn-xs btn-danger" data-rm-group="${group}" data-rm-idx="${idx}">✕</button>
      </div>
    `).join('');

    box.querySelectorAll('button[data-rm-group]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const g = e.target.dataset.rmGroup;
        const i = Number(e.target.dataset.rmIdx);
        state.files[g].splice(i, 1);
        renderFileGroup(g);
        updateProgressBadges();
      });
    });
  }

  function getAllFiles() {
    return [].concat(state.files.TOR, state.files.DRAWING, state.files.PHOTO, state.files.OTHER);
  }

  /** Chunked direct upload to Google Drive Resumable Upload URI (supports GB-scale files) */
  async function uploadLargeFileToDrive(entry, reqNo, folderId, idx, totalFiles, progText, progFill) {
    const initRes = await KSPAuth.call('initResumableUpload', {
      token: state.session.token,
      request_no: reqNo,
      drive_folder_id: folderId || '',
      group: entry.group,
      filename: entry.name,
      mime_type: entry.mime_type,
      size: entry.size,
      origin: location.origin
    });
    if (!initRes.ok || !initRes.upload_url) throw new Error(initRes.error || 'RESUMABLE_INIT_FAIL');

    const fileObj = entry.rawFile;
    const total = fileObj.size;
    let offset = 0;
    let driveFile = null;

    while (offset < total) {
      const end = Math.min(offset + CHUNK_SIZE, total);
      const chunk = fileObj.slice(offset, end);
      const pct = Math.round((end / total) * 100);
      progText.textContent = t('msgUploadChunk', { i: idx + 1, n: totalFiles, name: entry.name, pct });

      const resp = await fetch(initRes.upload_url, {
        method: 'PUT',
        headers: {
          'Content-Type': entry.mime_type || 'application/octet-stream',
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
    await KSPAuth.call('registerUploadedFile', {
      token: state.session.token,
      request_no: reqNo,
      file_id: driveFile.id,
      file_url: driveFile.webViewLink || ('https://drive.google.com/file/d/' + driveFile.id + '/view'),
      group: entry.group,
      filename: entry.name,
      mime_type: entry.mime_type,
      size: entry.size
    });
    return true;
  }

  /* ==================== COLLECT FORM PAYLOAD ==================== */
  function collectFormPayload() {
    const catData = collectCategoryData(state.category);
    state.categoryData[state.category] = catData;
    const isAsset = (state.category === 'ASSET');
    const isExtra = (state.category === 'EXTRA');
    const isSimple = isAsset || isExtra;
    const firstAssetDesc = isAsset && catData.items && catData.items.length
      ? (catData.items[0].desc || catData.items[0].code || '') : '';
    const autoProject = isAsset
      ? `[ASSET] ${catData.asset_dept || 'Factory'} - ${firstAssetDesc || catData.asset_type || 'Purchase'}`
      : (isExtra ? `[EXTRA-${catData.orig_category || 'SITE'}] ${catData.project_or_farm || 'Add-on Order'}` : '');
    const autoSite = isAsset ? (catData.asset_dept || 'Factory Internal') : (isExtra ? (catData.delivery_site || catData.project_or_farm || '-') : '');
    const autoCust = isAsset ? `Internal (${catData.asset_dept || 'Factory'})` : (isExtra ? (catData.project_or_farm || 'Site Add-on') : '');
    const isCo = state.category === 'CO';
    const simplePriority = isAsset && $('cd_asset_priority') ? $('cd_asset_priority').value
      : (isExtra && $('cd_extra_priority') ? $('cd_extra_priority').value : (isCo ? 'normal' : $('f_priority').value));
    const simpleDue = isAsset && $('cd_asset_due_date') ? $('cd_asset_due_date').value
      : (isExtra && $('cd_extra_due_date') ? $('cd_extra_due_date').value : (isCo ? (catData.delivery_date || '') : $('f_due_date').value));
    return {
      request_no: $('inReqNo').value.trim(),
      company_form: state.company,
      category: state.category,
      requester_name: $('inRequester').value.trim() || (state.user ? state.user.full_name : 'Sales/Field'),
      requester_username: state.user ? state.user.username : 'local',
      requester_branch: state.user ? state.user.branch : state.company.toUpperCase(),
      project_name: isSimple ? autoProject : $('f_project_name').value.trim(),
      site_location: isSimple ? autoSite : $('f_site_location').value.trim(),
      customer_name: isSimple ? autoCust : $('f_customer_name').value.trim(),
      customer_contact: isSimple ? ($('inRequester').value.trim() || '-') : $('f_customer_contact').value.trim(),
      customer_status: isAsset ? ['Internal / Factory Asset'] : (isExtra ? ['Site Extra / Add-on Order'] : getCheckedValues('grpCustomerStatus', 'f_customer_status_other')),
      priority: simplePriority,
      due_date: simpleDue,
      meeting_type: (isSimple || isCo) ? 'none' : $('f_meeting_type').value,
      meeting_datetime: (isSimple || isCo || $('f_meeting_type').value === 'none') ? '' : $('f_meeting_datetime').value,
      support_scope: isAsset ? ['Factory Asset Purchase'] : (isExtra ? ['Additional Site Purchase'] : (isCo ? ['Customer Order (CO)'] : getCheckedValues('grpSupportScope', 'f_support_scope_other'))),
      has_drawings: (isSimple || isCo) ? 'no' : $('f_has_drawings').value,
      drawing_completeness: (isSimple || isCo) ? 'none' : $('f_drawing_completeness').value,
      special_notes: $('f_special_notes').value.trim(),
      category_data: catData
    };
  }

  function validateForm(d) {
    const missing = [];
    if (d.category === 'ASSET') {
      if (!d.category_data.asset_type) missing.push(t('assetType'));
      if (!d.category_data.asset_dept) missing.push(t('assetDept'));
      if (!d.category_data.asset_reason) missing.push(t('assetReason'));
      if (!(d.category_data.items || []).length) missing.push(t('assetItemsTitle'));
      return missing;
    }
    if (d.category === 'EXTRA') {
      if (!d.category_data.orig_category) missing.push(t('extraOrigCat'));
      if (!d.category_data.project_or_farm) missing.push(t('extraProject'));
      if (!d.category_data.reason) missing.push(t('extraReason'));
      if (!(d.category_data.items || []).length) missing.push(t('extraItemsTitle'));
      return missing;
    }

    if (!d.project_name) missing.push(t('fProjectName'));
    if (!d.customer_name) missing.push(t('fCustomerName'));
    if (!d.site_location) missing.push(t('fSiteLocation'));
    if (!d.customer_contact) missing.push(t('fCustomerContact'));
    if (!d.customer_status.length) missing.push(t('fCustomerStatus'));
    if (d.category !== 'CO') {
      if (!d.due_date) missing.push(t('fDueDate'));
      if (!d.support_scope.length) missing.push(t('fSupportScope'));
    }

    if (d.category === 'FOOD' && !(d.category_data.work_categories || []).length) {
      missing.push(t('foodWorkCats'));
    } else if (d.category === 'FARM' && (!d.category_data.animal_type || !(d.category_data.farm_systems || []).length)) {
      missing.push(t('farmAnimal') + ' / ' + t('farmSys'));
    } else if (d.category === 'FEED' && (!d.category_data.work_nature || !(d.category_data.process_areas || []).length)) {
      missing.push(t('feedType') + ' / ' + t('feedAreas'));
    } else if (d.category === 'SPECIAL' && (!d.category_data.special_group || !d.category_data.objective)) {
      missing.push(t('specGroup') + ' / ' + t('specObj'));
    } else if (d.category === 'CO' && (!d.category_data.order_type || !(d.category_data.items || []).length)) {
      missing.push(t('coType') + ' / ' + t('coItemsTitle'));
    } else if (d.category === 'ASSET' && (!d.category_data.asset_type || !d.category_data.asset_dept || !d.category_data.asset_reason || !(d.category_data.items || []).length)) {
      missing.push(t('assetType') + ' / ' + t('assetDept') + ' / ' + t('assetItemsTitle'));
    }
    return missing;
  }

  function updateProgressBadges() {
    const step2Done = [
      $('f_project_name').value.trim(),
      $('f_customer_name').value.trim(),
      $('f_site_location').value.trim(),
      $('f_customer_contact').value.trim()
    ].filter(Boolean).length;
    $('chkStep2').textContent = `${step2Done}/4`;
    $('chkStep2').classList.toggle('done', step2Done === 4);

    const step3Done = [
      $('f_due_date').value,
      getCheckedValues('grpSupportScope', 'f_support_scope_other').length > 0
    ].filter(Boolean).length;
    $('chkStep3').textContent = `${step3Done}/2`;
    $('chkStep3').classList.toggle('done', step3Done === 2);

    const filesCount = getAllFiles().length;
    $('chkStep5').textContent = t('badgeFiles', { n: filesCount });
    $('chkStep5').classList.toggle('done', filesCount > 0);
    $('mFiles').textContent = String(filesCount);

    const pMap = { normal: t('priShortNormal'), urgent: t('priShortUrgent'), critical: t('priShortCritical') };
    const priVal = (state.category === 'ASSET' && $('cd_asset_priority')) ? $('cd_asset_priority').value
      : ((state.category === 'EXTRA' && $('cd_extra_priority')) ? $('cd_extra_priority').value : $('f_priority').value);
    $('mPriority').textContent = pMap[priVal] || t('priShortNormal');
  }

  /* ==================== SUBMIT (SHEETS + DRIVE OR LOCAL) ==================== */
  async function handleSubmit() {
    const payload = collectFormPayload();
    const missing = validateForm(payload);
    if (missing.length) {
      showToast(t('msgMissing') + missing.slice(0, 3).join(', ') + (missing.length > 3 ? ' ...' : ''), 'err');
      return;
    }

    const allFiles = getAllFiles();
    const progWrap = $('uploadProgressWrap');
    const progText = $('uploadProgressText');
    const progFill = $('uploadProgressFill');
    const btns = [$('btnSubmitSidebar'), $('btnSubmitMain')];
    btns.forEach((b) => { b.disabled = true; });
    progWrap.style.display = 'block';
    progFill.style.width = '15%';
    let elapsed = 0;
    progText.textContent = t('msgSubmitting');
    const tick = setInterval(() => {
      elapsed++;
      if (progFill.style.width === '15%') progText.textContent = `${t('msgSubmitting')} (${elapsed}s)`;
    }, 1000);

    try {
      if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
        const res = await KSPAuth.call('submitRequest', { token: state.session.token, data: payload, has_files: allFiles.length > 0 });
        if (!res.ok) throw new Error(res.error || 'SUBMIT_FAILED');
        clearInterval(tick);

        const reqNo = res.request_no;
        state.requestNo = reqNo;
        $('inReqNo').value = reqNo;
        progFill.style.width = '25%';

        let uploadedCount = 0;
        for (let i = 0; i < allFiles.length; i++) {
          const f = allFiles[i];
          if (f.rawFile && f.size > DIRECT_UPLOAD_LIMIT) {
            // Unlimited size via Google Drive Resumable Upload!
            await uploadLargeFileToDrive(f, reqNo, res.drive_folder_id, i, allFiles.length, progText, progFill);
            uploadedCount++;
          } else {
            progText.textContent = t('msgUploading', { i: i + 1, n: allFiles.length, name: f.name });
            const b64 = f.base64 || (await readFileAsBase64(f.rawFile)).base64;
            const up = await KSPAuth.call('uploadRequestFile', {
              token: state.session.token,
              request_no: reqNo,
              drive_folder_id: res.drive_folder_id || '',
              group: f.group,
              filename: f.name,
              mime_type: f.mime_type,
              base64_data: b64
            });
            if (up.ok) uploadedCount++;
          }
          progFill.style.width = Math.round(25 + ((i + 1) / Math.max(1, allFiles.length)) * 75) + '%';
        }

        progFill.style.width = '100%';
        progText.textContent = `✅ ${reqNo} (${uploadedCount}/${allFiles.length})`;
        showToast(t('msgSubmitOk') + reqNo, 'ok');
        await loadDashboard();
        switchView('dashboard');
      } else {
        const localRows = getLocalRequests();
        const ym = new Date().getFullYear() + String(new Date().getMonth() + 1).padStart(2, '0');
        const seq = String(localRows.length + 1).padStart(3, '0');
        const reqNo = `REQ-${payload.category}-${ym}-${seq}`;
        const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const record = Object.assign({}, payload, {
          request_no: reqNo, created_at: now, updated_at: now, status: 'NEW',
          customer_status: payload.customer_status.join('; '),
          support_scope: payload.support_scope.join('; '),
          category_data_json: JSON.stringify(payload.category_data),
          drive_folder_url: '',
          attachments_json: JSON.stringify(allFiles.map((f) => ({
            name: f.name, group: f.group, size: f.size, mime_type: f.mime_type,
            thumbUrl: f.isImage ? f.thumbUrl : '', url: ''
          }))),
          assigned_to: '', admin_note: ''
        });
        localRows.unshift(record);
        saveLocalRequests(localRows);
        state.requestNo = reqNo;
        $('inReqNo').value = reqNo;
        progFill.style.width = '100%';
        progText.textContent = `✅ ${reqNo}`;
        showToast(t('msgSubmitLocalOk') + reqNo, 'ok');
        loadDashboard();
        switchView('dashboard');
      }
    } catch (err) {
      progText.textContent = '❌ ' + err.message;
      showToast(t('msgSubmitErr') + err.message, 'err');
    } finally {
      clearInterval(tick);
      btns.forEach((b) => { b.disabled = false; });
      setTimeout(() => { progWrap.style.display = 'none'; }, 3800);
    }
  }

  /* ==================== DASHBOARD (SHEETS / LOCAL) ==================== */
  function getLocalRequests() {
    try { return JSON.parse(localStorage.getItem(LOCAL_DB_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveLocalRequests(rows) {
    try { localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(rows)); } catch (e) {}
  }

  const DASH_CACHE_KEY = 'ksp_or_dash_cache_v1';

  async function loadDashboard(force) {
    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      // Show cached list immediately (0ms) while syncing latest from Sheets
      if (!force && !state.dashboardRows.length) {
        try {
          const cached = JSON.parse(localStorage.getItem(DASH_CACHE_KEY) || 'null');
          if (Array.isArray(cached) && cached.length) {
            state.dashboardRows = cached;
            $('dashCount').textContent = String(cached.length);
            renderDashboardTable();
          }
        } catch (e) {}
      }
      const btnRef = $('btnRefreshDash');
      if (btnRef) btnRef.disabled = true;
      try {
        const res = await KSPAuth.call('listRequests', { token: state.session.token, force: !!force });
        if (res.ok) {
          state.dashboardRows = res.requests || [];
          try { localStorage.setItem(DASH_CACHE_KEY, JSON.stringify(state.dashboardRows)); } catch (e) {}
        } else if (res.error === 'UNAUTHORIZED') {
          showToast(t('msgSessionExpired'), 'err');
        } else {
          showToast('โหลดรายการไม่สำเร็จ: ' + (res.error || 'UNKNOWN'), 'err');
        }
      } catch (e) {
        showToast('เชื่อมต่อ API ไม่สำเร็จ: ' + e.message, 'err');
      } finally {
        if (btnRef) btnRef.disabled = false;
      }
    } else {
      state.dashboardRows = getLocalRequests();
    }
    $('dashCount').textContent = String(state.dashboardRows.length);
    renderDashboardTable();
  }

  function renderDashboardTable() {
    const tb = $('dashTableBody');
    if (!tb) return;
    const q = ($('dashSearch').value || '').trim().toLowerCase();
    const fc = $('dashFilterCat').value;
    const fs = $('dashFilterStatus').value;

    const rows = state.dashboardRows.filter((r) => {
      if (fc && String(r.category).toUpperCase() !== fc) return false;
      if (fs && String(r.status).toUpperCase() !== fs) return false;
      if (q) {
        const hay = `${r.request_no} ${r.project_name} ${r.customer_name} ${r.requester_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:26px; color:var(--muted)">${esc(t('dashEmpty'))}</td></tr>`;
      return;
    }

    const pLabel = { normal: t('priShortNormal'), urgent: t('priShortUrgent'), critical: t('priShortCritical') };
    tb.innerHTML = rows.map((r) => `
      <tr>
        <td style="white-space:nowrap">
          <button type="button" class="btn btn-xs btn-primary" data-view-req="${esc(r.request_no)}">${esc(t('btnViewManage'))}</button>
          ${state.role === 'admin' ? `<button type="button" class="btn btn-xs btn-danger" data-del-req="${esc(r.request_no)}" style="margin-left:4px">${esc(t('btnDeleteReq'))}</button>` : ''}
        </td>
        <td><b style="color:var(--accent)">${esc(r.request_no)}</b></td>
        <td style="white-space:nowrap; font-size:12px; color:var(--muted)">${esc(String(r.created_at || '').slice(0, 16))}</td>
        <td><span class="cat-pill">${esc(r.category)}</span></td>
        <td>
          <div style="font-weight:700; color:#fff">${esc(r.project_name)}</div>
          <div style="font-size:11.5px; color:var(--muted)">${esc(r.customer_name)}</div>
        </td>
        <td>${esc(r.requester_name || r.requester_username)}</td>
        <td style="white-space:nowrap">${esc(String(r.due_date || '').slice(0, 10))}</td>
        <td style="white-space:nowrap">${pLabel[r.priority] || esc(r.priority)}</td>
        <td><span class="status-badge st-${esc(r.status || 'NEW')}">${esc(r.status || 'NEW')}</span></td>
      </tr>
    `).join('');

    tb.querySelectorAll('button[data-view-req]').forEach((btn) => {
      btn.addEventListener('click', () => openDetailModal(btn.dataset.viewReq));
    });
    tb.querySelectorAll('button[data-del-req]').forEach((btn) => {
      btn.addEventListener('click', () => handleDeleteRequest(btn.dataset.delReq, btn));
    });
  }

  async function handleDeleteRequest(reqNo, triggerBtn) {
    if (state.role !== 'admin') return;
    if (!confirm(t('msgDeleteConfirm', { no: reqNo }))) return;
    if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '⏳...'; }
    if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
      try {
        const res = await KSPAuth.call('deleteRequest', { token: state.session.token, request_no: reqNo });
        if (!res.ok) throw new Error(res.error || 'DELETE_FAILED');
        // Update UI immediately without a slow second listRequests round-trip
        state.dashboardRows = state.dashboardRows.filter((r) => r.request_no !== reqNo);
        try { localStorage.setItem(DASH_CACHE_KEY, JSON.stringify(state.dashboardRows)); } catch (e) {}
        $('dashCount').textContent = String(state.dashboardRows.length);
        $('detailModal').style.display = 'none';
        renderDashboardTable();
        showToast(t('msgDeletedOk') + reqNo, 'ok');
      } catch (e) {
        if (triggerBtn) { triggerBtn.disabled = false; triggerBtn.textContent = t('btnDeleteReq'); }
        showToast(e.message, 'err');
      }
    } else {
      state.dashboardRows = state.dashboardRows.filter((r) => r.request_no !== reqNo);
      saveLocalRequests(state.dashboardRows);
      $('dashCount').textContent = String(state.dashboardRows.length);
      $('detailModal').style.display = 'none';
      renderDashboardTable();
      showToast(t('msgDeletedOk') + reqNo, 'ok');
    }
  }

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
      <div style="margin-top:10px">${kv(t('farmSys'), (cd.farm_systems || []).join(', '))}</div>`;
    }
    if (cat === 'FEED') {
      return `<div class="grid-3">
        ${kv(t('feedType'), cd.work_nature)}
        ${kv(t('feedTph'), cd.target_capacity_tph)}
        ${kv(t('feedProd'), cd.feed_product)}
      </div>
      <div style="margin-top:10px">${kv(t('feedAreas'), (cd.process_areas || []).join(', '))}</div>`;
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
      return `<div class="grid-2" style="margin-bottom:10px">
        ${kv(t('coType'), cd.order_type)}
        ${kv(t('coRef'), cd.ref_doc)}
        ${kv(t('coRefReq'), cd.ref_request_no)}
        ${kv(t('coScope'), cd.delivery_scope)}
        ${kv(t('coMethod'), cd.delivery_method)}
        ${kv(t('coAddr'), cd.delivery_address)}
      </div>
      <div class="kv-lbl" style="margin-bottom:6px">${esc(t('coItemsTitle'))} (${items.length})</div>
      <div class="items-table-wrap">
        <table class="data-table">
          <thead><tr><th style="width:36px">#</th><th>${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th>${esc(t('thCoQty'))}</th><th>${esc(t('thCoUnit'))}</th><th>${esc(t('thCoRemark'))}</th></tr></thead>
          <tbody>
            ${items.length ? items.map((it, i) => `
              <tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td><td>${esc(it.remark || '-')}</td></tr>
            `).join('') : '<tr><td colspan="6" style="text-align:center; color:var(--muted)">-</td></tr>'}
          </tbody>
        </table>
      </div>`;
    }
    if (cat === 'ASSET') {
      const items = cd.items || [];
      return `<div class="grid-2" style="margin-bottom:10px">
        ${kv(t('assetType'), cd.asset_type)}
        ${kv(t('assetDept'), cd.asset_dept)}
        ${kv(t('assetReason'), cd.asset_reason)}
        ${kv(t('assetBudget'), cd.asset_budget)}
      </div>
      <div class="kv-lbl" style="margin-bottom:6px">${esc(t('assetItemsTitle'))} (${items.length})</div>
      <div class="items-table-wrap">
        <table class="data-table">
          <thead><tr><th style="width:36px">#</th><th>${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th>${esc(t('thCoQty'))}</th><th>${esc(t('thCoUnit'))}</th><th>${esc(t('thCoRemark'))}</th></tr></thead>
          <tbody>
            ${items.length ? items.map((it, i) => `
              <tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td><td>${esc(it.remark || '-')}</td></tr>
            `).join('') : '<tr><td colspan="6" style="text-align:center; color:var(--muted)">-</td></tr>'}
          </tbody>
        </table>
      </div>`;
    }
    if (cat === 'EXTRA') {
      const items = cd.items || [];
      return `<div class="grid-2" style="margin-bottom:10px">
        ${kv(t('extraOrigCat'), cd.orig_category)}
        ${kv(t('extraProject'), cd.project_or_farm)}
        ${kv(t('extraRefNo'), cd.ref_no)}
        ${kv(t('extraReason'), cd.reason)}
        ${kv(t('extraSite'), cd.delivery_site, true)}
      </div>
      <div class="kv-lbl" style="margin-bottom:6px">${esc(t('extraItemsTitle'))} (${items.length})</div>
      <div class="items-table-wrap">
        <table class="data-table">
          <thead><tr><th style="width:36px">#</th><th>${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th>${esc(t('thCoQty'))}</th><th>${esc(t('thCoUnit'))}</th><th>${esc(t('thCoRemark'))}</th></tr></thead>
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

  const ENG_ATT_GROUPS = ['ENG_DRAWING', 'ENG_BOQ', 'ENG_QUOTE', 'ENG_OTHER'];

  function parseEngineeringItems(rec) {
    let arr = [];
    try { arr = JSON.parse((rec && rec.engineering_items_json) || '[]'); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) return [];
    return arr.filter((it) => it && (String(it.item || it.item_code || '').trim() || String(it.desc || it.description || '').trim()));
  }

  function getEffectiveUnitPrice(it) {
    const pp = Number(it.purch_price);
    if (!isNaN(pp) && pp > 0) return pp;
    const mcRaw = it.manual_cost;
    if (mcRaw !== '' && mcRaw !== null && mcRaw !== undefined && !isNaN(Number(mcRaw))) return Number(mcRaw);
    const cc = Number(it.current_cost);
    if (!isNaN(cc) && cc > 0) return cc;
    const ucRaw = (it.unit_cost !== undefined && it.unit_cost !== '') ? it.unit_cost : it.cost;
    const uc = Number(ucRaw);
    return (!isNaN(uc) && uc > 0) ? uc : 0;
  }

  function calcEngineeringTotal(items) {
    return (items || []).reduce((sum, it) => {
      const q = Number(it.qty || it.quantity || 0);
      return sum + (isNaN(q) ? 0 : q) * getEffectiveUnitPrice(it);
    }, 0);
  }

  function fmtMoney(n) {
    const num = Number(n || 0);
    if (isNaN(num)) return '0';
    return num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function isEngAttachment(a) {
    return ENG_ATT_GROUPS.includes(String((a && a.group) || '').toUpperCase());
  }

  function renderModalAttachmentChips(list, emptyMsg) {
    if (!list || !list.length) return `<div style="color:var(--muted); font-size:12px">${esc(emptyMsg)}</div>`;
    return list.map((a) => {
      const isImg = String(a.mime_type || '').startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(a.name || '');
      const thumb = a.thumbUrl || (isImg && a.id ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(a.id)}&sz=w160` : '');
      return `
      <div class="file-chip">
        <div class="file-chip-left">
          ${thumb ? `<img class="file-thumb" src="${thumb}" alt="" onerror="this.style.display='none'">` : '<span>📄</span>'}
          <div>
            <div class="file-name">[${esc(a.group)}] ${esc(a.name)}</div>
            <div class="file-size">${formatBytes(a.size)}</div>
          </div>
        </div>
        ${a.url ? `<a href="${esc(a.url)}" target="_blank" class="btn btn-xs" style="text-decoration:none">${esc(t('btnOpenFile'))}</a>` : ''}
      </div>`;
    }).join('');
  }

  function buildEngBoqModalHtml(rec, items) {
    if (!items || !items.length) return '';
    const realItems = items.filter((it) => it && it.row_type !== 'task');
    const total = calcEngineeringTotal(realItems);
    const confirmedCount = realItems.filter((it) => !!it.purch_confirmed).length;
    const allConfirmed = realItems.length > 0 && confirmedCount === realItems.length;
    const metaBadges = [];
    metaBadges.push(
      `<span class="status-badge ${allConfirmed ? 'st-COMPLETED' : 'st-REVIEWING'}" style="font-size:11.5px;">` +
      `${allConfirmed ? '✅' : '⏳'} ${esc(t('purchSummaryPrefix'))} ${confirmedCount}/${realItems.length} ${esc(t('purchSummaryUnit'))}</span>`
    );
    if (rec.boq_no) metaBadges.push(`<span>${esc(t('lblBoqNo'))}: <b style="color:#fff">${esc(rec.boq_no)}</b></span>`);
    if (rec.quotation_no) metaBadges.push(`<span>${esc(t('lblQuoteNo'))}: <b style="color:#fff">${esc(rec.quotation_no)}</b></span>`);
    let seq = 0, tSeq = 0;
    return `
      <div class="modal-sec">
        <div class="modal-sec-title" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <span>🛠️ ${esc(t('engBoqTitle'))} (${realItems.length})</span>
          <span style="font-size:12px; font-weight:500; color:var(--muted); display:flex; align-items:center; gap:12px; flex-wrap:wrap;">${metaBadges.join('')}</span>
        </div>
        <div class="items-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:42px; text-align:center">#</th>
                <th style="width:155px">${esc(t('thEngItem'))}</th>
                <th>${esc(t('thEngDesc'))}</th>
                <th style="width:82px; text-align:right">${esc(t('thEngQty'))}</th>
                <th style="width:72px; text-align:center">${esc(t('thEngUm'))}</th>
                <th style="width:150px; text-align:center">${esc(t('thEngPurchStatus'))}</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((it) => {
                if (it && it.row_type === 'task') {
                  tSeq++;
                  return `<tr style="background:rgba(2,132,199,.18)"><td colspan="6" style="font-weight:800; color:var(--accent); padding:8px 10px;">📁 Task ${tSeq}: ${esc(it.desc || '')}</td></tr>`;
                }
                seq++;
                const ok = !!it.purch_confirmed;
                return `
                  <tr>
                    <td style="text-align:center; color:var(--muted)">${seq}</td>
                    <td style="font-weight:600; color:#bae6fd">${esc(it.item || it.item_code || '-')}</td>
                    <td>${esc(it.desc || it.description || '-')}</td>
                    <td style="text-align:right; font-variant-numeric:tabular-nums">${esc(it.qty != null && it.qty !== '' ? it.qty : '-')}</td>
                    <td style="text-align:center">${esc(it.um || it.u_m || it.unit || '-')}</td>
                    <td style="text-align:center; white-space:nowrap">
                      <span class="status-badge ${ok ? 'st-COMPLETED' : 'st-REVIEWING'}">${esc(ok ? t('purchConfirmedBadge') : t('purchPendingBadge'))}</span>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
            <tfoot>
              <tr style="background:rgba(2,132,199,.18); border-top:1px solid var(--accent);">
                <td colspan="4" style="text-align:right; font-weight:700; color:#fff; padding:9px 10px;">${esc(t('lblGrandTotal'))}</td>
                <td colspan="2" style="text-align:right; font-weight:800; font-size:15px; color:#86efac; padding:9px 10px; font-variant-numeric:tabular-nums;">${fmtMoney(total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div id="m_margin_box" style="margin-top:10px; padding:12px 14px; border-radius:10px; background:var(--panel2); border:1px solid var(--border);">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px; align-items:end;">
            <div>
              <label class="field-label" for="m_sell_price" style="margin-bottom:5px; font-weight:700;">💰 ${esc(t('lblSellPrice'))}</label>
              <div style="display:flex; gap:6px; align-items:center;">
                <input type="text" inputmode="decimal" id="m_sell_price" placeholder="${esc(t('phSellPrice'))}" style="flex:1; text-align:right; font-weight:700; font-size:14px; font-variant-numeric:tabular-nums;">
                <button type="button" class="btn btn-primary btn-xs" id="btnSaveSellPrice" style="white-space:nowrap; height:34px;">${esc(t('btnSaveSellPrice'))}</button>
              </div>
            </div>
            <div>
              <label class="field-label" for="m_target_cost" style="margin-bottom:5px; font-weight:700;">🎯 ${esc(t('lblTargetCost12'))}</label>
              <input type="text" id="m_target_cost" readonly value="—" style="text-align:right; font-weight:800; font-size:14px; font-variant-numeric:tabular-nums; opacity:.95; cursor:default;">
            </div>
            <div style="display:flex; flex-direction:column; gap:4px;">
              <div style="font-size:11.5px; color:var(--muted); font-weight:600;">${esc(t('lblMarginCheck'))}</div>
              <div id="m_margin_status" style="font-size:12.5px; font-weight:700; min-height:22px;"></div>
              ${total > 0 ? `<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:11.5px; color:var(--muted);">
                <span>${esc(t('lblSuggestedSell'))} <b style="color:var(--accent)">${fmtMoney(total / 0.88)}</b></span>
                <button type="button" class="btn btn-xs" id="btnUseSuggestedSell">${esc(t('btnUseSuggestedSell'))}</button>
              </div>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function buildEngBoqPreviewHtml(rec, items) {
    if (!items || !items.length) return '';
    const realItems = items.filter((it) => it && it.row_type !== 'task');
    const total = calcEngineeringTotal(realItems);
    const confirmedCount = realItems.filter((it) => !!it.purch_confirmed).length;
    const metaHtml = (rec.boq_no || rec.quotation_no) ? `
      <table class="doc-table" style="margin-bottom:6px">
        <tr>
          <th>${esc(t('lblBoqNo'))}</th><td>${esc(rec.boq_no || '-')}</td>
          <th>${esc(t('lblQuoteNo'))}</th><td>${esc(rec.quotation_no || '-')}</td>
        </tr>
      </table>` : '';
    let seq = 0, tSeq = 0;
    return `
      <div class="doc-sec-title">${esc(t('engBoqTitle'))} (${realItems.length}) — ${esc(t('purchSummaryPrefix'))} ${confirmedCount}/${realItems.length} ${esc(t('purchSummaryUnit'))}</div>
      ${metaHtml}
      <table class="doc-table">
        <thead>
          <tr>
            <th style="width:6%; text-align:center">#</th>
            <th style="width:18%">${esc(t('thEngItem'))}</th>
            <th>${esc(t('thEngDesc'))}</th>
            <th style="width:10%; text-align:right">${esc(t('thEngQty'))}</th>
            <th style="width:10%; text-align:center">${esc(t('thEngUm'))}</th>
            <th style="width:18%; text-align:center">${esc(t('thEngPurchStatus'))}</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((it) => {
            if (it && it.row_type === 'task') {
              tSeq++;
              return `<tr style="background:#e0f2fe"><td colspan="6" style="font-weight:800; color:#0c4a6e;">Task ${tSeq}: ${esc(it.desc || '')}</td></tr>`;
            }
            seq++;
            const ok = !!it.purch_confirmed;
            return `
              <tr>
                <td style="text-align:center">${seq}</td>
                <td>${esc(it.item || it.item_code || '-')}</td>
                <td>${esc(it.desc || it.description || '-')}</td>
                <td style="text-align:right">${esc(it.qty != null && it.qty !== '' ? it.qty : '-')}</td>
                <td style="text-align:center">${esc(it.um || it.u_m || it.unit || '-')}</td>
                <td style="text-align:center; font-weight:700; color:${ok ? '#15803d' : '#b45309'}">${esc(ok ? t('purchConfirmedBadge') : t('purchPendingBadge'))}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr style="background:#f0f9ff; font-weight:800;">
            <td colspan="4" style="text-align:right; color:#0c4a6e;">${esc(t('lblGrandTotal'))}</td>
            <td colspan="2" style="text-align:right; color:#0c4a6e; font-size:13px;">${fmtMoney(total)}</td>
          </tr>
        </tfoot>
      </table>
    `;
  }

  function openDetailModal(reqNo) {
    const rec = state.dashboardRows.find((r) => r.request_no === reqNo);
    if (!rec) return;
    $('modalTitle').innerHTML = `${esc(t('modalTitlePrefix'))} <span style="color:var(--accent)">${esc(rec.request_no)}</span> <span class="cat-pill" style="margin-left:6px">${esc(rec.category)}</span> <span class="status-badge st-${esc(rec.status || 'NEW')}" style="margin-left:4px">${esc(rec.status || 'NEW')}</span>`;

    let atts = [];
    try { atts = JSON.parse(rec.attachments_json || '[]'); } catch (e) {}
    let catData = {};
    try { catData = JSON.parse(rec.category_data_json || '{}'); } catch (e) {}
    const engItems = parseEngineeringItems(rec);
    const salesAtts = atts.filter((a) => !isEngAttachment(a));
    const engAtts = atts.filter((a) => isEngAttachment(a));

    const priMap = { normal: t('priNormal'), urgent: t('priUrgent'), critical: t('priCritical') };
    const meetMap = { none: t('meetNone'), meeting: t('meetMeeting'), survey: t('meetSurvey') };
    const drawMap = { yes: t('drawYes'), partial: t('drawPartial'), no: t('drawNo') };
    const compMap = { complete: t('compComplete'), preliminary: t('compPrelim'), sketch: t('compSketch'), spec_only: t('compSpecOnly'), none: t('compNone') };

    const canManage = state.role === 'admin' || state.role === 'engineer';
    const isAssetRec = ['ASSET', 'EXTRA'].includes(String(rec.category || '').toUpperCase());
    $('modalBody').innerHTML = `
      ${isAssetRec ? `
        <div class="modal-sec">
          <div class="modal-sec-title">${esc(t('sec2Title'))}</div>
          <div class="grid-3">
            <div><div class="kv-lbl">${esc(t('mRequester'))}</div><div class="kv-val" style="font-weight:700">${esc(rec.requester_name || rec.requester_username || '-')} (${esc(rec.requester_branch || '-')})</div></div>
            <div><div class="kv-lbl">${esc(t('fPriority'))}</div><div class="kv-val">${esc(priMap[rec.priority] || rec.priority || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fDueDate'))}</div><div class="kv-val" style="font-weight:700">${esc(String(rec.due_date || '').slice(0, 10) || '-')}</div></div>
          </div>
        </div>
      ` : `
        <!-- Section 1: General & Customer Info -->
        <div class="modal-sec">
          <div class="modal-sec-title">${esc(t('sec2Title'))}</div>
          <div class="grid-2">
            <div><div class="kv-lbl">${esc(t('fProjectName'))}</div><div class="kv-val" style="font-weight:700">${esc(rec.project_name || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fCustomerName'))}</div><div class="kv-val" style="font-weight:700">${esc(rec.customer_name || '-')}</div></div>
            <div class="col-span-2"><div class="kv-lbl">${esc(t('fSiteLocation'))}</div><div class="kv-val">${esc(rec.site_location || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('fCustomerContact'))}</div><div class="kv-val">${esc(rec.customer_contact || '-')}</div></div>
            <div><div class="kv-lbl">${esc(t('mRequester'))}</div><div class="kv-val">${esc(rec.requester_name || rec.requester_username || '-')} (${esc(rec.requester_branch || '-')}) · ${esc(String(rec.created_at || '').slice(0, 16))}</div></div>
            <div class="col-span-2"><div class="kv-lbl">${esc(t('fCustomerStatus'))}</div><div class="kv-val">${esc(rec.customer_status || '-')}</div></div>
          </div>
        </div>

        <!-- Section 2: Schedule & Support Scope -->
        <div class="modal-sec">
          <div class="modal-sec-title">${esc(t('sec3Title'))}</div>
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
      `}

      <!-- Section 3: Category-Specific Details -->
      <div class="modal-sec">
        <div class="modal-sec-title">${esc(t('catHead' + rec.category) || rec.category)}</div>
        ${buildCategoryModalHtml(rec.category, catData)}
      </div>

      <!-- Engineering BOQ / Equipment Items (only when >= 1 item) -->
      ${buildEngBoqModalHtml(rec, engItems)}

      <!-- Section 4: Special Notes & Split Attachments (Sales vs Engineering) -->
      <div class="modal-sec">
        <div class="modal-sec-title">${esc(t('sec5Title'))}</div>
        <div style="margin-bottom:12px">
          <div class="kv-lbl">${esc(t('fSpecialNotes'))}</div>
          <div class="kv-val" style="white-space:pre-wrap">${esc(rec.special_notes || '-')}</div>
        </div>
        ${rec.drive_folder_url ? `<a href="${esc(rec.drive_folder_url)}" target="_blank" class="btn btn-xs btn-primary" style="margin-bottom:10px; text-decoration:none">${esc(t('btnOpenDrive'))}</a>` : ''}

        <div style="font-size:12px; font-weight:700; color:var(--accent); margin:6px 0">${esc(t('mSalesAttTitle'))} (${salesAtts.length})</div>
        <div class="file-list" style="margin-bottom:12px">
          ${renderModalAttachmentChips(salesAtts, t('mNoAtt'))}
        </div>

        <div style="font-size:12px; font-weight:700; color:#86efac; margin:8px 0 6px; padding-top:8px; border-top:1px solid rgba(45,59,78,.7)">🛠️ ${esc(t('mEngAttTitle'))} (${engAtts.length})</div>
        <div class="file-list">
          ${renderModalAttachmentChips(engAtts, t('mNoEngAtt'))}
        </div>
      </div>

      ${canManage ? `
        <div class="modal-sec" style="margin-bottom:0">
          <div class="modal-sec-title">${esc(t('mAdminHead'))}</div>
          <div class="grid-2">
            <div>
              <label class="field-label">${esc(t('mStatus'))}</label>
              <select id="m_status">
                ${['NEW', 'REVIEWING', 'QUOTED', 'COMPLETED', 'CANCELLED'].map((st) =>
                  `<option value="${st}" ${rec.status === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="field-label">${esc(t('mAssigned'))}</label>
              <input type="text" id="m_assigned" value="${esc(rec.assigned_to || '')}" placeholder="${esc(t('phAssigned'))}">
            </div>
            <div class="col-span-2">
              <label class="field-label">${esc(t('mAdminNote'))}</label>
              <textarea id="m_note" rows="2">${esc(rec.admin_note || '')}</textarea>
            </div>
          </div>
          <div style="margin-top:12px; display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap">
            <div style="display:flex; gap:8px; flex-wrap:wrap">
              <button type="button" class="btn" id="btnModalPreview">${esc(t('btnModalPreview'))}</button>
              ${state.role === 'admin' ? `<button type="button" class="btn btn-danger" id="btnModalDelete">${esc(t('btnDeleteReq'))}</button>` : ''}
            </div>
            <button type="button" class="btn btn-success" id="btnModalSaveStatus">${esc(t('btnModalSave'))}</button>
          </div>
        </div>
      ` : `
        <div style="margin-top:12px; display:flex; justify-content:flex-end;">
          <button type="button" class="btn btn-primary" id="btnModalPreview">${esc(t('btnModalPreview'))}</button>
        </div>
      `}
    `;

    $('detailModal').style.display = 'flex';

    // Wire Selling Price & 12% Target Cost Calculator (persisted per request_no in localStorage)
    const sellInput = $('m_sell_price');
    const targetInput = $('m_target_cost');
    const marginStatus = $('m_margin_status');
    if (sellInput && targetInput && marginStatus) {
      const actualCostTotal = calcEngineeringTotal(engItems.filter((it) => it && it.row_type !== 'task'));
      const sellKey = 'ksp_req_sell_price_' + rec.request_no;
      const parseSell = (raw) => {
        const cleaned = String(raw || '').replace(/,/g, '').trim();
        if (!cleaned) return NaN;
        const n = Number(cleaned);
        return isFinite(n) && n >= 0 ? n : NaN;
      };
      const recalcMargin = () => {
        const sp = parseSell(sellInput.value);
        if (isNaN(sp) || sp <= 0) {
          targetInput.value = '—';
          marginStatus.innerHTML = `<span style="color:var(--muted)">—</span>`;
          try { localStorage.removeItem(sellKey); } catch (e) {}
          return;
        }
        try { localStorage.setItem(sellKey, String(sp)); } catch (e) {}
        const targetCost = sp * 0.88; // 12% profit margin: (Sell - Cost) / Sell = 12% => Cost = Sell * 0.88
        targetInput.value = fmtMoney(targetCost);
        const actualProfitPct = ((sp - actualCostTotal) / sp) * 100;
        const diff = targetCost - actualCostTotal;
        if (diff >= -0.005) {
          marginStatus.innerHTML = `<span class="status-badge st-COMPLETED">✅ ${esc(t('lblProfitActual'))}: ${actualProfitPct.toFixed(2)}% · ${esc(t('lblUnderTarget'))} ${fmtMoney(Math.abs(diff))})</span>`;
        } else {
          marginStatus.innerHTML = `<span class="status-badge st-CANCELLED">⚠️ ${esc(t('lblProfitActual'))}: ${actualProfitPct.toFixed(2)}% · ${esc(t('lblOverTarget'))} ${fmtMoney(Math.abs(diff))}</span>`;
        }
      };
      try {
        const cloudSell = (rec.selling_price !== undefined && rec.selling_price !== null && String(rec.selling_price).trim() !== '')
          ? Number(String(rec.selling_price).replace(/,/g, ''))
          : NaN;
        if (!isNaN(cloudSell) && cloudSell > 0) {
          sellInput.value = fmtMoney(cloudSell);
        } else {
          const savedSell = localStorage.getItem(sellKey);
          if (savedSell) sellInput.value = fmtMoney(Number(savedSell));
        }
      } catch (e) {}
      recalcMargin();
      sellInput.addEventListener('input', recalcMargin);
      sellInput.addEventListener('blur', () => {
        const sp = parseSell(sellInput.value);
        if (!isNaN(sp) && sp > 0) sellInput.value = fmtMoney(sp);
      });
      if ($('btnUseSuggestedSell')) {
        $('btnUseSuggestedSell').addEventListener('click', () => {
          const suggested = Math.round((actualCostTotal / 0.88) * 100) / 100;
          sellInput.value = fmtMoney(suggested);
          recalcMargin();
        });
      }
      if ($('btnSaveSellPrice')) {
        $('btnSaveSellPrice').addEventListener('click', async () => {
          const btn = $('btnSaveSellPrice');
          const sp = parseSell(sellInput.value);
          const sendVal = (!isNaN(sp) && sp > 0) ? sp : '';
          if (state.authMode === 'auth' && state.session && window.KSPAuth && KSPAuth.apiUrl()) {
            btn.disabled = true;
            try {
              const res = await KSPAuth.call('updateSellingPrice', {
                token: state.session.token,
                request_no: rec.request_no,
                selling_price: sendVal
              });
              if (!res.ok) throw new Error(res.error || 'SAVE_FAILED');
              rec.selling_price = res.selling_price || '';
              showToast(t('msgSellPriceSaved'), 'ok');
            } catch (err) {
              showToast(err.message, 'err');
            } finally {
              btn.disabled = false;
            }
          } else {
            rec.selling_price = sendVal ? String(sendVal) : '';
            saveLocalRequests(state.dashboardRows);
            showToast(t('msgSellPriceSaved'), 'ok');
          }
        });
      }
    }

    $('btnModalPreview').addEventListener('click', () => {
      state.previewRecord = rec;
      $('detailModal').style.display = 'none';
      switchView('preview');
    });
    if ($('btnModalDelete')) {
      $('btnModalDelete').addEventListener('click', () => handleDeleteRequest(rec.request_no));
    }

    if (canManage) {
      $('btnModalSaveStatus').addEventListener('click', async () => {
        const newStatus = $('m_status').value;
        const assigned = $('m_assigned').value.trim();
        const note = $('m_note').value.trim();
        if (state.authMode === 'auth' && state.session) {
          try {
            const res = await KSPAuth.call('updateRequestStatus', {
              token: state.session.token, request_no: rec.request_no,
              status: newStatus, assigned_to: assigned, admin_note: note
            });
            if (!res.ok) throw new Error(res.error);
            showToast(`${t('msgStatusUpdated')} (${newStatus})`, 'ok');
            $('detailModal').style.display = 'none';
            await loadDashboard();
          } catch (e) {
            showToast(e.message, 'err');
          }
        } else {
          rec.status = newStatus; rec.assigned_to = assigned; rec.admin_note = note;
          saveLocalRequests(state.dashboardRows);
          showToast(`${t('msgStatusUpdated')} (${newStatus})`, 'ok');
          $('detailModal').style.display = 'none';
          renderDashboardTable();
        }
      });
    }
  }

  /* ==================== A4 PRINT PREVIEW ==================== */
  function renderA4Preview() {
    const rec = state.previewRecord;
    const d = rec ? {
      request_no: rec.request_no, company_form: rec.company_form || state.company,
      category: rec.category, requester_name: rec.requester_name,
      project_name: rec.project_name, site_location: rec.site_location,
      customer_name: rec.customer_name, customer_contact: rec.customer_contact,
      customer_status: typeof rec.customer_status === 'string' ? rec.customer_status : (rec.customer_status || []).join(', '),
      priority: rec.priority, due_date: String(rec.due_date || '').slice(0, 10),
      meeting_type: rec.meeting_type, meeting_datetime: rec.meeting_datetime,
      support_scope: typeof rec.support_scope === 'string' ? rec.support_scope : (rec.support_scope || []).join(', '),
      has_drawings: rec.has_drawings, drawing_completeness: rec.drawing_completeness,
      special_notes: rec.special_notes,
      boq_no: rec.boq_no || '', quotation_no: rec.quotation_no || '',
      engineering_items: parseEngineeringItems(rec),
      category_data: (() => { try { return JSON.parse(rec.category_data_json || '{}'); } catch (e) { return {}; } })(),
      attachments: (() => { try { return JSON.parse(rec.attachments_json || '[]'); } catch (e) { return []; } })()
    } : Object.assign(collectFormPayload(), {
      customer_status: getCheckedValues('grpCustomerStatus', 'f_customer_status_other').join(', '),
      support_scope: getCheckedValues('grpSupportScope', 'f_support_scope_other').join(', '),
      boq_no: '', quotation_no: '', engineering_items: [],
      attachments: getAllFiles()
    });

    const prof = (window.KSP_COMPANY_PROFILES && window.KSP_COMPANY_PROFILES[d.company_form || 'th']) || {
      companyName: 'K.S.P. EQUIPMENT CO., LTD.', addrFull: ''
    };
    const photos = (d.attachments || []).filter((f) => f.isImage || f.thumbUrl);
    const salesDocs = (d.attachments || []).filter((f) => !(f.isImage || f.thumbUrl) && !isEngAttachment(f));
    const engDocs = (d.attachments || []).filter((f) => isEngAttachment(f));
    const catHtml = buildCategoryPreviewHtml(d.category, d.category_data || {});
    const engBoqHtml = buildEngBoqPreviewHtml(d, d.engineering_items || []);
    const today = new Date().toISOString().slice(0, 10);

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
          <div><b>${esc(t('lblReqNo'))}:</b> ${esc(d.request_no)}</div>
          <div><b>${esc(t('pillCat'))}</b> <span style="background:#0284c7; color:#fff; padding:1px 7px; border-radius:3px; font-weight:700">${esc(d.category)}</span></div>
          <div><b>${esc(t('docDate'))}:</b> ${today}</div>
        </div>
      </div>

      <div class="doc-title">${esc(t('docTitle'))}</div>

      ${(() => {
        let pSec = 0;
        const secH = (k, suffix) => {
          pSec++;
          return replaceSectionNum(t(k), pSec) + (suffix ? ' ' + suffix : '');
        };
        const isSimplePdf = (d.category === 'ASSET' || d.category === 'EXTRA');
        const hideSec2Pdf = isSimplePdf || d.category === 'CO';
        return `
      ${isSimplePdf ? '' : `
      <div class="doc-sec-title">${esc(secH('docSec1'))}</div>
      <table class="doc-table">
        <tr><th>${esc(t('fProjectName'))}</th><td>${esc(d.project_name || '-')}</td><th>${esc(t('fCustomerName'))}</th><td>${esc(d.customer_name || '-')}</td></tr>
        <tr><th>${esc(t('fSiteLocation'))}</th><td colspan="3">${esc(d.site_location || '-')}</td></tr>
        <tr><th>${esc(t('fCustomerContact'))}</th><td>${esc(d.customer_contact || '-')}</td><th>${esc(t('lblRequester'))}</th><td>${esc(d.requester_name || '-')}</td></tr>
        <tr><th>${esc(t('fCustomerStatus'))}</th><td colspan="3">${esc(d.customer_status || '-')}</td></tr>
      </table>`}

      ${hideSec2Pdf ? '' : `
      <div class="doc-sec-title">${esc(secH('docSec2'))}</div>
      <table class="doc-table">
        <tr><th>${esc(t('fPriority'))}</th><td>${esc(d.priority || '-')}</td><th>${esc(t('fDueDate'))}</th><td>${esc(d.due_date || '-')}</td></tr>
        <tr><th>${esc(t('fMeetingType'))}</th><td>${esc(d.meeting_type || '-')}</td><th>${esc(t('fMeetingDt'))}</th><td>${esc(d.meeting_datetime || '-')}</td></tr>
        <tr><th>${esc(t('fSupportScope'))}</th><td colspan="3">${esc(d.support_scope || '-')}</td></tr>
        <tr><th>${esc(t('fHasDrawings'))}</th><td>${esc(d.has_drawings || '-')}</td><th>${esc(t('fCompleteness'))}</th><td>${esc(d.drawing_completeness || '-')}</td></tr>
      </table>`}

      <div class="doc-sec-title">${esc(secH('docSec3', d.category))}</div>
      ${catHtml}

      ${engBoqHtml}

      <div class="doc-sec-title">${esc(secH('docSec4'))}</div>
      <table class="doc-table">
        <tr><th>${esc(t('fSpecialNotes'))}</th><td colspan="3">${esc(d.special_notes || '-')}</td></tr>
        <tr><th>${esc(t('mSalesAttTitle'))} (${salesDocs.length})</th><td colspan="3">${salesDocs.length ? salesDocs.map((f) => `[${esc(f.group)}] ${esc(f.name)}`).join(' , ') : '-'}</td></tr>
        <tr><th>${esc(t('mEngAttTitle'))} (${engDocs.length})</th><td colspan="3">${engDocs.length ? engDocs.map((f) => `[${esc(f.group)}] ${esc(f.name)}`).join(' , ') : '-'}</td></tr>
      </table>`;
      })()}

      ${photos.length ? `
        <div style="font-weight:700; font-size:11.5px; margin-top:8px">${esc(t('docPhotosTitle'))} (${photos.length}):</div>
        <div class="doc-photos">
          ${photos.slice(0, 6).map((p) => `
            <div class="doc-photo-card">
              <img src="${p.thumbUrl}" alt="${esc(p.name)}">
              <div class="doc-photo-cap">${esc(p.name)}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div class="doc-sign-grid">
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSign1'))}</div>
          <div class="doc-sign-line"></div>
          <div>(${esc(d.requester_name || '................................')})</div>
          <div style="font-size:10px; color:#64748b">${esc(t('docDate'))} ${today}</div>
        </div>
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSign2'))}</div>
          <div class="doc-sign-line"></div>
          <div>(............................................)</div>
          <div style="font-size:10px; color:#64748b">${esc(t('docDate'))} ......../......../........</div>
        </div>
        <div class="doc-sign-box">
          <div style="font-weight:700">${esc(t('docSign3'))}</div>
          <div class="doc-sign-line"></div>
          <div>(............................................)</div>
          <div style="font-size:10px; color:#64748b">${esc(t('docDate'))} ......../......../........</div>
        </div>
      </div>
    `;
  }

  function buildCategoryPreviewHtml(cat, cd) {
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
        <tr><th>${esc(t('farmPower'))}</th><td colspan="3">${esc(cd.electrical_supply || '-')}</td></tr>
        <tr><th>${esc(t('farmSys'))}</th><td colspan="3">${esc((cd.farm_systems || []).join(', ') || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'FEED') {
      return `<table class="doc-table">
        <tr><th>${esc(t('feedType'))}</th><td>${esc(cd.work_nature || '-')}</td><th>${esc(t('feedTph'))}</th><td>${esc(cd.target_capacity_tph || '-')}</td></tr>
        <tr><th>${esc(t('feedProd'))}</th><td colspan="3">${esc(cd.feed_product || '-')}</td></tr>
        <tr><th>${esc(t('feedAreas'))}</th><td colspan="3">${esc((cd.process_areas || []).join(', ') || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'SPECIAL') {
      return `<table class="doc-table">
        <tr><th>${esc(t('specGroup'))}</th><td>${esc(cd.special_group || '-')}</td><th>${esc(t('specBudget'))}</th><td>${esc(cd.target_budget || '-')}</td></tr>
        <tr><th>${esc(t('specObj'))}</th><td colspan="3">${esc(cd.objective || '-')}</td></tr>
        <tr><th>${esc(t('specKpi'))}</th><td colspan="3">${esc(cd.key_spec_kpi || '-')}</td></tr>
      </table>`;
    }
    if (cat === 'CO') {
      const items = cd.items || [];
      return `<table class="doc-table">
        <tr><th>${esc(t('coType'))}</th><td>${esc(cd.order_type || '-')}</td><th>${esc(t('coRef'))}</th><td>${esc(cd.ref_doc || '-')}</td></tr>
        <tr><th>${esc(t('coRefReq'))}</th><td>${esc(cd.ref_request_no || '-')}</td><th>${esc(t('coScope'))}</th><td>${esc(cd.delivery_scope || '-')}</td></tr>
        <tr><th>${esc(t('coMethod'))}</th><td>${esc(cd.delivery_method || '-')}</td><th>${esc(t('coAddr'))}</th><td>${esc(cd.delivery_address || '-')}</td></tr>
      </table>
      <table class="doc-table">
        <thead><tr><th style="width:6%">#</th><th style="width:18%">${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th style="width:10%">${esc(t('thCoQty'))}</th><th style="width:10%">${esc(t('thCoUnit'))}</th><th style="width:18%">${esc(t('thCoRemark'))}</th></tr></thead>
        <tbody>
          ${items.length ? items.map((it, i) => `
            <tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td><td>${esc(it.remark || '-')}</td></tr>
          `).join('') : '<tr><td colspan="6" style="text-align:center">-</td></tr>'}
        </tbody>
      </table>`;
    }
    if (cat === 'ASSET') {
      const items = cd.items || [];
      return `<table class="doc-table">
        <tr><th>${esc(t('assetType'))}</th><td>${esc(cd.asset_type || '-')}</td><th>${esc(t('assetDept'))}</th><td>${esc(cd.asset_dept || '-')}</td></tr>
        <tr><th>${esc(t('assetReason'))}</th><td>${esc(cd.asset_reason || '-')}</td><th>${esc(t('assetBudget'))}</th><td>${esc(cd.asset_budget || '-')}</td></tr>
      </table>
      <table class="doc-table">
        <thead><tr><th style="width:6%">#</th><th style="width:18%">${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th style="width:10%">${esc(t('thCoQty'))}</th><th style="width:10%">${esc(t('thCoUnit'))}</th><th style="width:18%">${esc(t('thCoRemark'))}</th></tr></thead>
        <tbody>
          ${items.length ? items.map((it, i) => `
            <tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td><td>${esc(it.remark || '-')}</td></tr>
          `).join('') : '<tr><td colspan="6" style="text-align:center">-</td></tr>'}
        </tbody>
      </table>`;
    }
    if (cat === 'EXTRA') {
      const items = cd.items || [];
      return `<table class="doc-table">
        <tr><th>${esc(t('extraOrigCat'))}</th><td>${esc(cd.orig_category || '-')}</td><th>${esc(t('extraProject'))}</th><td>${esc(cd.project_or_farm || '-')}</td></tr>
        <tr><th>${esc(t('extraRefNo'))}</th><td>${esc(cd.ref_no || '-')}</td><th>${esc(t('extraReason'))}</th><td>${esc(cd.reason || '-')}</td></tr>
        <tr><th>${esc(t('extraSite'))}</th><td colspan="3">${esc(cd.delivery_site || '-')}</td></tr>
      </table>
      <table class="doc-table">
        <thead><tr><th style="width:6%">#</th><th style="width:18%">${esc(t('thCoCode'))}</th><th>${esc(t('thCoDesc'))}</th><th style="width:10%">${esc(t('thCoQty'))}</th><th style="width:10%">${esc(t('thCoUnit'))}</th><th style="width:18%">${esc(t('thCoRemark'))}</th></tr></thead>
        <tbody>
          ${items.length ? items.map((it, i) => `
            <tr><td>${i + 1}</td><td>${esc(it.code || '-')}</td><td>${esc(it.desc || '-')}</td><td>${esc(it.qty || '-')}</td><td>${esc(it.unit || '-')}</td><td>${esc(it.remark || '-')}</td></tr>
          `).join('') : '<tr><td colspan="6" style="text-align:center">-</td></tr>'}
        </tbody>
      </table>`;
    }
    return '';
  }

  /* ==================== DRAFT / EXPORT / RESET ==================== */
  function saveDraft() {
    const d = collectFormPayload();
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
      showToast(t('msgDraftSaved'), 'ok');
    } catch (e) {}
  }

  function loadDraft(silent) {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d.company_form) applyCompany(d.company_form);
      if (d.category) state.category = d.category;
      if (d.requester_name && !$('inRequester').value) $('inRequester').value = d.requester_name;
      $('f_project_name').value = d.project_name || '';
      $('f_site_location').value = d.site_location || '';
      $('f_customer_name').value = d.customer_name || '';
      $('f_customer_contact').value = d.customer_contact || '';
      setCheckedValues('grpCustomerStatus', d.customer_status || [], 'f_customer_status_other');
      $('f_priority').value = d.priority || 'normal';
      if (d.due_date) $('f_due_date').value = d.due_date;
      $('f_meeting_type').value = d.meeting_type || 'none';
      $('wrapMeetingDt').classList.toggle('hidden', $('f_meeting_type').value === 'none');
      $('f_meeting_datetime').value = d.meeting_datetime || '';
      setCheckedValues('grpSupportScope', d.support_scope || [], 'f_support_scope_other');
      $('f_has_drawings').value = d.has_drawings || 'yes';
      $('f_drawing_completeness').value = d.drawing_completeness || '';
      $('f_special_notes').value = d.special_notes || '';
      if (d.category && d.category_data) state.categoryData[d.category] = d.category_data;
      if (!silent) showToast(t('msgDraftSaved'), 'ok');
    } catch (e) {}
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function exportJson() {
    const d = collectFormPayload();
    d.files_meta = getAllFiles().map((f) => ({ group: f.group, name: f.name, size: f.size, mime_type: f.mime_type }));
    downloadBlob(`${d.request_no || 'order_request'}.json`, JSON.stringify(d, null, 2), 'application/json');
    if (window.KSPAuth) KSPAuth.log(APP_ID, 'EXPORT_JSON', d.request_no);
    showToast(t('msgExportJson'), 'ok');
  }

  function exportCsv() {
    const rows = state.dashboardRows.length ? state.dashboardRows : [collectFormPayload()];
    const cols = ['request_no', 'created_at', 'status', 'category', 'company_form', 'requester_name', 'project_name', 'customer_name', 'customer_contact', 'priority', 'due_date', 'special_notes'];
    const csvCell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [cols.join(',')].concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')));
    downloadBlob(`KSP_Order_Requests_${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast(t('msgExportCsv'), 'ok');
  }

  function resetForm() {
    if (!confirm(t('msgResetConfirm'))) return;
    localStorage.removeItem(DRAFT_KEY);
    state.files = { TOR: [], DRAWING: [], PHOTO: [], OTHER: [] };
    state.coItems = [{ code: '', desc: '', qty: '1', unit: 'Set', remark: '' }];
    state.assetItems = [{ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' }];
    state.extraItems = [{ code: '', desc: '', qty: '1', unit: 'Pcs', remark: '' }];
    state.categoryData = {};
    state.previewRecord = null;
    ['TOR', 'DRAWING', 'PHOTO', 'OTHER'].forEach(renderFileGroup);
    $('f_project_name').value = '';
    $('f_site_location').value = '';
    $('f_customer_name').value = '';
    $('f_customer_contact').value = '';
    $('f_priority').value = 'normal';
    $('f_meeting_type').value = 'none';
    $('wrapMeetingDt').classList.add('hidden');
    $('f_meeting_datetime').value = '';
    $('f_has_drawings').value = 'yes';
    $('f_drawing_completeness').value = '';
    $('f_special_notes').value = '';
    setCheckedValues('grpCustomerStatus', [], 'f_customer_status_other');
    setCheckedValues('grpSupportScope', [], 'f_support_scope_other');
    state.requestNo = genTempRequestNo(state.category);
    $('inReqNo').value = state.requestNo;
    selectCategory(state.category, true);
    updateProgressBadges();
    showToast(t('msgResetDone'), 'ok');
  }

  /* ==================== VIEW SWITCHING & EVENTS ==================== */
  function switchView(view) {
    state.activeView = view;
    if (view !== 'preview') state.previewRecord = null;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $('viewForm').classList.toggle('hidden', view !== 'form');
    $('viewPreview').classList.toggle('hidden', view !== 'preview');
    $('viewDashboard').classList.toggle('hidden', view !== 'dashboard');
    $('workspaceScroll').classList.toggle('preview-bg', view === 'preview');
    if (view === 'preview') renderA4Preview();
    if (view === 'dashboard') renderDashboardTable();
  }

  function bindEvents() {
    document.querySelectorAll('.lang-btn').forEach((b) => b.addEventListener('click', () => applyLanguage(b.dataset.lang, false)));
    document.querySelectorAll('[data-company]').forEach((b) => b.addEventListener('click', () => applyCompany(b.dataset.company)));
    document.querySelectorAll('.cat-card').forEach((c) => c.addEventListener('click', () => selectCategory(c.dataset.cat)));
    document.querySelectorAll('[data-cat-quick]').forEach((b) => b.addEventListener('click', () => selectCategory(b.dataset.catQuick)));
    document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
    document.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => {
      switchView('form');
      const target = $(b.dataset.jump);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));

    $('f_meeting_type').addEventListener('change', () => {
      $('wrapMeetingDt').classList.toggle('hidden', $('f_meeting_type').value === 'none');
    });

    ['f_project_name', 'f_customer_name', 'f_site_location', 'f_customer_contact', 'f_priority', 'f_due_date', 'f_drawing_completeness'].forEach((id) => {
      $(id).addEventListener('input', updateProgressBadges);
      $(id).addEventListener('change', updateProgressBadges);
    });

    document.querySelectorAll('input[data-file-input]').forEach((inp) => {
      inp.addEventListener('change', (e) => {
        addFilesToGroup(e.target.dataset.fileInput, e.target.files);
        e.target.value = '';
      });
    });
    document.querySelectorAll('.upload-box').forEach((box) => {
      box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('dragover'); });
      box.addEventListener('dragleave', () => box.classList.remove('dragover'));
      box.addEventListener('drop', (e) => {
        e.preventDefault(); box.classList.remove('dragover');
        addFilesToGroup(box.dataset.group, e.dataTransfer.files);
      });
    });

    $('btnSubmitSidebar').addEventListener('click', handleSubmit);
    $('btnSubmitMain').addEventListener('click', handleSubmit);
    $('btnPreviewFromForm').addEventListener('click', () => { state.previewRecord = null; switchView('preview'); });
    $('btnPrintPdf').addEventListener('click', () => {
      if (state.activeView !== 'preview') renderA4Preview();
      if (window.KSPAuth) KSPAuth.log(APP_ID, 'PRINT_PDF', $('inReqNo').value);
      window.print();
    });
    $('btnSaveDraft').addEventListener('click', saveDraft);
    $('btnExportJson').addEventListener('click', exportJson);
    $('btnExportCsv').addEventListener('click', exportCsv);
    $('btnReset').addEventListener('click', resetForm);
    $('btnRefreshDash').addEventListener('click', () => loadDashboard(true));

    $('btnPortal').addEventListener('click', () => { location.href = LOGIN_PAGE; });
    $('btnLogout').addEventListener('click', async () => {
      if (window.KSPAuth) await KSPAuth.logout();
      location.href = LOGIN_PAGE;
    });

    $('dashSearch').addEventListener('input', renderDashboardTable);
    $('dashFilterCat').addEventListener('change', renderDashboardTable);
    $('dashFilterStatus').addEventListener('change', renderDashboardTable);

    $('btnCloseModal').addEventListener('click', () => { $('detailModal').style.display = 'none'; });
    $('detailModal').addEventListener('click', (e) => { if (e.target === $('detailModal')) $('detailModal').style.display = 'none'; });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
