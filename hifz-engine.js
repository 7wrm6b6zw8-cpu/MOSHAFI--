// محرك مقارنة التسميع بالنص القرآني — دوال نقية بدون اعتماد على المتصفح (قابلة للاختبار في Node).
// الهدف: مساعدة على الحفظ والمراجعة. لا يحكم على التجويد ولا مخارج الحروف، وقد يخطئ التعرف الصوتي نفسه،
// لذلك تُعرض النتائج كـ«ملاحظات» وليست حكمًا نهائيًا.

// ===== تطبيع النص العربي (تساهل في الهمزات والتشكيل وصور الحروف المتشابهة) =====
const MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200C\u200D\u200F\u200E]/g;

export function normalizeWord(w) {
  return String(w || '')
    .replace(MARKS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىئی]/g, 'ي')
    .replace(/[ؤ]/g, 'و')
    .replace(/ة/g, 'ه')
    .replace(/ک/g, 'ك')
    .replace(/ء/g, '')
    .replace(/[^\u0621-\u064A]/g, '');
}

export function tokenize(text) {
  return String(text || '')
    .split(/\s+/)
    .map(normalizeWord)
    .filter(Boolean);
}

// ===== تشابه كلمتين (0..1) عبر مسافة التحرير =====
export function editDistance(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// حروف يخلط بينها التعرف الصوتي كثيرًا (نطقها متقارب)، فاستبدال أحدها بالآخر يُعدّ خطأ «خفيفًا» لا كاملًا
const CONFUSABLE = [['ذ', 'ز'], ['ذ', 'ظ'], ['ز', 'ظ'], ['ث', 'س'], ['ث', 'ص'], ['س', 'ص'], ['ت', 'ط'], ['ث', 'ت'], ['ض', 'ظ'], ['ض', 'د'], ['ك', 'ق'], ['ح', 'ه'], ['ع', 'ا'], ['غ', 'خ']];
const SOFT = new Set(CONFUSABLE.flatMap(([a, b]) => [a + b, b + a]));
const SOFT_COST = 0.45;

// مسافة تحرير موزونة: الاستبدال بين حرفين متقاربي النطق أرخص من الاستبدال العادي
export function phoneticDistance(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const ca = a[i - 1], cb = b[j - 1];
      const sub = ca === cb ? 0 : SOFT.has(ca + cb) ? SOFT_COST : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + sub);
    }
    prev = cur;
  }
  return prev[n];
}

export function similarity(a, b) {
  if (a === b) return 1;
  const len = Math.max(a.length, b.length);
  return len ? 1 - phoneticDistance(a, b) / len : 1;
}

// المستوى: «متساهل» يقبل فرقًا بسيطًا كصحيح، «دقيق» لا يقبل إلا المطابق
export const STRICTNESS = {
  lenient: { okT: 0.82, closeT: 0.55 },
  normal:  { okT: 0.999, closeT: 0.7 },
  strict:  { okT: 0.999, closeT: 0.85 }
};

// يدمج نتائج التعرف الصوتي في نص واحد. بعض متصفحات أندرويد تُرجع كل نتيجة تراكمية (تتضمن ما قبلها)
// فيتكرر الكلام؛ نكتشف ذلك ونستبدل بدل أن نضيف.
export function joinResults(parts) {
  const out = [];
  for (const raw of parts) {
    const t = String(raw || '').trim();
    if (!t) continue;
    const last = out[out.length - 1];
    if (last && (t === last || t.startsWith(last + ' ') || t.startsWith(last))) out[out.length - 1] = t;
    else if (last && last.startsWith(t)) continue;
    else out.push(t);
  }
  return out.join(' ');
}

// ===== محاذاة كلمات المتلو على كلمات الآيات (Needleman–Wunsch) =====
// opts.prefixOnly: عند التسميع الجزئي (مباشر) لا نعدّ ما بعد آخر كلمة متلوّة «منسية».
// opts.strictness: 'lenient' | 'normal' | 'strict'.
// يدعم التعرف الصوتي حين يدمج كلمتين في واحدة (ما لك ↔ مالك) أو يقسم كلمة إلى اثنتين.
export function alignRecitation(refWords, spokenText, opts = {}) {
  const ref = refWords.map(normalizeWord);
  const hyp = Array.isArray(spokenText) ? spokenText.map(normalizeWord).filter(Boolean) : tokenize(spokenText);
  const { okT, closeT } = { ...STRICTNESS.normal, ...(STRICTNESS[opts.strictness] || {}) };
  const n = ref.length, m = hyp.length;
  const GAP = 1, JOIN_MIN = 0.8, JOIN_PEN = 0.15;
  const sub = (i, j) => 1 - similarity(ref[i], hyp[j]);

  // dp[i][j] = أقل تكلفة لمحاذاة أول i كلمة مرجعية مع أول j كلمة متلوّة
  const dp = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const bt = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1=قطري 2=حذف(منسية) 3=إدراج(زائدة) 4=دمج متلوّتين في كلمة 5=كلمتان مرجعيتان في متلوّة
  for (let i = 1; i <= n; i++) { dp[i][0] = i * GAP; bt[i][0] = 2; }
  for (let j = 1; j <= m; j++) { dp[0][j] = j * GAP; bt[0][j] = 3; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = dp[i - 1][j - 1] + sub(i - 1, j - 1), mv = 1;
      const del = dp[i - 1][j] + GAP, ins = dp[i][j - 1] + GAP;
      if (del < best || (del === best && mv !== 1)) { best = del; mv = 2; }
      if (ins < best) { best = ins; mv = 3; }
      if (j >= 2 && Math.abs(ref[i - 1].length - (hyp[j - 2].length + hyp[j - 1].length)) <= 2) {
        const s = similarity(ref[i - 1], hyp[j - 2] + hyp[j - 1]);
        if (s >= JOIN_MIN) { const c = dp[i - 1][j - 2] + (1 - s) + JOIN_PEN; if (c < best) { best = c; mv = 4; } }
      }
      if (i >= 2 && Math.abs(ref[i - 2].length + ref[i - 1].length - hyp[j - 1].length) <= 2) {
        const s = similarity(ref[i - 2] + ref[i - 1], hyp[j - 1]);
        if (s >= JOIN_MIN) { const c = dp[i - 2][j - 1] + (1 - s) + JOIN_PEN; if (c < best) { best = c; mv = 5; } }
      }
      dp[i][j] = best; bt[i][j] = mv;
    }
  }

  // نقطة نهاية المحاذاة: في الوضع الجزئي نبحث عن أفضل i (أقل تكلفة) عند j=m
  let endI = n;
  if (opts.prefixOnly && m > 0) {
    let best = Infinity;
    for (let i = 0; i <= n; i++) {
      const c = dp[i][m] + (n - i) * 0.001; // تفضيل الأطول عند التعادل
      if (c < best) { best = c; endI = i; }
    }
  }

  const statusOf = (s) => (s >= okT ? 'ok' : s >= closeT ? 'close' : 'wrong');
  const result = new Array(n);
  for (let k = endI; k < n; k++) result[k] = { status: opts.prefixOnly ? 'pending' : 'missed', heard: null };
  const extras = [];
  let i = endI, j = m;
  while (i > 0 || j > 0) {
    const mv = bt[i][j];
    if (i > 0 && j > 0 && mv === 1) {
      const s = similarity(ref[i - 1], hyp[j - 1]);
      result[i - 1] = { status: statusOf(s), heard: hyp[j - 1], similarity: s };
      i--; j--;
    } else if (i > 0 && j > 1 && mv === 4) {
      const s = similarity(ref[i - 1], hyp[j - 2] + hyp[j - 1]);
      result[i - 1] = { status: statusOf(s), heard: `${hyp[j - 2]} ${hyp[j - 1]}`, similarity: s };
      i--; j -= 2;
    } else if (i > 1 && j > 0 && mv === 5) {
      const s = similarity(ref[i - 2] + ref[i - 1], hyp[j - 1]);
      const r = { status: statusOf(s), heard: hyp[j - 1], similarity: s };
      result[i - 1] = r; result[i - 2] = { ...r };
      i -= 2; j--;
    } else if (i > 0 && (mv === 2 || j === 0)) {
      result[i - 1] = { status: 'missed', heard: null };
      i--;
    } else {
      extras.push({ before: i, word: hyp[j - 1] });
      j--;
    }
  }
  extras.reverse();
  return { words: result, extras, summary: summarize(result, extras, opts) };
}

// فهرس أول كلمة لم تُتلَ بعد (لإظهار «أنت هنا» أثناء التسميع)
export function cursorIndex(words) {
  const k = words.findIndex(w => w && (w.status === 'pending' || w.status === 'missed' || w.status === 'wrong'));
  return k === -1 ? words.length : k;
}

// الآيات التي فيها أخطاء، الأسوأ أولًا. verseKeys[i] = مفتاح آية الكلمة i
export function weakVerses(words, verseKeys) {
  const map = new Map();
  words.forEach((w, i) => {
    const k = verseKeys[i]; if (!k) return;
    const e = map.get(k) || { verseKey: k, bad: 0, close: 0, total: 0 };
    e.total++;
    if (w.status === 'wrong' || w.status === 'missed') e.bad++;
    else if (w.status === 'close') e.close++;
    map.set(k, e);
  });
  return [...map.values()].filter(e => e.bad + e.close > 0).sort((a, b) => (b.bad + b.close * 0.5) - (a.bad + a.close * 0.5));
}

function summarize(words, extras, opts) {
  const c = { ok: 0, close: 0, wrong: 0, missed: 0, pending: 0 };
  for (const w of words) c[w.status]++;
  const judged = words.length - c.pending;
  const score = judged ? (c.ok + c.close * 0.5) / judged : 0;
  return { ...c, extra: extras.length, total: words.length, judged, accuracy: Math.round(score * 100) };
}

// ===== تقسيم مقطع الحفظ إلى مقاطع صغيرة =====
// verses: [{ verse_key, words: [..نص..] }]؛ size: عدد الآيات في المقطع، أو maxWords لتقسيم الآيات الطويلة جدًا.
export function chunkVerses(verses, { versesPerChunk = 3, maxWords = 40 } = {}) {
  const chunks = [];
  let cur = [], curWords = 0;
  for (const v of verses) {
    const wc = (v.words || []).length;
    if (cur.length && (cur.length >= versesPerChunk || curWords + wc > maxWords)) {
      chunks.push(cur); cur = []; curWords = 0;
    }
    cur.push(v); curWords += wc;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

// ===== جدول المراجعة (نظام صناديق ليتنر المبسّط) =====
// الصندوق 0 → يوم، 1 → 3 أيام، 2 → أسبوع، 3 → أسبوعان، 4 → شهر، 5 → شهران
export const REVIEW_DAYS = [1, 3, 7, 14, 30, 60];

export function nextReviewAfter(box, from = new Date()) {
  const d = new Date(from);
  d.setDate(d.getDate() + REVIEW_DAYS[Math.min(box, REVIEW_DAYS.length - 1)]);
  return d.getTime();
}

// نتيجة المراجعة: ترتفع المرتبة عند الدقة العالية، وتنزل عند الضعف
export function boxAfterReview(box, accuracy) {
  if (accuracy >= 90) return Math.min(box + 1, REVIEW_DAYS.length - 1);
  if (accuracy >= 70) return box;
  return Math.max(0, box - 1);
}
