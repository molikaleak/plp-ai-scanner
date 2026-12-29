// ==UserScript==
// @name         PLP AI Exam Scanner (ស្កេនក្រដាសប្រឡង AI)
// @namespace    https://plp.moeys.gov.kh/
// @version      1.1.1
// @description  Multi-page AI exam paper scanner and auto-filler for plp.moeys.gov.kh (OpenAI ChatGPT, Gemini, Claude — iOS Safari & Android Firefox)
// @match        https://plp.moeys.gov.kh/*
// @downloadURL  https://raw.githubusercontent.com/molikaleak/plp-ai-scanner/main/plp-ai-scanner.user.js
// @updateURL    https://raw.githubusercontent.com/molikaleak/plp-ai-scanner/main/plp-ai-scanner.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM.getValue
// @grant        GM_setValue
// @grant        GM.setValue
// @connect      api.openai.com
// @connect      generativelanguage.googleapis.com
// @connect      api.anthropic.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  if (window.__PLP_AI_SCANNER_LOADED__) return;
  window.__PLP_AI_SCANNER_LOADED__ = true;

  const STORAGE_KEYS = {
    API_KEY: 'plp_ai_gemini_api_key',
    MODEL: 'plp_ai_gemini_model',
    FILL_DATE: 'plp_ai_fill_date',
  };

  const PROVIDER_MODELS = {
    openai: ['gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.4-mini', 'gpt-4.1-mini'],
    gemini: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    anthropic: ['claude-haiku-4-5', 'claude-sonnet-4-6'],
  };

  const DEFAULT_MODEL = 'gpt-6.1-terra';

  function detectProviderFromKey(apiKey) {
    const k = String(apiKey || '').trim();
    if (k.startsWith('sk-ant-')) return 'anthropic';
    if (k.startsWith('sk-')) return 'openai';
    return 'gemini';
  }

  function detectProviderFromModel(model) {
    const m = String(model || '').trim().toLowerCase();
    if (m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4')) return 'openai';
    if (m.startsWith('claude-')) return 'anthropic';
    return 'gemini';
  }
  const CHOICES = ['ក', 'ខ', 'គ', 'ឃ'];
  const LATIN_TO_KHMER = { A: 'ក', B: 'ខ', C: 'គ', D: 'ឃ', a: 'ក', b: 'ខ', c: 'គ', d: 'ឃ' };
  const KHMER_DIGITS = { '០': '0', '១': '1', '២': '2', '៣': '3', '៤': '4', '៥': '5', '៦': '6', '៧': '7', '៨': '8', '៩': '9' };

  // ---------------- Storage Helpers (iOS Userscripts + Android Tampermonkey + localStorage) ----------------

  async function storageGet(key, fallback = '') {
    try {
      if (typeof GM !== 'undefined' && typeof GM.getValue === 'function') {
        const val = await GM.getValue(key, undefined);
        if (val !== undefined && val !== null) return val;
      }
    } catch (_) {}
    try {
      if (typeof GM_getValue === 'function') {
        const val = GM_getValue(key, undefined);
        if (val !== undefined && val !== null) return val;
      }
    } catch (_) {}
    try {
      const val = localStorage.getItem(key);
      if (val !== null) return val;
    } catch (_) {}
    return fallback;
  }

  async function storageSet(key, value) {
    try {
      if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') {
        await GM.setValue(key, value);
      }
    } catch (_) {}
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
      }
    } catch (_) {}
    try {
      localStorage.setItem(key, String(value));
    } catch (_) {}
  }

  function gmPostJson(url, headers, bodyObj, timeoutMs = 90000) {
    const payload = JSON.stringify(bodyObj);
    const xhrFn =
      (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function' && GM.xmlHttpRequest) ||
      (typeof GM_xmlhttpRequest === 'function' && GM_xmlhttpRequest) ||
      null;

    if (xhrFn) {
      return new Promise((resolve, reject) => {
        xhrFn({
          method: 'POST',
          url,
          headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
          data: payload,
          timeout: timeoutMs,
          onload(res) {
            resolve({
              ok: res.status >= 200 && res.status < 300,
              status: res.status,
              text: res.responseText || '',
            });
          },
          onerror(err) {
            reject(new Error('Network error: ' + (err?.error || err?.statusText || 'failed to reach Gemini API')));
          },
          ontimeout() {
            reject(new Error('Request timed out. Please check your mobile connection and try again.'));
          },
        });
      });
    }

    return fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: payload,
    }).then(async (res) => ({
      ok: res.ok,
      status: res.status,
      text: await res.text(),
    }));
  }

  // ---------------- Text & Number Helpers ----------------

  function normalizeDigits(str) {
    return String(str || '').replace(/[០-៩]/g, (ch) => KHMER_DIGITS[ch] || ch);
  }

  function normalizeChoice(val) {
    if (!val) return null;
    const trimmed = String(val).trim();
    if (CHOICES.includes(trimmed)) return trimmed;
    if (LATIN_TO_KHMER[trimmed]) return LATIN_TO_KHMER[trimmed];
    for (const c of CHOICES) {
      if (trimmed.includes(c)) return c;
    }
    return null;
  }

  function normalizeName(str) {
    return String(str || '')
      .replace(/\s+/g, ' ')
      .replace(/\u200B/g, '')
      .trim();
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('#plp-ai-root')) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  // ---------------- Image Compression (fast on 4G, safe on iOS Safari memory) ----------------

  function compressImageToBase64(file, maxDim = 2048, quality = 0.88) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read photo'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Could not decode photo'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const base64 = dataUrl.split(',')[1];
          // Release canvas memory promptly on iOS Safari
          canvas.width = 1;
          canvas.height = 1;
          resolve({ base64, dataUrl, mimeType: 'image/jpeg' });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // ---------------- DOM Detection for plp.moeys.gov.kh ----------------

  const ROSTER_CACHE_KEY = 'plp_ai_roster_cache_v1';

  function getRosterCacheKey() {
    return ROSTER_CACHE_KEY + ':' + location.pathname;
  }

  function saveRosterCache(names) {
    if (!names || !names.length) return;
    try {
      sessionStorage.setItem(getRosterCacheKey(), JSON.stringify(Array.from(new Set(names))));
    } catch (_) {}
  }

  function loadRosterCache() {
    try {
      const raw = sessionStorage.getItem(getRosterCacheKey());
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  const IGNORE_UI_TEXTS = new Set([
    'បញ្ចូលចម្លើយ',
    'ប្រឡងប្រចាំខែធ្នូ',
    'ស្កេនក្រដាស',
    'ផ្ទុករូប',
    'ថតរូប',
    'ពិនិត្យក្រដាស',
    'បានបញ្ជូន',
    'បញ្ជូន',
    'ថ្ងៃប្រឡង',
    'រៀន',
    'តាមដាន',
    'តេស្ត',
    'កិច្ចការផ្ទះ',
    'ផ្សេងៗ',
  ]);

  function findQuestionRows() {
    const allEls = Array.from(document.querySelectorAll('button, [role="button"], label, div, span'));
    const choiceBtns = [];

    for (const el of allEls) {
      if (el.closest('#plp-ai-root')) continue;
      if (!isVisible(el)) continue;
      const txt = (el.textContent || '').trim();
      if (!CHOICES.includes(txt)) continue;
      // Only keep innermost element containing the choice letter (avoid parent containers)
      const hasChildWithSame = Array.from(el.children).some((c) => (c.textContent || '').trim() === txt);
      if (hasChildWithSame) continue;
      // Prefer clickable parent button if text is wrapped inside a span inside a button
      const clickable = el.closest('button, [role="button"], label') || el;
      if (clickable.closest('#plp-ai-root')) continue;
      if ((clickable.textContent || '').trim() === txt) {
        choiceBtns.push({ letter: txt, el: clickable });
      }
    }

    // Deduplicate buttons
    const uniqueBtns = [];
    const seen = new Set();
    for (const item of choiceBtns) {
      if (!seen.has(item.el)) {
        seen.add(item.el);
        uniqueBtns.push(item);
      }
    }

    // Group choice buttons into question rows by finding nearest ancestor containing all 4 choices
    const rowMap = new Map();
    for (const item of uniqueBtns) {
      let anc = item.el.parentElement;
      for (let depth = 0; depth < 4 && anc && anc !== document.body; depth++) {
        if (!rowMap.has(anc)) rowMap.set(anc, new Map());
        const mapForAnc = rowMap.get(anc);
        if (!mapForAnc.has(item.letter)) {
          mapForAnc.set(item.letter, item.el);
        }
        anc = anc.parentElement;
      }
    }

    // Select tightest (smallest DOM height) ancestors that contain all 4 letters ក, ខ, គ, ឃ
    const candidateRows = [];
    for (const [container, btnMap] of rowMap.entries()) {
      if (btnMap.size !== 4) continue;
      // Skip containers that wrap multiple rows
      const rect = container.getBoundingClientRect();
      if (rect.height > 120) continue;
      // Ensure this container does not contain another candidate container
      candidateRows.push({ container, btnMap, rect });
    }

    // Keep only innermost containers (no candidate inside another candidate)
    const leafRows = candidateRows.filter(
      (r) => !candidateRows.some((other) => other !== r && r.container.contains(other.container))
    );

    // Sort top-to-bottom
    leafRows.sort((a, b) => a.rect.top - b.rect.top);

    const parsedRows = [];
    for (let idx = 0; idx < leafRows.length; idx++) {
      const { container, btnMap } = leafRows[idx];
      let qNum = null;

      // Search container and its parent (1 level up) for the printed question number
      const searchScopes = [container, container.parentElement];
      for (const scope of searchScopes) {
        if (!scope || qNum !== null) break;
        const nodes = scope.querySelectorAll('*');
        for (const n of nodes) {
          if (Array.from(btnMap.values()).some((b) => b === n || b.contains(n))) continue;
          if (n.children.length > 0) continue;
          const t = normalizeDigits((n.textContent || '').trim()).replace(/\.$/, '');
          if (/^\d{1,3}$/.test(t)) {
            const num = parseInt(t, 10);
            if (num >= 1 && num <= 200) {
              qNum = num;
              break;
            }
          }
        }
      }

      parsedRows.push({
        qNum: qNum !== null ? qNum : idx + 1,
        container,
        buttons: {
          ក: btnMap.get('ក'),
          ខ: btnMap.get('ខ'),
          គ: btnMap.get('គ'),
          ឃ: btnMap.get('ឃ'),
        },
      });
    }

    return parsedRows;
  }

  function findStudentListRows() {
    const rows = [];
    const seenContainers = new Set();
    const allEls = Array.from(document.querySelectorAll('*'));

    for (const el of allEls) {
      if (el.closest('#plp-ai-root')) continue;
      if (el.children.length > 1) continue;
      if (!isVisible(el)) continue;

      const txt = normalizeDigits((el.textContent || '').trim());
      const isStatusBadge = txt === 'បានបញ្ជូន' || /^\d{1,3}\s*\/\s*\d{1,3}$/.test(txt);
      if (!isStatusBadge) continue;

      // Walk up 1-3 levels to find the clickable student row
      let container = el.parentElement;
      for (let depth = 0; depth < 3 && container && container !== document.body; depth++) {
        const rect = container.getBoundingClientRect();
        if (rect.width >= 200 && rect.height >= 32 && rect.height <= 100) {
          const fullText = normalizeName(container.innerText || container.textContent || '');
          const nameCandidate = normalizeName(
            fullText
              .replace(/បានបញ្ជូន/g, '')
              .replace(/\d{1,3}\s*\/\s*\d{1,3}/g, '')
              .replace(/[<>▾▼⌄›»]/g, '')
          );
          if (
            nameCandidate.length >= 2 &&
            nameCandidate.length <= 60 &&
            !IGNORE_UI_TEXTS.has(nameCandidate) &&
            !seenContainers.has(container)
          ) {
            // Check if this is the top dropdown selector on the answer screen (has < and > sibling arrows or select)
            const isDropdownTrigger =
              container.tagName === 'SELECT' ||
              Boolean(container.closest('select')) ||
              container.getAttribute('role') === 'combobox' ||
              container.getAttribute('aria-haspopup') === 'listbox';

            seenContainers.add(container);
            rows.push({
              name: nameCandidate,
              status: txt,
              el: container,
              isDropdownTrigger,
              top: rect.top,
            });
            break;
          }
        }
        container = container.parentElement;
      }
    }

    rows.sort((a, b) => a.top - b.top);
    return rows;
  }

  function getPageContext() {
    const questionRows = findQuestionRows();
    const isAnswerPage = questionRows.length >= 4;
    const studentRows = findStudentListRows();

    let currentStudent = null;
    let studentDropdownEl = null;
    let rosterNames = [];

    // Check native <select> first
    const selects = Array.from(document.querySelectorAll('select')).filter(isVisible);
    for (const sel of selects) {
      const opts = Array.from(sel.options)
        .map((o) => normalizeName(o.textContent.replace(/\d{1,3}\s*\/\s*\d{1,3}/g, '')))
        .filter((t) => t.length >= 2 && !IGNORE_UI_TEXTS.has(t));
      if (opts.length >= 2) {
        rosterNames = opts;
        studentDropdownEl = sel;
        const selectedOpt = sel.options[sel.selectedIndex];
        if (selectedOpt) {
          currentStudent = normalizeName(selectedOpt.textContent.replace(/\d{1,3}\s*\/\s*\d{1,3}/g, ''));
        }
        break;
      }
    }

    if (isAnswerPage) {
      // On Answer Page (photo-4.png), the single top row with "name 0/35" is the active student selector
      if (!currentStudent && studentRows.length > 0) {
        const topItem = studentRows[0];
        currentStudent = topItem.name;
        studentDropdownEl = topItem.el;
      }
      if (rosterNames.length === 0) {
        rosterNames = loadRosterCache();
      }
      if (currentStudent && !rosterNames.includes(currentStudent)) {
        rosterNames = [currentStudent, ...rosterNames];
      }
    } else {
      // On Student List Page (photo-5.png), all rows are students
      rosterNames = studentRows.map((r) => r.name);
      if (rosterNames.length > 0) {
        saveRosterCache(rosterNames);
      } else {
        rosterNames = loadRosterCache();
      }
    }

    // Detect total questions from "0/35" badge if present
    let totalQuestions = questionRows.length || 35;
    for (const r of studentRows) {
      const m = r.status.match(/\/\s*(\d{1,3})/);
      if (m) {
        totalQuestions = Math.max(totalQuestions, parseInt(m[1], 10));
        break;
      }
    }

    return {
      isAnswerPage,
      questionRows,
      studentRows,
      currentStudent,
      studentDropdownEl,
      rosterNames,
      totalQuestions,
    };
  }

  function findDateInput() {
    const inputs = Array.from(document.querySelectorAll('input')).filter(isVisible);
    // 1. Check by nearby label "ថ្ងៃប្រឡង"
    for (const inp of inputs) {
      const parentText = (inp.parentElement?.textContent || '') + ' ' + (inp.parentElement?.parentElement?.textContent || '');
      if (parentText.includes('ថ្ងៃប្រឡង')) return inp;
    }
    // 2. Check by current value pattern DD/MM/YYYY or YYYY-MM-DD or type=date
    for (const inp of inputs) {
      if (inp.type === 'date') return inp;
      const val = (inp.value || '').trim();
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(val) || /^\d{4}-\d{2}-\d{2}$/.test(val)) return inp;
    }
    return null;
  }

  function setReactInputValue(input, value) {
    if (!input) return false;
    const proto = Object.getPrototypeOf(input);
    const descriptor =
      Object.getOwnPropertyDescriptor(proto, 'value') ||
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  }

  function isChoiceButtonSelected(btn, allRowButtons) {
    if (!btn) return false;
    if (
      btn.getAttribute('aria-pressed') === 'true' ||
      btn.getAttribute('aria-checked') === 'true' ||
      btn.getAttribute('data-selected') === 'true' ||
      btn.getAttribute('data-state') === 'on'
    ) {
      return true;
    }
    const radio = btn.querySelector('input[type="radio"], input[type="checkbox"]');
    if (radio && radio.checked) return true;

    // Compare computed visual style against the other 3 buttons in the same row
    const sigs = allRowButtons.map((b) => {
      const s = window.getComputedStyle(b);
      return `${s.backgroundColor}|${s.borderColor}|${s.color}`;
    });
    const counts = {};
    for (const sig of sigs) counts[sig] = (counts[sig] || 0) + 1;
    const btnSig = sigs[allRowButtons.indexOf(btn)];
    // If 3 buttons share one style (unselected) and this 1 button has a unique style, it's selected
    return counts[btnSig] === 1 && Object.values(counts).includes(3);
  }

  // ---------------- Fuzzy Student Matching ----------------

  function findBestStudentInList(targetName, candidates) {
    if (!targetName || !candidates || !candidates.length) return null;
    const normTarget = normalizeName(targetName);
    // Exact match
    for (const c of candidates) {
      if (normalizeName(c) === normTarget) return c;
    }
    // Contains match
    for (const c of candidates) {
      const nc = normalizeName(c);
      if (nc.includes(normTarget) || normTarget.includes(nc)) return c;
    }
    // Character bigram Dice similarity for Khmer handwriting variations
    const bigrams = (s) => {
      const set = new Set();
      const clean = s.replace(/\s+/g, '');
      for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
      return set;
    };
    const tSet = bigrams(normTarget);
    let best = null;
    let bestScore = 0;
    for (const c of candidates) {
      const cSet = bigrams(normalizeName(c));
      let inter = 0;
      for (const b of tSet) if (cSet.has(b)) inter++;
      const score = (2 * inter) / Math.max(1, tSet.size + cSet.size);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return bestScore >= 0.45 ? best : null;
  }

  // ---------------- Navigation to Student & Auto-Fill ----------------

  async function selectStudentOnPage(targetStudentName) {
    const ctx = getPageContext();
    if (!targetStudentName) return { ok: true, switched: false };

    // Already on this student's answer page?
    if (ctx.isAnswerPage && ctx.currentStudent && normalizeName(ctx.currentStudent) === normalizeName(targetStudentName)) {
      return { ok: true, switched: false };
    }

    // Case 1: We are on the Student List page (photo-5.png) -> click the student row
    if (!ctx.isAnswerPage) {
      const matched = ctx.studentRows.find((r) => normalizeName(r.name) === normalizeName(targetStudentName));
      if (matched) {
        matched.el.scrollIntoView({ behavior: 'instant', block: 'center' });
        matched.el.click();
        // Wait up to 4 seconds for the answer grid to appear
        for (let i = 0; i < 20; i++) {
          await sleep(200);
          if (findQuestionRows().length >= 4) return { ok: true, switched: true };
        }
      }
      return { ok: false, reason: `រកមិនឃើញឈ្មោះ «${targetStudentName}» ក្នុងបញ្ជីសិស្សទេ` };
    }

    // Case 2: We are on an Answer Page for a DIFFERENT student -> try native <select> or custom dropdown
    if (ctx.studentDropdownEl) {
      if (ctx.studentDropdownEl.tagName === 'SELECT') {
        const opts = Array.from(ctx.studentDropdownEl.options);
        const opt = opts.find((o) => normalizeName(o.textContent).includes(normalizeName(targetStudentName)));
        if (opt) {
          ctx.studentDropdownEl.value = opt.value;
          ctx.studentDropdownEl.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(400);
          return { ok: true, switched: true };
        }
      } else {
        // Custom dropdown button: click it, wait for listbox/options, click matching option
        ctx.studentDropdownEl.click();
        await sleep(350);
        const allItems = Array.from(document.querySelectorAll('[role="option"], li, button, div')).filter(isVisible);
        const optEl = allItems.find((el) => {
          if (el.closest('#plp-ai-root')) return false;
          if (el === ctx.studentDropdownEl || el.contains(ctx.studentDropdownEl)) return false;
          const t = normalizeName(el.textContent || '');
          return t.startsWith(normalizeName(targetStudentName)) && t.length <= targetStudentName.length + 15;
        });
        if (optEl) {
          optEl.click();
          await sleep(450);
          return { ok: true, switched: true };
        }
      }
    }

    return { ok: false, reason: `សូមជ្រើសរើសសិស្ស «${targetStudentName}» ជាមុន រួចចុចបំពេញម្តងទៀត` };
  }

  async function fillAnswersOnPage(scanResult, shouldFillDate) {
    // 1. Switch to matched student if needed
    if (scanResult.matched_student) {
      const nav = await selectStudentOnPage(scanResult.matched_student);
      if (!nav.ok) {
        return { ok: false, message: nav.reason };
      }
    }

    // 2. Fill exam date if requested & found
    let dateFilled = false;
    if (shouldFillDate && scanResult.exam_date) {
      const dateInput = findDateInput();
      if (dateInput) {
        const m = scanResult.exam_date.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
        if (m) {
          const dd = m[1].padStart(2, '0');
          const mm = m[2].padStart(2, '0');
          const yyyy = m[3];
          const formatted = dateInput.type === 'date' ? `${yyyy}-${mm}-${dd}` : `${dd}/${mm}/${yyyy}`;
          setReactInputValue(dateInput, formatted);
          dateFilled = true;
        }
      }
    }

    // 3. Find all question rows & click each choice button
    const rows = findQuestionRows();
    if (rows.length === 0) {
      return { ok: false, message: 'រកមិនឃើញតារាងចម្លើយ (ក ខ គ ឃ) លើទំព័រនេះទេ។ សូមបើកទំព័របញ្ចូលចម្លើយរបស់សិស្សជាមុន។' };
    }

    let filledCount = 0;
    let skippedCount = 0;
    const answers = scanResult.answers || {};

    for (const row of rows) {
      const ans = normalizeChoice(answers[String(row.qNum)]);
      if (!ans) {
        skippedCount++;
        continue;
      }
      const targetBtn = row.buttons[ans];
      if (!targetBtn) continue;

      const allRowBtns = CHOICES.map((c) => row.buttons[c]).filter(Boolean);
      if (!isChoiceButtonSelected(targetBtn, allRowBtns)) {
        targetBtn.click();
        await sleep(30);
      }
      filledCount++;
    }

    return {
      ok: true,
      filledCount,
      totalRows: rows.length,
      skippedCount,
      dateFilled,
      student: scanResult.matched_student || scanResult.handwritten_name || '',
    };
  }

  // ---------------- Gemini Vision API Call ----------------

  function buildPrompt(rosterNames, totalQuestions) {
    const rosterSection =
      rosterNames && rosterNames.length > 0
        ? `STUDENT ROSTER FROM WEBSITE (pick the EXACT matching Khmer string from this list if it matches the handwritten name on Page 1):\n${JSON.stringify(rosterNames, null, 2)}`
        : 'STUDENT ROSTER: (not available on this screen — transcribe the handwritten Khmer name accurately).';

    return `You are an ultra-accurate optical mark reader (OMR) for Cambodian Ministry of Education (MoEYS PLP) multiple-choice exam papers written in Khmer.
The exam has up to ${totalQuestions} numbered questions across 1 or more uploaded photos (often printed in 2 columns per page).
Each question has 4 printed circular bubbles labeled with Khmer letters: ក, ខ, គ, ឃ (corresponding to A, B, C, D).

${rosterSection}

CRITICAL LAYOUT & ACCURACY RULES:
1. Header on Page 1 (if present in the photos):
   - Read the handwritten student name next to "នាមត្រកូល និងនាមខ្លួន".
   - If STUDENT ROSTER is provided, match it to the EXACT string in the roster (Khmer handwriting can make letters like វ/ផ, រ/វ, ទ/ត, ី/ិ look similar — always choose the closest real student from the roster).
   - Read the exam date next to "សម័យប្រឡង" and format as "DD/MM/YYYY" (e.g. "28/12/2026"). If not visible, return null.
2. Recognize the 3 exact MoEYS bubble layouts so you NEVER swap ខ and គ:
   - Horizontal row (1x4):  (ក) ...   (ខ) ...   (គ) ...   (ឃ) ...   from left to right.
   - 2x2 grid:  Top-left = (ក),  Top-right = (ខ),  Bottom-left = (គ),  Bottom-right = (ឃ).
     DOUBLE-CHECK 2x2 grids carefully: bottom-left is ALWAYS គ (NOT ខ), and top-right is ALWAYS ខ (NOT គ)!
   - Vertical list (4x1):  (ក) on top, then (ខ), then (គ), then (ឃ) at the bottom.
3. For EVERY numbered question visible across ALL uploaded pages (scan both left column and right column in strict numerical order 1..${totalQuestions}):
   - Identify which printed bubble (ក, ខ, គ, or ឃ) is darkened/filled in with blue/black pen or pencil.
   - CRITICAL: Ignore faint ink bleed-through marks from the opposite side of the paper (ghost blue/gray spots floating in blank margins with no printed choice circle and text next to them). ONLY count an actual printed choice bubble belonging to that question!
   - Ignore partially cut-off adjacent pages on the edge of the photo unless both the question number and all 4 choices are clearly readable.
   - If a question genuinely has NO filled bubble, set its value to null.
   - If a question has 2 bubbles filled, crossed-out marks, or is blurry/ambiguous, give your best reading (or null) AND add its integer question number to "uncertain_questions".
4. Before writing the final JSON, mentally verify every single question number from 1 to ${totalQuestions} once more against the image to ensure zero off-by-one shifts and zero ខ/គ swaps.

Return STRICT JSON matching this exact schema:
{
  "handwritten_name": "string or null",
  "matched_student": "exact string from roster if provided, otherwise handwritten_name, or null",
  "match_confidence": "high | medium | low",
  "exam_date": "DD/MM/YYYY or null",
  "answers": {
    "1": "ក | ខ | គ | ឃ | null",
    "2": "ក | ខ | គ | ឃ | null"
  },
  "uncertain_questions": [3]
}`;
  }

  function parseScanJson(rawText, model, rosterNames) {
    const cleaned = String(rawText || '')
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleaned);

    const normAnswers = {};
    if (parsed.answers && typeof parsed.answers === 'object') {
      for (const [k, v] of Object.entries(parsed.answers)) {
        const qKey = normalizeDigits(String(k)).replace(/[^\d]/g, '');
        if (qKey) normAnswers[qKey] = normalizeChoice(v);
      }
    }

    let matched = parsed.matched_student ? normalizeName(parsed.matched_student) : null;
    if (rosterNames.length > 0) {
      const exactOrFuzzy =
        findBestStudentInList(matched, rosterNames) ||
        findBestStudentInList(parsed.handwritten_name, rosterNames);
      if (exactOrFuzzy) matched = exactOrFuzzy;
    }

    return {
      modelUsed: model,
      handwritten_name: parsed.handwritten_name || null,
      matched_student: matched,
      match_confidence: parsed.match_confidence || 'medium',
      exam_date: parsed.exam_date || null,
      answers: normAnswers,
      uncertain_questions: Array.isArray(parsed.uncertain_questions)
        ? parsed.uncertain_questions.map((n) => parseInt(normalizeDigits(n), 10)).filter((n) => !isNaN(n))
        : [],
    };
  }

  async function requestOpenAiModel(apiKey, model, promptText, images) {
    const content = [{ type: 'text', text: promptText }];
    images.forEach((img, idx) => {
      content.push({ type: 'text', text: `--- Exam Paper Photo ${idx + 1} ---` });
      content.push({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${img.base64}`,
          detail: 'high',
        },
      });
    });

    const body = {
      model,
      messages: [{ role: 'user', content }],
      response_format: { type: 'json_object' },
    };

    // GPT-6 / GPT-5 reasoning models support reasoning_effort; GPT-4.1/4o use low temperature
    if (/^(gpt-[56]|o[134])/.test(model)) {
      body.reasoning_effort = 'medium';
    } else {
      body.temperature = 0.1;
    }

    const res = await gmPostJson(
      'https://api.openai.com/v1/chat/completions',
      { Authorization: `Bearer ${apiKey}` },
      body,
      90000
    );
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        errMsg = JSON.parse(res.text)?.error?.message || errMsg;
      } catch (_) {}
      const err = new Error(`OpenAI API Error (${res.status}): ${errMsg}`);
      err.status = res.status;
      throw err;
    }
    const data = JSON.parse(res.text);
    return data?.choices?.[0]?.message?.content || '';
  }

  async function requestAnthropicModel(apiKey, model, promptText, images) {
    const content = [{ type: 'text', text: promptText }];
    images.forEach((img, idx) => {
      content.push({ type: 'text', text: `--- Exam Paper Photo ${idx + 1} ---` });
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType,
          data: img.base64,
        },
      });
    });

    const body = {
      model,
      max_tokens: 4096,
      messages: [{ role: 'user', content }],
    };

    const res = await gmPostJson(
      'https://api.anthropic.com/v1/messages',
      {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body,
      90000
    );
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        errMsg = JSON.parse(res.text)?.error?.message || errMsg;
      } catch (_) {}
      const err = new Error(`Claude API Error (${res.status}): ${errMsg}`);
      err.status = res.status;
      throw err;
    }
    const data = JSON.parse(res.text);
    return (data?.content || []).map((c) => c.text || '').join('');
  }

  async function requestGeminiModel(apiKey, model, promptText, images) {
    const parts = [{ text: promptText }];
    images.forEach((img, idx) => {
      parts.push({ text: `--- Exam Paper Photo ${idx + 1} ---` });
      parts.push({
        inline_data: {
          mime_type: img.mimeType,
          data: img.base64,
        },
      });
    });

    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        thinkingConfig: {
          thinkingLevel: 'medium',
        },
      },
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await gmPostJson(url, { 'x-goog-api-key': apiKey }, body, 90000);
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        errMsg = JSON.parse(res.text)?.error?.message || errMsg;
      } catch (_) {}
      const err = new Error(`Gemini API Error (${res.status}): ${errMsg}`);
      err.status = res.status;
      throw err;
    }
    const data = JSON.parse(res.text);
    return (
      data?.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text || '')
        .join('') || ''
    );
  }

  async function callGeminiScan(images, rosterNames, totalQuestions, onStatus) {
    const apiKey = (await storageGet(STORAGE_KEYS.API_KEY, '')).trim();
    if (!apiKey) {
      throw new Error('NO_API_KEY');
    }

    const provider = detectProviderFromKey(apiKey);
    const providerDefaults = PROVIDER_MODELS[provider] || PROVIDER_MODELS.openai;
    let savedModel = (await storageGet(STORAGE_KEYS.MODEL, providerDefaults[0])).trim();
    // Auto-align model with the pasted API key's provider to prevent provider mismatch errors
    if (!savedModel || detectProviderFromModel(savedModel) !== provider) {
      savedModel = providerDefaults[0];
      await storageSet(STORAGE_KEYS.MODEL, savedModel);
    }

    const modelsToTry = Array.from(new Set([savedModel, ...providerDefaults]));
    const promptText = buildPrompt(rosterNames, totalQuestions);

    let lastError = null;
    for (let i = 0; i < modelsToTry.length; i++) {
      const model = modelsToTry[i];
      if (onStatus) {
        onStatus(i === 0 ? `កំពុងអានក្រដាសប្រឡង (${model})...` : `កំពុងសាកល្បងម៉ូដែលជំនួស (${model})...`);
      }
      try {
        let rawText = '';
        if (provider === 'openai') {
          rawText = await requestOpenAiModel(apiKey, model, promptText, images);
        } else if (provider === 'anthropic') {
          rawText = await requestAnthropicModel(apiKey, model, promptText, images);
        } else {
          rawText = await requestGeminiModel(apiKey, model, promptText, images);
        }
        return parseScanJson(rawText, model, rosterNames);
      } catch (err) {
        lastError = err;
        const retryable = [400, 404, 429, 500, 502, 503].includes(err.status);
        if (!retryable || i === modelsToTry.length - 1) throw err;
      }
    }
    throw lastError || new Error('Scan failed');
  }

  // ---------------- Read-Only Passive API & DOM Inspector (No secrets/cookies) ----------------

  const recentApiLogs = [];

  function redactSensitiveJson(str) {
    return String(str || '')
      .replace(/("(?:token|access_token|refresh_token|authorization|password|secret|cookie|jwt|api_?key)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
      .slice(0, 1200);
  }

  function installPassiveApiObserver() {
    if (window.__PLP_API_OBSERVER_INSTALLED__) return;
    window.__PLP_API_OBSERVER_INSTALLED__ = true;

    window.addEventListener('__plp_api_log', (e) => {
      if (!e || !e.detail) return;
      recentApiLogs.push({
        t: new Date().toISOString().slice(11, 19),
        method: e.detail.method || 'GET',
        path: e.detail.path || '',
        status: e.detail.status || 0,
        req: redactSensitiveJson(e.detail.req || ''),
        res: redactSensitiveJson(e.detail.res || ''),
      });
      if (recentApiLogs.length > 15) recentApiLogs.shift();
    });

    try {
      const s = document.createElement('script');
      s.textContent = `
        (function() {
          if (window.__PLP_MAIN_API_OBSERVER__) return;
          window.__PLP_MAIN_API_OBSERVER__ = true;
          function emit(detail) {
            try { window.dispatchEvent(new CustomEvent('__plp_api_log', { detail })); } catch (_) {}
          }
          function toPath(u) {
            try {
              var parsed = new URL(String(u), location.href);
              if (parsed.origin !== location.origin && !parsed.hostname.includes('moeys.gov.kh') && !parsed.hostname.includes('plpedtech')) return null;
              return parsed.pathname + parsed.search;
            } catch (_) { return null; }
          }
          var origFetch = window.fetch;
          if (typeof origFetch === 'function') {
            window.fetch = function(input, init) {
              var urlStr = typeof input === 'string' ? input : (input && input.url) || '';
              var path = toPath(urlStr);
              var method = (init && init.method) || (input && input.method) || 'GET';
              var reqBody = (init && typeof init.body === 'string') ? init.body.slice(0, 1200) : '';
              var p = origFetch.apply(this, arguments);
              if (path) {
                p.then(function(res) {
                  try {
                    res.clone().text().then(function(txt) {
                      emit({ method: method, path: path, status: res.status, req: reqBody, res: txt.slice(0, 1200) });
                    }).catch(function() {});
                  } catch (_) {}
                }).catch(function() {});
              }
              return p;
            };
          }
          var origOpen = XMLHttpRequest.prototype.open;
          var origSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.open = function(method, url) {
            this.__plpMethod = method;
            this.__plpPath = toPath(url);
            return origOpen.apply(this, arguments);
          };
          XMLHttpRequest.prototype.send = function(body) {
            var self = this;
            if (self.__plpPath) {
              var reqStr = typeof body === 'string' ? body.slice(0, 1200) : '';
              self.addEventListener('loadend', function() {
                try {
                  var txt = typeof self.responseText === 'string' ? self.responseText.slice(0, 1200) : '';
                  emit({ method: self.__plpMethod || 'GET', path: self.__plpPath, status: self.status, req: reqStr, res: txt });
                } catch (_) {}
              });
            }
            return origSend.apply(this, arguments);
          };
        })();
      `;
      (document.head || document.documentElement).appendChild(s);
      s.remove();
    } catch (_) {}
  }

  installPassiveApiObserver();

  function buildDomDebugSnapshot() {
    const ctx = getPageContext();
    const dateInput = findDateInput();
    const perfApis = [];
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (const e of entries) {
        if ((e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest') && e.name) {
          try {
            const u = new URL(e.name);
            perfApis.push(u.pathname + u.search);
          } catch (_) {}
        }
      }
    } catch (_) {}

    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .modal, [aria-modal="true"]'))
      .filter(isVisible)
      .map((d) => (d.innerText || '').trim().slice(0, 500));

    return JSON.stringify(
      {
        version: '1.1.1',
        url: location.pathname + location.search,
        isAnswerPage: ctx.isAnswerPage,
        questionRowsDetected: ctx.questionRows.length,
        studentRowsDetected: ctx.studentRows.length,
        currentStudent: ctx.currentStudent,
        dateInputFound: Boolean(dateInput),
        dateInputValue: dateInput?.value || null,
        visibleDialogs: dialogs,
        perfApiPaths: Array.from(new Set(perfApis)).slice(-20),
        recentApiLogs: recentApiLogs.slice(-15),
      },
      null,
      2
    );
  }

  // ---------------- UI Overlay (Shadow-styled, Mobile-first, Khmer + English) ----------------

  function injectStyles() {
    if (document.getElementById('plp-ai-styles')) return;
    const style = document.createElement('style');
    style.id = 'plp-ai-styles';
    style.textContent = `
      #plp-ai-root {
        font-family: -apple-system, BlinkMacSystemFont, "Kantumruy Pro", "Noto Sans Khmer", system-ui, sans-serif;
        color: #1e293b;
        box-sizing: border-box;
      }
      #plp-ai-root * { box-sizing: border-box; }
      #plp-ai-fab {
        position: fixed;
        left: 14px;
        bottom: 84px;
        z-index: 999998;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 11px 16px;
        border: none;
        border-radius: 999px;
        background: linear-gradient(135deg, #0f766e, #0284c7);
        color: #ffffff;
        font-size: 15px;
        font-weight: 700;
        box-shadow: 0 6px 20px rgba(2, 132, 199, 0.42);
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }
      #plp-ai-fab:active { transform: scale(0.96); }
      #plp-ai-toast {
        position: fixed;
        left: 14px;
        right: 14px;
        top: 14px;
        z-index: 1000001;
        padding: 12px 16px;
        border-radius: 12px;
        background: #065f46;
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        box-shadow: 0 8px 24px rgba(0,0,0,0.25);
        display: none;
        text-align: center;
      }
      #plp-ai-backdrop {
        position: fixed;
        inset: 0;
        z-index: 999999;
        background: rgba(15, 23, 42, 0.6);
        display: none;
        align-items: flex-end;
        justify-content: center;
      }
      #plp-ai-backdrop.open { display: flex; }
      #plp-ai-sheet {
        width: 100%;
        max-width: 520px;
        max-height: 90vh;
        background: #ffffff;
        border-radius: 20px 20px 0 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        box-shadow: 0 -10px 35px rgba(0,0,0,0.25);
      }
      .plp-ai-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px;
        background: linear-gradient(135deg, #0f766e, #0284c7);
        color: #ffffff;
      }
      .plp-ai-title { font-size: 16px; font-weight: 700; }
      .plp-ai-icon-btn {
        background: rgba(255,255,255,0.2);
        border: none;
        color: #fff;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        font-size: 16px;
        cursor: pointer;
        margin-left: 6px;
      }
      .plp-ai-body {
        padding: 14px 16px 24px;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
      }
      .plp-ai-card {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 14px;
        padding: 12px;
        margin-bottom: 12px;
      }
      .plp-ai-row { display: flex; gap: 10px; }
      .plp-ai-btn {
        flex: 1;
        padding: 12px 14px;
        border-radius: 12px;
        border: none;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
      }
      .plp-ai-btn-primary { background: #0284c7; color: #fff; }
      .plp-ai-btn-secondary { background: #e0f2fe; color: #0369a1; }
      .plp-ai-btn-success { background: #059669; color: #fff; width: 100%; padding: 14px; font-size: 16px; }
      .plp-ai-btn-outline { background: #fff; border: 1px solid #cbd5e1; color: #334155; }
      .plp-ai-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      .plp-ai-thumbs {
        display: flex;
        gap: 8px;
        overflow-x: auto;
        padding: 6px 0 2px;
      }
      .plp-ai-thumb {
        position: relative;
        flex: 0 0 76px;
        height: 98px;
        border-radius: 10px;
        overflow: hidden;
        border: 2px solid #cbd5e1;
        background: #e2e8f0;
      }
      .plp-ai-thumb img { width: 100%; height: 100%; object-fit: cover; }
      .plp-ai-thumb-label {
        position: absolute;
        bottom: 0; left: 0; right: 0;
        background: rgba(15,23,42,0.72);
        color: #fff;
        font-size: 11px;
        text-align: center;
        padding: 2px 0;
      }
      .plp-ai-thumb-del {
        position: absolute;
        top: 3px; right: 3px;
        width: 22px; height: 22px;
        border-radius: 50%;
        border: none;
        background: rgba(220, 38, 38, 0.9);
        color: #fff;
        font-size: 13px;
        font-weight: 700;
        line-height: 22px;
        cursor: pointer;
        padding: 0;
      }
      .plp-ai-status {
        margin: 8px 0;
        padding: 10px 12px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 600;
        display: none;
      }
      .plp-ai-status.info { display: block; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
      .plp-ai-status.error { display: block; background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
      .plp-ai-status.warn { display: block; background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }
      .plp-ai-grid {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 6px;
        margin-top: 8px;
      }
      .plp-ai-cell {
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 6px 4px;
        text-align: center;
        font-size: 13px;
        font-weight: 700;
        background: #ecfdf5;
        color: #065f46;
        cursor: pointer;
        user-select: none;
      }
      .plp-ai-cell.empty { background: #fef9c3; color: #854d0e; border-color: #fde047; }
      .plp-ai-cell.uncertain { background: #ffedd5; color: #9a3412; border-color: #fb923c; }
      .plp-ai-input, .plp-ai-select {
        width: 100%;
        padding: 10px 12px;
        border: 1px solid #cbd5e1;
        border-radius: 10px;
        font-size: 14px;
        margin-top: 4px;
        margin-bottom: 10px;
        background: #fff;
        color: #0f172a;
      }
      .plp-ai-label { font-size: 13px; font-weight: 700; color: #334155; display: block; }
      .plp-ai-hint { font-size: 12px; color: #64748b; margin-top: 4px; }
    `;
    document.head.appendChild(style);
  }

  let selectedPhotos = []; // { base64, dataUrl, mimeType }
  let lastScanResult = null;
  let showSettings = false;

  function showToast(msg, isError = false) {
    const t = document.getElementById('plp-ai-toast');
    if (!t) return;
    t.textContent = msg;
    t.style.background = isError ? '#b91c1c' : '#065f46';
    t.style.display = 'block';
    clearTimeout(t._timer);
    t._timer = setTimeout(() => {
      t.style.display = 'none';
    }, 4500);
  }

  function createUI() {
    if (document.getElementById('plp-ai-root')) return;
    injectStyles();

    const root = document.createElement('div');
    root.id = 'plp-ai-root';
    root.innerHTML = `
      <button id="plp-ai-fab" type="button">📸 AI ស្កេន</button>
      <div id="plp-ai-toast"></div>
      <div id="plp-ai-backdrop">
        <div id="plp-ai-sheet">
          <div class="plp-ai-header">
            <div class="plp-ai-title">📸 ស្កេនក្រដាសប្រឡង AI</div>
            <div>
              <button id="plp-ai-settings-btn" class="plp-ai-icon-btn" type="button" title="Settings">⚙️</button>
              <button id="plp-ai-close-btn" class="plp-ai-icon-btn" type="button" title="Close">✕</button>
            </div>
          </div>
          <div class="plp-ai-body">
            <!-- Settings View -->
            <div id="plp-ai-settings-view" style="display:none;">
              <div class="plp-ai-card">
                <label class="plp-ai-label">🔑 AI API Key (OpenAI / Gemini / Claude)</label>
                <input id="plp-ai-apikey-input" class="plp-ai-input" type="password" placeholder="Paste sk-proj-... (OpenAI) or AQ... (Gemini) or sk-ant-... (Claude)" autocomplete="off" />
                <label class="plp-ai-label">🤖 AI Model</label>
                <select id="plp-ai-model-select" class="plp-ai-select">
                  <optgroup label="OpenAI (ChatGPT)">
                    <option value="gpt-6.1-terra">gpt-6.1-terra (Best Vision + Fast + Low Cost)</option>
                    <option value="gpt-6-luna">gpt-6-luna (Ultra Cheap &amp; Fastest)</option>
                    <option value="gpt-5.4-mini">gpt-5.4-mini (Balanced Fast Mini)</option>
                    <option value="gpt-4.1-mini">gpt-4.1-mini (Lightweight Fallback)</option>
                  </optgroup>
                  <optgroup label="Google Gemini">
                    <option value="gemini-helium">gemini-helium (Fastest + Highest Accuracy)</option>
                    <option value="gemini-4-hydrogen">gemini-4-hydrogen (Gemini 4)</option>
                    <option value="gemini-3.8-flash">gemini-3.8-flash (Fallback)</option>
                    <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Fast / Lite)</option>
                  </optgroup>
                  <optgroup label="Anthropic Claude">
                    <option value="claude-haiku-4-5">claude-haiku-4-5 (Fast &amp; Cheap)</option>
                    <option value="claude-sonnet-4-6">claude-sonnet-4-6 (High Accuracy)</option>
                  </optgroup>
                </select>
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;margin-bottom:10px;">
                  <input id="plp-ai-filldate-chk" type="checkbox" checked />
                  បំពេញ «ថ្ងៃប្រឡង» ស្វ័យប្រវត្តិ (Auto-fill Exam Date)
                </label>
                <div class="plp-ai-row">
                  <button id="plp-ai-save-settings-btn" class="plp-ai-btn plp-ai-btn-primary" type="button">💾 រក្សាទុក (Save)</button>
                  <button id="plp-ai-back-main-btn" class="plp-ai-btn plp-ai-btn-outline" type="button">ត្រឡប់ (Back)</button>
                </div>
                <div class="plp-ai-hint">Auto-detects OpenAI (<code>sk-</code>), Claude (<code>sk-ant-</code>), or Gemini keys. Stored only on this phone.</div>
              </div>
              <div class="plp-ai-card">
                <div class="plp-ai-label" style="margin-bottom:6px;">🛠️ Debug (For Setup Help)</div>
                <button id="plp-ai-copy-debug-btn" class="plp-ai-btn plp-ai-btn-outline" style="width:100%;" type="button">📋 Copy Page Structure Info</button>
              </div>
            </div>

            <!-- Main Scanner View -->
            <div id="plp-ai-main-view">
              <div id="plp-ai-context-bar" class="plp-ai-hint" style="margin-bottom:8px;"></div>

              <div class="plp-ai-card">
                <div class="plp-ai-label" style="margin-bottom:8px;">១. ថត ឬជ្រើសរូបក្រដាសប្រឡង (អាចដាក់ច្រើនទំព័រ)</div>
                <div class="plp-ai-row">
                  <button id="plp-ai-cam-btn" class="plp-ai-btn plp-ai-btn-primary" type="button">📷 ថតទំព័រ</button>
                  <button id="plp-ai-gal-btn" class="plp-ai-btn plp-ai-btn-secondary" type="button">🖼️ ជ្រើសរូប</button>
                </div>
                <input id="plp-ai-cam-input" type="file" accept="image/*" capture="environment" style="display:none;" />
                <input id="plp-ai-gal-input" type="file" accept="image/*" multiple style="display:none;" />

                <div id="plp-ai-thumbs" class="plp-ai-thumbs" style="display:none;"></div>
                <div id="plp-ai-photo-actions" style="display:none;margin-top:8px;justify-content:space-between;align-items:center;">
                  <span id="plp-ai-photo-count" class="plp-ai-hint" style="font-weight:700;color:#0f766e;"></span>
                  <button id="plp-ai-clear-photos-btn" class="plp-ai-btn plp-ai-btn-outline" style="flex:0;padding:6px 10px;font-size:12px;" type="button">🗑️ លុបរូបទាំងអស់</button>
                </div>
              </div>

              <button id="plp-ai-scan-btn" class="plp-ai-btn plp-ai-btn-primary" style="width:100%;padding:13px;font-size:15px;" type="button" disabled>
                ✨ ២. អានឈ្មោះ និងចម្លើយ (Scan)
              </button>

              <div id="plp-ai-status" class="plp-ai-status"></div>

              <!-- Scan Result Preview -->
              <div id="plp-ai-result-card" class="plp-ai-card" style="display:none;margin-top:12px;">
                <div class="plp-ai-label">👤 សិស្សដែលរកឃើញ (Student)</div>
                <select id="plp-ai-student-select" class="plp-ai-select"></select>
                <div id="plp-ai-student-meta" class="plp-ai-hint" style="margin-top:-6px;margin-bottom:8px;"></div>
                <div id="plp-ai-mismatch-warn" class="plp-ai-status warn" style="margin-bottom:8px;"></div>

                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <span class="plp-ai-label">📝 ចម្លើយ (ចុចលើលេខដើម្បីកែប្រែ)</span>
                  <span id="plp-ai-ans-summary" style="font-size:13px;font-weight:700;color:#059669;"></span>
                </div>
                <div id="plp-ai-ans-grid" class="plp-ai-grid"></div>

                <div style="margin-top:14px;">
                  <button id="plp-ai-apply-btn" class="plp-ai-btn plp-ai-btn-success" type="button">
                    ✅ ៣. បំពេញចូលគេហទំព័រ (Auto-Fill)
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(root);
    bindEvents();
  }

  function setStatus(type, msg) {
    const el = document.getElementById('plp-ai-status');
    if (!el) return;
    if (!msg) {
      el.className = 'plp-ai-status';
      el.textContent = '';
      return;
    }
    el.className = `plp-ai-status ${type}`;
    el.textContent = msg;
  }

  function renderThumbs() {
    const container = document.getElementById('plp-ai-thumbs');
    const actions = document.getElementById('plp-ai-photo-actions');
    const countEl = document.getElementById('plp-ai-photo-count');
    const scanBtn = document.getElementById('plp-ai-scan-btn');

    container.innerHTML = '';
    if (selectedPhotos.length === 0) {
      container.style.display = 'none';
      actions.style.display = 'none';
      scanBtn.disabled = true;
      return;
    }

    container.style.display = 'flex';
    actions.style.display = 'flex';
    countEl.textContent = `បានជ្រើស ${selectedPhotos.length} ទំព័រ (Pages)`;
    scanBtn.disabled = false;

    selectedPhotos.forEach((photo, idx) => {
      const div = document.createElement('div');
      div.className = 'plp-ai-thumb';
      div.innerHTML = `
        <img src="${photo.dataUrl}" alt="Page ${idx + 1}" />
        <div class="plp-ai-thumb-label">ទំព័រ ${idx + 1}</div>
        <button class="plp-ai-thumb-del" type="button" data-idx="${idx}">×</button>
      `;
      div.querySelector('.plp-ai-thumb-del').addEventListener('click', () => {
        selectedPhotos.splice(idx, 1);
        renderThumbs();
      });
      container.appendChild(div);
    });
  }

  function renderResultCard(result, ctx) {
    const card = document.getElementById('plp-ai-result-card');
    const sel = document.getElementById('plp-ai-student-select');
    const meta = document.getElementById('plp-ai-student-meta');
    const warn = document.getElementById('plp-ai-mismatch-warn');
    const summary = document.getElementById('plp-ai-ans-summary');
    const grid = document.getElementById('plp-ai-ans-grid');

    // Populate student selector
    sel.innerHTML = '';
    const optionsList = Array.from(
      new Set([
        ...(result.matched_student ? [result.matched_student] : []),
        ...(ctx.currentStudent ? [ctx.currentStudent] : []),
        ...ctx.rosterNames,
      ])
    );

    if (optionsList.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = result.handwritten_name || '(សិស្សបច្ចុប្បន្ន / Current Student)';
      sel.appendChild(opt);
    } else {
      for (const name of optionsList) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        if (result.matched_student && normalizeName(name) === normalizeName(result.matched_student)) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }
    }

    const parts = [];
    if (result.handwritten_name) parts.push(`សរសេរលើក្រដាស៖ ${result.handwritten_name}`);
    if (result.exam_date) parts.push(`ថ្ងៃប្រឡង៖ ${result.exam_date}`);
    meta.textContent = parts.join(' • ');

    if (
      ctx.isAnswerPage &&
      ctx.currentStudent &&
      result.matched_student &&
      normalizeName(ctx.currentStudent) !== normalizeName(result.matched_student)
    ) {
      warn.className = 'plp-ai-status warn';
      warn.textContent = `⚠️ ទំព័របច្ចុប្បន្នគឺ «${ctx.currentStudent}» ប៉ុន្តែក្រដាសនេះជារបស់ «${result.matched_student}»។ កម្មវិធីនឹងព្យាយាមប្តូរទៅ «${result.matched_student}» ដោយស្វ័យប្រវត្តិ។`;
    } else {
      warn.className = 'plp-ai-status';
      warn.textContent = '';
    }

    // Determine max question number to show
    const detectedNums = Object.keys(result.answers)
      .map((k) => parseInt(k, 10))
      .filter((n) => !isNaN(n));
    const maxQ = Math.max(ctx.totalQuestions || 35, ...detectedNums, 1);

    const renderGrid = () => {
      grid.innerHTML = '';
      let filled = 0;
      for (let q = 1; q <= maxQ; q++) {
        const val = result.answers[String(q)] || null;
        if (val) filled++;
        const isUncertain = result.uncertain_questions.includes(q);
        const cell = document.createElement('div');
        cell.className = 'plp-ai-cell' + (!val ? ' empty' : isUncertain ? ' uncertain' : '');
        cell.textContent = `${q}: ${val || '—'}`;
        cell.addEventListener('click', () => {
          const cycle = [null, 'ក', 'ខ', 'គ', 'ឃ'];
          const next = cycle[(cycle.indexOf(result.answers[String(q)] || null) + 1) % cycle.length];
          result.answers[String(q)] = next;
          result.uncertain_questions = result.uncertain_questions.filter((x) => x !== q);
          renderGrid();
        });
        grid.appendChild(cell);
      }
      summary.textContent = `${filled} / ${maxQ} សំណួរ`;
    };

    renderGrid();
    card.style.display = 'block';
  }

  async function toggleSettings(forceShow) {
    showSettings = typeof forceShow === 'boolean' ? forceShow : !showSettings;
    document.getElementById('plp-ai-settings-view').style.display = showSettings ? 'block' : 'none';
    document.getElementById('plp-ai-main-view').style.display = showSettings ? 'none' : 'block';
    if (showSettings) {
      document.getElementById('plp-ai-apikey-input').value = await storageGet(STORAGE_KEYS.API_KEY, '');
      document.getElementById('plp-ai-model-select').value = await storageGet(STORAGE_KEYS.MODEL, DEFAULT_MODEL);
      const fillDate = await storageGet(STORAGE_KEYS.FILL_DATE, 'true');
      document.getElementById('plp-ai-filldate-chk').checked = fillDate !== 'false';
    }
  }

  async function openModal() {
    const backdrop = document.getElementById('plp-ai-backdrop');
    backdrop.classList.add('open');

    const ctx = getPageContext();
    const ctxBar = document.getElementById('plp-ai-context-bar');
    if (ctx.isAnswerPage) {
      ctxBar.textContent = `📍 ទំព័របញ្ចូលចម្លើយ • សិស្ស៖ ${ctx.currentStudent || '—'} • ${ctx.questionRows.length} សំណួរ`;
    } else if (ctx.rosterNames.length > 0) {
      ctxBar.textContent = `📍 បញ្ជីសិស្ស • រកឃើញសិស្ស ${ctx.rosterNames.length} នាក់`;
    } else {
      ctxBar.textContent = `📍 plp.moeys.gov.kh`;
    }

    const apiKey = (await storageGet(STORAGE_KEYS.API_KEY, '')).trim();
    if (!apiKey) {
      await toggleSettings(true);
    } else {
      await toggleSettings(false);
    }
  }

  function closeModal() {
    document.getElementById('plp-ai-backdrop').classList.remove('open');
  }

  async function handleFilesAdded(fileList) {
    if (!fileList || !fileList.length) return;
    setStatus('info', 'កំពុងរៀបចំរូបភាព...');
    try {
      for (const file of Array.from(fileList)) {
        const compressed = await compressImageToBase64(file);
        selectedPhotos.push(compressed);
      }
      renderThumbs();
      setStatus('', '');
    } catch (err) {
      setStatus('error', 'មិនអាចអានរូបភាពបានទេ៖ ' + err.message);
    }
  }

  function bindEvents() {
    document.getElementById('plp-ai-fab').addEventListener('click', openModal);
    document.getElementById('plp-ai-close-btn').addEventListener('click', closeModal);
    document.getElementById('plp-ai-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'plp-ai-backdrop') closeModal();
    });

    document.getElementById('plp-ai-settings-btn').addEventListener('click', () => toggleSettings());
    document.getElementById('plp-ai-back-main-btn').addEventListener('click', () => toggleSettings(false));

    document.getElementById('plp-ai-apikey-input').addEventListener('input', (e) => {
      const k = (e.target.value || '').trim();
      if (!k) return;
      const p = detectProviderFromKey(k);
      const modelSel = document.getElementById('plp-ai-model-select');
      if (modelSel && detectProviderFromModel(modelSel.value) !== p) {
        modelSel.value = PROVIDER_MODELS[p][0];
      }
    });

    document.getElementById('plp-ai-save-settings-btn').addEventListener('click', async () => {
      const key = document.getElementById('plp-ai-apikey-input').value.trim();
      let model = document.getElementById('plp-ai-model-select').value;
      if (key) {
        const p = detectProviderFromKey(key);
        if (detectProviderFromModel(model) !== p) {
          model = PROVIDER_MODELS[p][0];
        }
      }
      const fillDate = document.getElementById('plp-ai-filldate-chk').checked ? 'true' : 'false';
      await storageSet(STORAGE_KEYS.API_KEY, key);
      await storageSet(STORAGE_KEYS.MODEL, model);
      await storageSet(STORAGE_KEYS.FILL_DATE, fillDate);
      showToast(`✅ បានរក្សាទុក (${model}) រួចរាល់!`);
      await toggleSettings(false);
    });

    document.getElementById('plp-ai-copy-debug-btn').addEventListener('click', async () => {
      const snap = buildDomDebugSnapshot();
      try {
        await navigator.clipboard.writeText(snap);
        showToast('📋 បានចម្លងព័ត៌មានទំព័រទៅ Clipboard!');
      } catch (_) {
        window.prompt('Copy this debug info:', snap);
      }
    });

    const camInput = document.getElementById('plp-ai-cam-input');
    const galInput = document.getElementById('plp-ai-gal-input');

    document.getElementById('plp-ai-cam-btn').addEventListener('click', () => {
      camInput.value = '';
      camInput.click();
    });
    document.getElementById('plp-ai-gal-btn').addEventListener('click', () => {
      galInput.value = '';
      galInput.click();
    });

    camInput.addEventListener('change', (e) => handleFilesAdded(e.target.files));
    galInput.addEventListener('change', (e) => handleFilesAdded(e.target.files));

    document.getElementById('plp-ai-clear-photos-btn').addEventListener('click', () => {
      selectedPhotos = [];
      lastScanResult = null;
      document.getElementById('plp-ai-result-card').style.display = 'none';
      setStatus('', '');
      renderThumbs();
    });

    document.getElementById('plp-ai-scan-btn').addEventListener('click', async () => {
      if (selectedPhotos.length === 0) return;
      const scanBtn = document.getElementById('plp-ai-scan-btn');
      scanBtn.disabled = true;
      document.getElementById('plp-ai-result-card').style.display = 'none';
      setStatus('info', 'កំពុងអានក្រដាសប្រឡងដោយ AI...');

      const ctx = getPageContext();
      try {
        const result = await callGeminiScan(selectedPhotos, ctx.rosterNames, ctx.totalQuestions, (msg) =>
          setStatus('info', msg)
        );
        lastScanResult = result;
        setStatus('', '');
        renderResultCard(result, ctx);
      } catch (err) {
        if (err.message === 'NO_API_KEY') {
          setStatus('error', 'សូមដាក់ Gemini API Key ក្នុង ⚙️ Settings ជាមុន។');
          await toggleSettings(true);
        } else {
          setStatus('error', '❌ មានបញ្ហា៖ ' + err.message);
        }
      } finally {
        scanBtn.disabled = selectedPhotos.length === 0;
      }
    });

    document.getElementById('plp-ai-apply-btn').addEventListener('click', async () => {
      if (!lastScanResult) return;
      const sel = document.getElementById('plp-ai-student-select');
      if (sel && sel.value) {
        lastScanResult.matched_student = sel.value;
      }

      const applyBtn = document.getElementById('plp-ai-apply-btn');
      applyBtn.disabled = true;
      setStatus('info', 'កំពុងបំពេញចម្លើយចូលគេហទំព័រ...');

      const fillDate = (await storageGet(STORAGE_KEYS.FILL_DATE, 'true')) !== 'false';
      try {
        const res = await fillAnswersOnPage(lastScanResult, fillDate);
        if (!res.ok) {
          setStatus('error', '⚠️ ' + res.message);
        } else {
          // Reset photos for next student cleanly
          selectedPhotos = [];
          renderThumbs();
          document.getElementById('plp-ai-result-card').style.display = 'none';
          setStatus('', '');
          closeModal();
          showToast(
            `✅ បានបំពេញ ${res.filledCount}/${res.totalRows} ចម្លើយ` +
              (res.student ? ` (${res.student})` : '') +
              ` រួចរាល់! សូមពិនិត្យ រួចចុច «បញ្ជូន»`
          );
        }
      } catch (err) {
        setStatus('error', '❌ ' + err.message);
      } finally {
        applyBtn.disabled = false;
      }
    });
  }

  // One-tap on-device key setup via #plp_key=... (never stored in public repo; scrubbed from URL immediately)
  async function checkHashKeyImport() {
    try {
      const hash = location.hash || '';
      const match = hash.match(/(?:^#|&)plp_key=([^&]+)/);
      if (!match) return;
      const importedKey = decodeURIComponent(match[1]).trim();
      if (!importedKey) return;
      await storageSet(STORAGE_KEYS.API_KEY, importedKey);
      // Immediately strip key from address bar so it isn't left in browser history/screenshots
      const cleanUrl = location.pathname + location.search;
      history.replaceState(null, '', cleanUrl);
      createUI();
      showToast('✅ បានភ្ជាប់ AI Key រួចរាល់! អាចចុច «📸 AI ស្កេន» ប្រើបានភ្លាម។');
    } catch (_) {}
  }

  // Keep UI mounted across SPA route changes
  function ensureMounted() {
    if (!document.body) return;
    createUI();
    // Passively cache roster whenever we're on the student list screen
    const ctx = getPageContext();
    if (!ctx.isAnswerPage && ctx.rosterNames.length > 0) {
      saveRosterCache(ctx.rosterNames);
    }
  }

  checkHashKeyImport();
  ensureMounted();
  setInterval(ensureMounted, 2500);
})();
