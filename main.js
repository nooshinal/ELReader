'use strict';

const obsidian = require('obsidian');
const { Plugin, ItemView, Notice, PluginSettingTab, Setting, MarkdownView } = obsidian;
const { StateField, StateEffect } = require('@codemirror/state');
const { Decoration, EditorView } = require('@codemirror/view');

const VIEW_TYPE_ELEVENREADER = 'elevenreader-bridge-view';
const BRIDGE_MSG_PREFIX = '__ER_BRIDGE__:';

const DEFAULT_SETTINGS = {
  elevenReaderUrl: 'https://elevenreader.io',
  defaultSpeed: 1.0,
  highlightMode: 'word-line', // 'word-line' | 'line' | 'off'
  autoScroll: true,
  lineHighlightColor: '#3b82f6',
  wordHighlightColor: '#facc15',
  favoriteVoices: 'Rachel, Adam, Bella, Antoni, Josh, Arnold, Sam',
  lastSelectedVoice: '',
  stripFrontmatter: true,
  stripCodeBlocks: false,
  stripMarkdownSyntax: true,
  showStatusBarControls: true,
  openInRightSplit: true
};

// ============================================================================
// TEXT NORMALIZATION & FUZZY MATCHING (PERSIAN / ARABIC / ENGLISH / LATEX)
// ============================================================================

const DIGIT_MAP = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  'ي': 'ی', 'ئ': 'ی', 'ك': 'ک', 'ة': 'ه'
};

const STOPWORDS = new Set([
  'و', 'در', 'به', 'از', 'که', 'این', 'را', 'با', 'است', 'برای', 'آن', 'یک', 'شود', 'شده',
  'می', 'بر', 'تا', 'هم', 'یا', 'اما', 'اگر', 'هر', 'نیز', 'بود', 'خود', 'ها', 'های',
  'the', 'of', 'and', 'to', 'in', 'a', 'is', 'for', 'on', 'with', 'as', 'by', 'at', 'an', 'be'
]);

const LATEX_CMD_SUBSTR_REGEX = /(?:frac|sum|prod|int|mathcal|mathbb|mathrm|mathbf|mathsf|mathtt|textbf|textit|text|sqrt|hat|tilde|bar|vec|dot|ddot|overline|underline|partial|nabla|infty|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|left|right|big|Big|bigg|Bigg|begin|end|aligned|align|matrix|pmatrix|bmatrix|cases|cdot|times|approx|neq|leq|geq|subset|supset|forall|exists|rightarrow|leftarrow|Rightarrow|Leftrightarrow|argmax|argmin|log|ln|exp|sin|cos|tan|det|dim|ker|rank)/i;

function unifyChars(str) {
  return String(str || '').replace(/[۰-۹٠-٩يئكة]/g, (ch) => DIGIT_MAP[ch] || ch);
}

function stripSsmlTags(str) {
  return String(str || '')
    .replace(/<break\b[^>]*\/?>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, ' ');
}

function isSsmlToken(wordStr) {
  const s = String(wordStr || '').trim();
  if (!s) return true;
  if (/^<[^>]*>$/.test(s)) return true;
  if (/^<break/i.test(s) || /^time=/i.test(s) || /\/>$/.test(s)) return true;
  return false;
}

function normalizeText(str) {
  return unifyChars(stripSsmlTags(str))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]/g, '')
    .replace(/[\u2018\u2019\u201A\u201B‘’]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForFuzzySearch(str) {
  return unifyChars(stripSsmlTags(str))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD\u064B-\u065F\u0670]/g, '')
    .replace(/[.,!?;:،؛؟«»"'\u2018-\u201F“”‘’()\[\]{}\-–—―…<>\/\\|_*~`@#$%^&+=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function cleanWordForMatch(w) {
  if (!w) return '';
  let s = String(w).trim();
  if (isSsmlToken(s)) return '';
  s = unifyChars(stripSsmlTags(s))
    .replace(/\\mu\b/g, 'μ')
    .replace(/\\beta\b/g, 'β')
    .replace(/\\alpha\b/g, 'α')
    .replace(/\\gamma\b/g, 'γ')
    .replace(/\\theta\b/g, 'θ')
    .replace(/\\sigma\b/g, 'σ')
    .replace(/\\lambda\b/g, 'λ')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD\u064B-\u065F\u0670]/g, '')
    .replace(/[.,!?;:،؛؟«»"'\u2018-\u201F“”‘’()\[\]{}\-–—―…<>\/\\|_*~`@#$%^&+=]/g, '')
    .trim()
    .toLowerCase();
  return s;
}

function isLikelyMathOrSymbolWord(cleanW, rawW = '') {
  if (!cleanW) return true;
  if (rawW && /[\${}^_=+<>|∑∫∏∂∇√∞∈∉⊂⊃⊆⊇∪∩∀∃±×÷≈≠≤≥→←↔⇒⇔−⋅∗]/.test(rawW)) return true;
  if (LATEX_CMD_SUBSTR_REGEX.test(cleanW) || (rawW && LATEX_CMD_SUBSTR_REGEX.test(rawW))) return true;
  if (cleanW.length === 1 && !/[آ-ی]/i.test(cleanW)) return true;
  if (/^[0-9+\-=*/^_()\[\]{}<>.,:;|\\]+$/.test(cleanW)) return true;
  if (/^[a-zα-ω0-9]{1,3}$/i.test(cleanW) && !/^(?:in|on|at|to|of|or|by|as|is|be|an|if|no|so|up|go|do|ai|ml|ui|ux|id|ip|os|db|js|py)$/i.test(cleanW)) {
    return true;
  }
  return false;
}

function wordsMatchStrict(cw, dw) {
  if (!cw || !dw) return false;
  if (cw === dw) return true;
  const minLen = Math.min(cw.length, dw.length);
  const maxLen = Math.max(cw.length, dw.length);
  if (minLen >= 5 && minLen / maxLen >= 0.72 && (cw.includes(dw) || dw.includes(cw))) {
    return true;
  }
  if (minLen >= 3 && maxLen >= 4 && (cw.startsWith(dw) || dw.startsWith(cw)) && minLen / maxLen >= 0.65) {
    return true;
  }
  return false;
}

function tokenizeWords(str) {
  const clean = normalizeText(str);
  if (!clean) return [];
  return clean.split(' ').filter((w) => w && !isSsmlToken(w));
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#3b82f6').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (isNaN(num)) return `rgba(59, 130, 246, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ============================================================================
// MARKDOWN CLEANER FOR ELEVENREADER
// ============================================================================

function cleanMarkdownForReading(rawText, settings) {
  let text = String(rawText || '');

  if (settings.stripFrontmatter) {
    text = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  }

  if (settings.stripCodeBlocks) {
    text = text.replace(/```[\s\S]*?```/g, '\n');
  } else {
    text = text.replace(/```[a-zA-Z0-9_-]*\r?\n?/g, '\n');
  }

  if (settings.stripMarkdownSyntax) {
    text = text
      .replace(/!\[\[[^\]]+\]\]/g, '')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '')
      .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/%%[\s\S]*?%%/g, '')
      .replace(/^\s*>\s*\[![^\]]+\]\s*/gm, '')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\s*([-*_]){3,}\s*$/gm, '');
  }

  return text
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ============================================================================
// NOTE LINE & WORD MATCHER (MAPS SPOKEN TEXT TO EXACT CODEMIRROR OFFSETS)
// ============================================================================

function indexNoteLines(noteText) {
  const lines = String(noteText || '').split('\n');
  const result = [];
  let offset = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const from = offset;
    const to = offset + raw.length;
    offset = to + 1;

    const clean = cleanMarkdownForReading(raw, {
      stripFrontmatter: false,
      stripCodeBlocks: false,
      stripMarkdownSyntax: true
    });
    const fuzzy = normalizeForFuzzySearch(clean);
    const pureWords = fuzzy
      .split(' ')
      .map(cleanWordForMatch)
      .filter((w) => w && !isLikelyMathOrSymbolWord(w));

    result.push({
      lineNum: i,
      from,
      to,
      raw,
      clean,
      fuzzy,
      pureWords
    });
  }
  return result;
}

function matchSpokenPositionInNote(noteText, activeSentence, activeWord, wordIndex, totalWords, hintLine = -1, scopeRange = null) {
  if (!noteText || (!activeSentence && !activeWord)) return null;

  const lines = indexNoteLines(noteText);
  if (lines.length === 0) return null;

  const candidateLines = scopeRange
    ? lines.filter((l) => l.to >= scopeRange.from && l.from <= scopeRange.to && l.fuzzy.length > 0)
    : lines.filter((l) => l.fuzzy.length > 0);

  if (candidateLines.length === 0) return null;

  const sFuzzy = normalizeForFuzzySearch(activeSentence || activeWord);
  const sPureWords = sFuzzy
    .split(' ')
    .map(cleanWordForMatch)
    .filter((w) => w && !isLikelyMathOrSymbolWord(w));
  const cleanActiveWord = cleanWordForMatch(activeWord || '');
  const probePrefix = sFuzzy.slice(0, Math.min(42, sFuzzy.length));

  function scoreLine(lineObj) {
    if (!lineObj.fuzzy) return -1e9;
    let sc = 0;

    if (
      probePrefix.length >= 6 &&
      (lineObj.fuzzy.includes(probePrefix) || sFuzzy.includes(lineObj.fuzzy.slice(0, Math.min(42, lineObj.fuzzy.length))))
    ) {
      sc += 75;
    }

    if (sPureWords.length > 0 && lineObj.pureWords.length > 0) {
      const lineSet = new Set(lineObj.pureWords);
      let hits = 0;
      let contentHits = 0;
      const checkCount = Math.min(26, sPureWords.length);
      for (let i = 0; i < checkCount; i++) {
        const w = sPureWords[i];
        if (lineSet.has(w)) {
          hits++;
          if (!STOPWORDS.has(w) && w.length >= 3) contentHits++;
        }
      }
      const ratio = hits / checkCount;
      if (ratio >= 0.35 || contentHits >= 2) {
        sc += ratio * 65 + contentHits * 5;
      }
    }

    if (cleanActiveWord && lineObj.pureWords.some((lw) => wordsMatchStrict(cleanActiveWord, lw))) {
      sc += 18;
    }

    return sc > 0 ? sc : -1e9;
  }

  let bestLine = null;
  let bestScore = -1e9;

  // Pass 1: Search local neighborhood around hintLine [-3 .. +8]
  if (hintLine >= 0) {
    for (const l of candidateLines) {
      if (l.lineNum < hintLine - 3 || l.lineNum > hintLine + 8) continue;
      const rawSc = scoreLine(l);
      if (rawSc < 0) continue;
      const sc = rawSc - Math.abs(l.lineNum - hintLine) * 2.2;
      if (sc > bestScore) {
        bestScore = sc;
        bestLine = l;
      }
    }
  }

  // Pass 2: Full-scope fallback if neighborhood didn't find a strong match
  if (bestScore < 48) {
    for (const l of candidateLines) {
      let sc = scoreLine(l);
      if (sc < 0) continue;
      if (hintLine >= 0) {
        sc -= Math.min(18, Math.abs(l.lineNum - hintLine) * 0.4);
      }
      if (sc > bestScore) {
        bestScore = sc;
        bestLine = l;
      }
    }
  }

  if (!bestLine || bestScore < 20) return null;

  // Locate exact word span inside bestLine.raw
  let wordFrom = -1;
  let wordTo = -1;

  if (cleanActiveWord) {
    const tokens = [];
    const regex = /\S+/g;
    let m;
    while ((m = regex.exec(bestLine.raw)) !== null) {
      const cleaned = cleanWordForMatch(m[0]);
      if (cleaned) {
        tokens.push({
          start: bestLine.from + m.index,
          end: bestLine.from + m.index + m[0].length,
          clean: cleaned
        });
      }
    }

    if (tokens.length > 0) {
      const ratio = totalWords > 0 && wordIndex >= 0 ? wordIndex / totalWords : 0;
      const approxIdx = Math.min(tokens.length - 1, Math.max(0, Math.floor(tokens.length * ratio)));
      let bestDist = Infinity;
      let chosen = null;

      for (let i = 0; i < tokens.length; i++) {
        if (wordsMatchStrict(cleanActiveWord, tokens[i].clean)) {
          const dist = Math.abs(i - approxIdx);
          if (dist < bestDist) {
            bestDist = dist;
            chosen = tokens[i];
          }
        }
      }

      if (chosen) {
        wordFrom = chosen.start;
        wordTo = chosen.end;
      }
    }
  }

  return {
    lineNum: bestLine.lineNum,
    lineFrom: bestLine.from,
    lineTo: bestLine.to,
    wordFrom,
    wordTo
  };
}

// ============================================================================
// CODEMIRROR 6 HIGHLIGHTING EXTENSION (ZERO DOM MUTATION)
// ============================================================================

const setErHighlightEffect = StateEffect.define();
const clearErHighlightEffect = StateEffect.define();

const erHighlightField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    decorations = decorations.map(tr.changes);

    for (const effect of tr.effects) {
      if (effect.is(clearErHighlightEffect)) {
        return Decoration.none;
      }
      if (effect.is(setErHighlightEffect)) {
        const val = effect.value;
        if (!val || val.mode === 'off') {
          return Decoration.none;
        }
        const docLen = tr.state.doc.length;
        const ranges = [];

        if (typeof val.lineFrom === 'number' && val.lineFrom >= 0 && val.lineFrom <= docLen) {
          const line = tr.state.doc.lineAt(val.lineFrom);
          ranges.push(Decoration.line({ class: 'er-cm-active-line' }).range(line.from));
        }

        if (
          val.mode === 'word-line' &&
          typeof val.wordFrom === 'number' &&
          typeof val.wordTo === 'number' &&
          val.wordFrom >= 0 &&
          val.wordTo > val.wordFrom &&
          val.wordTo <= docLen
        ) {
          ranges.push(Decoration.mark({ class: 'er-cm-active-word' }).range(val.wordFrom, val.wordTo));
        }

        return Decoration.set(ranges, true);
      }
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field)
});

// ============================================================================
// INJECTED WEBVIEW BRIDGE SCRIPT (RUNS INSIDE ELEVENREADER.IO)
// ============================================================================

function buildWebviewBridgeScript(initialSpeed = 1.0) {
  return `(function () {
  'use strict';
  if (window.__ER_OBSIDIAN_BRIDGE_V1__) {
    try { window.__ER_BRIDGE_API__.ping(); } catch (e) {}
    return;
  }
  window.__ER_OBSIDIAN_BRIDGE_V1__ = true;

  const PREFIX = ${JSON.stringify(BRIDGE_MSG_PREFIX)};
  function emit(type, data) {
    try {
      console.log(PREFIX + JSON.stringify(Object.assign({ type: type, updatedAt: Date.now() }, data || {})));
    } catch (e) {}
  }

  const DIGIT_MAP = {
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    'ي': 'ی', 'ئ': 'ی', 'ك': 'ک', 'ة': 'ه'
  };

  function unifyChars(str) {
    return String(str || '').replace(/[۰-۹٠-٩يئكة]/g, (ch) => DIGIT_MAP[ch] || ch);
  }
  function stripSsmlTags(str) {
    return String(str || '').replace(/<break\\b[^>]*\\/?>/gi, ' ').replace(/<\\/?[a-z][^>]*>/gi, ' ');
  }
  function isSsmlToken(w) {
    const s = String(w || '').trim();
    if (!s) return true;
    if (/^<[^>]*>$/.test(s)) return true;
    if (/^<break/i.test(s) || /^time=/i.test(s) || /\\/>$/.test(s)) return true;
    return false;
  }
  function normalizeText(str) {
    return unifyChars(stripSsmlTags(str))
      .replace(/[\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF\\u00AD]/g, '')
      .replace(/[\\u2018\\u2019\\u201A\\u201B‘’]/g, "'")
      .replace(/[\\u201C\\u201D\\u201E\\u201F“”]/g, '"')
      .replace(/\\s+/g, ' ')
      .trim();
  }
  function normalizeForFuzzySearch(str) {
    return unifyChars(stripSsmlTags(str))
      .replace(/[\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF\\u00AD\\u064B-\\u065F\\u0670]/g, '')
      .replace(/[.,!?;:،؛؟«»"'\\u2018-\\u201F“”‘’()\\[\\]{}\\-–—―…<>\\/\\\\|_*~\\\`@#$%^&+=]/g, ' ')
      .replace(/\\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  function cleanWordForMatch(w) {
    if (!w || isSsmlToken(w)) return '';
    return unifyChars(stripSsmlTags(w))
      .replace(/[\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF\\u00AD\\u064B-\\u065F\\u0670]/g, '')
      .replace(/[.,!?;:،؛؟«»"'\\u2018-\\u201F“”‘’()\\[\\]{}\\-–—―…<>\\/\\\\|_*~\\\`@#$%^&+=]/g, '')
      .trim()
      .toLowerCase();
  }
  function wordsMatchStrict(cw, dw) {
    if (!cw || !dw) return false;
    if (cw === dw) return true;
    const minLen = Math.min(cw.length, dw.length);
    const maxLen = Math.max(cw.length, dw.length);
    if (minLen >= 5 && minLen / maxLen >= 0.72 && (cw.includes(dw) || dw.includes(cw))) return true;
    if (minLen >= 3 && maxLen >= 4 && (cw.startsWith(dw) || dw.startsWith(cw)) && minLen / maxLen >= 0.65) return true;
    return false;
  }
  function tokenizeWords(str) {
    const clean = normalizeText(str);
    return clean ? clean.split(' ').filter((w) => w && !isSsmlToken(w)) : [];
  }

  // Runtime state
  const activeMediaElements = new Set();
  const activeBufferSources = new Set();
  const alignmentChunkCatalog = [];
  let chunkIdCounter = 0;
  let activeAlignmentChunk = null;
  let chunkStartMediaTimeSec = 0;
  let lastObservedMediaTimeSec = 0;
  let lastTickWallTimeMs = performance.now();
  let lastTrackTransitionWallMs = 0;
  let fallbackElapsedMs = 0;
  let desiredSpeed = ${Number(initialSpeed) || 1.0};
  let isApplyingSpeed = false;
  let seekGraceUntil = 0;
  let lastStateHash = '';
  let lastHighlightedBlockText = '';
  let lastHighlightedWordText = '';

  function getReaderContentRoot() {
    return (
      document.querySelector('main article') ||
      document.querySelector('article') ||
      document.querySelector('main') ||
      document.querySelector('[role="main"]') ||
      document.body
    );
  }

  function isIgnoredUiElement(el) {
    if (!el || el.nodeType !== 1) return true;
    return Boolean(
      el.closest('nav, header, footer, aside, [role="navigation"], [role="dialog"], [role="menu"], [role="toolbar"], button, a, svg')
    );
  }

  function findPlayPauseButton() {
    const explicit = document.querySelector(
      'button[aria-label*="Play" i], button[aria-label*="Pause" i], button[title*="Play" i], button[title*="Pause" i], button[data-testid*="play" i], button[data-testid*="pause" i], [role="button"][aria-label*="Play" i], [role="button"][aria-label*="Pause" i]'
    );
    if (explicit) return explicit;
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const b of buttons) {
      const rect = b.getBoundingClientRect();
      if (rect.top > window.innerHeight - 180 && rect.width >= 32 && rect.width <= 84 && Math.abs(rect.width - rect.height) <= 12) {
        if (b.querySelector('svg')) return b;
      }
    }
    return null;
  }

  function isElevenReaderPlaying() {
    for (const m of activeMediaElements) {
      if (!m.paused && !m.ended && m.readyState > 0) return true;
    }
    const btn = findPlayPauseButton();
    if (btn) {
      const label = (
        (btn.getAttribute('aria-label') || '') + ' ' +
        (btn.getAttribute('title') || '') + ' ' +
        (btn.getAttribute('data-testid') || '') + ' ' +
        (btn.textContent || '')
      ).toLowerCase();
      if (label.includes('pause') || label.includes('stop')) return true;
      if (label.includes('play')) return false;
    }
    return false;
  }

  function detectCurrentVoiceName() {
    const selectors = [
      'button[aria-label*="voice" i]',
      'button[data-testid*="voice" i]',
      '[aria-label*="narrator" i]',
      'footer button'
    ];
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const txt = normalizeText(el.textContent);
        if (txt && txt.length >= 2 && txt.length <= 36 && !/^(play|pause|speed|1\\.0x|next|prev)/i.test(txt)) {
          return txt;
        }
      }
    }
    return '';
  }

  function emitState(partial) {
    const merged = Object.assign({
      activeSentence: (activeAlignmentChunk && activeAlignmentChunk.text) || lastHighlightedBlockText || '',
      activeWord: lastHighlightedWordText || '',
      wordIndex: -1,
      totalWords: 0,
      isPlaying: isElevenReaderPlaying(),
      speed: desiredSpeed,
      voiceName: detectCurrentVoiceName()
    }, partial || {});

    const hash = [
      merged.chunkId || 0,
      merged.activeSentence,
      merged.activeWord,
      merged.wordIndex,
      merged.isPlaying,
      merged.speed,
      merged.voiceName
    ].join('|');

    if (hash === lastStateHash) return;
    lastStateHash = hash;
    emit('state', merged);
  }

  function getActivePlayingMediaElement() {
    document.querySelectorAll('audio, video').forEach((el) => registerMediaElement(el));
    for (const m of activeMediaElements) {
      if (!m.paused && !m.ended && m.readyState > 0) return m;
    }
    for (const m of activeMediaElements) {
      if (m.currentTime > 0 && !m.ended) return m;
    }
    return null;
  }

  function activateAlignmentChunk(chunkObj, mediaEl) {
    if (!chunkObj) return;
    activeAlignmentChunk = chunkObj;
    activeAlignmentChunk._activatedAt = performance.now();
    activeAlignmentChunk._lastPlayedMs = 0;
    const m = mediaEl || getActivePlayingMediaElement();
    if (m && m.currentTime > 0.4 && !m.ended) {
      chunkStartMediaTimeSec = m.currentTime;
    } else {
      chunkStartMediaTimeSec = 0;
    }
    lastObservedMediaTimeSec = m ? m.currentTime : 0;
    fallbackElapsedMs = 0;
    lastTickWallTimeMs = performance.now();
  }

  function onMediaTrackTransition(mediaEl) {
    const nowW = performance.now();
    chunkStartMediaTimeSec = 0;
    lastObservedMediaTimeSec = 0;
    fallbackElapsedMs = 0;
    lastTickWallTimeMs = nowW;
    if (nowW - lastTrackTransitionWallMs < 380) return;
    lastTrackTransitionWallMs = nowW;

    if (activeAlignmentChunk && alignmentChunkCatalog.length > 1) {
      const idx = alignmentChunkCatalog.indexOf(activeAlignmentChunk);
      if (idx >= 0 && idx + 1 < alignmentChunkCatalog.length) {
        const playedMs = activeAlignmentChunk._lastPlayedMs || 0;
        const sinceActivated = nowW - (activeAlignmentChunk._activatedAt || 0);
        if (playedMs > activeAlignmentChunk.durationMs * 0.55 && sinceActivated > 450) {
          activateAlignmentChunk(alignmentChunkCatalog[idx + 1], mediaEl);
          chunkStartMediaTimeSec = 0;
        }
      }
    }
  }

  function registerMediaElement(mediaEl) {
    if (!mediaEl || activeMediaElements.has(mediaEl)) return;
    activeMediaElements.add(mediaEl);
    try {
      isApplyingSpeed = true;
      mediaEl.playbackRate = desiredSpeed;
      isApplyingSpeed = false;
    } catch (e) {}

    mediaEl.addEventListener('play', () => {
      try {
        isApplyingSpeed = true;
        mediaEl.playbackRate = desiredSpeed;
        isApplyingSpeed = false;
      } catch (e) {}
      lastTickWallTimeMs = performance.now();
      emitState({ isPlaying: true });
    });
    mediaEl.addEventListener('pause', () => emitState({ isPlaying: false }));
    mediaEl.addEventListener('loadeddata', () => onMediaTrackTransition(mediaEl));
    mediaEl.addEventListener('ended', () => onMediaTrackTransition(mediaEl));
    mediaEl.addEventListener('ratechange', () => {
      if (!isApplyingSpeed && Math.abs(mediaEl.playbackRate - desiredSpeed) > 0.05) {
        try {
          isApplyingSpeed = true;
          mediaEl.playbackRate = desiredSpeed;
          isApplyingSpeed = false;
        } catch (e) {}
      }
    });
    mediaEl.addEventListener('timeupdate', () => tickPrecisionAlignmentSync(false));
  }

  const mediaProto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
  if (mediaProto) {
    const origPlay = mediaProto.play;
    mediaProto.play = function (...args) {
      registerMediaElement(this);
      return origPlay.apply(this, args);
    };
    try {
      const rateDesc = Object.getOwnPropertyDescriptor(mediaProto, 'playbackRate');
      if (rateDesc && rateDesc.set && rateDesc.get) {
        Object.defineProperty(mediaProto, 'playbackRate', {
          get() { return rateDesc.get.call(this); },
          set(val) {
            registerMediaElement(this);
            const targetRate = isApplyingSpeed ? val : (desiredSpeed || val);
            return rateDesc.set.call(this, targetRate);
          },
          configurable: true
        });
      }
    } catch (e) {}
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (AudioCtx && AudioCtx.prototype && AudioCtx.prototype.createBufferSource) {
    const origCreateBuf = AudioCtx.prototype.createBufferSource;
    AudioCtx.prototype.createBufferSource = function (...args) {
      const src = origCreateBuf.apply(this, args);
      try {
        if (src.playbackRate) src.playbackRate.value = desiredSpeed;
        activeBufferSources.add(src);
        src.addEventListener('ended', () => activeBufferSources.delete(src));
      } catch (e) {}
      return src;
    };
  }

  function parseAlignmentToWords(alignment) {
    let rawList = [];
    if (Array.isArray(alignment)) {
      rawList = alignment.map((item) => ({
        word: String(item.word || item.text || '').trim(),
        startMs: Math.round(Number(item.start || item.startTime || item.start_time || 0) * (item.start < 200 ? 1000 : 1)),
        endMs: Math.round(Number(item.end || item.endTime || item.end_time || 0) * (item.end < 200 ? 1000 : 1))
      }));
    } else {
      const chars = alignment.chars || alignment.characters || [];
      const rawStarts = alignment.charStartTimesMs || alignment.character_start_times_seconds || alignment.start_times || [];
      const rawDurations = alignment.charDurationsMs || alignment.character_durations_seconds || alignment.durations || [];
      if (!Array.isArray(chars) || chars.length === 0) return [];
      const isSeconds = alignment.character_start_times_seconds !== undefined ||
        (rawStarts.length > 0 && rawStarts[rawStarts.length - 1] < 120 && rawStarts.some((x) => x % 1 !== 0));

      let currentWord = '';
      let wordStartMs = 0;
      let wordEndMs = 0;
      for (let i = 0; i < chars.length; i++) {
        const ch = String(chars[i] || '');
        const startMs = (Number(rawStarts[i]) || 0) * (isSeconds ? 1000 : 1);
        const durMs = (Number(rawDurations[i]) || 60) * (isSeconds ? 1000 : 1);
        if (/\\s/.test(ch)) {
          if (currentWord.trim()) {
            rawList.push({ word: currentWord.trim(), startMs: Math.round(wordStartMs), endMs: Math.round(wordEndMs || startMs) });
            currentWord = '';
          }
        } else {
          if (!currentWord) wordStartMs = startMs;
          currentWord += ch;
          wordEndMs = startMs + durMs;
        }
      }
      if (currentWord.trim()) {
        rawList.push({ word: currentWord.trim(), startMs: Math.round(wordStartMs), endMs: Math.round(wordEndMs || wordStartMs + 200) });
      }
    }

    const cleaned = [];
    for (const item of rawList) {
      if (!item.word || isSsmlToken(item.word)) continue;
      const cleanW = cleanWordForMatch(item.word);
      if (!cleanW) continue;
      cleaned.push({
        word: item.word,
        cleanWord: cleanW,
        startMs: item.startMs,
        endMs: Math.max(item.startMs + 20, item.endMs),
        wordIndex: cleaned.length
      });
    }
    return cleaned;
  }

  function processParsedStreamObject(obj) {
    if (!obj || typeof obj !== 'object') return;
    const alignment =
      obj.alignment ||
      obj.normalizedAlignment ||
      obj.normalized_alignment ||
      obj.word_alignments ||
      (obj.chunk && (obj.chunk.alignment || obj.chunk.normalizedAlignment)) ||
      (obj.data && (obj.data.alignment || obj.data.normalizedAlignment));

    if (!alignment) return;
    const parsedWords = parseAlignmentToWords(alignment);
    if (parsedWords.length < 2) return;

    const chars = alignment.chars || alignment.characters || [];
    let chunkText = Array.isArray(chars) && chars.length > 0 ? chars.join('') : parsedWords.map((w) => w.word).join(' ');
    if (!chunkText && typeof obj.text === 'string' && obj.text.length < 2500) chunkText = obj.text;
    const cleanChunkText = normalizeText(chunkText);
    if (cleanChunkText.length < 2) return;

    const durationMs = parsedWords[parsedWords.length - 1].endMs || 0;
    const newChunk = { id: ++chunkIdCounter, text: cleanChunkText, words: parsedWords, durationMs, _lastPlayedMs: 0 };

    let mergedInPlace = false;
    for (let i = alignmentChunkCatalog.length - 1; i >= 0; i--) {
      const prev = alignmentChunkCatalog[i];
      if (prev.text === cleanChunkText && Math.abs(prev.durationMs - durationMs) < 500) {
        alignmentChunkCatalog[i] = newChunk;
        mergedInPlace = true;
        break;
      }
      if (prev.text.length >= 12 && cleanChunkText.length > prev.text.length && cleanChunkText.includes(prev.text)) {
        prev.text = cleanChunkText;
        prev.words = parsedWords;
        prev.durationMs = durationMs;
        prev.id = ++chunkIdCounter;
        mergedInPlace = true;
        if (activeAlignmentChunk === prev) tickPrecisionAlignmentSync(true);
        break;
      }
    }
    if (!mergedInPlace) alignmentChunkCatalog.push(newChunk);

    const isDuringUserSeek = Date.now() < seekGraceUntil;
    const m = getActivePlayingMediaElement();
    const currentPlayedMs = activeAlignmentChunk ? activeAlignmentChunk._lastPlayedMs || 0 : 0;
    const isCurrentStillPlaying = activeAlignmentChunk && !isDuringUserSeek && isElevenReaderPlaying() && currentPlayedMs < activeAlignmentChunk.durationMs - 250;

    if (!isCurrentStillPlaying && !mergedInPlace) {
      seekGraceUntil = 0;
      activateAlignmentChunk(newChunk, m);
      tickPrecisionAlignmentSync(true);
    }
  }

  function parseSingleStreamLine(line) {
    const trimmed = (line || '').replace(/^data:\\s*/, '').trim();
    if (!trimmed || !trimmed.startsWith('{')) return;
    try { processParsedStreamObject(JSON.parse(trimmed)); } catch (e) {}
  }

  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = async function (...args) {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      const isTts = url.includes('/stream') || url.includes('/tts') || url.includes('/text-to-speech') || url.includes('/alignment');
      const response = await origFetch.apply(this, args);
      try {
        const ct = ((response.headers && response.headers.get('content-type')) || '').toLowerCase();
        if (isTts || ct.includes('event-stream') || ct.includes('ndjson')) {
          const clone = response.clone();
          if (clone.body && typeof clone.body.getReader === 'function') {
            (async () => {
              const reader = clone.body.getReader();
              const decoder = new TextDecoder();
              let buf = '';
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value) {
                    buf += decoder.decode(value, { stream: true });
                    const lines = buf.split('\\n');
                    buf = lines.pop() || '';
                    for (const l of lines) parseSingleStreamLine(l);
                  }
                }
                if (buf.trim()) parseSingleStreamLine(buf);
              } catch (e) {}
            })();
          } else {
            clone.text().then((txt) => {
              for (const l of String(txt || '').split('\\n')) parseSingleStreamLine(l);
            }).catch(() => {});
          }
        }
      } catch (e) {}
      return response;
    };
  }

  const OrigWS = window.WebSocket;
  if (OrigWS) {
    window.WebSocket = function (...args) {
      const ws = new OrigWS(...args);
      ws.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string' && ev.data.startsWith('{')) {
          try { processParsedStreamObject(JSON.parse(ev.data)); } catch (e) {}
        }
      });
      return ws;
    };
    window.WebSocket.prototype = OrigWS.prototype;
    Object.assign(window.WebSocket, OrigWS);
  }

  function tickPrecisionAlignmentSync(force) {
    const nowWall = performance.now();
    const dtWall = Math.max(0, Math.min(1250, nowWall - lastTickWallTimeMs));
    lastTickWallTimeMs = nowWall;
    if (!force && Date.now() < seekGraceUntil) return;
    if (!activeAlignmentChunk || !activeAlignmentChunk.words || activeAlignmentChunk.words.length === 0) return;

    const playing = isElevenReaderPlaying();
    if (!playing && !force) return;

    const m = getActivePlayingMediaElement();
    let curMs = 0;
    if (m && !m.paused && m.currentTime > 0) {
      if (m.currentTime < lastObservedMediaTimeSec - 1.0 && m.currentTime < 1.5) {
        onMediaTrackTransition(m);
      }
      lastObservedMediaTimeSec = m.currentTime;
      curMs = Math.max(0, m.currentTime - chunkStartMediaTimeSec) * 1000;
    } else if (playing) {
      fallbackElapsedMs += dtWall * desiredSpeed;
      curMs = fallbackElapsedMs;
    } else {
      curMs = activeAlignmentChunk._lastPlayedMs || 0;
    }

    activeAlignmentChunk._lastPlayedMs = curMs;
    if (curMs > activeAlignmentChunk.durationMs + 350 && alignmentChunkCatalog.length > 1) {
      const idx = alignmentChunkCatalog.indexOf(activeAlignmentChunk);
      if (idx >= 0 && idx + 1 < alignmentChunkCatalog.length) {
        activateAlignmentChunk(alignmentChunkCatalog[idx + 1], m);
        curMs = 0;
      }
    }

    const words = activeAlignmentChunk.words;
    let matched = words[0];
    for (let i = 0; i < words.length; i++) {
      if (curMs + 35 >= words[i].startMs) matched = words[i];
      else break;
    }

    if (matched) {
      lastHighlightedBlockText = activeAlignmentChunk.text;
      lastHighlightedWordText = matched.word;
      emitState({
        source: 'media-time',
        chunkId: activeAlignmentChunk.id,
        activeSentence: activeAlignmentChunk.text,
        activeWord: matched.word,
        wordIndex: matched.wordIndex,
        totalWords: words.length,
        isPlaying: playing
      });
    }
  }
  setInterval(() => tickPrecisionAlignmentSync(false), 60);

  function findReaderParagraphContainer(el) {
    let cur = el && el.nodeType === 1 ? el : el && el.parentElement;
    while (cur && cur !== document.body) {
      if (['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote'].includes(cur.tagName.toLowerCase())) return cur;
      cur = cur.parentElement;
    }
    return el && el.parentElement ? el.parentElement : el;
  }

  function inspectDomHighlights() {
    document.querySelectorAll('audio, video').forEach((el) => registerMediaElement(el));
    if (Date.now() < seekGraceUntil || !isElevenReaderPlaying()) return;
    if (activeAlignmentChunk && activeAlignmentChunk.words && activeAlignmentChunk.words.length > 0 && (activeAlignmentChunk._lastPlayedMs || 0) < activeAlignmentChunk.durationMs) {
      return;
    }

    let detectedWord = '';
    let detectedSentence = '';
    let blockEl = null;

    try {
      if (window.CSS && window.CSS.highlights && window.CSS.highlights.size > 0) {
        for (const [, hlObj] of window.CSS.highlights.entries()) {
          if (!hlObj || !hlObj.size) continue;
          for (const range of hlObj) {
            if (!range || range.collapsed) continue;
            const rt = normalizeText(range.toString());
            if (!rt) continue;
            const c = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
            if (rt.split(' ').length <= 2 && rt.length <= 32) {
              detectedWord = rt;
              blockEl = findReaderParagraphContainer(c);
            } else if (rt.length > 3) {
              detectedSentence = rt;
              if (!blockEl) blockEl = findReaderParagraphContainer(c);
            }
          }
        }
      }
    } catch (e) {}

    if (!detectedWord && !detectedSentence) {
      const root = getReaderContentRoot();
      const cand = root && root.querySelector('[data-active="true"], [data-highlighted="true"], [data-current="true"], [aria-current="true"], span[class*="active-word"], span[class*="current-word"]');
      if (cand && !isIgnoredUiElement(cand)) {
        const t = normalizeText(cand.textContent);
        if (t && t.split(' ').length <= 2) {
          detectedWord = t;
          blockEl = findReaderParagraphContainer(cand);
        } else if (t) {
          detectedSentence = t;
          blockEl = cand;
        }
      }
    }

    if (detectedWord || detectedSentence) {
      const activeSentence = detectedSentence || normalizeText(blockEl ? blockEl.textContent : detectedWord);
      const activeWord = detectedWord;
      if (!activeSentence || activeSentence.length < 2) return;

      const sWords = tokenizeWords(activeSentence).map(cleanWordForMatch);
      const wIdx = activeWord ? sWords.indexOf(cleanWordForMatch(activeWord)) : -1;

      if (activeSentence !== lastHighlightedBlockText || activeWord !== lastHighlightedWordText) {
        lastHighlightedBlockText = activeSentence;
        lastHighlightedWordText = activeWord;
        emitState({
          source: 'dom',
          activeSentence,
          activeWord,
          wordIndex: wIdx,
          totalWords: sWords.length,
          isPlaying: true
        });
      }
    }
  }

  const domObs = new MutationObserver(() => inspectDomHighlights());
  if (document.body) {
    domObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'data-active', 'data-highlighted', 'data-current', 'aria-current'] });
  }
  setInterval(inspectDomHighlights, 220);

  function dispatchRealisticClick(el, customX, customY) {
    if (!el) return;
    try { el.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (e) {}
    const rect = el.getBoundingClientRect();
    const cx = typeof customX === 'number' ? customX : rect.left + rect.width / 2;
    const cy = typeof customY === 'number' ? customY : rect.top + rect.height / 2;
    const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
    ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => {
      try {
        const Cls = t.startsWith('pointer') ? PointerEvent : MouseEvent;
        el.dispatchEvent(new Cls(t, init));
      } catch (e) {}
    });
  }

  function clickWordInContainer(containerEl, clickedWord, wordRatio) {
    const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT, null);
    const wordRanges = [];
    let n;
    while ((n = walker.nextNode())) {
      const val = n.nodeValue || '';
      const re = /\\S+/g;
      let m;
      while ((m = re.exec(val)) !== null) {
        wordRanges.push({ node: n, start: m.index, end: m.index + m[0].length, clean: cleanWordForMatch(m[0]) });
      }
    }
    if (wordRanges.length === 0) return false;
    const approx = Math.min(wordRanges.length - 1, Math.max(0, Math.floor(wordRanges.length * (wordRatio || 0))));
    let chosen = wordRanges[approx] || wordRanges[0];
    if (clickedWord) {
      let bestDist = Infinity;
      for (let i = 0; i < wordRanges.length; i++) {
        if (wordsMatchStrict(clickedWord, wordRanges[i].clean)) {
          const d = Math.abs(i - approx);
          if (d < bestDist) { bestDist = d; chosen = wordRanges[i]; }
        }
      }
    }
    try {
      const range = document.createRange();
      range.setStart(chosen.node, chosen.start);
      range.setEnd(chosen.node, chosen.end);
      const rect = range.getBoundingClientRect();
      const targetEl = chosen.node.parentElement || containerEl;
      if (rect && rect.width > 0 && rect.height > 0) {
        dispatchRealisticClick(targetEl, rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else {
        dispatchRealisticClick(targetEl);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function setNativeInputValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value');
    if (setter && setter.set) setter.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  window.__ER_BRIDGE_API__ = {
    ping() {
      emit('ready', { url: location.href, voiceName: detectCurrentVoiceName(), isPlaying: isElevenReaderPlaying(), speed: desiredSpeed });
      return true;
    },

    togglePlay() {
      const btn = findPlayPauseButton();
      if (btn) dispatchRealisticClick(btn);
      else {
        document.querySelectorAll('audio, video').forEach((el) => registerMediaElement(el));
        activeMediaElements.forEach((m) => (m.paused ? m.play().catch(() => {}) : m.pause()));
      }
      setTimeout(() => emitState({ isPlaying: isElevenReaderPlaying() }), 150);
    },

    stop() {
      document.querySelectorAll('audio, video').forEach((el) => registerMediaElement(el));
      if (isElevenReaderPlaying()) {
        const btn = findPlayPauseButton();
        if (btn) dispatchRealisticClick(btn);
      }
      activeMediaElements.forEach((m) => {
        try { m.pause(); m.currentTime = 0; } catch (e) {}
      });
      activeAlignmentChunk = null;
      lastHighlightedBlockText = '';
      lastHighlightedWordText = '';
      emit('stopped', { isPlaying: false });
    },

    setSpeed(newSpeed) {
      desiredSpeed = Math.max(0.5, Math.min(3.0, Number(newSpeed) || 1.0));
      isApplyingSpeed = true;
      document.querySelectorAll('audio, video').forEach((el) => registerMediaElement(el));
      activeMediaElements.forEach((m) => { try { m.playbackRate = desiredSpeed; } catch (e) {} });
      activeBufferSources.forEach((s) => { try { if (s.playbackRate) s.playbackRate.value = desiredSpeed; } catch (e) {} });
      isApplyingSpeed = false;
      emitState({ speed: desiredSpeed });
    },

    seekRelative(deltaSec) {
      const d = Number(deltaSec) || 0;
      document.querySelectorAll('audio, video').forEach((el) => registerMediaElement(el));
      let done = false;
      activeMediaElements.forEach((m) => {
        if (m.duration && isFinite(m.duration) && m.duration > 1) {
          m.currentTime = Math.max(0, Math.min(m.duration, m.currentTime + d));
          done = true;
        }
      });
      if (!done) {
        const kw = d > 0 ? ['forward', 'next', '15', '10', '30'] : ['back', 'rewind', 'prev', '15', '10'];
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
        for (const b of btns) {
          const lbl = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).toLowerCase();
          if (kw.some((k) => lbl.includes(k))) { dispatchRealisticClick(b); break; }
        }
      }
      setTimeout(() => tickPrecisionAlignmentSync(true), 100);
    },

    jumpToText(cmd) {
      const blockText = normalizeText((cmd && cmd.blockText) || '');
      const clickedWord = cleanWordForMatch((cmd && cmd.clickedWord) || '');
      const wordRatio = typeof (cmd && cmd.wordRatio) === 'number' ? cmd.wordRatio : 0;
      if (!blockText) return false;

      seekGraceUntil = Date.now() + 1400;
      const root = getReaderContentRoot();
      if (!root) return false;

      const candidates = Array.from(root.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, [data-paragraph], [data-block], div')).filter((el) => {
        if (isIgnoredUiElement(el)) return false;
        const t = normalizeText(el.textContent);
        if (t.length < 2 || t.length > 3500) return false;
        if (el.tagName === 'DIV' && el.querySelectorAll('p, li, blockquote').length > 1) return false;
        return true;
      });

      const targetFuzzy = normalizeForFuzzySearch(blockText);
      const targetTokens = targetFuzzy.split(' ').filter((w) => w.length >= 2);
      const probe = targetFuzzy.slice(0, Math.min(48, targetFuzzy.length));

      let bestEl = null;
      let bestScore = 0;

      for (const el of candidates) {
        const elFuzzy = normalizeForFuzzySearch(el.textContent);
        if (!elFuzzy) continue;
        let sc = 0;
        if (probe.length >= 5 && elFuzzy.includes(probe)) sc += 75;
        const elSet = new Set(elFuzzy.split(' '));
        if (clickedWord && elSet.has(clickedWord)) sc += 20;
        if (targetTokens.length > 0) {
          let hits = 0;
          const checkN = Math.min(24, targetTokens.length);
          for (let i = 0; i < checkN; i++) {
            if (elSet.has(targetTokens[i])) hits++;
          }
          sc += (hits / checkN) * 60;
        }
        if (sc > bestScore) { bestScore = sc; bestEl = el; }
      }

      if (!bestEl || bestScore < 20) return false;
      if (!clickWordInContainer(bestEl, clickedWord, wordRatio)) {
        dispatchRealisticClick(bestEl);
      }
      setTimeout(() => {
        if (!isElevenReaderPlaying()) {
          const btn = findPlayPauseButton();
          if (btn) dispatchRealisticClick(btn);
        }
      }, 200);
      return true;
    },

    getVoices() {
      const voices = new Set();
      const cur = detectCurrentVoiceName();
      if (cur) voices.add(cur);
      const items = document.querySelectorAll('[data-testid*="voice" i], [role="option"], [role="listbox"] button, [class*="voice" i]');
      for (const item of items) {
        const txt = normalizeText(item.textContent);
        if (txt && txt.length >= 2 && txt.length <= 36 && txt.split(' ').length <= 4) {
          voices.add(txt);
        }
      }
      const list = Array.from(voices);
      emit('voices', { voices: list, currentVoice: cur });
      return list;
    },

    selectVoice(voiceName) {
      if (!voiceName) return false;
      const target = voiceName.toLowerCase().trim();

      function tryClickVoiceItem() {
        const candidates = Array.from(document.querySelectorAll('button, [role="option"], [role="menuitem"], li, div[role="button"]'));
        for (const el of candidates) {
          const txt = normalizeText(el.textContent).toLowerCase();
          if (txt && (txt === target || txt.startsWith(target + ' ') || (txt.includes(target) && txt.length < target.length + 24))) {
            dispatchRealisticClick(el);
            setTimeout(() => emitState({ voiceName }), 250);
            return true;
          }
        }
        return false;
      }

      if (tryClickVoiceItem()) return true;

      const voiceBtn = document.querySelector('button[aria-label*="voice" i], button[data-testid*="voice" i], button[title*="voice" i]');
      if (voiceBtn) {
        dispatchRealisticClick(voiceBtn);
        setTimeout(() => {
          const searchInput = document.querySelector('input[placeholder*="voice" i], input[placeholder*="search" i], input[type="search"]');
          if (searchInput) {
            setNativeInputValue(searchInput, voiceName);
            setTimeout(tryClickVoiceItem, 300);
          } else {
            tryClickVoiceItem();
          }
        }, 350);
        return true;
      }
      return false;
    },

    pasteTextIntoReader(text, title) {
      function fillVisibleInput() {
        const textarea = document.querySelector('textarea');
        if (textarea && textarea.offsetParent !== null) {
          setNativeInputValue(textarea, text);
          const titleInput = document.querySelector('input[placeholder*="title" i], input[name="title"]');
          if (titleInput && title) setNativeInputValue(titleInput, title);
          return true;
        }
        const editable = document.querySelector('[contenteditable="true"]');
        if (editable && editable.offsetParent !== null) {
          editable.focus();
          editable.textContent = text;
          editable.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        return false;
      }

      if (fillVisibleInput()) return { pasted: true };

      const btns = Array.from(document.querySelectorAll('button, [role="button"], a'));
      for (const b of btns) {
        const lbl = ((b.getAttribute('aria-label') || '') + ' ' + normalizeText(b.textContent)).toLowerCase();
        if (lbl.includes('paste text') || lbl.includes('write text') || lbl === 'write' || lbl === 'paste') {
          dispatchRealisticClick(b);
          return { pasted: false, openedDialog: true };
        }
      }
      return { pasted: false, openedDialog: false };
    }
  };

  emit('ready', { url: location.href, voiceName: detectCurrentVoiceName(), isPlaying: isElevenReaderPlaying(), speed: desiredSpeed });
})();`;
}

// ============================================================================
// ELEVENREADER SIDEBAR / PANE VIEW
// ============================================================================

class ElevenReaderView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.webviewEl = null;
    this.isBridgeReady = false;
    this.ui = {};
  }

  getViewType() {
    return VIEW_TYPE_ELEVENREADER;
  }

  getDisplayText() {
    return 'ElevenReader Bridge';
  }

  getIcon() {
    return 'headphones';
  }

  async onOpen() {
    const container = this.containerEl.children[1];
    container.empty();
    container.addClass('er-view-root');

    const panel = container.createDiv({ cls: 'er-controls-panel' });

    // Row 1: Playback Controls
    const rowPlayback = panel.createDiv({ cls: 'er-controls-row' });

    this.ui.btnPrev = rowPlayback.createEl('button', { cls: 'er-btn er-btn-icon', text: '⏮', attr: { title: 'Previous paragraph' } });
    this.ui.btnRw = rowPlayback.createEl('button', { cls: 'er-btn er-btn-icon', text: '⏪', attr: { title: 'Rewind 10s' } });
    this.ui.btnPlay = rowPlayback.createEl('button', { cls: 'er-btn er-btn-primary', text: '▶ Play', attr: { title: 'Play / Pause' } });
    this.ui.btnStop = rowPlayback.createEl('button', { cls: 'er-btn er-btn-danger', text: '⏹ Stop', attr: { title: 'Stop & Clear Highlight' } });
    this.ui.btnFf = rowPlayback.createEl('button', { cls: 'er-btn er-btn-icon', text: '⏩', attr: { title: 'Forward 10s' } });
    this.ui.btnNext = rowPlayback.createEl('button', { cls: 'er-btn er-btn-icon', text: '⏭', attr: { title: 'Next paragraph' } });

    // Row 2: Read Scope Controls
    const rowScope = panel.createDiv({ cls: 'er-controls-row' });

    this.ui.btnReadNote = rowScope.createEl('button', { cls: 'er-btn', text: '📄 Full Note', attr: { title: 'Send active note to ElevenReader' } });
    this.ui.btnReadSelection = rowScope.createEl('button', { cls: 'er-btn', text: '✂️ Selection', attr: { title: 'Read selected text only' } });
    this.ui.btnReadCursor = rowScope.createEl('button', { cls: 'er-btn', text: '📍 From Cursor', attr: { title: 'Read from cursor position to end of note' } });
    this.ui.btnJumpCursor = rowScope.createEl('button', { cls: 'er-btn', text: '🎯 Jump to Cursor', attr: { title: 'Jump already-loaded ElevenReader document to cursor word' } });

    // Row 3: Voice & Speed Controls
    const rowVoiceSpeed = panel.createDiv({ cls: 'er-controls-row er-space-between' });

    const voiceGroup = rowVoiceSpeed.createDiv({ cls: 'er-controls-row' });
    this.ui.voiceSelect = voiceGroup.createEl('select', { cls: 'er-select', attr: { title: 'Select ElevenReader voice' } });
    this.ui.btnRefreshVoices = voiceGroup.createEl('button', { cls: 'er-btn er-btn-icon', text: '⟳', attr: { title: 'Refresh voices from ElevenReader' } });

    const speedWrap = rowVoiceSpeed.createDiv({ cls: 'er-speed-wrap' });
    speedWrap.createSpan({ text: 'Speed' });
    this.ui.speedSlider = speedWrap.createEl('input', {
      cls: 'er-speed-slider',
      attr: { type: 'range', min: '0.5', max: '3.0', step: '0.05', value: String(this.plugin.settings.defaultSpeed) }
    });
    this.ui.speedBadge = speedWrap.createSpan({ cls: 'er-speed-badge', text: `${Number(this.plugin.settings.defaultSpeed).toFixed(2).replace(/\.00$/, '.0')}x` });

    // Row 4: Highlight Mode, Auto-Scroll & Webview Nav
    const rowTools = panel.createDiv({ cls: 'er-controls-row er-space-between' });

    const hlGroup = rowTools.createDiv({ cls: 'er-controls-row' });
    this.ui.btnHighlightMode = hlGroup.createEl('button', { cls: 'er-btn er-btn-active', text: this.getHighlightModeLabel() });
    this.ui.btnAutoScroll = hlGroup.createEl('button', {
      cls: this.plugin.settings.autoScroll ? 'er-btn er-btn-active' : 'er-btn',
      text: this.plugin.settings.autoScroll ? 'Auto-Scroll: On' : 'Auto-Scroll: Off'
    });

    const navGroup = rowTools.createDiv({ cls: 'er-controls-row' });
    this.ui.btnReinject = navGroup.createEl('button', { cls: 'er-btn', text: '↻ Bridge', attr: { title: 'Re-inject sync bridge into ElevenReader' } });
    this.ui.btnHome = navGroup.createEl('button', { cls: 'er-btn er-btn-icon', text: '🏠', attr: { title: 'ElevenReader Home' } });
    this.ui.btnReload = navGroup.createEl('button', { cls: 'er-btn er-btn-icon', text: '🔄', attr: { title: 'Reload ElevenReader page' } });

    // Row 5: Status line
    const statusRow = panel.createDiv({ cls: 'er-status-bar-line' });
    this.ui.statusDot = statusRow.createSpan({ cls: 'er-status-dot' });
    this.ui.statusText = statusRow.createSpan({ cls: 'er-status-text', text: 'Sign in to ElevenReader Ultra below…' });

    this.populateVoiceDropdown([]);

    // Webview Container
    const webviewWrap = container.createDiv({ cls: 'er-webview-wrap' });
    const webview = document.createElement('webview');
    webview.className = 'er-webview';
    webview.setAttribute('src', this.plugin.settings.elevenReaderUrl || 'https://elevenreader.io');
    webview.setAttribute('partition', 'persist:elevenreader');
    webview.setAttribute('allowpopups', 'true');
    webviewWrap.appendChild(webview);
    this.webviewEl = webview;

    webview.addEventListener('dom-ready', () => {
      this.injectBridgeScript();
    });

    webview.addEventListener('did-navigate-in-page', () => {
      this.injectBridgeScript();
    });

    webview.addEventListener('console-message', (ev) => {
      const msg = ev && ev.message ? String(ev.message) : '';
      if (!msg.startsWith(BRIDGE_MSG_PREFIX)) return;
      try {
        const payload = JSON.parse(msg.slice(BRIDGE_MSG_PREFIX.length));
        this.plugin.handleBridgeMessage(payload);
      } catch (e) {}
    });

    this.ui.btnPlay.addEventListener('click', () => this.plugin.togglePlay());
    this.ui.btnStop.addEventListener('click', () => this.plugin.stopPlayback());
    this.ui.btnRw.addEventListener('click', () => this.plugin.seekRelative(-10));
    this.ui.btnFf.addEventListener('click', () => this.plugin.seekRelative(10));
    this.ui.btnPrev.addEventListener('click', () => this.plugin.jumpRelativeParagraph(-1));
    this.ui.btnNext.addEventListener('click', () => this.plugin.jumpRelativeParagraph(1));

    this.ui.btnReadNote.addEventListener('click', () => this.plugin.readActiveNote('full'));
    this.ui.btnReadSelection.addEventListener('click', () => this.plugin.readActiveNote('selection'));
    this.ui.btnReadCursor.addEventListener('click', () => this.plugin.readActiveNote('cursor'));
    this.ui.btnJumpCursor.addEventListener('click', () => this.plugin.jumpToCursorInActiveNote());

    this.ui.speedSlider.addEventListener('input', () => {
      const val = parseFloat(this.ui.speedSlider.value) || 1.0;
      this.ui.speedBadge.setText(`${val.toFixed(2).replace(/0$/, '')}x`);
    });
    this.ui.speedSlider.addEventListener('change', () => {
      const val = parseFloat(this.ui.speedSlider.value) || 1.0;
      this.plugin.setSpeed(val);
    });

    this.ui.voiceSelect.addEventListener('change', () => {
      const voice = this.ui.voiceSelect.value;
      if (voice) this.plugin.selectVoice(voice);
    });

    this.ui.btnRefreshVoices.addEventListener('click', () => this.plugin.refreshVoices());
    this.ui.btnHighlightMode.addEventListener('click', () => this.plugin.cycleHighlightMode());
    this.ui.btnAutoScroll.addEventListener('click', () => this.plugin.toggleAutoScroll());

    this.ui.btnReinject.addEventListener('click', () => {
      this.injectBridgeScript();
      new Notice('ElevenReader sync bridge re-injected.');
    });

    this.ui.btnHome.addEventListener('click', () => {
      if (this.webviewEl) this.webviewEl.loadURL(this.plugin.settings.elevenReaderUrl || 'https://elevenreader.io');
    });

    this.ui.btnReload.addEventListener('click', () => {
      if (this.webviewEl) this.webviewEl.reload();
    });
  }

  async onClose() {
    this.webviewEl = null;
    this.isBridgeReady = false;
  }

  getHighlightModeLabel() {
    const m = this.plugin.settings.highlightMode;
    if (m === 'word-line') return 'HL: Word + Line';
    if (m === 'line') return 'HL: Line Only';
    return 'HL: Off';
  }

  refreshControlsUI() {
    if (!this.ui.btnPlay) return;
    this.ui.btnPlay.setText(this.plugin.isPlaying ? '⏸ Pause' : '▶ Play');
    this.ui.btnHighlightMode.setText(this.getHighlightModeLabel());
    this.ui.btnHighlightMode.toggleClass('er-btn-active', this.plugin.settings.highlightMode !== 'off');
    this.ui.btnAutoScroll.setText(this.plugin.settings.autoScroll ? 'Auto-Scroll: On' : 'Auto-Scroll: Off');
    this.ui.btnAutoScroll.toggleClass('er-btn-active', this.plugin.settings.autoScroll);
    this.ui.speedSlider.value = String(this.plugin.currentSpeed);
    this.ui.speedBadge.setText(`${Number(this.plugin.currentSpeed).toFixed(2).replace(/0$/, '')}x`);

    this.ui.statusDot.removeClass('connected', 'playing');
    if (this.plugin.isPlaying) this.ui.statusDot.addClass('playing');
    else if (this.isBridgeReady) this.ui.statusDot.addClass('connected');
  }

  setStatusText(text) {
    if (this.ui.statusText) this.ui.statusText.setText(text);
  }

  populateVoiceDropdown(detectedVoices = [], currentVoice = '') {
    if (!this.ui.voiceSelect) return;
    const favs = String(this.plugin.settings.favoriteVoices || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const combined = Array.from(new Set([...(currentVoice ? [currentVoice] : []), ...detectedVoices, ...favs]));
    const select = this.ui.voiceSelect;
    const prev = currentVoice || select.value || this.plugin.settings.lastSelectedVoice || '';
    select.empty();

    const placeholder = select.createEl('option', { value: '', text: combined.length > 0 ? 'Voice: Select…' : 'Voice: Refresh ⟳' });
    if (!prev) placeholder.selected = true;

    for (const v of combined) {
      const opt = select.createEl('option', { value: v, text: v });
      if (v.toLowerCase() === prev.toLowerCase()) opt.selected = true;
    }
  }

  async injectBridgeScript() {
    if (!this.webviewEl) return;
    try {
      await this.webviewEl.executeJavaScript(buildWebviewBridgeScript(this.plugin.currentSpeed));
      this.isBridgeReady = true;
      this.refreshControlsUI();
    } catch (e) {}
  }

  async runInWebview(jsExpression) {
    if (!this.webviewEl) return null;
    try {
      return await this.webviewEl.executeJavaScript(jsExpression);
    } catch (e) {
      return null;
    }
  }
}

// ============================================================================
// MAIN OBSIDIAN PLUGIN
// ============================================================================

class ElevenReaderBridgePlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.isPlaying = false;
    this.currentSpeed = this.settings.defaultSpeed || 1.0;
    this.lastMarkdownView = null;
    this.currentHintLine = -1;
    this.activeScopeRange = null;
    this.lastAutoScrollAt = 0;
    this.statusBarEls = null;

    this.applyHighlightCssVariables();
    this.registerEditorExtension(erHighlightField);
    this.registerView(VIEW_TYPE_ELEVENREADER, (leaf) => new ElevenReaderView(leaf, this));

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        if (leaf && leaf.view instanceof MarkdownView) {
          this.lastMarkdownView = leaf.view;
        }
      })
    );

    const initialMd = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (initialMd) this.lastMarkdownView = initialMd;

    this.addRibbonIcon('headphones', 'Open ElevenReader Bridge', () => {
      this.activateView();
    });

    this.setupStatusBar();

    this.addCommand({ id: 'open-elevenreader-panel', name: 'Open ElevenReader Panel', callback: () => this.activateView() });
    this.addCommand({ id: 'toggle-play-pause', name: 'Play / Pause ElevenReader', callback: () => this.togglePlay() });
    this.addCommand({ id: 'stop-playback', name: 'Stop ElevenReader & Clear Highlight', callback: () => this.stopPlayback() });
    this.addCommand({ id: 'read-active-note', name: 'Read Active Note Aloud', callback: () => this.readActiveNote('full') });
    this.addCommand({ id: 'read-selected-text', name: 'Read Selected Text Aloud', callback: () => this.readActiveNote('selection') });
    this.addCommand({ id: 'read-from-cursor', name: 'Read From Cursor Position', callback: () => this.readActiveNote('cursor') });
    this.addCommand({ id: 'jump-to-cursor', name: 'Jump ElevenReader to Cursor Word', callback: () => this.jumpToCursorInActiveNote() });
    this.addCommand({ id: 'cycle-highlight-mode', name: 'Cycle Highlight Mode (Word+Line / Line / Off)', callback: () => this.cycleHighlightMode() });
    this.addCommand({ id: 'increase-speed', name: 'Increase Speech Speed (+0.15x)', callback: () => this.setSpeed(Math.min(3.0, +(this.currentSpeed + 0.15).toFixed(2))) });
    this.addCommand({ id: 'decrease-speed', name: 'Decrease Speech Speed (-0.15x)', callback: () => this.setSpeed(Math.max(0.5, +(this.currentSpeed - 0.15).toFixed(2))) });

    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor, view) => {
        if (view instanceof MarkdownView) this.lastMarkdownView = view;
        const hasSelection = Boolean(editor.getSelection && editor.getSelection().trim());

        if (hasSelection) {
          menu.addItem((item) => {
            item.setTitle('ElevenReader: Read selected text').setIcon('headphones').onClick(() => this.readActiveNote('selection'));
          });
        }
        menu.addItem((item) => {
          item.setTitle('ElevenReader: Read from cursor').setIcon('play').onClick(() => this.readActiveNote('cursor'));
        });
        menu.addItem((item) => {
          item.setTitle('ElevenReader: Jump to this word').setIcon('crosshair').onClick(() => this.jumpToCursorInActiveNote());
        });
      })
    );

    this.addSettingTab(new ElevenReaderSettingTab(this.app, this));
  }

  onunload() {
    this.clearAllHighlights();
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.applyHighlightCssVariables();
    const view = this.getElevenReaderView();
    if (view) {
      view.refreshControlsUI();
      view.populateVoiceDropdown([], this.settings.lastSelectedVoice);
    }
    this.updateStatusBarUI();
  }

  applyHighlightCssVariables() {
    const root = document.documentElement;
    root.style.setProperty('--er-line-highlight-border', this.settings.lineHighlightColor || '#3b82f6');
    root.style.setProperty('--er-line-highlight-bg', hexToRgba(this.settings.lineHighlightColor || '#3b82f6', 0.14));
    root.style.setProperty('--er-word-highlight-bg', hexToRgba(this.settings.wordHighlightColor || '#facc15', 0.42));
  }

  setupStatusBar() {
    if (!this.settings.showStatusBarControls) return;
    const item = this.addStatusBarItem();
    item.addClass('er-statusbar-item');

    const playBtn = item.createEl('button', { cls: 'er-statusbar-btn', text: '▶', attr: { title: 'ElevenReader: Play / Pause' } });
    const stopBtn = item.createEl('button', { cls: 'er-statusbar-btn', text: '⏹', attr: { title: 'ElevenReader: Stop' } });
    const labelBtn = item.createEl('button', { cls: 'er-statusbar-btn', text: `ER ${this.currentSpeed.toFixed(1)}x`, attr: { title: 'Open ElevenReader Panel' } });

    playBtn.addEventListener('click', () => this.togglePlay());
    stopBtn.addEventListener('click', () => this.stopPlayback());
    labelBtn.addEventListener('click', () => this.activateView());

    this.statusBarEls = { item, playBtn, stopBtn, labelBtn };
  }

  updateStatusBarUI() {
    if (!this.statusBarEls) return;
    this.statusBarEls.item.style.display = this.settings.showStatusBarControls ? 'inline-flex' : 'none';
    this.statusBarEls.playBtn.setText(this.isPlaying ? '⏸' : '▶');
    this.statusBarEls.labelBtn.setText(`ER ${Number(this.currentSpeed).toFixed(1)}x`);
  }

  getElevenReaderView() {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ELEVENREADER);
    if (leaves.length > 0 && leaves[0].view instanceof ElevenReaderView) {
      return leaves[0].view;
    }
    return null;
  }

  async activateView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_ELEVENREADER)[0];
    if (!leaf) {
      leaf = this.settings.openInRightSplit
        ? this.app.workspace.getRightLeaf(false)
        : this.app.workspace.getLeaf('split', 'vertical');
      await leaf.setViewState({ type: VIEW_TYPE_ELEVENREADER, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
    return leaf.view;
  }

  getTargetMarkdownView() {
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active) {
      this.lastMarkdownView = active;
      return active;
    }
    if (this.lastMarkdownView && this.lastMarkdownView.file) {
      return this.lastMarkdownView;
    }
    return null;
  }

  async togglePlay() {
    const view = this.getElevenReaderView() || (await this.activateView());
    await view.runInWebview('window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.togglePlay()');
  }

  async stopPlayback() {
    const view = this.getElevenReaderView();
    if (view) {
      await view.runInWebview('window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.stop()');
    }
    this.isPlaying = false;
    this.currentHintLine = -1;
    this.clearAllHighlights();
    if (view) {
      view.refreshControlsUI();
      view.setStatusText('Stopped.');
    }
    this.updateStatusBarUI();
  }

  async setSpeed(newSpeed) {
    this.currentSpeed = Math.max(0.5, Math.min(3.0, Number(newSpeed) || 1.0));
    this.settings.defaultSpeed = this.currentSpeed;
    await this.saveData(this.settings);

    const view = this.getElevenReaderView();
    if (view) {
      await view.runInWebview(`window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.setSpeed(${this.currentSpeed})`);
      view.refreshControlsUI();
    }
    this.updateStatusBarUI();
  }

  async seekRelative(deltaSec) {
    const view = this.getElevenReaderView();
    if (view) {
      await view.runInWebview(`window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.seekRelative(${Number(deltaSec) || 0})`);
    }
  }

  async refreshVoices() {
    const view = this.getElevenReaderView() || (await this.activateView());
    await view.runInWebview('window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.getVoices()');
    new Notice('Refreshed voice list from ElevenReader.');
  }

  async selectVoice(voiceName) {
    this.settings.lastSelectedVoice = voiceName;
    await this.saveData(this.settings);
    const view = this.getElevenReaderView() || (await this.activateView());
    const ok = await view.runInWebview(`window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.selectVoice(${JSON.stringify(voiceName)})`);
    if (ok) {
      view.setStatusText(`Switching voice to ${voiceName}…`);
    } else {
      new Notice(`Open ElevenReader's voice drawer to switch to "${voiceName}".`);
    }
  }

  async cycleHighlightMode() {
    const order = ['word-line', 'line', 'off'];
    const nextIdx = (order.indexOf(this.settings.highlightMode) + 1) % order.length;
    this.settings.highlightMode = order[nextIdx];
    await this.saveSettings();
    if (this.settings.highlightMode === 'off') {
      this.clearAllHighlights();
    }
    new Notice(`Highlight mode: ${this.settings.highlightMode}`);
  }

  async toggleAutoScroll() {
    this.settings.autoScroll = !this.settings.autoScroll;
    await this.saveSettings();
  }

  async readActiveNote(scope = 'full') {
    const mdView = this.getTargetMarkdownView();
    if (!mdView || !mdView.editor) {
      new Notice('Open a Markdown note first.');
      return;
    }

    const editor = mdView.editor;
    const fullText = editor.getValue();
    const noteTitle = mdView.file ? mdView.file.basename : 'Obsidian Note';

    let extractedRaw = fullText;
    let scopeLabel = 'Full Note';
    let scopeRange = null;

    if (scope === 'selection') {
      const sel = editor.getSelection();
      if (!sel || !sel.trim()) {
        new Notice('No text selected. Highlight text in your note first.');
        return;
      }
      const fromPos = editor.getCursor('from');
      const toPos = editor.getCursor('to');
      const fromOffset = editor.posToOffset(fromPos);
      const toOffset = editor.posToOffset(toPos);
      extractedRaw = sel;
      scopeRange = { from: Math.min(fromOffset, toOffset), to: Math.max(fromOffset, toOffset), mode: 'selection' };
      this.currentHintLine = Math.min(fromPos.line, toPos.line);
      scopeLabel = 'Selection';
    } else if (scope === 'cursor') {
      const cursorPos = editor.getCursor();
      const startOffset = editor.posToOffset({ line: cursorPos.line, ch: 0 });
      extractedRaw = fullText.slice(startOffset);
      scopeRange = { from: startOffset, to: fullText.length, mode: 'cursor' };
      this.currentHintLine = cursorPos.line;
      scopeLabel = `From line ${cursorPos.line + 1}`;
    } else {
      this.currentHintLine = 0;
      scopeRange = null;
      scopeLabel = 'Full Note';
    }

    const cleanedText = cleanMarkdownForReading(extractedRaw, this.settings);
    if (!cleanedText) {
      new Notice('Nothing readable found in the selected scope.');
      return;
    }

    this.activeScopeRange = scopeRange;

    try {
      await navigator.clipboard.writeText(cleanedText);
    } catch (e) {}

    const erView = this.getElevenReaderView() || (await this.activateView());
    const result = await erView.runInWebview(
      `window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.pasteTextIntoReader(${JSON.stringify(cleanedText)}, ${JSON.stringify(noteTitle)})`
    );

    if (result && result.pasted) {
      erView.setStatusText(`Loaded ${scopeLabel} (${noteTitle}) into ElevenReader.`);
      new Notice(`Loaded ${scopeLabel} into ElevenReader. Press Play to begin!`);
    } else {
      erView.setStatusText(`Copied ${scopeLabel} to clipboard — paste (Ctrl+V) in ElevenReader.`);
      new Notice(`${scopeLabel} copied to clipboard! Click "Write / Paste" in ElevenReader and press Ctrl+V (Cmd+V).`, 6000);
    }
  }

  async jumpToCursorInActiveNote() {
    const mdView = this.getTargetMarkdownView();
    if (!mdView || !mdView.editor) {
      new Notice('Open a Markdown note first.');
      return;
    }
    const editor = mdView.editor;
    const cursor = editor.getCursor();
    const lineText = editor.getLine(cursor.line) || '';
    const cleanedLine = cleanMarkdownForReading(lineText, {
      stripFrontmatter: false,
      stripCodeBlocks: false,
      stripMarkdownSyntax: true
    });

    if (!cleanedLine) {
      new Notice('Place your cursor on a line with text.');
      return;
    }

    const words = tokenizeWords(cleanedLine);
    const ratio = lineText.length > 0 ? Math.min(1, Math.max(0, cursor.ch / lineText.length)) : 0;
    const wordIdx = Math.min(words.length - 1, Math.max(0, Math.floor(words.length * ratio)));
    const clickedWord = words[wordIdx] || words[0] || '';

    this.currentHintLine = cursor.line;
    const erView = this.getElevenReaderView() || (await this.activateView());
    const ok = await erView.runInWebview(
      `window.__ER_BRIDGE_API__ && window.__ER_BRIDGE_API__.jumpToText(${JSON.stringify({
        blockText: cleanedLine,
        clickedWord,
        wordRatio: ratio
      })})`
    );

    if (ok) {
      erView.setStatusText(`Jumped to line ${cursor.line + 1}: "${clickedWord}"`);
    } else {
      new Notice('Could not match that line in ElevenReader. Make sure this note is open in ElevenReader.');
    }
  }

  async jumpRelativeParagraph(delta) {
    const mdView = this.getTargetMarkdownView();
    if (!mdView || !mdView.editor) return;
    const editor = mdView.editor;
    const totalLines = editor.lineCount();
    let targetLine = Math.max(0, (this.currentHintLine >= 0 ? this.currentHintLine : editor.getCursor().line) + delta);

    while (targetLine >= 0 && targetLine < totalLines) {
      const txt = cleanMarkdownForReading(editor.getLine(targetLine), {
        stripFrontmatter: false,
        stripCodeBlocks: false,
        stripMarkdownSyntax: true
      });
      if (txt.length >= 4) {
        editor.setCursor({ line: targetLine, ch: 0 });
        await this.jumpToCursorInActiveNote();
        return;
      }
      targetLine += delta > 0 ? 1 : -1;
    }
  }

  handleBridgeMessage(msg) {
    if (!msg || !msg.type) return;
    const erView = this.getElevenReaderView();

    if (msg.type === 'ready') {
      this.isPlaying = Boolean(msg.isPlaying);
      if (erView) {
        erView.isBridgeReady = true;
        erView.refreshControlsUI();
        erView.setStatusText('Connected to ElevenReader.');
        if (msg.voiceName) erView.populateVoiceDropdown([msg.voiceName], msg.voiceName);
      }
      this.updateStatusBarUI();
      return;
    }

    if (msg.type === 'voices') {
      if (erView) erView.populateVoiceDropdown(msg.voices || [], msg.currentVoice || '');
      return;
    }

    if (msg.type === 'stopped') {
      this.isPlaying = false;
      this.clearAllHighlights();
      if (erView) {
        erView.refreshControlsUI();
        erView.setStatusText('Stopped.');
      }
      this.updateStatusBarUI();
      return;
    }

    if (msg.type === 'state') {
      this.isPlaying = Boolean(msg.isPlaying);
      if (typeof msg.speed === 'number' && Math.abs(msg.speed - this.currentSpeed) > 0.02) {
        this.currentSpeed = msg.speed;
      }

      if (erView) {
        erView.refreshControlsUI();
        if (msg.voiceName) erView.populateVoiceDropdown([msg.voiceName], msg.voiceName);
        if (msg.activeWord) {
          erView.setStatusText(`Reading: "${msg.activeWord}"`);
        } else if (msg.activeSentence) {
          const preview = msg.activeSentence.slice(0, 42) + (msg.activeSentence.length > 42 ? '…' : '');
          erView.setStatusText(`Reading: ${preview}`);
        }
      }
      this.updateStatusBarUI();

      if (this.isPlaying && this.settings.highlightMode !== 'off' && (msg.activeSentence || msg.activeWord)) {
        this.highlightActiveNote(msg.activeSentence, msg.activeWord, msg.wordIndex, msg.totalWords);
      }
    }
  }

  highlightActiveNote(activeSentence, activeWord, wordIndex, totalWords) {
    const mdView = this.getTargetMarkdownView();
    if (!mdView) return;

    const mode = mdView.getMode();

    if (mode === 'source' && mdView.editor && mdView.editor.cm) {
      const noteText = mdView.editor.getValue();
      const match = matchSpokenPositionInNote(
        noteText,
        activeSentence,
        activeWord,
        wordIndex,
        totalWords,
        this.currentHintLine,
        this.activeScopeRange
      );

      if (!match) return;
      this.currentHintLine = match.lineNum;

      const cm = mdView.editor.cm;
      const effects = [
        setErHighlightEffect.of({
          mode: this.settings.highlightMode,
          lineFrom: match.lineFrom,
          wordFrom: match.wordFrom,
          wordTo: match.wordTo
        })
      ];

      const now = Date.now();
      if (this.settings.autoScroll && now - this.lastAutoScrollAt > 500) {
        this.lastAutoScrollAt = now;
        effects.push(EditorView.scrollIntoView(match.lineFrom, { y: 'center' }));
      }

      cm.dispatch({ effects });
    } else if (mode === 'preview' && mdView.previewMode && mdView.previewMode.containerEl) {
      this.highlightReadingViewBlock(mdView.previewMode.containerEl, activeSentence);
    }
  }

  highlightReadingViewBlock(containerEl, activeSentence) {
    const sFuzzy = normalizeForFuzzySearch(activeSentence);
    if (!sFuzzy) return;
    const sTokens = sFuzzy.split(' ').filter((w) => w.length >= 2 && !STOPWORDS.has(w));
    const probe = sFuzzy.slice(0, Math.min(40, sFuzzy.length));

    const blocks = Array.from(containerEl.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote'));
    let bestEl = null;
    let bestScore = 0;

    for (const el of blocks) {
      const elFuzzy = normalizeForFuzzySearch(el.textContent);
      if (!elFuzzy) continue;
      let sc = 0;
      if (probe.length >= 6 && elFuzzy.includes(probe)) sc += 75;
      if (sTokens.length > 0) {
        const elSet = new Set(elFuzzy.split(' '));
        let hits = 0;
        const n = Math.min(20, sTokens.length);
        for (let i = 0; i < n; i++) if (elSet.has(sTokens[i])) hits++;
        sc += (hits / n) * 60;
      }
      if (sc > bestScore) { bestScore = sc; bestEl = el; }
    }

    if (bestEl && bestScore >= 25) {
      containerEl.querySelectorAll('.er-reading-active-block').forEach((el) => el.classList.remove('er-reading-active-block'));
      bestEl.classList.add('er-reading-active-block');
      if (this.settings.autoScroll && Date.now() - this.lastAutoScrollAt > 700) {
        this.lastAutoScrollAt = Date.now();
        bestEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  clearAllHighlights() {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) {
        if (leaf.view.editor && leaf.view.editor.cm) {
          leaf.view.editor.cm.dispatch({ effects: [clearErHighlightEffect.of(null)] });
        }
        if (leaf.view.previewMode && leaf.view.previewMode.containerEl) {
          leaf.view.previewMode.containerEl
            .querySelectorAll('.er-reading-active-block')
            .forEach((el) => el.classList.remove('er-reading-active-block'));
        }
      }
    });
  }
}

// ============================================================================
// SETTINGS TAB
// ============================================================================

class ElevenReaderSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'ElevenReader Bridge Settings' });

    new Setting(containerEl)
      .setName('Default speech speed')
      .setDesc('Playback speed applied to ElevenReader (0.5x to 3.0x).')
      .addSlider((slider) =>
        slider
          .setLimits(0.5, 3.0, 0.05)
          .setValue(this.plugin.settings.defaultSpeed)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.defaultSpeed = value;
            await this.plugin.setSpeed(value);
          })
      );

    new Setting(containerEl)
      .setName('Highlight mode')
      .setDesc('Choose how Obsidian highlights the active reading position.')
      .addDropdown((dd) =>
        dd
          .addOption('word-line', 'Word + Line (CodeMirror 6)')
          .addOption('line', 'Line Only')
          .addOption('off', 'Off')
          .setValue(this.plugin.settings.highlightMode)
          .onChange(async (value) => {
            this.plugin.settings.highlightMode = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Auto-scroll note while reading')
      .setDesc('Automatically keep the currently spoken line centered in the editor.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoScroll).onChange(async (value) => {
          this.plugin.settings.autoScroll = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('Line highlight color')
      .setDesc('Accent color used for the active paragraph/line.')
      .addColorPicker((cp) =>
        cp.setValue(this.plugin.settings.lineHighlightColor).onChange(async (value) => {
          this.plugin.settings.lineHighlightColor = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('Word highlight color')
      .setDesc('Highlight color used for the active spoken word.')
      .addColorPicker((cp) =>
        cp.setValue(this.plugin.settings.wordHighlightColor).onChange(async (value) => {
          this.plugin.settings.wordHighlightColor = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('Favorite voices')
      .setDesc('Comma-separated ElevenReader voice names shown in the voice selector dropdown.')
      .addText((text) =>
        text
          .setPlaceholder('Rachel, Adam, Bella, Antoni')
          .setValue(this.plugin.settings.favoriteVoices)
          .onChange(async (value) => {
            this.plugin.settings.favoriteVoices = value;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl('h3', { text: 'Markdown Cleaning' });

    new Setting(containerEl)
      .setName('Strip YAML frontmatter')
      .setDesc('Remove frontmatter metadata block before sending note text to ElevenReader.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.stripFrontmatter).onChange(async (value) => {
          this.plugin.settings.stripFrontmatter = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('Strip Markdown formatting')
      .setDesc('Clean headings, bold/italic markers, and wikilinks so narration sounds natural.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.stripMarkdownSyntax).onChange(async (value) => {
          this.plugin.settings.stripMarkdownSyntax = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('Skip fenced code blocks')
      .setDesc('Omit ```code``` blocks when preparing text for reading.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.stripCodeBlocks).onChange(async (value) => {
          this.plugin.settings.stripCodeBlocks = value;
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl('h3', { text: 'Interface' });

    new Setting(containerEl)
      .setName('Show compact status bar controls')
      .setDesc('Show Play/Pause, Stop, and Speed controls in Obsidian\'s bottom status bar.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showStatusBarControls).onChange(async (value) => {
          this.plugin.settings.showStatusBarControls = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('ElevenReader URL')
      .setDesc('Default URL loaded inside the ElevenReader pane.')
      .addText((text) =>
        text
          .setPlaceholder('https://elevenreader.io')
          .setValue(this.plugin.settings.elevenReaderUrl)
          .onChange(async (value) => {
            this.plugin.settings.elevenReaderUrl = value.trim() || 'https://elevenreader.io';
            await this.plugin.saveSettings();
          })
      );
  }
}

module.exports = ElevenReaderBridgePlugin;
module.exports._testExports = {
  cleanMarkdownForReading,
  matchSpokenPositionInNote,
  buildWebviewBridgeScript,
  normalizeForFuzzySearch,
  wordsMatchStrict
};
