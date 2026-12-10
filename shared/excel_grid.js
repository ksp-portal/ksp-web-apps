/* ==========================================================================
   KSP Web Apps — Shared Excel-Style Spreadsheet Controller
   Supports: Rectangular cell selection, Ctrl+C / Ctrl+V (multi-row Excel TSV
   paste with auto-row expansion), Ctrl+X, Ctrl+A, Ctrl+Z / Ctrl+Y (Undo/Redo),
   Delete, Arrow / Enter / Tab navigation.
   ========================================================================== */
(function () {
  function cloneRows(rows) {
    return JSON.parse(JSON.stringify(rows || []));
  }

  // RFC-4180 style TSV parser (handles Excel quoted multi-line cells & CRLF)
  function parseTSV(text) {
    var rows = [], row = [], field = '', inQ = false;
    var i = 0, n = text.length;
    while (i < n) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (i + 1 < n && text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += ch; i++;
      } else {
        if (ch === '"' && field === '') { inQ = true; i++; }
        else if (ch === '\t') { row.push(field); field = ''; i++; }
        else if (ch === '\r') {
          row.push(field); field = ''; rows.push(row); row = [];
          if (i + 1 < n && text[i + 1] === '\n') i += 2; else i++;
        } else if (ch === '\n') {
          row.push(field); field = ''; rows.push(row); row = []; i++;
        } else { field += ch; i++; }
      }
    }
    if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
    // Drop single trailing empty line added by Excel copy
    if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
      rows.pop();
    }
    return rows;
  }

  function cleanNumeric(val) {
    var s = String(val == null ? '' : val).trim();
    if (!s) return '';
    // Strip currency symbols, spaces, thousand commas (e.g. "1,250.50")
    var cleaned = s.replace(/[₫$฿,\s]/g, '');
    return isNaN(Number(cleaned)) ? s : cleaned;
  }

  function writeClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
    }
  }

  function attach(opts) {
    var tbody = opts.tbody;
    var columns = opts.columns || []; // [{ field, numeric?, readonly? }]
    var getRows = opts.getRows;
    var setRows = opts.setRows;
    var createEmptyRow = opts.createEmptyRow || null;
    var onMutate = opts.onMutate || function () {};
    var onCellInput = opts.onCellInput || function () {};
    var editable = opts.editable !== false;

    var undoStack = [];
    var redoStack = [];
    var MAX_UNDO = 50;

    var anchor = null;  // { r, c } (r = index in rows array, c = col index in columns)
    var focus = null;   // { r, c }
    var dragging = false;

    function pushUndo() {
      undoStack.push(cloneRows(getRows()));
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      redoStack.length = 0;
      syncUndoButtons();
    }

    function syncUndoButtons() {
      if (opts.btnUndo) opts.btnUndo.disabled = !undoStack.length;
      if (opts.btnRedo) opts.btnRedo.disabled = !redoStack.length;
    }

    function undo() {
      if (!undoStack.length) return false;
      redoStack.push(cloneRows(getRows()));
      setRows(undoStack.pop());
      syncUndoButtons();
      onMutate('undo');
      return true;
    }

    function redo() {
      if (!redoStack.length) return false;
      undoStack.push(cloneRows(getRows()));
      setRows(redoStack.pop());
      syncUndoButtons();
      onMutate('redo');
      return true;
    }

    function getRange() {
      if (!anchor || !focus) return null;
      return {
        r1: Math.min(anchor.r, focus.r),
        r2: Math.max(anchor.r, focus.r),
        c1: Math.min(anchor.c, focus.c),
        c2: Math.max(anchor.c, focus.c)
      };
    }

    function isMultiCell(rng) {
      return rng && (rng.r1 !== rng.r2 || rng.c1 !== rng.c2);
    }

    function paintSelection() {
      var rng = getRange();
      tbody.querySelectorAll('td.xl-cell').forEach(function (td) {
        var r = Number(td.dataset.xlR);
        var c = Number(td.dataset.xlC);
        var inSel = rng && r >= rng.r1 && r <= rng.r2 && c >= rng.c1 && c <= rng.c2;
        var isAct = focus && r === focus.r && c === focus.c;
        td.classList.toggle('xl-sel', !!inSel);
        td.classList.toggle('xl-active', !!isAct);
      });
    }

    function focusCell(r, c, keepAnchor) {
      var td = tbody.querySelector('td.xl-cell[data-xl-r="' + r + '"][data-xl-c="' + c + '"]');
      if (!td) return false;
      focus = { r: r, c: c };
      if (!keepAnchor) anchor = { r: r, c: c };
      paintSelection();
      var inp = td.querySelector('input.xl-inp');
      if (inp && !inp.disabled) {
        inp.focus();
      }
      return true;
    }

    function findNextItemRow(startR, step) {
      var rows = getRows();
      var r = startR + step;
      while (r >= 0 && r < rows.length) {
        if (rows[r] && rows[r].row_type !== 'task') return r;
        r += step;
      }
      return -1;
    }

    function buildCopyTSV() {
      var rng = getRange();
      if (!rng) return '';
      var rows = getRows();
      var lines = [];
      for (var r = rng.r1; r <= rng.r2; r++) {
        var rowObj = rows[r];
        if (!rowObj) continue;
        if (rowObj.row_type === 'task') {
          lines.push(String(rowObj.desc || ''));
          continue;
        }
        var vals = [];
        for (var c = rng.c1; c <= rng.c2; c++) {
          var col = columns[c];
          if (!col) continue;
          var v = rowObj[col.field];
          var s = v == null ? '' : String(v);
          if (s.indexOf('\t') >= 0 || s.indexOf('\n') >= 0 || s.indexOf('"') >= 0) {
            s = '"' + s.replace(/"/g, '""') + '"';
          }
          vals.push(s);
        }
        lines.push(vals.join('\t'));
      }
      return lines.join('\n');
    }

    function clearSelection() {
      if (!editable) return;
      var rng = getRange();
      if (!rng) return;
      var rows = getRows();
      var changed = false;
      for (var r = rng.r1; r <= rng.r2; r++) {
        var rowObj = rows[r];
        if (!rowObj || rowObj.row_type === 'task') continue;
        for (var c = rng.c1; c <= rng.c2; c++) {
          var col = columns[c];
          if (!col || col.readonly) continue;
          if (rowObj[col.field] !== '') {
            if (!changed) { pushUndo(); changed = true; }
            rowObj[col.field] = '';
          }
        }
      }
      if (changed) onMutate('clear');
    }

    function applyPasteText(text) {
      if (!editable || !focus) return false;
      var matrix = parseTSV(text);
      if (!matrix.length) return false;

      var rows = getRows();
      var rng = getRange();
      pushUndo();

      // Single value pasted over a multi-cell selection -> fill all editable cells in range
      if (matrix.length === 1 && matrix[0].length === 1 && isMultiCell(rng)) {
        var singleVal = matrix[0][0];
        for (var r = rng.r1; r <= rng.r2; r++) {
          var ro = rows[r];
          if (!ro || ro.row_type === 'task') continue;
          for (var c = rng.c1; c <= rng.c2; c++) {
            var col = columns[c];
            if (!col || col.readonly) continue;
            ro[col.field] = col.numeric ? cleanNumeric(singleVal) : singleVal.trim();
          }
        }
        onMutate('paste');
        return true;
      }

      // Multi-row / multi-col paste starting at focus (r, c), skipping task rows
      var curR = focus.r;
      for (var mi = 0; mi < matrix.length; mi++) {
        // Advance past any task header rows
        while (curR < rows.length && rows[curR] && rows[curR].row_type === 'task') curR++;
        if (curR >= rows.length) {
          if (!createEmptyRow) break;
          rows.push(createEmptyRow());
        }
        var targetRow = rows[curR];
        var mRow = matrix[mi];
        for (var mj = 0; mj < mRow.length; mj++) {
          var ci = focus.c + mj;
          if (ci >= columns.length) break;
          var colDef = columns[ci];
          if (!colDef || colDef.readonly) continue;
          targetRow[colDef.field] = colDef.numeric ? cleanNumeric(mRow[mj]) : String(mRow[mj] || '').trim();
        }
        curR++;
      }

      onMutate('paste');
      return true;
    }

    // Bind pointer selection on tbody (delegated, survives re-renders!)
    tbody.addEventListener('mousedown', function (e) {
      var td = e.target.closest('td.xl-cell');
      if (!td) return;
      var r = Number(td.dataset.xlR);
      var c = Number(td.dataset.xlC);
      if (e.shiftKey && anchor) {
        e.preventDefault();
        focus = { r: r, c: c };
        paintSelection();
      } else {
        anchor = { r: r, c: c };
        focus = { r: r, c: c };
        dragging = true;
        paintSelection();
      }
    });

    tbody.addEventListener('mouseover', function (e) {
      if (!dragging) return;
      var td = e.target.closest('td.xl-cell');
      if (!td) return;
      var r = Number(td.dataset.xlR);
      var c = Number(td.dataset.xlC);
      if (!focus || focus.r !== r || focus.c !== c) {
        focus = { r: r, c: c };
        paintSelection();
      }
    });

    function onDocMouseUp() { dragging = false; }
    document.addEventListener('mouseup', onDocMouseUp);

    // Track focus when user tabs into an input
    tbody.addEventListener('focusin', function (e) {
      var td = e.target.closest('td.xl-cell');
      if (!td) return;
      var r = Number(td.dataset.xlR);
      var c = Number(td.dataset.xlC);
      if (!focus || focus.r !== r || focus.c !== c) {
        anchor = { r: r, c: c };
        focus = { r: r, c: c };
        paintSelection();
      }
      // Snapshot before user types in this cell (once per focus session)
      if (e.target.classList.contains('xl-inp')) {
        e.target.dataset.xlDirty = '0';
      }
    });

    // Save undo point on first keystroke in a cell
    tbody.addEventListener('beforeinput', function (e) {
      if (!e.target.classList.contains('xl-inp')) return;
      if (e.target.dataset.xlDirty !== '1') {
        pushUndo();
        e.target.dataset.xlDirty = '1';
      }
    });

    // Intercept Excel Paste directly on tbody
    tbody.addEventListener('paste', function (e) {
      if (!editable) return;
      var td = e.target.closest('td.xl-cell');
      if (!td) return;
      var clip = (e.clipboardData || window.clipboardData);
      var text = clip ? clip.getData('text/plain') : '';
      if (!text) return;
      var rng = getRange();
      var isMultiPaste = text.indexOf('\t') >= 0 || text.indexOf('\n') >= 0 || text.indexOf('\r') >= 0 || isMultiCell(rng);
      if (isMultiPaste) {
        e.preventDefault();
        var r = Number(td.dataset.xlR);
        var c = Number(td.dataset.xlC);
        if (!focus) { anchor = { r: r, c: c }; focus = { r: r, c: c }; }
        applyPasteText(text);
      }
    });

    // Keyboard shortcuts: Ctrl+C, Ctrl+X, Ctrl+Z, Ctrl+Y, Ctrl+A, Delete, Arrows, Enter
    tbody.addEventListener('keydown', function (e) {
      var ctrl = e.ctrlKey || e.metaKey;
      var td = e.target.closest('td.xl-cell');
      if (!td) return;
      var r = Number(td.dataset.xlR);
      var c = Number(td.dataset.xlC);
      var rng = getRange();
      var multi = isMultiCell(rng);
      var k = e.key.toLowerCase();

      if (ctrl && k === 'z' && !e.shiftKey) {
        e.preventDefault(); undo(); return;
      }
      if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) {
        e.preventDefault(); redo(); return;
      }
      if (ctrl && k === 'a') {
        // Select all cells in the Excel grid
        var rows = getRows();
        if (rows.length && columns.length) {
          e.preventDefault();
          anchor = { r: 0, c: 0 };
          focus = { r: rows.length - 1, c: columns.length - 1 };
          paintSelection();
        }
        return;
      }
      if (ctrl && k === 'c') {
        if (multi || !e.target.classList.contains('xl-inp') || e.target.selectionStart === e.target.selectionEnd) {
          e.preventDefault();
          writeClipboard(buildCopyTSV());
        }
        return;
      }
      if (ctrl && k === 'x') {
        if (multi || !e.target.classList.contains('xl-inp') || e.target.selectionStart === e.target.selectionEnd) {
          e.preventDefault();
          writeClipboard(buildCopyTSV());
          clearSelection();
        }
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && multi) {
        e.preventDefault();
        clearSelection();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        var nr = findNextItemRow(r, e.shiftKey ? -1 : 1);
        if (nr >= 0) focusCell(nr, c, false);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var vr = findNextItemRow(r, e.key === 'ArrowDown' ? 1 : -1);
        if (vr >= 0) focusCell(vr, c, e.shiftKey);
        return;
      }
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && (!e.target.classList.contains('xl-inp') || e.shiftKey)) {
        e.preventDefault();
        var nc = c + (e.key === 'ArrowRight' ? 1 : -1);
        if (nc >= 0 && nc < columns.length) focusCell(r, nc, e.shiftKey);
        return;
      }
    });

    if (opts.btnUndo) opts.btnUndo.onclick = undo;
    if (opts.btnRedo) opts.btnRedo.onclick = redo;
    syncUndoButtons();

    return {
      pushUndo: pushUndo,
      undo: undo,
      redo: redo,
      paintSelection: paintSelection,
      focusCell: focusCell,
      destroy: function () { document.removeEventListener('mouseup', onDocMouseUp); }
    };
  }

  window.KSPExcelGrid = { attach: attach, parseTSV: parseTSV };
})();
