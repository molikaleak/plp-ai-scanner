// ==UserScript==
// @name         PLP AI Exam Scanner (ស្កេនក្រដាសប្រឡង AI)
// @namespace    https://plp.moeys.gov.kh/
// @version      1.3.0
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
// @run-at       document-start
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

  // ---------------- Subject Routing & Auto-Discovery ----------------

  const SUBJECT_ROUTES_KEY = 'plp_ai_subject_routes_v1';
  const PENDING_FILL_KEY = 'plp_ai_pending_fill_v1';

  const SUBJECT_CATALOG = [
    { id: 'khmer', label: 'ភាសាខ្មែរ (Khmer)', keywords: ['ភាសាខ្មែរ', 'ខ្មែរ', 'khmer'] },
    { id: 'math', label: 'គណិតវិទ្យា (Math)', keywords: ['គណិតវិទ្យា', 'គណិត', 'math'] },
    { id: 'history', label: 'ប្រវត្តិវិទ្យា / សិក្សាសង្គម (History / Social)', keywords: ['ប្រវត្តិវិទ្យា', 'សិក្សាសង្គម', 'ភូមិវិទ្យា', 'សីលធម៌', 'history', 'social'] },
    { id: 'science', label: 'វិទ្យាសាស្ត្រ (Science)', keywords: ['វិទ្យាសាស្ត្រ', 'science'] },
    { id: 'english', label: 'ភាសាអង់គ្លេស (English)', keywords: ['ភាសាអង់គ្លេស', 'អង់គ្លេស', 'english'] },
  ];

  function detectSubjectIdFromText(text) {
    const low = String(text || '').toLowerCase();
    for (const s of SUBJECT_CATALOG) {
      if (s.keywords.some((kw) => low.includes(kw.toLowerCase()))) return s.id;
    }
    return null;
  }

  function getSubjectLabel(subjectId) {
    const found = SUBJECT_CATALOG.find((s) => s.id === subjectId);
    return found ? found.label : subjectId || '';
  }

  function loadSubjectRoutes() {
    try {
      const raw = localStorage.getItem(SUBJECT_ROUTES_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function saveSubjectRoute(subjectId, path) {
    if (!subjectId || !path || !path.includes('/paper-answers/')) return;
    const routes = loadSubjectRoutes();
    routes[subjectId] = path;
    try {
      localStorage.setItem(SUBJECT_ROUTES_KEY, JSON.stringify(routes));
    } catch (_) {}
  }

  function getCurrentPageSubjectId() {
    const routes = loadSubjectRoutes();
    const curPath = getExamBasePath();
    for (const [sid, p] of Object.entries(routes)) {
      if (p === curPath) return sid;
    }
    // Try inferring from headings on the current page
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, header, nav, [class*="title"], [class*="header"]'))
      .filter((el) => !el.closest('#plp-ai-root') && isVisible(el))
      .map((el) => el.textContent || '')
      .join(' ');
    return detectSubjectIdFromText(headings);
  }

  function discoverSubjectLinksFromDom() {
    // Scan links pointing to /paper-answers/... on class/subject overview screens
    const links = Array.from(document.querySelectorAll('a[href*="/paper-answers/"]'));
    for (const a of links) {
      if (a.closest('#plp-ai-root')) continue;
      try {
        const u = new URL(a.getAttribute('href'), location.href);
        const m = u.pathname.match(/^(\/paper-answers\/[^/]+)/);
        if (!m) continue;
        const text = (a.innerText || a.textContent || '') + ' ' + (a.parentElement?.innerText || '');
        const sid = detectSubjectIdFromText(text);
        if (sid) saveSubjectRoute(sid, m[1]);
      } catch (_) {}
    }
  }

  function savePendingFill(payload) {
    try {
      sessionStorage.setItem(PENDING_FILL_KEY, JSON.stringify({ ...payload, savedAt: Date.now() }));
    } catch (_) {}
  }

  function consumePendingFill() {
    try {
      const raw = sessionStorage.getItem(PENDING_FILL_KEY);
      if (!raw) return null;
      sessionStorage.removeItem(PENDING_FILL_KEY);
      const parsed = JSON.parse(raw);
      // Expire after 3 minutes so stale fills never fire unexpectedly
      if (Date.now() - (parsed.savedAt || 0) > 180000) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  // ---------------- DOM Detection for plp.moeys.gov.kh ----------------

  const ROSTER_CACHE_KEY = 'plp_ai_roster_cache_v2';
  const ROSTER_LAST_KEY = 'plp_ai_roster_last_v2';
  const studentStatusMap = new Map(); // name -> "0/35" | "បានបញ្ជូន"

  function getExamBasePath() {
    const m = location.pathname.match(/^(\/paper-answers\/[^/]+)/);
    return m ? m[1] : location.pathname;
  }

  function getRosterCacheKey() {
    return ROSTER_CACHE_KEY + ':' + getExamBasePath();
  }

  function saveRosterCache(names) {
    if (!names || !names.length) return;
    const cleaned = names.map(normalizeName).filter((n) => n.length >= 2 && n.length <= 60 && !IGNORE_UI_TEXTS.has(n));
    if (!cleaned.length) return;
    const merged = Array.from(new Set([...loadRosterCache(), ...cleaned]));
    try {
      const json = JSON.stringify(merged);
      sessionStorage.setItem(getRosterCacheKey(), json);
      localStorage.setItem(getRosterCacheKey(), json);
      localStorage.setItem(ROSTER_LAST_KEY, json);
    } catch (_) {}
  }

  function loadRosterCache() {
    for (const store of [sessionStorage, localStorage]) {
      try {
        const raw = store.getItem(getRosterCacheKey());
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length) return parsed;
        }
      } catch (_) {}
    }
    try {
      const fallbackRaw = localStorage.getItem(ROSTER_LAST_KEY);
      if (fallbackRaw) {
        const parsed = JSON.parse(fallbackRaw);
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch (_) {}
    return [];
  }

  function harvestRosterFromJsonText(rawJsonText) {
    if (!rawJsonText || rawJsonText.length < 10) return;
    if (!/[\u1780-\u17FF]/.test(rawJsonText)) return; // Must contain Khmer text
    try {
      const data = JSON.parse(rawJsonText);
      const found = [];
      const visit = (node, depth) => {
        if (!node || depth > 8) return;
        if (Array.isArray(node)) {
          for (const item of node) visit(item, depth + 1);
          return;
        }
        if (typeof node === 'object') {
          let candidate = '';
          const strField = (...keys) => {
            for (const k of keys) {
              if (typeof node[k] === 'string' && node[k].trim()) return node[k].trim();
            }
            return '';
          };
          const direct = strField(
            'student_name',
            'studentName',
            'full_name',
            'fullName',
            'khmer_name',
            'khmerName',
            'name_kh',
            'nameKh',
            'student_full_name',
            'studentFullName'
          );
          if (direct) {
            candidate = direct;
          } else {
            const last = strField('last_name', 'lastName', 'surname', 'family_name', 'familyName', 'last_name_kh', 'lastNameKh');
            const first = strField('first_name', 'firstName', 'given_name', 'givenName', 'first_name_kh', 'firstNameKh');
            if (last && first) {
              candidate = `${last} ${first}`;
            } else if (
              typeof node.name === 'string' &&
              ('student_id' in node ||
                'studentId' in node ||
                'submitted' in node ||
                'isSubmitted' in node ||
                'is_submitted' in node ||
                'answers' in node ||
                'score' in node ||
                'gender' in node ||
                'dob' in node ||
                'date_of_birth' in node ||
                'dateOfBirth' in node)
            ) {
              candidate = node.name;
            }
          }
          if (candidate && /[\u1780-\u17FF]/.test(candidate)) {
            const clean = normalizeName(candidate);
            if (clean.length >= 2 && clean.length <= 50 && !IGNORE_UI_TEXTS.has(clean)) {
              found.push(clean);
              if (node.submitted === true || node.is_submitted === true || node.isSubmitted === true || node.status === 'submitted') {
                studentStatusMap.set(clean, 'បានបញ្ជូន');
              } else if (typeof node.answered_count === 'number' && typeof node.total_questions === 'number') {
                studentStatusMap.set(clean, `${node.answered_count}/${node.total_questions}`);
              }
            }
          }
          for (const val of Object.values(node)) {
            if (val && typeof val === 'object') visit(val, depth + 1);
          }
        }
      };
      visit(data, 0);
      if (found.length >= 2) {
        saveRosterCache(found);
        if (typeof refreshAllStudentDropdowns === 'function' && document.getElementById('plp-ai-student-select')) {
          refreshAllStudentDropdowns();
        }
      }
    } catch (_) {}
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
    if (!document.body) return rows;

    const statusRegexGlobal = /បានបញ្ជូន|\d{1,3}\s*\/\s*\d{1,3}/g;
    const isSingleBadgeText = (str) => {
      const t = normalizeDigits(String(str || '').trim());
      return t === 'បានបញ្ជូន' || /^\d{1,3}\s*\/\s*\d{1,3}$/.test(t);
    };

    // Walk every text node directly so nested <span>/<svg>/<div> wrappers never break detection
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const badgeNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('#plp-ai-root')) continue;
      const txt = normalizeDigits((node.nodeValue || '').trim());
      if (!txt) continue;
      if (isSingleBadgeText(txt)) {
        badgeNodes.push({ el: parent, status: txt });
      }
    }

    for (const badge of badgeNodes) {
      let el = badge.el;
      if (!isVisible(el)) continue;

      // Climb up 1-6 levels to find the tightest row container that has:
      // 1) a Khmer name, AND
      // 2) ONLY 1 status badge inside it (prevents climbing into the entire list wrapper!)
      let bestContainer = null;
      let bestName = '';
      let cur = el.parentElement;
      for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
        const rawText = normalizeDigits(cur.innerText || cur.textContent || '');
        const badgeMatches = rawText.match(statusRegexGlobal) || [];
        if (badgeMatches.length > 1) break; // Climbed too high (wrapping multiple students)

        const nameCandidate = normalizeName(
          rawText
            .replace(/បានបញ្ជូន/g, '')
            .replace(/\d{1,3}\s*\/\s*\d{1,3}/g, '')
            .replace(/[<>▾▼⌄›»✓✔•]/g, '')
        );

        if (
          nameCandidate.length >= 2 &&
          nameCandidate.length <= 60 &&
          /[\u1780-\u17FF]/.test(nameCandidate) &&
          !IGNORE_UI_TEXTS.has(nameCandidate)
        ) {
          bestContainer = cur;
          bestName = nameCandidate;
          // Prefer stopping once we hit an actual clickable button/row/list item
          if (
            cur.tagName === 'BUTTON' ||
            cur.tagName === 'A' ||
            cur.tagName === 'LI' ||
            cur.tagName === 'TR' ||
            cur.getAttribute('role') === 'button' ||
            cur.getAttribute('role') === 'combobox' ||
            cur.getAttribute('role') === 'option'
          ) {
            break;
          }
        }
        cur = cur.parentElement;
      }

      if (bestContainer && bestName && !seenContainers.has(bestContainer)) {
        seenContainers.add(bestContainer);
        studentStatusMap.set(bestName, badge.status);
        const rect = bestContainer.getBoundingClientRect();
        rows.push({
          name: bestName,
          status: badge.status,
          el: bestContainer,
          top: rect.top,
        });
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
    const mergedSet = new Set();

    // Check ALL <select> elements (including visually hidden custom-styled ones!)
    const selects = Array.from(document.querySelectorAll('select')).filter((s) => !s.closest('#plp-ai-root'));
    for (const sel of selects) {
      const opts = Array.from(sel.options)
        .map((o) => {
          const raw = normalizeDigits(o.textContent || '');
          const stM = raw.match(/បានបញ្ជូន|\d{1,3}\s*\/\s*\d{1,3}/);
          const name = normalizeName(raw.replace(/បានបញ្ជូន/g, '').replace(/\d{1,3}\s*\/\s*\d{1,3}/g, ''));
          if (name && stM) studentStatusMap.set(name, stM[0]);
          return name;
        })
        .filter((t) => t.length >= 2 && /[\u1780-\u17FF]/.test(t) && !IGNORE_UI_TEXTS.has(t));
      if (opts.length >= 2) {
        opts.forEach((n) => mergedSet.add(n));
        studentDropdownEl = sel;
        const selectedOpt = sel.options[sel.selectedIndex];
        if (selectedOpt) {
          currentStudent = normalizeName(
            normalizeDigits(selectedOpt.textContent || '')
              .replace(/បានបញ្ជូន/g, '')
              .replace(/\d{1,3}\s*\/\s*\d{1,3}/g, '')
          );
        }
        break;
      }
    }

    if (isAnswerPage) {
      if (!currentStudent && studentRows.length > 0) {
        const topItem = studentRows[0];
        currentStudent = topItem.name;
        studentDropdownEl = topItem.el.closest('button, [role="combobox"], [role="button"], select') || topItem.el;
      }
      if (currentStudent) mergedSet.add(currentStudent);
      for (const n of loadRosterCache()) mergedSet.add(n);
    } else {
      const visibleNames = studentRows.map((r) => r.name);
      visibleNames.forEach((n) => mergedSet.add(n));
      if (visibleNames.length > 0) {
        saveRosterCache(visibleNames);
      }
      for (const n of loadRosterCache()) mergedSet.add(n);
    }

    const rosterNames = Array.from(mergedSet);
    if (rosterNames.length >= 2) saveRosterCache(rosterNames);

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

  async function loadRosterFromPageDropdown() {
    const backdrop = document.getElementById('plp-ai-backdrop');
    const wasOpen = backdrop && backdrop.classList.contains('open');
    // Temporarily hide our overlay so clicking the site's dropdown & measuring visibility works cleanly
    if (wasOpen) backdrop.style.visibility = 'hidden';

    try {
      const ctx = getPageContext();
      if (ctx.studentDropdownEl && ctx.studentDropdownEl.tagName !== 'SELECT') {
        const trigger =
          ctx.studentDropdownEl.closest('button, [role="combobox"], [aria-haspopup]') || ctx.studentDropdownEl;
        trigger.click();
        await sleep(450);

        const scraped = [];
        // 1. Check TreeWalker rows (catches options with status badges like "0/35" or "បានបញ្ជូន")
        const openedRows = findStudentListRows();
        for (const r of openedRows) scraped.push(r.name);

        // 2. Also check standard listbox/option/menu items (even without status badges)
        const optEls = Array.from(
          document.querySelectorAll('[role="option"], [role="menuitem"], [role="listbox"] li, [role="listbox"] button, [role="listbox"] div')
        ).filter(isVisible);
        for (const el of optEls) {
          if (el.closest('#plp-ai-root') || el === trigger || el.contains(trigger)) continue;
          const raw = normalizeDigits(el.innerText || el.textContent || '');
          const stM = raw.match(/បានបញ្ជូន|\d{1,3}\s*\/\s*\d{1,3}/);
          const name = normalizeName(
            raw
              .replace(/បានបញ្ជូន/g, '')
              .replace(/\d{1,3}\s*\/\s*\d{1,3}/g, '')
              .replace(/[<>▾▼⌄›»✓✔]/g, '')
          );
          if (name.length >= 2 && name.length <= 50 && /[\u1780-\u17FF]/.test(name) && !IGNORE_UI_TEXTS.has(name)) {
            scraped.push(name);
            if (stM) studentStatusMap.set(name, stM[0]);
          }
        }

        // Close dropdown cleanly
        trigger.click();
        await sleep(150);
        if (scraped.length > 0) saveRosterCache(scraped);
      }
    } catch (_) {
    } finally {
      if (wasOpen && backdrop) backdrop.style.visibility = '';
    }

    return getPageContext().rosterNames;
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
    if (!targetStudentName || targetStudentName === '__CURRENT__') {
      if (!ctx.isAnswerPage) {
        return { ok: false, reason: 'សូមបើកទំព័រ «បញ្ចូលចម្លើយ» របស់សិស្សជាមុន ឬជ្រើសឈ្មោះសិស្សពីបញ្ជីខាងក្រោម រួចចុចបំពេញម្តងទៀត។' };
      }
      return { ok: true, switched: false };
    }

    // Already on this student's answer page?
    if (ctx.isAnswerPage && ctx.currentStudent && normalizeName(ctx.currentStudent) === normalizeName(targetStudentName)) {
      return { ok: true, switched: false };
    }

    // Case 1: We are on the Student List page (photo-5.png) -> click the student row
    if (!ctx.isAnswerPage) {
      let matched = ctx.studentRows.find((r) => normalizeName(r.name) === normalizeName(targetStudentName));
      if (!matched && ctx.studentRows.length > 0) {
        const fuzzyName = findBestStudentInList(
          targetStudentName,
          ctx.studentRows.map((r) => r.name)
        );
        if (fuzzyName) {
          matched = ctx.studentRows.find((r) => normalizeName(r.name) === normalizeName(fuzzyName));
        }
      }
      if (matched) {
        matched.el.scrollIntoView({ behavior: 'instant', block: 'center' });
        matched.el.click();
        for (let i = 0; i < 20; i++) {
          await sleep(200);
          if (findQuestionRows().length >= 4) return { ok: true, switched: true };
        }
      }
      if (ctx.studentRows.length === 0) {
        return {
          ok: false,
          reason: `សូមចូលទៅទំព័រ «បញ្ចូលចម្លើយ» នៃមុខវិជ្ជាជាមុន រួចចុចបំពេញម្តងទៀត (ចម្លើយទាំង 35 ត្រូវបានរក្សាទុកមិនបាច់ស្កេនម្តងទៀតទេ)`,
        };
      }
      return { ok: false, reason: `រកមិនឃើញឈ្មោះ «${targetStudentName}» ក្នុងបញ្ជីសិស្សទេ — សូមជ្រើសឈ្មោះសិស្សពីប្រអប់ជ្រើសរើសខាងក្រោម` };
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
        ctx.studentDropdownEl.click();
        await sleep(380);
        const allItems = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], li, button, div')).filter(isVisible);
        const normTarget = normalizeName(targetStudentName);
        const optEl = allItems.find((el) => {
          if (el.closest('#plp-ai-root')) return false;
          if (el === ctx.studentDropdownEl || el.contains(ctx.studentDropdownEl)) return false;
          const t = normalizeName(el.textContent || '');
          return t.includes(normTarget) && t.length <= normTarget.length + 22;
        });
        if (optEl) {
          optEl.click();
          await sleep(450);
          return { ok: true, switched: true };
        }
        // Close dropdown if nothing matched
        ctx.studentDropdownEl.click();
      }
    }

    return { ok: false, reason: `សូមជ្រើសរើសសិស្ស «${targetStudentName}» នៅលើគេហទំព័រជាមុន ឬជ្រើស «📌 បំពេញសិស្សកំពុងបើក» ក្នុងប្រអប់ខាងក្រោម` };
  }

  async function fillAnswersOnPage(scanResult, shouldFillDate) {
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

  function buildPrompt(rosterNames, totalQuestions, selectedSubjectLabel) {
    const rosterSection =
      rosterNames && rosterNames.length > 0
        ? `STUDENT ROSTER FROM WEBSITE (pick the EXACT matching Khmer string from this list if it matches the handwritten name on Page 1):\n${JSON.stringify(rosterNames, null, 2)}`
        : 'STUDENT ROSTER: (not available on this screen — transcribe the handwritten Khmer name accurately).';
    const subjectHint = selectedSubjectLabel ? `\nSELECTED SUBJECT HINT: ${selectedSubjectLabel}` : '';

    return `You are an ultra-accurate optical mark reader (OMR) for Cambodian Ministry of Education (MoEYS PLP) multiple-choice exam papers written in Khmer.
The exam has up to ${totalQuestions} numbered questions across 1 or more uploaded photos (often printed in 2 columns per page).
Each question has 4 printed circular bubbles labeled with Khmer letters: ក, ខ, គ, ឃ (corresponding to A, B, C, D).

${rosterSection}${subjectHint}

CRITICAL LAYOUT & ACCURACY RULES:
1. Header on Page 1 (if present in the photos):
   - Read the handwritten student name next to "នាមត្រកូល និងនាមខ្លួន".
   - If STUDENT ROSTER is provided, match it to the EXACT string in the roster (Khmer handwriting can make letters like វ/ផ, រ/វ, ទ/ត, ី/ិ look similar — always choose the closest real student from the roster).
   - Read the printed subject next to "វិញ្ញាសា" (e.g. "ភាសាខ្មែរ", "គណិតវិទ្យា", "វិទ្យាសាស្ត្រ", "ប្រវត្តិវិទ្យា", "សិក្សាសង្គម", "ភាសាអង់គ្លេស"). If not visible, return null.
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
  "subject": "Khmer subject name printed next to វិញ្ញាសា, or null",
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

    const detectedSubjectId = detectSubjectIdFromText(parsed.subject || '');

    return {
      modelUsed: model,
      handwritten_name: parsed.handwritten_name || null,
      matched_student: matched,
      match_confidence: parsed.match_confidence || 'medium',
      subject: parsed.subject || null,
      detected_subject_id: detectedSubjectId,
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

  async function callGeminiScan(images, rosterNames, totalQuestions, onStatus, selectedSubjectLabel = '') {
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
    const promptText = buildPrompt(rosterNames, totalQuestions, selectedSubjectLabel);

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
      if (e.detail.fullRes) {
        harvestRosterFromJsonText(e.detail.fullRes);
      }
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
                      emit({ method: method, path: path, status: res.status, req: reqBody, res: txt.slice(0, 1200), fullRes: txt.slice(0, 80000) });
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
                  var fullTxt = typeof self.responseText === 'string' ? self.responseText : '';
                  emit({ method: self.__plpMethod || 'GET', path: self.__plpPath, status: self.status, req: reqStr, res: fullTxt.slice(0, 1200), fullRes: fullTxt.slice(0, 80000) });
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

      /* Full-screen Live Multi-Page Camera Overlay */
      #plp-ai-cam-overlay {
        position: fixed;
        inset: 0;
        z-index: 1000002;
        background: #000;
        display: none;
        flex-direction: column;
        justify-content: space-between;
        color: #fff;
      }
      #plp-ai-cam-overlay.open { display: flex; }
      .plp-ai-cam-top {
        position: relative;
        z-index: 3;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px;
        padding-top: max(14px, env(safe-area-inset-top));
        background: linear-gradient(180deg, rgba(0,0,0,0.78), rgba(0,0,0,0));
      }
      .plp-ai-cam-badge {
        background: rgba(15, 118, 110, 0.92);
        color: #fff;
        padding: 6px 12px;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
      }
      .plp-ai-cam-stage {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #000;
        overflow: hidden;
      }
      #plp-ai-cam-video {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      #plp-ai-cam-preview-img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        background: #000;
        display: none;
      }
      .plp-ai-cam-guide {
        position: absolute;
        inset: 11% 6% 18% 6%;
        border: 2px dashed rgba(255,255,255,0.55);
        border-radius: 14px;
        pointer-events: none;
      }
      .plp-ai-cam-bottom {
        position: relative;
        z-index: 3;
        padding: 14px 16px;
        padding-bottom: max(20px, env(safe-area-inset-bottom));
        background: linear-gradient(0deg, rgba(0,0,0,0.88), rgba(0,0,0,0.35), rgba(0,0,0,0));
      }
      .plp-ai-cam-shutter-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      #plp-ai-shutter-btn {
        width: 74px;
        height: 74px;
        border-radius: 50%;
        border: 5px solid #fff;
        background: rgba(255,255,255,0.22);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        margin: 0 auto;
        -webkit-tap-highlight-color: transparent;
      }
      #plp-ai-shutter-btn::after {
        content: '';
        width: 54px;
        height: 54px;
        border-radius: 50%;
        background: #fff;
        display: block;
      }
      #plp-ai-shutter-btn:active::after { transform: scale(0.88); }
      .plp-ai-cam-review-bar {
        display: none;
        flex-direction: column;
        gap: 10px;
      }
      .plp-ai-cam-mini-thumbs {
        display: flex;
        gap: 6px;
        overflow-x: auto;
        margin-bottom: 10px;
      }
      .plp-ai-cam-mini-thumb {
        width: 44px;
        height: 56px;
        border-radius: 6px;
        overflow: hidden;
        border: 2px solid rgba(255,255,255,0.8);
        flex: 0 0 44px;
      }
      .plp-ai-cam-mini-thumb img { width: 100%; height: 100%; object-fit: cover; }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  let selectedPhotos = []; // { base64, dataUrl, mimeType }
  let lastScanResult = null;
  let showSettings = false;
  let activeCamStream = null;
  let pendingCapturedPhoto = null;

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

      <!-- Full-screen Live Multi-Page Camera -->
      <div id="plp-ai-cam-overlay">
        <div class="plp-ai-cam-stage">
          <video id="plp-ai-cam-video" autoplay playsinline muted></video>
          <img id="plp-ai-cam-preview-img" alt="Captured page preview" />
          <div id="plp-ai-cam-guide" class="plp-ai-cam-guide"></div>
        </div>
        <div class="plp-ai-cam-top">
          <div id="plp-ai-cam-badge" class="plp-ai-cam-badge">📷 ទំព័រទី 1</div>
          <button id="plp-ai-cam-close-btn" class="plp-ai-icon-btn" type="button" style="width:auto;padding:0 12px;font-size:14px;font-weight:700;">✕ បិទ</button>
        </div>
        <div class="plp-ai-cam-bottom">
          <div id="plp-ai-cam-mini-thumbs" class="plp-ai-cam-mini-thumbs"></div>
          <!-- Mode 1: Live Capture -->
          <div id="plp-ai-cam-shutter-bar" class="plp-ai-cam-shutter-bar">
            <button id="plp-ai-cam-done-early-btn" class="plp-ai-btn plp-ai-btn-success" style="flex:0 0 auto;width:auto;padding:10px 14px;font-size:13px;display:none;" type="button">✅ រួចរាល់</button>
            <button id="plp-ai-shutter-btn" type="button" aria-label="Capture photo"></button>
            <button id="plp-ai-cam-fallback-btn" class="plp-ai-icon-btn" style="width:auto;padding:0 12px;font-size:13px;font-weight:600;" type="button">🖼️ រូបភាព</button>
          </div>
          <!-- Mode 2: Post-Snap Confirmation (Add More Page vs Done) -->
          <div id="plp-ai-cam-review-bar" class="plp-ai-cam-review-bar">
            <div style="text-align:center;font-size:14px;font-weight:700;" id="plp-ai-cam-review-label">បានថតទំព័រទី 1 — ចង់ថតទំព័រទៀត ឬរួចរាល់?</div>
            <div class="plp-ai-row">
              <button id="plp-ai-cam-retake-btn" class="plp-ai-btn plp-ai-btn-outline" style="flex:0.8;background:rgba(255,255,255,0.16);color:#fff;border-color:rgba(255,255,255,0.4);" type="button">↩️ ថតម្តងទៀត</button>
              <button id="plp-ai-cam-add-more-btn" class="plp-ai-btn plp-ai-btn-primary" style="flex:1.2;" type="button">➕ ថតទំព័រទៀត</button>
            </div>
            <button id="plp-ai-cam-done-scan-btn" class="plp-ai-btn plp-ai-btn-success" type="button">✅ រួចរាល់ — ស្កេនឥឡូវ (Done &amp; Scan)</button>
          </div>
        </div>
      </div>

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

            <!-- Main Scanner View (Step 1: Subject + Scan -> Step 2: Select Student & Auto-Fill) -->
            <div id="plp-ai-main-view">
              <div id="plp-ai-context-bar" class="plp-ai-hint" style="margin-bottom:8px;"></div>

              <div class="plp-ai-card" style="padding:10px 12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                  <label class="plp-ai-label" style="margin:0;">📚 មុខវិជ្ជា (Subject)</label>
                  <button id="plp-ai-link-subject-btn" class="plp-ai-btn plp-ai-btn-outline" style="flex:0;padding:4px 9px;font-size:12px;" type="button">📍 ភ្ជាប់ទំព័រនេះ</button>
                </div>
                <select id="plp-ai-subject-select" class="plp-ai-select" style="margin-bottom:0;"></select>
              </div>

              <div class="plp-ai-card">
                <div class="plp-ai-label" style="margin-bottom:8px;">១. ស្កេនក្រដាសប្រឡង (បើកកាមេរ៉ាម្តង ថតបានច្រើនទំព័រ)</div>
                <div class="plp-ai-row">
                  <button id="plp-ai-cam-btn" class="plp-ai-btn plp-ai-btn-primary" style="flex:1.4;padding:14px;font-size:15px;" type="button">📷 បើកកាមេរ៉ាថត</button>
                  <button id="plp-ai-gal-btn" class="plp-ai-btn plp-ai-btn-secondary" style="flex:0.9;" type="button">🖼️ ជ្រើសរូប</button>
                </div>
                <input id="plp-ai-cam-input" type="file" accept="image/*" capture="environment" style="display:none;" />
                <input id="plp-ai-gal-input" type="file" accept="image/*" multiple style="display:none;" />

                <div id="plp-ai-thumbs" class="plp-ai-thumbs" style="display:none;"></div>
                <div id="plp-ai-photo-actions" style="display:none;margin-top:8px;justify-content:space-between;align-items:center;">
                  <span id="plp-ai-photo-count" class="plp-ai-hint" style="font-weight:700;color:#0f766e;"></span>
                  <button id="plp-ai-clear-photos-btn" class="plp-ai-btn plp-ai-btn-outline" style="flex:0;padding:6px 10px;font-size:12px;" type="button">🗑️ លុបរូបទាំងអស់</button>
                </div>
              </div>

              <button id="plp-ai-scan-btn" class="plp-ai-btn plp-ai-btn-primary" style="width:100%;padding:13px;font-size:15px;display:none;" type="button" disabled>
                ✨ ស្កេនអានឈ្មោះ និងចម្លើយ (Scan Now)
              </button>

              <div id="plp-ai-status" class="plp-ai-status"></div>

              <!-- Step 2: Review, Select Student Name & Auto-Fill -->
              <div id="plp-ai-result-card" class="plp-ai-card" style="display:none;margin-top:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                  <label class="plp-ai-label" style="margin:0;">👤 ២. ជ្រើសរើស ឬផ្ទៀងផ្ទាត់ឈ្មោះសិស្ស (Student)</label>
                  <button id="plp-ai-refresh-roster-btn-2" class="plp-ai-btn plp-ai-btn-outline" style="flex:0;padding:4px 9px;font-size:12px;" type="button">🔄 ទាញបញ្ជី</button>
                </div>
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
      scanBtn.style.display = 'none';
      return;
    }

    container.style.display = 'flex';
    actions.style.display = 'flex';
    countEl.textContent = `បានជ្រើស ${selectedPhotos.length} ទំព័រ (Pages)`;
    scanBtn.disabled = false;
    scanBtn.style.display = 'inline-flex';
    scanBtn.textContent = `✨ ស្កេនអានឈ្មោះ និងចម្លើយ (${selectedPhotos.length} ទំព័រ)`;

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

  function populateStudentDropdown(selEl, ctx, opts = {}) {
    if (!selEl) return;
    const { includeAuto = false, selectedValue = null, extraName = null } = opts;
    selEl.innerHTML = '';

    if (includeAuto) {
      const autoOpt = document.createElement('option');
      autoOpt.value = '__AUTO__';
      autoOpt.textContent = '✨ ស្វ័យប្រវត្តិ (AI អានឈ្មោះពីក្រដាស)';
      selEl.appendChild(autoOpt);
    }

    if (ctx.isAnswerPage) {
      const curOpt = document.createElement('option');
      curOpt.value = '__CURRENT__';
      curOpt.textContent = ctx.currentStudent
        ? `📌 បំពេញសិស្សកំពុងបើក (${ctx.currentStudent})`
        : '📌 បំពេញសិស្សកំពុងបើក (Current Student)';
      selEl.appendChild(curOpt);
    }

    const allNames = Array.from(
      new Set([
        ...(ctx.currentStudent ? [ctx.currentStudent] : []),
        ...ctx.rosterNames,
      ])
    );

    const pending = [];
    const submitted = [];
    const unknown = [];

    for (const name of allNames) {
      const st = studentStatusMap.get(name) || '';
      if (st === 'បានបញ្ជូន') submitted.push({ name, st });
      else if (st) pending.push({ name, st });
      else unknown.push({ name, st: '' });
    }

    const appendGroup = (label, list) => {
      if (!list.length) return;
      const grp = document.createElement('optgroup');
      grp.label = label;
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.name;
        opt.textContent = item.st ? `${item.name}  (${item.st})` : item.name;
        grp.appendChild(opt);
      }
      selEl.appendChild(grp);
    };

    appendGroup('⏳ មិនទាន់បញ្ជូន (Pending)', pending);
    appendGroup('📋 បញ្ជីសិស្ស (Students)', unknown);
    appendGroup('✅ បានបញ្ជូនហើយ (Submitted)', submitted);

    if (extraName && !allNames.some((n) => normalizeName(n) === normalizeName(extraName))) {
      const extraOpt = document.createElement('option');
      extraOpt.value = extraName;
      extraOpt.textContent = `✍️ ${extraName} (អានពីក្រដាស)`;
      selEl.appendChild(extraOpt);
    }

    if (selEl.options.length === 0) {
      const opt = document.createElement('option');
      opt.value = '__CURRENT__';
      opt.textContent = '(សូមបើកបញ្ជីសិស្ស ឬចុច 🔄 ទាញបញ្ជី)';
      selEl.appendChild(opt);
    }

    if (selectedValue) {
      const normSel = normalizeName(selectedValue);
      const matchOpt = Array.from(selEl.options).find(
        (o) => o.value === selectedValue || normalizeName(o.value) === normSel
      );
      if (matchOpt) selEl.value = matchOpt.value;
    }
  }

  function refreshAllStudentDropdowns(preferredValue = null) {
    const ctx = getPageContext();
    const resSel = document.getElementById('plp-ai-student-select');

    if (lastScanResult && resSel) {
      const targetVal =
        preferredValue ||
        resSel.value ||
        lastScanResult.matched_student ||
        (ctx.isAnswerPage ? '__CURRENT__' : null);
      populateStudentDropdown(resSel, ctx, {
        includeAuto: false,
        selectedValue: targetVal,
        extraName: lastScanResult.handwritten_name,
      });
    }
    return ctx;
  }

  function renderResultCard(result, ctx) {
    const card = document.getElementById('plp-ai-result-card');
    const sel = document.getElementById('plp-ai-student-select');
    const meta = document.getElementById('plp-ai-student-meta');
    const warn = document.getElementById('plp-ai-mismatch-warn');
    const summary = document.getElementById('plp-ai-ans-summary');
    const grid = document.getElementById('plp-ai-ans-grid');

    const desiredStudent = result.matched_student || (ctx.isAnswerPage ? '__CURRENT__' : null);

    populateStudentDropdown(sel, ctx, {
      includeAuto: false,
      selectedValue: desiredStudent,
      extraName: result.handwritten_name,
    });

    const parts = [];
    if (result.handwritten_name) parts.push(`សរសេរលើក្រដាស៖ ${result.handwritten_name}`);
    if (result.subject) parts.push(`មុខវិជ្ជា៖ ${result.subject}`);
    if (result.exam_date) parts.push(`ថ្ងៃប្រឡង៖ ${result.exam_date}`);
    meta.textContent = parts.join(' • ');

    // Auto-select detected subject if user left subject on Auto, and auto-link if we're on a /paper-answers/ page
    const subSel = document.getElementById('plp-ai-subject-select');
    if (result.detected_subject_id) {
      const routes = loadSubjectRoutes();
      const curBase = getExamBasePath();
      if (curBase.includes('/paper-answers/') && !Object.values(routes).includes(curBase) && !routes[result.detected_subject_id]) {
        saveSubjectRoute(result.detected_subject_id, curBase);
      }
      if (subSel && subSel.value === '__AUTO__') {
        populateSubjectDropdown(result.detected_subject_id);
      }
    }

    const chosenName = sel.value;
    const chosenSubId = subSel && subSel.value !== '__AUTO__' ? subSel.value : result.detected_subject_id;
    const currentPageSubId = getCurrentPageSubjectId();
    const warnings = [];
    if (
      ctx.isAnswerPage &&
      ctx.currentStudent &&
      chosenName &&
      chosenName !== '__CURRENT__' &&
      normalizeName(ctx.currentStudent) !== normalizeName(chosenName)
    ) {
      warnings.push(`ទំព័របច្ចុប្បន្នគឺ «${ctx.currentStudent}» ប៉ុន្តែបានជ្រើស «${chosenName}» (នឹងប្តូរដោយស្វ័យប្រវត្តិ)`);
    }
    if (chosenSubId && currentPageSubId && chosenSubId !== currentPageSubId) {
      const routes = loadSubjectRoutes();
      if (routes[chosenSubId]) {
        warnings.push(`មុខវិជ្ជា «${getSubjectLabel(chosenSubId)}» ខុសពីទំព័របច្ចុប្បន្ន — ចុចបំពេញនឹងប្តូរទៅទំព័រមុខវិជ្ជានេះដោយស្វ័យប្រវត្តិ!`);
      } else {
        warnings.push(`មុខវិជ្ជា «${getSubjectLabel(chosenSubId)}» មិនទាន់ភ្ជាប់តំណទេ — សូមបើកទំព័រមុខវិជ្ជានេះ ហើយចុច «📍 ភ្ជាប់ទំព័រនេះ» ម្តង។`);
      }
    }
    if (warnings.length) {
      warn.className = 'plp-ai-status warn';
      warn.textContent = '⚠️ ' + warnings.join(' • ');
    } else {
      warn.className = 'plp-ai-status';
      warn.textContent = '';
    }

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
    try {
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (_) {}
  }

  function populateSubjectDropdown(preferredSubId = null) {
    const subSel = document.getElementById('plp-ai-subject-select');
    if (!subSel) return;
    const prevVal = preferredSubId || subSel.value || getCurrentPageSubjectId() || '__AUTO__';
    const routes = loadSubjectRoutes();
    const curBase = getExamBasePath();

    subSel.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = '__AUTO__';
    autoOpt.textContent = '✨ ស្វ័យប្រវត្តិ (ទំព័របច្ចុប្បន្ន / Auto)';
    subSel.appendChild(autoOpt);

    for (const s of SUBJECT_CATALOG) {
      const opt = document.createElement('option');
      opt.value = s.id;
      const linkedPath = routes[s.id];
      const tag = linkedPath ? (linkedPath === curBase ? ' • 📍 ទំព័រនេះ' : ' • ✅ ភ្ជាប់ហើយ') : '';
      opt.textContent = s.label + tag;
      subSel.appendChild(opt);
    }

    if (prevVal && Array.from(subSel.options).some((o) => o.value === prevVal)) {
      subSel.value = prevVal;
    }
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

    discoverSubjectLinksFromDom();
    populateSubjectDropdown();

    let ctx = refreshAllStudentDropdowns();
    // If on Answer Page and roster only has <= 1 name, auto-fetch full dropdown list from the site
    if (ctx.isAnswerPage && ctx.rosterNames.length <= 1) {
      await loadRosterFromPageDropdown();
      ctx = refreshAllStudentDropdowns();
    }

    const ctxBar = document.getElementById('plp-ai-context-bar');
    if (ctx.isAnswerPage) {
      ctxBar.textContent = `📍 ទំព័របញ្ចូលចម្លើយ • សិស្ស៖ ${ctx.currentStudent || '—'} • ${ctx.questionRows.length} សំណួរ`;
    } else if (ctx.rosterNames.length > 0) {
      ctxBar.textContent = `📍 បញ្ជីសិស្ស • រកឃើញសិស្ស ${ctx.rosterNames.length} នាក់`;
    } else {
      ctxBar.textContent = `📍 plp.moeys.gov.kh`;
    }

    if (lastScanResult) {
      renderResultCard(lastScanResult, ctx);
    }

    const apiKey = (await storageGet(STORAGE_KEYS.API_KEY, '')).trim();
    if (!apiKey) {
      await toggleSettings(true);
    } else {
      await toggleSettings(false);
    }
  }

  function renderCamMiniThumbs() {
    const strip = document.getElementById('plp-ai-cam-mini-thumbs');
    if (!strip) return;
    strip.innerHTML = '';
    selectedPhotos.forEach((p, idx) => {
      const box = document.createElement('div');
      box.className = 'plp-ai-cam-mini-thumb';
      box.innerHTML = `<img src="${p.dataUrl}" alt="Page ${idx + 1}" />`;
      strip.appendChild(box);
    });
  }

  function showCamLiveMode() {
    pendingCapturedPhoto = null;
    const video = document.getElementById('plp-ai-cam-video');
    const preview = document.getElementById('plp-ai-cam-preview-img');
    const guide = document.getElementById('plp-ai-cam-guide');
    const shutterBar = document.getElementById('plp-ai-cam-shutter-bar');
    const reviewBar = document.getElementById('plp-ai-cam-review-bar');
    const badge = document.getElementById('plp-ai-cam-badge');
    const doneEarlyBtn = document.getElementById('plp-ai-cam-done-early-btn');

    if (video) video.style.display = 'block';
    if (guide) guide.style.display = 'block';
    if (preview) {
      preview.style.display = 'none';
      preview.removeAttribute('src');
    }
    if (shutterBar) shutterBar.style.display = 'flex';
    if (reviewBar) reviewBar.style.display = 'none';

    const count = selectedPhotos.length;
    if (badge) {
      badge.textContent = count > 0
        ? `📷 ទំព័រទី ${count + 1} (បានថត ${count} ទំព័រ)`
        : `📷 ទំព័រទី 1`;
    }
    if (doneEarlyBtn) {
      doneEarlyBtn.style.display = 'inline-flex';
      doneEarlyBtn.style.visibility = count > 0 ? 'visible' : 'hidden';
      doneEarlyBtn.style.pointerEvents = count > 0 ? 'auto' : 'none';
      doneEarlyBtn.textContent = `✅ រួចរាល់ (${count})`;
    }
    renderCamMiniThumbs();
  }

  function showCamReviewMode(photo) {
    pendingCapturedPhoto = photo;
    const video = document.getElementById('plp-ai-cam-video');
    const preview = document.getElementById('plp-ai-cam-preview-img');
    const guide = document.getElementById('plp-ai-cam-guide');
    const shutterBar = document.getElementById('plp-ai-cam-shutter-bar');
    const reviewBar = document.getElementById('plp-ai-cam-review-bar');
    const badge = document.getElementById('plp-ai-cam-badge');
    const reviewLabel = document.getElementById('plp-ai-cam-review-label');
    const doneScanBtn = document.getElementById('plp-ai-cam-done-scan-btn');

    const totalPages = selectedPhotos.length + 1;
    if (video) video.style.display = 'none';
    if (guide) guide.style.display = 'none';
    if (preview) {
      preview.src = photo.dataUrl;
      preview.style.display = 'block';
    }
    if (shutterBar) shutterBar.style.display = 'none';
    if (reviewBar) reviewBar.style.display = 'flex';
    if (badge) badge.textContent = `✅ ទំព័រទី ${totalPages}`;
    if (reviewLabel) {
      reviewLabel.textContent = `បានថតទំព័រទី ${totalPages} — ចង់ថតទំព័រទៀត ឬរួចរាល់?`;
    }
    if (doneScanBtn) {
      doneScanBtn.textContent = `✅ រួចរាល់ — ស្កេន ${totalPages} ទំព័រ (Done & Scan)`;
    }
    renderCamMiniThumbs();
  }

  function stopLiveCamera() {
    pendingCapturedPhoto = null;
    if (activeCamStream) {
      try {
        activeCamStream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      activeCamStream = null;
    }
    const video = document.getElementById('plp-ai-cam-video');
    if (video) {
      try {
        video.pause();
        video.srcObject = null;
      } catch (_) {}
    }
    const overlay = document.getElementById('plp-ai-cam-overlay');
    if (overlay) overlay.classList.remove('open');
  }

  async function openLiveCamera() {
    const camInput = document.getElementById('plp-ai-cam-input');
    const fallbackToNativeInput = () => {
      if (camInput) {
        camInput.value = '';
        camInput.click();
      }
    };

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      fallbackToNativeInput();
      return;
    }

    stopLiveCamera();
    setStatus('info', 'កំពុងបើកកាមេរ៉ា...');

    let stream = null;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          },
          audio: false,
        });
      } catch (e1) {
        if (e1 && (e1.name === 'OverconstrainedError' || e1.name === 'ConstraintNotSatisfiedError')) {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
        } else {
          throw e1;
        }
      }

      activeCamStream = stream;
      const video = document.getElementById('plp-ai-cam-video');
      const overlay = document.getElementById('plp-ai-cam-overlay');
      video.srcObject = stream;
      video.setAttribute('playsinline', '');
      video.muted = true;
      await video.play().catch(() => {});

      setStatus('', '');
      overlay.classList.add('open');
      showCamLiveMode();
    } catch (err) {
      stopLiveCamera();
      setStatus('warn', '⚠️ មិនអាចបើកកាមេរ៉ាផ្ទាល់បានទេ — កំពុងបើកកាមេរ៉ាទូរស័ព្ទជំនួស...');
      fallbackToNativeInput();
    }
  }

  function captureLiveFrame() {
    const video = document.getElementById('plp-ai-cam-video');
    if (!video || !video.videoWidth || !video.videoHeight) {
      showToast('⏳ កាមេរ៉ាកំពុងបើក សូមរង់ចាំបន្តិច...', true);
      return;
    }

    const maxDim = 2048;
    let w = video.videoWidth;
    let h = video.videoHeight;
    if (w > maxDim || h > maxDim) {
      const ratio = Math.min(maxDim / w, maxDim / h);
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx2d = canvas.getContext('2d');
    ctx2d.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    // Release canvas bitmap memory immediately (important on iOS Safari)
    canvas.width = 1;
    canvas.height = 1;

    const base64 = dataUrl.split(',')[1];
    showCamReviewMode({ base64, dataUrl, mimeType: 'image/jpeg' });
  }

  async function runAiScan() {
    if (selectedPhotos.length === 0) return;
    const scanBtn = document.getElementById('plp-ai-scan-btn');
    if (scanBtn) scanBtn.disabled = true;
    const resCard = document.getElementById('plp-ai-result-card');
    if (resCard) resCard.style.display = 'none';
    setStatus('info', `កំពុងអានក្រដាសប្រឡង ${selectedPhotos.length} ទំព័រដោយ AI...`);

    const ctx = getPageContext();
    const subSel = document.getElementById('plp-ai-subject-select');
    const selectedSubLabel =
      subSel && subSel.value && subSel.value !== '__AUTO__' ? getSubjectLabel(subSel.value) : '';

    try {
      const result = await callGeminiScan(
        selectedPhotos,
        ctx.rosterNames,
        ctx.totalQuestions,
        (msg) => setStatus('info', msg),
        selectedSubLabel
      );
      lastScanResult = result;
      setStatus('', '');
      renderResultCard(result, getPageContext());
    } catch (err) {
      if (err.message === 'NO_API_KEY') {
        setStatus('error', 'សូមដាក់ API Key ក្នុង ⚙️ Settings ជាមុន។');
        await toggleSettings(true);
      } else {
        setStatus('error', '❌ មានបញ្ហា៖ ' + err.message);
      }
    } finally {
      if (scanBtn) scanBtn.disabled = selectedPhotos.length === 0;
    }
  }

  function closeModal() {
    stopLiveCamera();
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

    // Single-open continuous live camera
    document.getElementById('plp-ai-cam-btn').addEventListener('click', openLiveCamera);
    document.getElementById('plp-ai-gal-btn').addEventListener('click', () => {
      galInput.value = '';
      galInput.click();
    });

    document.getElementById('plp-ai-shutter-btn').addEventListener('click', captureLiveFrame);
    document.getElementById('plp-ai-cam-retake-btn').addEventListener('click', () => {
      showCamLiveMode();
    });
    document.getElementById('plp-ai-cam-add-more-btn').addEventListener('click', () => {
      if (pendingCapturedPhoto) {
        selectedPhotos.push(pendingCapturedPhoto);
        renderThumbs();
      }
      showCamLiveMode();
    });
    document.getElementById('plp-ai-cam-done-scan-btn').addEventListener('click', async () => {
      if (pendingCapturedPhoto) {
        selectedPhotos.push(pendingCapturedPhoto);
      }
      stopLiveCamera();
      renderThumbs();
      await runAiScan();
    });
    document.getElementById('plp-ai-cam-done-early-btn').addEventListener('click', async () => {
      stopLiveCamera();
      renderThumbs();
      await runAiScan();
    });
    document.getElementById('plp-ai-cam-fallback-btn').addEventListener('click', () => {
      stopLiveCamera();
      renderThumbs();
      galInput.value = '';
      galInput.click();
    });
    document.getElementById('plp-ai-cam-close-btn').addEventListener('click', () => {
      stopLiveCamera();
      renderThumbs();
    });

    camInput.addEventListener('change', (e) => handleFilesAdded(e.target.files));
    galInput.addEventListener('change', (e) => handleFilesAdded(e.target.files));

    const handleRefreshRoster = async () => {
      setStatus('info', 'កំពុងទាញបញ្ជីសិស្សពីគេហទំព័រ...');
      await loadRosterFromPageDropdown();
      const freshCtx = refreshAllStudentDropdowns();
      if (freshCtx.rosterNames.length > 0) {
        setStatus('', '');
        showToast(`✅ រកឃើញសិស្ស ${freshCtx.rosterNames.length} នាក់ក្នុងបញ្ជី!`);
      } else {
        setStatus('warn', '⚠️ សូមបើកទំព័រ «បញ្ចូលចម្លើយ» របស់មុខវិជ្ជាណាមួយជាមុន រួចចុច «🔄 ទាញបញ្ជី» ម្តងទៀត។');
      }
    };

    document.getElementById('plp-ai-refresh-roster-btn-2').addEventListener('click', handleRefreshRoster);

    document.getElementById('plp-ai-link-subject-btn').addEventListener('click', () => {
      const subSel = document.getElementById('plp-ai-subject-select');
      const sid = subSel ? subSel.value : '__AUTO__';
      const curBase = getExamBasePath();
      if (!curBase.includes('/paper-answers/')) {
        setStatus('warn', '⚠️ សូមចូលទៅទំព័រ «បញ្ចូលចម្លើយ» នៃមុខវិជ្ជានេះជាមុន ទើបអាចភ្ជាប់បាន។');
        return;
      }
      if (!sid || sid === '__AUTO__') {
        setStatus('warn', '⚠️ សូមជ្រើសមុខវិជ្ជាជាក់លាក់ (ឧ. ភាសាខ្មែរ, គណិតវិទ្យា, ប្រវត្តិវិទ្យា) ជាមុន រួចចុច «📍 ភ្ជាប់ទំព័រនេះ»។');
        return;
      }
      saveSubjectRoute(sid, curBase);
      populateSubjectDropdown(sid);
      setStatus('', '');
      showToast(`✅ បានភ្ជាប់ «${getSubjectLabel(sid)}» ទៅ ${curBase} រួចរាល់!`);
    });

    document.getElementById('plp-ai-clear-photos-btn').addEventListener('click', () => {
      selectedPhotos = [];
      lastScanResult = null;
      document.getElementById('plp-ai-result-card').style.display = 'none';
      setStatus('', '');
      renderThumbs();
    });

    document.getElementById('plp-ai-scan-btn').addEventListener('click', runAiScan);

    document.getElementById('plp-ai-apply-btn').addEventListener('click', async () => {
      if (!lastScanResult) return;
      const sel = document.getElementById('plp-ai-student-select');
      if (sel && sel.value) {
        lastScanResult.matched_student = sel.value;
      }

      const fillDate = (await storageGet(STORAGE_KEYS.FILL_DATE, 'true')) !== 'false';

      // Check if user selected (or AI detected) a linked subject on a DIFFERENT /paper-answers/ route
      const subSel = document.getElementById('plp-ai-subject-select');
      const targetSubId =
        subSel && subSel.value && subSel.value !== '__AUTO__'
          ? subSel.value
          : lastScanResult.detected_subject_id;
      if (targetSubId) {
        const routes = loadSubjectRoutes();
        const targetPath = routes[targetSubId];
        const curBase = getExamBasePath();
        if (targetPath && targetPath !== curBase) {
          savePendingFill({
            scanResult: lastScanResult,
            fillDate,
            subjectId: targetSubId,
            targetPath,
          });
          showToast(`🔄 កំពុងប្តូរទៅមុខវិជ្ជា «${getSubjectLabel(targetSubId)}» ដើម្បីបំពេញ...`);
          location.href = location.origin + targetPath;
          return;
        }
      }

      const applyBtn = document.getElementById('plp-ai-apply-btn');
      applyBtn.disabled = true;
      setStatus('info', 'កំពុងបំពេញចម្លើយចូលគេហទំព័រ...');

      try {
        const res = await fillAnswersOnPage(lastScanResult, fillDate);
        if (!res.ok) {
          setStatus('error', '⚠️ ' + res.message);
        } else {
          selectedPhotos = [];
          lastScanResult = null;
          renderThumbs();
          document.getElementById('plp-ai-result-card').style.display = 'none';
          setStatus('', '');
          closeModal();
          showToast(
            `✅ បានបំពេញ ${res.filledCount}/${res.totalRows} ចម្លើយ` +
              (res.student && res.student !== '__CURRENT__' ? ` (${res.student})` : '') +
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

  // Resume cross-subject Auto-Fill automatically after routing to another subject's /paper-answers/ page
  async function checkPendingCrossPageFill() {
    const pending = consumePendingFill();
    if (!pending || !pending.scanResult) return;
    if (pending.targetPath && getExamBasePath() !== pending.targetPath) return;

    createUI();
    showToast(`⏳ កំពុងផ្ទុកមុខវិជ្ជា «${getSubjectLabel(pending.subjectId)}» ដើម្បីបំពេញ...`);
    // Wait up to 8 seconds for student list or answer rows to render on the target page
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      const ctx = getPageContext();
      if (ctx.isAnswerPage || ctx.studentRows.length > 0) {
        const res = await fillAnswersOnPage(pending.scanResult, pending.fillDate !== false);
        if (res.ok) {
          showToast(
            `✅ បានបំពេញ ${res.filledCount}/${res.totalRows} ចម្លើយ` +
              (res.student && res.student !== '__CURRENT__' ? ` (${res.student})` : '') +
              ` រួចរាល់! សូមពិនិត្យ រួចចុច «បញ្ជូន»`
          );
        } else {
          lastScanResult = pending.scanResult;
          await openModal();
          setStatus('error', '⚠️ ' + res.message);
        }
        return;
      }
    }
    lastScanResult = pending.scanResult;
    await openModal();
    setStatus('warn', '⚠️ ទំព័រមុខវិជ្ជាផ្ទុកយឺត — សូមជ្រើសឈ្មោះសិស្ស រួចចុច «✅ ៣. បំពេញចូលគេហទំព័រ»។');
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
    discoverSubjectLinksFromDom();
    const ctx = getPageContext();
    if (!ctx.isAnswerPage && ctx.rosterNames.length > 0) {
      saveRosterCache(ctx.rosterNames);
    }
  }

  function startUiWhenReady() {
    checkHashKeyImport();
    ensureMounted();
    checkPendingCrossPageFill();
    setInterval(ensureMounted, 2500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startUiWhenReady, { once: true });
  } else {
    startUiWhenReady();
  }
})();
