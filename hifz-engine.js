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

export function similarity(a, b) {
  if (a === b) return 1;
  const len = Math.max(a.length, b.length);
  return len ? 1 - editDistance(a, b) / len : 1;
}

const OK_T = 0.999;     // مطابقة تامة بعد التطبيع
const CLOSE_T = 0.7;    // قريبة: غالبًا خطأ تعرّف أو نطق قريب

// ===== محاذاة كلمات المتلو على كلمات الآيات (Needleman–Wunsch) =====
// opts.prefixOnly: عند التسميع الجزئي (مباشر) لا نعدّ ما بعد آخر كلمة متلوّة «منسية».
export function alignRecitation(refWords, spokenText, opts = {}) {
  const ref = refWords.map(normalizeWord);
  const hyp = Array.isArray(spokenText) ? spokenText.map(normalizeWord).filter(Boolean) : tokenize(spokenText);
  const n = ref.length, m = hyp.length;
  const GAP = 1;
  const sub = (i, j) => 1 - similarity(ref[i], hyp[j]);

  // dp[i][j] = أقل تكلفة لمحاذاة أول i كلمة مرجعية مع أول j كلمة متلوّة
  const dp = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const bt = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1=قطري 2=حذف(منسية) 3=إدراج(زائدة)
  for (let i = 1; i <= n; i++) { dp[i][0] = i * GAP; bt[i][0] = 2; }
  for (let j = 1; j <= m; j++) { dp[0][j] = j * GAP; bt[0][j] = 3; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const d = dp[i - 1][j - 1] + sub(i - 1, j - 1);
      const del = dp[i - 1][j] + GAP;
      const ins = dp[i][j - 1] + GAP;
      if (d <= del && d <= ins) { dp[i][j] = d; bt[i][j] = 1; }
      else if (del <= ins) { dp[i][j] = del; bt[i][j] = 2; }
      else { dp[i][j] = ins; bt[i][j] = 3; }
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

  const result = new Array(n);
  for (let k = endI; k < n; k++) result[k] = { status: opts.prefixOnly ? 'pending' : 'missed', heard: null };
  const extras = [];
  let i = endI, j = m;
  while (i > 0 || j > 0) {
    const mv = bt[i][j];
    if (i > 0 && j > 0 && mv === 1) {
      const s = similarity(ref[i - 1], hyp[j - 1]);
      result[i - 1] = { status: s >= OK_T ? 'ok' : s >= CLOSE_T ? 'close' : 'wrong', heard: hyp[j - 1], similarity: s };
      i--; j--;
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
