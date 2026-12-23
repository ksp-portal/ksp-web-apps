// Fast in-browser ERP CSV Parser & IndexedDB Cache for KSP Master Plan
// Strictly strips all ERP cost columns (Plan_Cost, Actual_Cost, unit_cost_vnd).
(function () {
  var SHOW_STATUSES = { active: 1, inactive: 1 };
  var JOB_INCLUDE = { release: 1, released: 1, firm: 1 };

  function key(v) { return String(v === null || v === undefined ? '' : v).trim().toLowerCase(); }
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var n = parseFloat(String(v === null || v === undefined ? '' : v).replace(/,/g, '').trim());
    return isFinite(n) ? n : 0;
  }
  function rnd(n) { return Math.round(n * 1000) / 1000; }
  function shortDate(s) {
    return String(s || '').trim().replace(/\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?$/i, '');
  }
  function isoDate(s) {
    var str = shortDate(s);
    if (!str) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    var m = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (m) {
      var mm = parseInt(m[1], 10), dd = parseInt(m[2], 10), yy = parseInt(m[3], 10);
      if (mm > 12 && dd <= 12) { var tmp = mm; mm = dd; dd = tmp; }
      if (yy >= 2000 && yy <= 2099 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        return yy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
      }
    }
    return '';
  }
  function statusTokens(s) {
    var t = String(s || '').replace(/[()]/g, '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    return t.length ? t : ['(blank)'];
  }
  function category(code, source) {
    if (String(source || '').trim().toLowerCase() === 'manufactured') return 1;
    var c = String(code || '').trim();
    if (!/^\d/.test(c)) return 5;
    var tail = c.replace(/^\d+/, '');
    if (!tail) return 2;
    if (/nb$/i.test(tail)) return 4;
    if (/^i/i.test(tail)) return 3;
    return 5;
  }

  // RFC-4180 streaming CSV parser (handles quoted commas, escaped quotes, CRLF/LF, BOM)
  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0, len = text.length;
    while (i < len) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < len && text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++;
      } else {
        if (ch === '"') { inQuotes = true; i++; }
        else if (ch === ',') { row.push(field); field = ''; i++; }
        else if (ch === '\r') {
          row.push(field); field = '';
          if (row.length > 1 || row[0] !== '') rows.push(row);
          row = [];
          if (i + 1 < len && text[i + 1] === '\n') i += 2; else i++;
        } else if (ch === '\n') {
          row.push(field); field = '';
          if (row.length > 1 || row[0] !== '') rows.push(row);
          row = []; i++;
        } else { field += ch; i++; }
      }
    }
    if (field !== '' || row.length > 0) {
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
    }
    if (!rows.length) return { h: {}, rows: [] };
    var h = {};
    rows[0].forEach(function (col, idx) {
      var k = String(col || '').trim().toLowerCase().replace(/[\s/]+/g, '_');
      if (k && !(k in h)) h[k] = idx;
    });
    return { h: h, rows: rows.slice(1) };
  }

  function colIdx(h, names) {
    for (var i = 0; i < names.length; i++) {
      var k = names[i].toLowerCase().replace(/[\s/]+/g, '_');
      if (k in h) return h[k];
    }
    return -1;
  }

  function detectFileRole(filename) {
    var n = String(filename || '').toLowerCase();
    if (n.indexOf('kspprojects') >= 0 || n.indexOf('ksp_projects') >= 0) return 'project_meta';
    if (n.indexOf('project') >= 0) return 'project';
    if (n.indexOf('coline') >= 0 || n.indexOf('co_line') >= 0) return 'co_line';
    if (n.indexOf('kspco') >= 0 || n.indexOf('ksp_co') >= 0) return 'co_header';
    if (n.indexOf('itemstock') >= 0 || n.indexOf('item_stock') >= 0 || n.indexOf('stock') >= 0) return 'stock';
    if (n.indexOf('kspitem') >= 0 || n.indexOf('ksp_item') >= 0) return 'item';
    if (n.indexOf('ksppo') >= 0 || n.indexOf('_po') >= 0 || /^po\.csv$/.test(n)) return 'po';
    if (n.indexOf('ksppr') >= 0 || n.indexOf('_pr') >= 0 || /^pr\.csv$/.test(n)) return 'pr';
    if (n.indexOf('kspjob') >= 0 || n.indexOf('job') >= 0) return 'job';
    return null;
  }

  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result || ''); };
      reader.onerror = function () { reject(new Error('Failed to read ' + file.name)); };
      reader.readAsText(file, 'UTF-8');
    });
  }

  async function buildSnapshotFromFiles(fileMap, onProgress) {
    if (!fileMap.project) throw new Error('Missing Z_Project_*.csv');
    var prog = onProgress || function () {};

    prog('1/8 Parsing ' + fileMap.project.name + ' ...');
    var prjCsv = parseCSV(await readFileText(fileMap.project));
    var h = prjCsv.h;
    var cPrj = colIdx(h, ['project']);
    var cDesc = colIdx(h, ['description']);
    var cSt = colIdx(h, ['status']);
    var cEnd = colIdx(h, ['end_date', 'enddate']);
    var cCust = colIdx(h, ['name', 'customername']);
    var cTask = colIdx(h, ['task']);
    var cTaskDesc = colIdx(h, ['task_description', 'task_desc', 'task_name']);
    var cItem = colIdx(h, ['item']);
    var cIDesc = colIdx(h, ['item_description']);
    var cQty = colIdx(h, ['qty']);
    var cUm = colIdx(h, ['u_m', 'u/m']);
    var cIss = colIdx(h, ['qty_issued']);
    if (cPrj < 0 || cItem < 0 || cQty < 0) throw new Error('Invalid Z_Project_*.csv headers');

    var projects = [], pIndex = {}, tasks = [], taskIdx = {}, data = {};
    var rowsOk = 0, totalRows = prjCsv.rows.length, coCount = 0;

    for (var i = 0; i < totalRows; i++) {
      var r = prjCsv.rows[i];
      var st = cSt >= 0 ? String(r[cSt] || '').trim() : 'Active';
      if (!SHOW_STATUSES[st.toLowerCase()]) continue;
      var pno = String(r[cPrj] || '').trim();
      if (!pno) continue;
      var pk = key(pno);
      if (!(pk in pIndex)) {
        pIndex[pk] = projects.length;
        projects.push({
          no: pno,
          type: 'project',
          status: st,
          st: statusTokens(st),
          desc: cDesc >= 0 ? String(r[cDesc] || '').trim() : '',
          cust: cCust >= 0 ? String(r[cCust] || '').trim() : '',
          due: cEnd >= 0 ? isoDate(r[cEnd]) : ''
        });
      } else if (cEnd >= 0 && !projects[pIndex[pk]].due) {
        var ed = isoDate(r[cEnd]);
        if (ed) projects[pIndex[pk]].due = ed;
      }
      var code = String(r[cItem] || '').trim();
      if (!code) continue;
      rowsOk++;
      var ik = key(code);
      var d = data[ik];
      if (!d) {
        d = data[ik] = {
          c: code,
          d: cIDesc >= 0 ? String(r[cIDesc] || '').trim() : '',
          u: cUm >= 0 ? String(r[cUm] || '').trim() : '',
          src: '',
          s: 0, f: 0, w: 0, po: 0, pr: 0,
          q: {}, tk: {}, qi: {}, tqi: {}, poMap: {}, prMap: {}, jobMap: {}, kset: false
        };
      }
      var pi = pIndex[pk];
      var qtyVal = num(r[cQty]);
      var issVal = cIss >= 0 ? num(r[cIss]) : 0;
      var remain = qtyVal - issVal;
      d.q[pi] = (d.q[pi] || 0) + remain;
      var qPair = d.qi[pi] || (d.qi[pi] = [0, 0]);
      qPair[0] += qtyVal; qPair[1] += issVal;
      if (cTask >= 0) {
        var tn = String(r[cTask] || '').trim() || '(blank)';
        if (cTaskDesc >= 0) {
          var tdVal = String(r[cTaskDesc] || '').trim();
          if (tdVal) {
            var pObj = projects[pi];
            if (!pObj.tn) pObj.tn = {};
            if (!pObj.tn[tn]) pObj.tn[tn] = tdVal;
          }
        }
        var ti = taskIdx[tn];
        if (ti === undefined) { ti = taskIdx[tn] = tasks.length; tasks.push(tn); }
        var tm = d.tk[ti] || (d.tk[ti] = {});
        tm[pi] = (tm[pi] || 0) + remain;
        var tqm = d.tqi[ti] || (d.tqi[ti] = {});
        var tqPair = tqm[pi] || (tqm[pi] = [0, 0]);
        tqPair[0] += qtyVal; tqPair[1] += issVal;
      }
    }

    // 1b. Project Master Metadata (Z_KSPProjects_*.csv)
    if (fileMap.project_meta) {
      prog('2/8 Parsing ' + fileMap.project_meta.name + ' ...');
      var pmCsv = parseCSV(await readFileText(fileMap.project_meta));
      var pmPrj = colIdx(pmCsv.h, ['project']);
      var pmDesc = colIdx(pmCsv.h, ['description']);
      var pmCust = colIdx(pmCsv.h, ['customername', 'customer_name', 'name']);
      var pmEnd = colIdx(pmCsv.h, ['enddate', 'end_date']);
      var pmStart = colIdx(pmCsv.h, ['startdate', 'start_date', 'date']);
      var pmEst = colIdx(pmCsv.h, ['estimateproject', 'estimate_project']);
      if (pmPrj >= 0) {
        for (var pm = 0; pm < pmCsv.rows.length; pm++) {
          var pmr = pmCsv.rows[pm];
          var pmk = key(pmr[pmPrj]);
          if (!(pmk in pIndex)) continue;
          var targetP = projects[pIndex[pmk]];
          if (!targetP.due && pmEnd >= 0) targetP.due = isoDate(pmr[pmEnd]);
          if (!targetP.desc && pmDesc >= 0 && pmr[pmDesc]) targetP.desc = String(pmr[pmDesc]).trim();
          if (!targetP.cust && pmCust >= 0 && pmr[pmCust]) targetP.cust = String(pmr[pmCust]).trim();
          if (pmStart >= 0 && pmr[pmStart]) targetP.start = isoDate(pmr[pmStart]);
          if (pmEst >= 0 && pmr[pmEst]) targetP.est = String(pmr[pmEst]).trim();
        }
      }
    }

    // 1c. Customer Orders (Z_KSPCO_*.csv + Z_KSPCOLine_*.csv) -> separate CO Mode dataset
    var coProjects = [], coPIndex = {}, coData = {};
    if (fileMap.co_line) {
      var coHdrMap = {};
      if (fileMap.co_header) {
        prog('3/8 Parsing ' + fileMap.co_header.name + ' ...');
        var chCsv = parseCSV(await readFileText(fileMap.co_header));
        var chOrd = colIdx(chCsv.h, ['order']);
        var chPo = colIdx(chCsv.h, ['customerpo', 'customer_po']);
        var chAddr = colIdx(chCsv.h, ['address']);
        var chDate = colIdx(chCsv.h, ['orderdate', 'order_date']);
        var chSt = colIdx(chCsv.h, ['status']);
        var chEst = colIdx(chCsv.h, ['estimate']);
        if (chOrd >= 0) {
          for (var ch = 0; ch < chCsv.rows.length; ch++) {
            var chr = chCsv.rows[ch];
            var ordNo = String(chr[chOrd] || '').trim();
            if (!ordNo) continue;
            coHdrMap[key(ordNo)] = {
              po: chPo >= 0 ? String(chr[chPo] || '').trim() : '',
              addr: chAddr >= 0 ? String(chr[chAddr] || '').trim() : '',
              date: chDate >= 0 ? isoDate(chr[chDate]) : '',
              st: chSt >= 0 ? String(chr[chSt] || '').trim() : '',
              est: chEst >= 0 ? String(chr[chEst] || '').trim() : ''
            };
          }
        }
      }

      prog('3/8 Parsing ' + fileMap.co_line.name + ' ...');
      var clCsv = parseCSV(await readFileText(fileMap.co_line));
      var clOrd = colIdx(clCsv.h, ['order']);
      var clLine = colIdx(clCsv.h, ['line']);
      var clAddr = colIdx(clCsv.h, ['address']);
      var clItem = colIdx(clCsv.h, ['item']);
      var clDesc = colIdx(clCsv.h, ['description']);
      var clQty = colIdx(clCsv.h, ['qty']);
      var clUm = colIdx(clCsv.h, ['u_m', 'u/m']);
      var clSt = colIdx(clCsv.h, ['status']);
      var clReady = colIdx(clCsv.h, ['qtyready', 'qty_ready']);
      var clDue = colIdx(clCsv.h, ['duedate', 'due_date']);
      var CO_OPEN = { ordered: 1, planned: 1 };

      if (clOrd >= 0 && clItem >= 0 && clQty >= 0) {
        for (var ci = 0; ci < clCsv.rows.length; ci++) {
          var clr = clCsv.rows[ci];
          var lst = clSt >= 0 ? String(clr[clSt] || '').trim() : 'Ordered';
          if (!CO_OPEN[lst.toLowerCase()]) continue;
          var lineQty = num(clr[clQty]);
          var lineReady = clReady >= 0 ? num(clr[clReady]) : 0;
          var coRem = Math.max(0, lineQty - lineReady);
          var rawOrd = String(clr[clOrd] || '').trim();
          var coItem = String(clr[clItem] || '').trim();
          if (!rawOrd || !coItem) continue;

          var coPk = key(rawOrd);
          var hdr = coHdrMap[coPk] || {};
          var coDue = clDue >= 0 ? isoDate(clr[clDue]) : '';
          var coAddr = (clAddr >= 0 && clr[clAddr]) ? String(clr[clAddr]).trim() : (hdr.addr || '');
          var coDescText = clDesc >= 0 ? String(clr[clDesc] || '').trim() : '';
          var coUmText = clUm >= 0 ? String(clr[clUm] || '').trim() : '';

          if (!(coPk in coPIndex)) {
            coPIndex[coPk] = coProjects.length;
            coCount++;
            coProjects.push({
              no: rawOrd,
              type: 'co',
              status: hdr.st || lst,
              st: statusTokens(hdr.st || lst),
              desc: hdr.po ? ('PO: ' + hdr.po + (hdr.est ? ' · ' + hdr.est : '')) : (hdr.est || coAddr),
              custPo: hdr.po || '',
              est: hdr.est || '',
              cust: coAddr,
              orderDate: hdr.date || '',
              due: coDue,
              qtyTotal: 0,
              qtyReady: 0,
              qtyRemain: 0,
              lines: []
            });
          } else if (coDue) {
            var curDue = coProjects[coPIndex[coPk]].due;
            if (!curDue || coDue < curDue) coProjects[coPIndex[coPk]].due = coDue;
          }

          var coPi = coPIndex[coPk];
          var coObj = coProjects[coPi];
          coObj.qtyTotal = rnd(coObj.qtyTotal + lineQty);
          coObj.qtyReady = rnd(coObj.qtyReady + lineReady);
          coObj.qtyRemain = rnd(coObj.qtyRemain + coRem);
          coObj.lines.push({
            ln: clLine >= 0 ? String(clr[clLine] || '').trim() : String(coObj.lines.length + 1),
            item: coItem,
            desc: coDescText,
            um: coUmText,
            qty: rnd(lineQty),
            ready: rnd(lineReady),
            rem: rnd(coRem),
            due: coDue,
            st: lst
          });

          if (coRem > 1e-9) {
            var coIk = key(coItem);
            var cd = coData[coIk];
            if (!cd) {
              cd = coData[coIk] = {
                c: coItem,
                d: coDescText,
                u: coUmText,
                src: '',
                s: 0, f: 0, w: 0, po: 0, pr: 0,
                q: {}, tk: {}, poMap: {}, prMap: {}, jobMap: {}, kset: false
              };
            }
            cd.q[coPi] = (cd.q[coPi] || 0) + coRem;
          }
        }
      }
    }

    function eachTarget(ik, fn) {
      if (data[ik]) fn(data[ik]);
      if (coData[ik]) fn(coData[ik]);
    }

    // 2. Stock
    if (fileMap.stock) {
      prog('4/8 Parsing ' + fileMap.stock.name + ' ...');
      var stkCsv = parseCSV(await readFileText(fileMap.stock));
      var sItem = colIdx(stkCsv.h, ['item']);
      var sQty = colIdx(stkCsv.h, ['location_on_hand']);
      if (sItem >= 0 && sQty >= 0) {
        for (var j = 0; j < stkCsv.rows.length; j++) {
          var sr = stkCsv.rows[j];
          var sq = num(sr[sQty]);
          eachTarget(key(sr[sItem]), function (sd) { sd.s += sq; });
        }
      }
    }

    // 3. KSP Item
    if (fileMap.item) {
      prog('5/8 Parsing ' + fileMap.item.name + ' ...');
      var itCsv = parseCSV(await readFileText(fileMap.item));
      var kItem = colIdx(itCsv.h, ['item']);
      var kAlloc = colIdx(itCsv.h, ['allocated_to_prod']);
      var kDesc = colIdx(itCsv.h, ['description']);
      var kUm = colIdx(itCsv.h, ['u_m', 'u/m']);
      var kSrc = colIdx(itCsv.h, ['source']);
      if (kItem >= 0) {
        for (var k = 0; k < itCsv.rows.length; k++) {
          var kr = itCsv.rows[k];
          eachTarget(key(kr[kItem]), function (kd) {
            if (kd.kset) return;
            kd.kset = true;
            if (kAlloc >= 0) kd.f = num(kr[kAlloc]);
            if (kDesc >= 0 && kr[kDesc]) kd.d = String(kr[kDesc]).trim();
            if (kUm >= 0 && kr[kUm]) kd.u = String(kr[kUm]).trim();
            if (kSrc >= 0 && kr[kSrc]) kd.src = String(kr[kSrc]).trim();
          });
        }
      }
    }

    // 4. PO
    if (fileMap.po) {
      prog('6/8 Parsing ' + fileMap.po.name + ' ...');
      var poCsv = parseCSV(await readFileText(fileMap.po));
      var oNo = colIdx(poCsv.h, ['po']);
      var oItem = colIdx(poCsv.h, ['item']);
      var oQty = colIdx(poCsv.h, ['ordered']);
      var oProm = colIdx(poCsv.h, ['promise_date']);
      var oDue = colIdx(poCsv.h, ['due_date']);
      var oVnd = colIdx(poCsv.h, ['vendor_name']);
      if (oNo >= 0 && oItem >= 0 && oQty >= 0) {
        for (var p = 0; p < poCsv.rows.length; p++) {
          var pr = poCsv.rows[p];
          var no = String(pr[oNo] || '').trim();
          if (!no) continue;
          var q = num(pr[oQty]);
          var promStr = (oProm >= 0 && pr[oProm]) ? shortDate(pr[oProm]) : '';
          var dueStr = (oDue >= 0 && pr[oDue]) ? shortDate(pr[oDue]) : '';
          var vndStr = (oVnd >= 0 && pr[oVnd]) ? String(pr[oVnd]).trim() : '';
          eachTarget(key(pr[oItem]), function (pd) {
            pd.po += q;
            var e = pd.poMap[no] || (pd.poMap[no] = { q: 0, prom: '', due: '', vnd: '' });
            e.q += q;
            if (!e.prom && promStr) e.prom = promStr;
            if (!e.due && dueStr) e.due = dueStr;
            if (!e.vnd && vndStr) e.vnd = vndStr;
          });
        }
      }
    }

    // 5. PR
    if (fileMap.pr) {
      prog('7/8 Parsing ' + fileMap.pr.name + ' ...');
      var prCsv = parseCSV(await readFileText(fileMap.pr));
      var qNo = colIdx(prCsv.h, ['pr']);
      var qItem = colIdx(prCsv.h, ['item1', 'item']);
      var qQty = colIdx(prCsv.h, ['ordered1', 'ordered']);
      var qDue = colIdx(prCsv.h, ['due_date1', 'due_date']);
      var qSt = colIdx(prCsv.h, ['status']);
      if (qNo >= 0 && qItem >= 0 && qQty >= 0) {
        for (var m = 0; m < prCsv.rows.length; m++) {
          var qr = prCsv.rows[m];
          var qno = String(qr[qNo] || '').trim();
          if (!qno) continue;
          var qq = num(qr[qQty]);
          var qDueStr = (qDue >= 0 && qr[qDue]) ? shortDate(qr[qDue]) : '';
          var qStStr = (qSt >= 0 && qr[qSt]) ? String(qr[qSt]).trim() : '';
          eachTarget(key(qr[qItem]), function (qd) {
            qd.pr += qq;
            var qe = qd.prMap[qno] || (qd.prMap[qno] = { q: 0, due: '', st: '' });
            qe.q += qq;
            if (!qe.due && qDueStr) qe.due = qDueStr;
            if (!qe.st && qStStr) qe.st = qStStr;
          });
        }
      }
    }

    // 6. Job
    if (fileMap.job) {
      prog('8/8 Parsing ' + fileMap.job.name + ' ...');
      var jbCsv = parseCSV(await readFileText(fileMap.job));
      var jNo = colIdx(jbCsv.h, ['job']);
      var jItem = colIdx(jbCsv.h, ['item']);
      var jRel = colIdx(jbCsv.h, ['releasesd', 'released']);
      var jCom = colIdx(jbCsv.h, ['complete']);
      var jSt = colIdx(jbCsv.h, ['status']);
      var jFin = colIdx(jbCsv.h, ['finish_date']);
      if (jNo >= 0 && jItem >= 0 && jRel >= 0 && jCom >= 0) {
        for (var b = 0; b < jbCsv.rows.length; b++) {
          var jr = jbCsv.rows[b];
          var jno = String(jr[jNo] || '').trim();
          if (!jno) continue;
          if (jSt >= 0 && !JOB_INCLUDE[key(jr[jSt])]) continue;
          var rel = num(jr[jRel]), com = num(jr[jCom]), rem = rel - com;
          var jFinStr = (jFin >= 0 && jr[jFin]) ? shortDate(jr[jFin]) : '';
          var jStStr = (jSt >= 0 && jr[jSt]) ? String(jr[jSt]).trim() : '';
          eachTarget(key(jr[jItem]), function (jd) {
            jd.w += rem;
            var je = jd.jobMap[jno] || (jd.jobMap[jno] = { rel: 0, com: 0, rem: 0, fin: '', st: '' });
            je.rel += rel; je.com += com; je.rem += rem;
            if (!je.fin && jFinStr) je.fin = jFinStr;
            if (!je.st && jStStr) je.st = jStStr;
          });
        }
      }
    }

    function finalizeItems(mapObj) {
      return Object.keys(mapObj).map(function (ik) {
        var d = mapObj[ik];
        var qClean = {};
        Object.keys(d.q).forEach(function (pi) {
          if (Math.abs(d.q[pi]) > 1e-9) qClean[pi] = rnd(d.q[pi]);
        });
        var tqClean = {};
        Object.keys(d.tk).forEach(function (ti) {
          var mm = {};
          var has = false;
          Object.keys(d.tk[ti]).forEach(function (pi) {
            if (Math.abs(d.tk[ti][pi]) > 1e-9) { mm[pi] = rnd(d.tk[ti][pi]); has = true; }
          });
          if (has) tqClean[ti] = mm;
        });
        var qiClean = {};
        if (d.qi) {
          Object.keys(d.qi).forEach(function (pi) {
            var p = d.qi[pi];
            if (Math.abs(p[0]) > 1e-9 || Math.abs(p[1]) > 1e-9) qiClean[pi] = [rnd(p[0]), rnd(p[1])];
          });
        }
        var tqiClean = {};
        if (d.tqi) {
          Object.keys(d.tqi).forEach(function (ti) {
            var mm = {};
            var has = false;
            Object.keys(d.tqi[ti]).forEach(function (pi) {
              var p = d.tqi[ti][pi];
              if (Math.abs(p[0]) > 1e-9 || Math.abs(p[1]) > 1e-9) { mm[pi] = [rnd(p[0]), rnd(p[1])]; has = true; }
            });
            if (has) tqiClean[ti] = mm;
          });
        }
        var pol = Object.keys(d.poMap).sort().map(function (k) {
          var v = d.poMap[k]; return [k, rnd(v.q), v.prom, v.due, v.vnd];
        });
        var prl = Object.keys(d.prMap).sort().map(function (k) {
          var v = d.prMap[k]; return [k, rnd(v.q), v.due, v.st];
        });
        var jbl = Object.keys(d.jobMap).sort().map(function (k) {
          var v = d.jobMap[k]; return [k, rnd(v.rel), rnd(v.com), rnd(v.rem), v.fin, v.st];
        });
        var rec = {
          c: d.c, d: d.d, u: d.u, src: d.src,
          cat: category(d.c, d.src),
          s: rnd(d.s), f: rnd(d.f), po: rnd(d.po), pr: rnd(d.pr), w: rnd(d.w),
          pol: pol, prl: prl, jbl: jbl, q: qClean, tq: tqClean
        };
        if (Object.keys(qiClean).length) rec.qi = qiClean;
        if (Object.keys(tqiClean).length) rec.tqi = tqiClean;
        return rec;
      }).sort(function (a, b) {
        if (a.cat !== b.cat) return a.cat - b.cat;
        var x = key(a.c), y = key(b.c);
        return x < y ? -1 : (x > y ? 1 : 0);
      });
    }

    prog('Finalizing compact cost-free snapshot...');
    var items = finalizeItems(data);
    var coItems = finalizeItems(coData);

    var now = new Date();
    var ts = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0') + ' ' + String(now.getHours()).padStart(2, '0') + ':' +
      String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0');

    var coSnap = coProjects.length ? {
      mode: 'co',
      projects: coProjects,
      items: coItems,
      tasks: [],
      stats: { coOrders: coProjects.length, items: coItems.length },
      generatedAt: ts,
      source: 'Browser CSV Import'
    } : null;

    return {
      mode: 'project',
      projects: projects,
      items: items,
      tasks: tasks,
      coSnap: coSnap,
      stats: { resourceRows: totalRows, resourceShown: rowsOk, items: items.length, coOrders: coProjects.length },
      generatedAt: ts,
      source: 'Browser CSV Import'
    };
  }

  // Lightweight IndexedDB helper for caching snapshots locally
  function openDB() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('ksp_master_plan_db', 1);
      req.onupgradeneeded = function (e) { e.target.result.createObjectStore('kv'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  async function idbSet(k, val) {
    try {
      var db = await openDB();
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, k);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error); };
      });
    } catch (e) { return false; }
  }
  async function idbGet(k) {
    try {
      var db = await openDB();
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('kv', 'readonly');
        var req = tx.objectStore('kv').get(k);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    } catch (e) { return null; }
  }

  window.KSP_MP_PARSER = {
    detectFileRole: detectFileRole,
    buildSnapshotFromFiles: buildSnapshotFromFiles,
    idbSet: idbSet,
    idbGet: idbGet
  };
})();
