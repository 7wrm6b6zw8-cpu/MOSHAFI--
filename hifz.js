import { alignRecitation, normalizeWord, chunkVerses, boxAfterReview, nextReviewAfter, REVIEW_DAYS, weakVerses, joinResults } from './hifz-engine.js';
import { fetchChapterVerses } from './quran-api.js';
import { library } from './reciters.js';
import { icon } from './icons.js';
import { escapeHtml as esc } from './data.js';

const nf = new Intl.NumberFormat('ar-EG');
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TOTAL_AYAT = 6236;
const DAY = 86400000;

// ===== التعرف على الكلام =====
// الاعتماد على Web Speech API المدمجة في المتصفح (مجانية). في كروم/أندرويد تُرسل الصوت لخوادم جوجل للتحويل إلى نص،
// وفي سفاري تعتمد على خدمة أبل؛ لا تعمل دون إنترنت، وقد لا تعمل في التطبيق المثبّت على iPhone.
// لذلك يتوفر دائمًا «التسميع الذاتي» بدون ميكروفون. البدائل المفتوحة (Vosk / Whisper عبر WASM) تحتاج نموذجًا بحجم عشرات إلى مئات الميجابايت وأداؤها في العربية القرآنية أضعف، فلم تُفعَّل افتراضيًا.
const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;

class Listener {
  constructor({ onText, onState, onError }) { Object.assign(this, { onText, onState, onError }); this.base = ''; this.live = ''; this.active = false; this.rec = null; this.restarts = 0; this.lang = 'ar-SA'; }
  static get supported() { return !!SR; }
  text() { return `${this.base} ${this.live}`.trim(); }
  start() {
    if (!SR) return this.onError('unsupported');
    this.active = true; this.restarts = 0; this._open();
  }
  _open() {
    const r = new SR();
    r.lang = this.lang || 'ar-SA'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = (e) => {
      // بعض متصفحات أندرويد تُرجع نتائج تراكمية فيتكرر الكلام؛ joinResults يتولى ذلك
      const parts = [];
      for (let i = 0; i < e.results.length; i++) parts.push(e.results[i][0].transcript);
      this.live = joinResults(parts);
      this.onText(this.text());
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.active = false; this.onState(false); this.onError(e.error);
    };
    r.onend = () => {
      this.base = this.text(); this.live = '';
      if (this.active && this.restarts < 40) { this.restarts++; try { this._open(); } catch { this.active = false; this.onState(false); } }
      else { this.active = false; this.onState(false); }
    };
    this.rec = r;
    try { r.start(); this.onState(true); } catch (e) { this.active = false; this.onState(false); this.onError('start-failed'); }
  }
  stop() { this.active = false; try { this.rec?.stop(); } catch {} }
  reset() { this.base = ''; this.live = ''; }
}

// ===== بيانات الآيات =====
const verseCache = new Map();
function refWords(v) {
  const real = (v.words || []).filter(w => !w.char_type_name || w.char_type_name === 'word').map(w => w.text_uthmani).filter(Boolean);
  const imla = String(v.text_imlaei_simple || '').split(/\s+/).filter(Boolean);
  let out;
  if (real.length && imla.length === real.length) out = real.map((u, i) => ({ show: u, ref: imla[i] }));
  else {
    const base = real.length ? real : String(v.text_uthmani || '').split(/\s+/).filter(Boolean);
    out = base.map(u => ({ show: u, ref: u }));
  }
  // علامات الوقف المستقلة (مثل ۖ) لا تُعدّ كلمات: نلصقها بالكلمة السابقة
  const merged = [];
  for (const w of out) {
    if (!normalizeWord(w.ref) && merged.length) merged[merged.length - 1].show += ' ' + w.show;
    else if (normalizeWord(w.ref)) merged.push({ ...w });
  }
  return merged.map(w => ({ ...w, verseKey: v.verse_key }));
}

export class HifzManager {
  constructor(app) {
    this.app = app;
    this.storage = app.storage;
    this.root = document.getElementById('view-hifz');
    this.tab = 'recite';
    this.sess = null;
    this.listener = null;
  }

  // ===== التخزين =====
  d() {
    const s = this.storage.getSettings();
    return { items: s.hifzItems || [], plan: s.hifzPlan || null, goals: s.hifzGoals || { dailyAyat: 5, weeklyReviews: 5 }, log: s.hifzLog || {} };
  }
  put(partial) { this.storage.saveSettings(partial); }

  // تفضيلات التسميع المحفوظة: مستوى الدقة، طريقة الإخفاء، لهجة التعرف
  prefs() { return { strict: 'normal', tmode: 'hidden', lang: 'ar-SA', ...(this.storage.getSettings().hifzPrefs || {}) }; }
  setPref(k, v) { this.put({ hifzPrefs: { ...this.prefs(), [k]: v } }); }

  // أيام المواظبة المتتالية (تنتهي اليوم أو أمس)
  streak() {
    const log = this.d().log; let n = 0;
    for (let i = 0; i < 400; i++) {
      const e = log[dayKey(new Date(Date.now() - i * DAY))];
      if (e && (e.newAyat > 0 || e.reviews > 0)) n++;
      else if (i === 0) continue; // اليوم لم يبدأ بعد: لا نقطع السلسلة
      else break;
    }
    return n;
  }

  // مراجعة كل المقاطع المستحقة تباعًا
  runNextQueued() {
    while (this.queue?.length) {
      const it = this.d().items.find(i => i.id === this.queue.shift());
      if (it) return this.startSession({ surah: it.surah, from: it.from, to: it.to, chunkN: this.chunkN || 3, reps: 1, kind: 'review', itemId: it.id });
    }
    this.queue = null;
  }

  dueItems(now = Date.now()) { return this.d().items.filter(i => i.nextReview <= now).sort((a, b) => a.nextReview - b.nextReview); }

  memorizedAyat() {
    const set = new Set();
    for (const it of this.d().items) if (it.status === 'memorized') for (let a = it.from; a <= it.to; a++) set.add(`${it.surah}:${a}`);
    return set.size;
  }

  todayLog() { return this.d().log[dayKey()] || { newAyat: 0, reviews: 0 }; }
  weekReviews() {
    const log = this.d().log; let n = 0;
    for (let i = 0; i < 7; i++) n += (log[dayKey(new Date(Date.now() - i * DAY))] || {}).reviews || 0;
    return n;
  }

  addLog(patch) {
    const { log } = this.d();
    const k = dayKey(); const cur = log[k] || { newAyat: 0, reviews: 0 };
    const next = { ...log, [k]: { newAyat: cur.newAyat + (patch.newAyat || 0), reviews: cur.reviews + (patch.reviews || 0) } };
    const keys = Object.keys(next).sort(); while (keys.length > 60) delete next[keys.shift()];
    this.put({ hifzLog: next });
  }

  // ===== تحميل آيات سورة (من التنزيلات إن وجدت، وإلا من الشبكة) =====
  async loadVerses(surah) {
    if (verseCache.has(surah)) return verseCache.get(surah);
    let verses = null;
    try {
      const pkgs = await this.storage.getAllRecords('surah_packages');
      verses = pkgs.find(p => p.surahId === surah && p.verses?.length)?.verses || null;
    } catch {}
    if (!verses) verses = await fetchChapterVerses(surah);
    verseCache.set(surah, verses);
    return verses;
  }

  hifzReciter() {
    const cur = String(this.storage.getSettings().reciterId || 7);
    return library.get(cur)?.hasWordSync ? cur : '7';
  }

  // ===== الواجهة =====
  init() {
    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('change', (e) => this.onChange(e));
    this.render();
  }
  show() { if (!this.sess) this.render(); }
  hide() { this.endListening(); this.app.player?.stopRange?.(); }

  render() {
    if (this.sess) return this.renderSession();
    this.root.innerHTML = `
      <div class="seg seg-wide hf-tabs" role="tablist">
        <button class="btn btn-toggle btn-sm ${this.tab === 'recite' ? 'active' : ''}" data-hf-tab="recite" type="button"><span>تسميع</span></button>
        <button class="btn btn-toggle btn-sm ${this.tab === 'plan' ? 'active' : ''}" data-hf-tab="plan" type="button"><span>خطتي</span></button>
        <button class="btn btn-toggle btn-sm ${this.tab === 'saved' ? 'active' : ''}" data-hf-tab="saved" type="button"><span>محفوظاتي</span></button>
      </div>
      <div id="hf-body"></div>`;
    this.body = this.root.querySelector('#hf-body');
    ({ recite: () => this.renderSetup(), plan: () => this.renderPlan(), saved: () => this.renderSaved() }[this.tab])();
    this.app.updateHifzBadge?.();
  }

  surahOptions(sel = 1) { return this.app.chapters.map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${c.id}. ${c.name_arabic}</option>`).join(''); }

  disclaimer() {
    return `<p class="hf-note">التعرف الصوتي أداة مساعدة للحفظ والمراجعة وقد يخطئ في فهم كلامك، ولا يقيّم التجويد ولا مخارج الحروف. لا يغني عن التلقي من شيخ أو معلم.</p>`;
  }

  renderSetup() {
    const due = this.dueItems();
    const pf = this.prefs();
    const plan = this.d().plan;
    const todayRange = plan ? this.planRange(plan) : null;
    this.body.innerHTML = `
      ${due.length ? `<button class="hf-due" data-hf-review type="button">${icon('clock')}<span><strong>مراجعة اليوم</strong><small>${nf.format(due.length)} ${due.length === 1 ? 'مقطع مستحق' : 'مقاطع مستحقة'} للمراجعة${due.length > 1 ? ' · تُراجَع تباعًا' : ''}</small></span>${icon('chevron')}</button>` : ''}
      ${todayRange ? `<button class="hf-due hf-plan" data-hf-plan-start type="button">${icon('target')}<span><strong>ورد الحفظ اليوم</strong><small>${esc(this.app.chapters[plan.surah - 1].name_arabic)} — الآيات ${nf.format(todayRange.from)} إلى ${nf.format(todayRange.to)}</small></span>${icon('chevron')}</button>` : ''}
      <div class="card hf-setup">
        <h3>تسميع جديد</h3>
        <label class="pr-lab" for="hf-surah">السورة</label>
        <select id="hf-surah" class="select">${this.surahOptions(this.lastSurah || 1)}</select>
        <div class="hf-range">
          <div><label class="pr-lab" for="hf-from">من آية</label><input id="hf-from" class="input input-sm" type="number" min="1" value="1" inputmode="numeric" /></div>
          <div><label class="pr-lab" for="hf-to">إلى آية</label><input id="hf-to" class="input input-sm" type="number" min="1" value="${Math.min(5, this.app.chapters[(this.lastSurah || 1) - 1].verses_count)}" inputmode="numeric" /></div>
        </div>
        <label class="pr-lab">آيات المقطع الواحد</label>
        <div class="chip-row" data-hf-chip="chunk">${[1, 2, 3, 5].map(n => `<button class="chip ${n === (this.chunkN || 2) ? 'active' : ''}" data-v="${n}" type="button">${nf.format(n)}</button>`).join('')}</div>
        <label class="pr-lab">مرات الاستماع قبل التسميع</label>
        <div class="chip-row" data-hf-chip="reps">${[0, 1, 3, 5, 10].map(n => `<button class="chip ${n === (this.repsN ?? 3) ? 'active' : ''}" data-v="${n}" type="button">${n === 0 ? 'بدون' : nf.format(n)}</button>`).join('')}</div>
        <label class="pr-lab">طريقة التسميع</label>
        <div class="chip-row" data-hf-chip="tmode">${[['hidden', 'كل الكلمات مخفية'], ['first', 'أول كلمة من كل آية ظاهرة']].map(([v, l]) => `<button class="chip ${v === pf.tmode ? 'active' : ''}" data-v="${v}" type="button">${l}</button>`).join('')}</div>
        <label class="pr-lab">مستوى الدقة</label>
        <div class="chip-row" data-hf-chip="strict">${[['lenient', 'متساهل'], ['normal', 'متوسط'], ['strict', 'دقيق']].map(([v, l]) => `<button class="chip ${v === pf.strict ? 'active' : ''}" data-v="${v}" type="button">${l}</button>`).join('')}</div>
        ${Listener.supported ? `<label class="pr-lab">لهجة التعرف الصوتي</label>
        <div class="chip-row" data-hf-chip="lang">${[['ar-SA', 'عربية (السعودية)'], ['ar-EG', 'عربية (مصر)']].map(([v, l]) => `<button class="chip ${v === pf.lang ? 'active' : ''}" data-v="${v}" type="button">${l}</button>`).join('')}</div>` : ''}
        <button class="btn btn-primary hf-go" data-hf-start type="button">${icon('mic')}<span>ابدأ</span></button>
        <p class="subtitle">يُستخدم قارئ ${esc(library.nameOf(this.hifzReciter()))} للاستماع لأن تحديد حدود الآيات فيه دقيق. ${Listener.supported ? 'التسميع بالميكروفون متاح على هذا المتصفح (يتطلب إنترنت).' : 'متصفحك لا يدعم التعرف على الكلام، فسيكون التسميع ذاتيًا.'}</p>
        ${this.disclaimer()}
      </div>`;
  }

  // ===== الجلسة =====
  async startSession({ surah, from, to, chunkN, reps, kind = 'new', itemId = null }) {
    this.body && (this.body.innerHTML = '<p class="empty-state">جارٍ تجهيز الآيات…</p>');
    let verses;
    try { verses = await this.loadVerses(surah); }
    catch { return this.app.showToast('تعذر تحميل الآيات. تحقق من الاتصال أو نزّل السورة من قسم التنزيلات للعمل بدون إنترنت.'); }
    const slice = verses.filter(v => { const n = Number(v.verse_key.split(':')[1]); return n >= from && n <= to; })
      .map(v => ({ verse_key: v.verse_key, words: refWords(v) }));
    if (!slice.length) return this.app.showToast('نطاق الآيات غير صحيح.');
    const chunks = chunkVerses(slice.map(v => ({ ...v })), { versesPerChunk: chunkN, maxWords: 45 });
    this.sess = { surah, from, to, reps, kind, itemId, chunks, ci: 0, order: chunks.map((_, i) => i), oi: 0, drill: false, phase: 'listen', results: [], hints: new Set(), hintStage: new Map(), mode: Listener.supported ? 'mic' : 'self', transcript: '', align: null, rep: 0 };
    this.lastSurah = surah; this.chunkN = chunkN; this.repsN = reps;
    this.beginChunk();
  }

  chunkWords() { return this.sess.chunks[this.sess.ci].flatMap(v => v.words); }
  chunkRange() { const c = this.sess.chunks[this.sess.ci]; return [Number(c[0].verse_key.split(':')[1]), Number(c[c.length - 1].verse_key.split(':')[1])]; }

  beginChunk() {
    const s = this.sess; s.hints = new Set(); s.hintStage = new Map(); s.autoDone = false; clearTimeout(this._auto); clearTimeout(this._nudge); s.transcript = ''; s.align = null; s.rep = 0;
    this.listener?.reset();
    if (s.reps > 0) { s.phase = 'listen'; this.renderSession(); this.playChunk(); }
    else { s.phase = 'recite'; this.renderSession(); }
  }

  playChunk() {
    const s = this.sess; const [a, b] = this.chunkRange();
    this.app.player.playRange(s.surah, a, b, Math.max(1, s.reps), this.hifzReciter(), {
      onRepeat: (n) => { s.rep = n; this.updateListenCounter(); },
      onDone: () => { if (this.sess === s && s.phase === 'listen') { s.rep = s.reps; this.updateListenCounter(true); } }
    });
    s.rep = 1; this.updateListenCounter();
  }

  updateListenCounter(done = false) {
    const el = document.getElementById('hf-rep'); if (!el) return;
    el.textContent = done ? 'انتهى الاستماع. جاهز للتسميع؟' : `الاستماع: المرة ${nf.format(this.sess.rep)} من ${nf.format(this.sess.reps)}`;
  }

  wordHtml(i, w, cls = '', extra = '', label = null) { return `<span class="hf-w ${cls}" data-i="${i}" data-full="${esc(w.show)}">${esc(label ?? w.show)}${extra}</span>`; }

  // أول حرف (مع تشكيله) من الكلمة، للتلميح الخفيف
  firstLetter(show) { const m = String(show).match(/^[\u0621-\u064A\u0671][\u064B-\u065F\u0670\u06D6-\u06ED]*/); return (m ? m[0] : String(show).charAt(0)) + '…'; }

  // الكلمات التي تظهر دائمًا في وضع «أول كلمة من كل آية»
  anchorSet(words) {
    const set = new Set();
    if (this.prefs().tmode !== 'first') return set;
    words.forEach((w, i) => { if (i === 0 || words[i - 1].verseKey !== w.verseKey) set.add(i); });
    return set;
  }

  renderSession() {
    const s = this.sess;
    if (s.phase === 'summary') return this.renderSummary();
    const words = this.chunkWords(); const [a, b] = this.chunkRange();
    const name = this.app.chapters[s.surah - 1].name_arabic;
    let text = '';
    let controls = '';
    if (s.phase === 'listen') {
      text = words.map((w, i) => this.wordHtml(i, w)).join(' ');
      controls = `<div class="hf-status" id="hf-rep" role="status">الاستماع: المرة ${nf.format(s.rep || 1)} من ${nf.format(s.reps)}</div>
        <div class="hf-btns"><button class="btn btn-outline" data-hf-replay type="button"><span>أعد الاستماع</span></button>
        <button class="btn btn-primary" data-hf-torecite type="button">${icon('eyeOff')}<span>أخفِ وابدأ التسميع</span></button></div>`;
    } else if (s.phase === 'recite') {
      const al = s.align; const anchors = this.anchorSet(words);
      text = words.map((w, i) => {
        const st = al?.words[i]?.status;
        if (st === 'ok') return this.wordHtml(i, w, 'w-ok');
        if (st === 'close') return this.wordHtml(i, w, 'w-close');
        if (anchors.has(i)) return this.wordHtml(i, w, 'w-anchor');
        if (s.hints.has(i)) return this.wordHtml(i, w, 'w-hint');
        if (s.hintStage.get(i) === 1) return this.wordHtml(i, w, 'w-letter', '', this.firstLetter(w.show));
        return this.wordHtml(i, w, 'w-hidden');
      }).join(' ');
      controls = s.mode === 'mic' ? `
        <div class="hf-status" id="hf-live" role="status">${this.listener?.active ? 'أسمعك… اقرأ المقطع من حفظك' : 'اضغط الميكروفون وابدأ التسميع'}</div>
        <div class="hf-heard-live" id="hf-heard-live" dir="rtl" aria-live="off"></div>
        <button class="hf-mic ${this.listener?.active ? 'on' : ''}" data-hf-mic type="button" aria-label="الميكروفون">${icon('mic')}</button>
        <div class="hf-btns">
          <button class="btn btn-outline btn-sm" data-hf-hint type="button"><span>تلميح</span></button>
          <button class="btn btn-outline btn-sm" data-hf-selfmode type="button"><span>بدون ميكروفون</span></button>
          <button class="btn btn-primary btn-sm" data-hf-done type="button">${icon('check')}<span>انتهيت</span></button>
        </div>
        <p class="hf-note">التلميح الأول يُظهر أول حرف من الكلمة التالية، والثاني يُظهر الكلمة كلها (وتُحسب ناقصة).</p>` : `
        <div class="hf-status">اقرأ المقطع من حفظك، ثم اكشفه وقيّم نفسك بصدق.</div>
        <div class="hf-btns"><button class="btn btn-outline btn-sm" data-hf-hint type="button"><span>تلميح</span></button>
        <button class="btn btn-primary" data-hf-reveal type="button">${icon('eye')}<span>اكشف المقطع</span></button></div>`;
    } else if (s.phase === 'selfrate') {
      text = words.map((w, i) => this.wordHtml(i, w)).join(' ');
      controls = `<div class="hf-status">كيف كان حفظك لهذا المقطع؟</div>
        <div class="hf-rate"><button class="btn btn-primary" data-hf-rate="100" type="button"><span>حفظته كاملًا</span></button>
        <button class="btn btn-gold" data-hf-rate="65" type="button"><span>تعثرت في بعضه</span></button>
        <button class="btn btn-outline" data-hf-rate="30" type="button"><span>لم أحفظه بعد</span></button></div>`;
    } else if (s.phase === 'result') {
      const al = s.align; const sum = al?.summary;
      text = words.map((w, i) => {
        const r = al?.words[i];
        if (!r) return this.wordHtml(i, w);
        const heard = (r.status === 'wrong' || r.status === 'close') && r.heard ? `<small class="hf-heard">سُمع: ${esc(r.heard)}</small>` : '';
        return this.wordHtml(i, w, `w-${r.status}`, heard);
      }).join(' ');
      const acc = sum ? sum.accuracy : s.manualAcc;
      const weak = al ? weakVerses(al.words, words.map(w => w.verseKey)) : [];
      const last = s.oi >= s.order.length - 1;
      controls = `
        <div class="hf-score"><b>${nf.format(acc)}٪</b><span>${acc >= 90 ? 'ما شاء الله، حفظ متقن' : acc >= 70 ? 'جيد، راجع الكلمات الملوّنة' : 'تحتاج مزيدًا من التكرار'}</span></div>
        ${sum ? `<ul class="hf-legend"><li class="w-ok">صحيحة ${nf.format(sum.ok)}</li><li class="w-close">قريبة ${nf.format(sum.close)}</li><li class="w-wrong">مختلفة ${nf.format(sum.wrong)}</li><li class="w-missed">منسية ${nf.format(sum.missed)}</li>${sum.extra ? `<li>زائدة ${nf.format(sum.extra)}</li>` : ''}</ul>
        <p class="subtitle">الكلمة «القريبة» قد تكون خطأ في فهم الصوت وليس في حفظك. اسمع المقطع للتأكد.</p>` : ''}
        ${weak.length ? `<div class="hf-weak"><b>آيات تحتاج مراجعة — اضغط للاستماع</b><div class="hf-weak-row">${weak.map(w => `<button class="chip" data-hf-vlisten="${esc(w.verseKey)}" type="button">${icon('play')}<span>الآية ${nf.format(Number(w.verseKey.split(':')[1]))}</span></button>`).join('')}</div></div>` : ''}
        <div class="hf-btns"><button class="btn btn-outline btn-sm" data-hf-listen-again type="button"><span>استمع</span></button>
        <button class="btn btn-outline btn-sm" data-hf-retry type="button"><span>أعد التسميع</span></button>
        <button class="btn btn-primary btn-sm" data-hf-next type="button"><span>${!last ? 'المقطع التالي' : 'إنهاء'}</span></button></div>`;
    }
    this.root.innerHTML = `
      <div class="hf-bar">
        <button class="icon-btn icon-btn-quiet" data-hf-exit type="button" aria-label="إنهاء الجلسة">${icon('back')}</button>
        <div class="hf-bar-title"><strong>سورة ${esc(name)}</strong><small>الآيات ${nf.format(a)}–${nf.format(b)} · ${s.drill ? 'مراجعة الضعيف · ' : ''}المقطع ${nf.format(s.oi + 1)} من ${nf.format(s.order.length)}</small></div>
      </div>
      <progress class="hf-prog" max="${s.order.length}" value="${s.oi + (s.phase === 'result' ? 1 : 0)}"></progress>
      <div class="hf-text" id="hf-text">${text}</div>
      <div class="hf-controls">${controls}</div>
      ${s.phase === 'recite' && s.mode === 'mic' ? '<p class="hf-note">قد يُرسَل الصوت إلى خدمة التعرف الصوتي في متصفحك لتحويله إلى نص. لا يُحفظ شيء في مصحفي.</p>' : ''}
      ${s.phase === 'result' ? this.disclaimer() : ''}`;
  }

  // ملخص الجلسة بعد آخر مقطع: يتيح مراجعة المقاطع الضعيفة قبل الحفظ
  renderSummary() {
    const s = this.sess;
    const name = this.app.chapters[s.surah - 1].name_arabic;
    const done = s.results.filter(Boolean);
    const avg = done.length ? Math.round(done.reduce((x, r) => x + r.acc, 0) / done.length) : 0;
    const weak = s.results.map((r, i) => (r && r.acc < 70 ? i : -1)).filter(i => i >= 0);
    this.root.innerHTML = `
      <div class="hf-bar">
        <button class="icon-btn icon-btn-quiet" data-hf-exit type="button" aria-label="إنهاء الجلسة">${icon('back')}</button>
        <div class="hf-bar-title"><strong>ملخص جلسة سورة ${esc(name)}</strong><small>الآيات ${nf.format(s.from)}–${nf.format(s.to)}</small></div>
      </div>
      <div class="card hf-summary">
        <div class="hf-score"><b>${nf.format(avg)}٪</b><span>${avg >= 90 ? 'ما شاء الله، حفظ متقن' : avg >= 70 ? 'جيد، وبقي القليل للإتقان' : 'تحتاج مزيدًا من التكرار'}</span></div>
        <ul class="hf-sum-list">${s.results.map((r, i) => {
          if (!r) return '';
          const [x, y] = r.range;
          return `<li class="${r.acc >= 90 ? 'good' : r.acc >= 70 ? 'mid' : 'low'}"><span>الآيات ${nf.format(x)}${y !== x ? '–' + nf.format(y) : ''}</span><b>${nf.format(r.acc)}٪</b></li>`;
        }).join('')}</ul>
        <div class="hf-btns">
          ${weak.length ? `<button class="btn btn-gold" data-hf-drill type="button"><span>راجع المقاطع الضعيفة (${nf.format(weak.length)})</span></button>` : ''}
          <button class="btn btn-primary" data-hf-finish type="button">${icon('check')}<span>احفظ النتيجة</span></button>
        </div>
        <p class="subtitle">المقاطع التي دقتها أقل من ٧٠٪ تُعدّ ضعيفة. يمكنك إعادتها الآن أو حفظ النتيجة وستظهر للمراجعة غدًا.</p>
      </div>`;
  }

  // تحديث الكلمات أثناء التسميع بدون إعادة رسم كاملة (لا نقطع الميكروفون)
  liveUpdate() {
    const s = this.sess; if (!s || s.phase !== 'recite') return;
    const words = this.chunkWords();
    s.align = alignRecitation(words.map(w => w.ref), s.transcript, { prefixOnly: true, strictness: this.prefs().strict });
    const el = document.getElementById('hf-text'); if (!el) return;
    const anchors = this.anchorSet(words);
    el.querySelectorAll('.hf-w').forEach(sp => {
      const i = Number(sp.dataset.i); const st = s.align.words[i]?.status;
      const matched = st === 'ok' || st === 'close';
      const stage = s.hintStage.get(i) || 0;
      const anchor = !matched && anchors.has(i), hint = !matched && !anchor && s.hints.has(i), letter = !matched && !anchor && !hint && stage === 1;
      sp.classList.toggle('w-ok', st === 'ok'); sp.classList.toggle('w-close', st === 'close');
      sp.classList.toggle('w-anchor', anchor); sp.classList.toggle('w-hint', hint); sp.classList.toggle('w-letter', letter);
      sp.classList.toggle('w-hidden', !matched && !anchor && !hint && !letter);
      const label = letter ? this.firstLetter(sp.dataset.full) : sp.dataset.full;
      if (sp.textContent !== label) sp.textContent = label;
    });
    const hl = document.getElementById('hf-heard-live');
    if (hl) hl.textContent = s.transcript ? `سُمع: ${s.transcript.split(/\s+/).slice(-8).join(' ')}` : '';
    // اكتمل المقطع: ننهي تلقائيًا بعد لحظة (يمكن الضغط على «انتهيت» قبلها)
    if (s.mode === 'mic' && s.align.summary.judged >= words.length && s.align.words.every(w => w.status === 'ok' || w.status === 'close') && !s.autoDone) {
      s.autoDone = true;
      const live = document.getElementById('hf-live'); if (live) live.textContent = 'أحسنت! أتممت المقطع…';
      this._auto = setTimeout(() => { if (this.sess === s && s.phase === 'recite') this.finishAttempt(); }, 1100);
    }
  }

  // إن سكت المسمّع طويلًا نذكّره بالتلميح
  armNudge() {
    clearTimeout(this._nudge);
    this._nudge = setTimeout(() => {
      const l = document.getElementById('hf-live');
      if (l && this.sess?.phase === 'recite' && this.listener?.active) l.textContent = 'توقفت؟ اضغط «تلميح» ليظهر لك أول حرف من الكلمة التالية.';
    }, 8000);
  }

  startListening() {
    // نقرأ الجلسة الحالية وقت كل حدث (لا نحتفظ بنسخة قديمة منها) كي يعمل التسميع في الجلسات التالية
    if (!this.listener) this.listener = new Listener({
      onText: (t) => { if (!this.sess) return; this.sess.transcript = t; this.liveUpdate(); this.armNudge(); },
      onState: (on) => { const m = this.root.querySelector('[data-hf-mic]'); m?.classList.toggle('on', on); const l = document.getElementById('hf-live'); if (l && this.sess?.phase === 'recite') l.textContent = on ? 'أسمعك… اقرأ المقطع من حفظك' : 'توقف الاستماع. اضغط الميكروفون للمتابعة.'; if (!on) clearTimeout(this._nudge); },
      onError: (err) => {
        const msg = { 'not-allowed': 'لم يُسمح باستخدام الميكروفون. فعّل الإذن من إعدادات المتصفح، أو استخدم التسميع بدون ميكروفون.', 'service-not-allowed': 'خدمة التعرف الصوتي غير متاحة في هذا المتصفح أو التطبيق. استخدم التسميع بدون ميكروفون.', network: 'التعرف الصوتي يحتاج اتصالًا بالإنترنت. استخدم التسميع بدون ميكروفون.', 'audio-capture': 'لم يُعثر على ميكروفون.', unsupported: 'متصفحك لا يدعم التعرف على الكلام.' }[err] || 'تعذر تشغيل التعرف الصوتي. يمكنك المتابعة بالتسميع بدون ميكروفون.';
        this.app.showToast(msg);
        if (['service-not-allowed', 'unsupported', 'network'].includes(err) && this.sess) { this.sess.mode = 'self'; this.renderSession(); }
      }
    });
    this.listener.lang = this.prefs().lang;
    this.app.player?.audio.pause();
    this.listener.reset(); this.sess.transcript = '';
    this.listener.start();
    this.armNudge();
  }

  endListening() { clearTimeout(this._nudge); try { this.listener?.stop(); } catch {} }

  finishAttempt() {
    const s = this.sess; if (!s) return;
    clearTimeout(this._auto); this.endListening();
    const words = this.chunkWords();
    const al = alignRecitation(words.map(w => w.ref), s.transcript, { prefixOnly: false, strictness: this.prefs().strict });
    // الكلمات التي ظهرت كاملة بالتلميح الثاني تُحسب منسية
    s.hints.forEach(i => { if (al.words[i] && al.words[i].status !== 'missed') { al.words[i] = { status: 'missed', heard: null }; } });
    al.summary = (() => { const c = { ok: 0, close: 0, wrong: 0, missed: 0 }; al.words.forEach(w => c[w.status]++); const n = al.words.length; return { ...c, pending: 0, extra: al.extras.length, total: n, judged: n, accuracy: Math.round(((c.ok + c.close * 0.5) / n) * 100) }; })();
    s.align = al; s.phase = 'result';
    if (!s.transcript.trim()) this.app.showToast('لم يصل أي كلام. تأكد من الميكروفون أو استخدم التسميع بدون ميكروفون.');
    this.renderSession();
  }

  recordChunk(acc) { const s = this.sess; s.results[s.ci] = { acc, range: this.chunkRange() }; }

  nextChunk() {
    const s = this.sess;
    const acc = s.align?.summary ? s.align.summary.accuracy : s.manualAcc;
    this.recordChunk(acc);
    s.oi++;
    if (s.oi < s.order.length) { s.ci = s.order[s.oi]; return this.beginChunk(); }
    this.endListening(); this.app.player?.stopRange?.();
    if (s.chunks.length === 1) return this.finishSession(); // مقطع واحد: لا حاجة لملخص
    s.phase = 'summary'; this.renderSession();
  }

  finishSession() {
    const s = this.sess;
    const accs = s.results.filter(Boolean).map(r => r.acc);
    const avg = Math.round(accs.reduce((a, b) => a + b, 0) / Math.max(1, accs.length));
    const { items, plan } = this.d();
    const id = `${s.surah}:${s.from}-${s.to}`;
    const existing = items.find(i => i.id === id);
    const box = existing ? boxAfterReview(existing.box, avg) : 0;
    const item = { id, surah: s.surah, from: s.from, to: s.to, box, lastAcc: avg, lastAt: Date.now(), status: avg >= 70 ? 'memorized' : 'learning', nextReview: avg >= 70 ? nextReviewAfter(box) : Date.now() + DAY, addedAt: existing?.addedAt || Date.now() };
    const next = existing ? items.map(i => i.id === id ? item : i) : [...items, item];
    this.put({ hifzItems: next });
    this.addLog(existing ? { reviews: 1 } : { newAyat: (s.to - s.from + 1) });
    // تقدّم الخطة
    if (plan && plan.surah === s.surah && avg >= 70) {
      const r = this.planRange(plan);
      if (r && r.from === s.from && r.to <= s.to) this.put({ hifzPlan: { ...plan, next: s.to + 1, doneToday: dayKey() } });
    }
    const days = REVIEW_DAYS[Math.min(box, REVIEW_DAYS.length - 1)];
    this.sess = null; this.endListening(); this.app.player?.stopRange?.();
    const more = this.queue?.length || 0;
    this.tab = 'saved'; this.render();
    this.app.showToast(avg >= 70 ? `حُفظ المقطع. المراجعة القادمة بعد ${nf.format(days)} ${days === 1 ? 'يوم' : 'أيام'} بإذن الله.` : 'سُجّل المقطع كقيد الحفظ وسيظهر للمراجعة غدًا.');
    if (more) setTimeout(() => this.runNextQueued(), 900); // المقطع التالي من مراجعة اليوم
  }

  // ===== الخطة =====
  planRange(plan) {
    const ch = this.app.chapters[plan.surah - 1];
    if (plan.next > ch.verses_count) return null;
    return { from: plan.next, to: Math.min(ch.verses_count, plan.next + plan.perDay - 1) };
  }

  renderPlan() {
    const { plan, goals } = this.d();
    const t = this.todayLog();
    const wk = this.weekReviews();
    let planHtml;
    if (plan) {
      const ch = this.app.chapters[plan.surah - 1];
      const done = Math.min(plan.next - 1, ch.verses_count);
      const left = Math.max(0, ch.verses_count - done);
      const days = Math.ceil(left / plan.perDay);
      const fin = new Date(Date.now() + days * DAY);
      const r = this.planRange(plan);
      planHtml = `<div class="card"><h3>خطة حفظ سورة ${esc(ch.name_arabic)}</h3>
        <progress max="${ch.verses_count}" value="${done}"></progress>
        <p class="stat-line">حُفظ ${nf.format(done)} من ${nf.format(ch.verses_count)} آية — ${plan.perDay} آيات يوميًا</p>
        <p class="stat-line">${r ? `ورد اليوم: الآيات ${nf.format(r.from)}–${nf.format(r.to)} · الانتهاء المتوقع ${new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }).format(fin)}` : 'أتممت حفظ السورة. بارك الله فيك!'}</p>
        <div class="hf-btns">${r ? '<button class="btn btn-primary btn-sm" data-hf-plan-start type="button"><span>ابدأ ورد اليوم</span></button>' : ''}<button class="btn btn-outline btn-sm" data-hf-plan-del type="button"><span>حذف الخطة</span></button></div></div>`;
    } else {
      planHtml = `<div class="card"><h3>إنشاء خطة حفظ</h3>
        <label class="pr-lab" for="hp-surah">السورة</label><select id="hp-surah" class="select">${this.surahOptions(114)}</select>
        <div class="hf-range"><div><label class="pr-lab" for="hp-from">البداية من آية</label><input id="hp-from" class="input input-sm" type="number" min="1" value="1" inputmode="numeric" /></div>
        <div><label class="pr-lab" for="hp-per">آيات كل يوم</label><input id="hp-per" class="input input-sm" type="number" min="1" max="50" value="${goals.dailyAyat}" inputmode="numeric" /></div></div>
        <button class="btn btn-primary" data-hf-plan-save type="button"><span>إنشاء الخطة</span></button>
        <p class="subtitle">تُرتَّب المراجعات تلقائيًا بعد كل جلسة: بعد يوم ثم 3 أيام ثم أسبوع فأسبوعين فشهر.</p></div>`;
    }
    this.body.innerHTML = `${planHtml}
      <div class="card"><h3>أهدافي</h3>
        <p class="stat-line">اليوم: ${nf.format(t.newAyat)} / ${nf.format(goals.dailyAyat)} آية جديدة</p>
        <progress max="${goals.dailyAyat}" value="${Math.min(t.newAyat, goals.dailyAyat)}"></progress>
        <p class="stat-line">هذا الأسبوع: ${nf.format(wk)} / ${nf.format(goals.weeklyReviews)} مراجعة</p>
        <progress max="${goals.weeklyReviews}" value="${Math.min(wk, goals.weeklyReviews)}"></progress>
        <div class="hf-range"><div><label class="pr-lab" for="hg-daily">هدف الآيات اليومي</label><input id="hg-daily" class="input input-sm" type="number" min="1" max="100" value="${goals.dailyAyat}" inputmode="numeric" /></div>
        <div><label class="pr-lab" for="hg-weekly">هدف المراجعات الأسبوعي</label><input id="hg-weekly" class="input input-sm" type="number" min="1" max="100" value="${goals.weeklyReviews}" inputmode="numeric" /></div></div></div>`;
  }

  renderSaved() {
    const { items } = this.d();
    const mem = this.memorizedAyat();
    const pct = ((mem / TOTAL_AYAT) * 100).toFixed(1);
    const fmtDate = (ms) => { const d = Math.ceil((ms - Date.now()) / DAY); return d <= 0 ? 'مستحقة الآن' : d === 1 ? 'غدًا' : `بعد ${nf.format(d)} أيام`; };
    const sorted = [...items].sort((a, b) => a.nextReview - b.nextReview);
    this.body.innerHTML = `
      <div class="card hf-stats"><div class="hf-big"><b>${nf.format(mem)}</b><span>آية محفوظة من ${nf.format(TOTAL_AYAT)}</span></div>
        <progress max="${TOTAL_AYAT}" value="${mem}"></progress><p class="stat-line">${nf.format(Number(pct))}٪ من القرآن الكريم</p>${this.streak() ? `<p class="stat-line">المواظبة: ${nf.format(this.streak())} ${this.streak() === 1 ? 'يوم' : this.streak() <= 10 ? 'أيام' : 'يومًا'} متتالية</p>` : ''}</div>
      ${sorted.length ? `<div class="hf-items">${sorted.map(i => `
        <div class="hf-item" data-hf-id="${esc(i.id)}">
          <div class="hf-item-main"><strong>سورة ${esc(this.app.chapters[i.surah - 1].name_arabic)}</strong><small>الآيات ${nf.format(i.from)}–${nf.format(i.to)} · آخر نتيجة ${nf.format(i.lastAcc)}٪</small></div>
          <span class="hf-badge ${i.nextReview <= Date.now() ? 'due' : ''}">${i.status === 'learning' ? 'قيد الحفظ · ' : ''}${fmtDate(i.nextReview)}</span>
          <button class="btn btn-secondary btn-sm" data-hf-redo="${esc(i.id)}" type="button"><span>راجع</span></button>
          <button class="icon-btn icon-btn-quiet" data-hf-remove="${esc(i.id)}" type="button" aria-label="حذف">${icon('trash')}</button>
        </div>`).join('')}</div>` : '<p class="empty-state">لا توجد محفوظات مسجلة بعد. ابدأ تسميعًا جديدًا وسيُسجَّل المقطع هنا تلقائيًا.</p>'}
      <details class="note-details"><summary>متى أراجع؟</summary><div class="notice-bar">بعد إتمام كل مقطع يُحدَّد موعد مراجعته: يوم، 3 أيام، أسبوع، أسبوعان، شهر، شهران. تزيد الفترة إذا كانت دقتك 90٪ فأكثر، وتقصر إذا قلّت عن 70٪.</div></details>`;
  }

  // ===== الأحداث =====
  onChange(e) {
    const id = e.target.id;
    if (id === 'hf-surah') {
      const c = this.app.chapters[Number(e.target.value) - 1];
      document.getElementById('hf-from').value = 1; document.getElementById('hf-to').value = Math.min(5, c.verses_count);
    } else if (id === 'hg-daily' || id === 'hg-weekly') {
      const g = { ...this.d().goals, dailyAyat: Math.max(1, parseInt(document.getElementById('hg-daily').value, 10) || 5), weeklyReviews: Math.max(1, parseInt(document.getElementById('hg-weekly').value, 10) || 5) };
      this.put({ hifzGoals: g }); this.renderPlan();
    }
  }

  onClick(e) {
    const t = e.target;
    const tab = t.closest('[data-hf-tab]');
    if (tab) { this.tab = tab.dataset.hfTab; return this.render(); }
    const chip = t.closest('[data-hf-chip] .chip');
    if (chip) {
      const g = chip.parentElement; g.querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c === chip));
      const kind = g.dataset.hfChip;
      if (kind === 'chunk') this.chunkN = Number(chip.dataset.v);
      else if (kind === 'reps') this.repsN = Number(chip.dataset.v);
      else this.setPref(kind, chip.dataset.v); // strict | tmode | lang
      return;
    }

    if (t.closest('[data-hf-start]')) {
      const surah = Number(document.getElementById('hf-surah').value);
      const max = this.app.chapters[surah - 1].verses_count;
      const from = Math.max(1, Math.min(max, parseInt(document.getElementById('hf-from').value, 10) || 1));
      const to = Math.max(from, Math.min(max, parseInt(document.getElementById('hf-to').value, 10) || from));
      return this.startSession({ surah, from, to, chunkN: this.chunkN || 2, reps: this.repsN ?? 3 });
    }
    if (t.closest('[data-hf-review]')) { this.queue = this.dueItems().map(i => i.id); return this.runNextQueued(); }
    if (t.closest('[data-hf-plan-start]')) {
      const plan = this.d().plan; const r = plan && this.planRange(plan); if (!r) return;
      return this.startSession({ surah: plan.surah, from: r.from, to: r.to, chunkN: this.chunkN || 2, reps: this.repsN ?? 3 });
    }
    if (t.closest('[data-hf-plan-save]')) {
      const surah = Number(document.getElementById('hp-surah').value); const max = this.app.chapters[surah - 1].verses_count;
      const from = Math.max(1, Math.min(max, parseInt(document.getElementById('hp-from').value, 10) || 1));
      const per = Math.max(1, Math.min(50, parseInt(document.getElementById('hp-per').value, 10) || 5));
      this.put({ hifzPlan: { surah, next: from, perDay: per, startedAt: dayKey() }, hifzGoals: { ...this.d().goals, dailyAyat: per } });
      return this.renderPlan();
    }
    if (t.closest('[data-hf-plan-del]')) { if (confirm('حذف خطة الحفظ الحالية؟ (المحفوظات المسجلة تبقى)')) { this.put({ hifzPlan: null }); this.renderPlan(); } return; }
    const redo = t.closest('[data-hf-redo]');
    if (redo) { const it = this.d().items.find(i => i.id === redo.dataset.hfRedo); if (it) this.startSession({ surah: it.surah, from: it.from, to: it.to, chunkN: this.chunkN || 3, reps: 1, kind: 'review', itemId: it.id }); return; }
    const rem = t.closest('[data-hf-remove]');
    if (rem) { if (confirm('حذف هذا المقطع من محفوظاتك؟')) { this.put({ hifzItems: this.d().items.filter(i => i.id !== rem.dataset.hfRemove) }); this.renderSaved(); this.app.updateHifzBadge?.(); } return; }

    // داخل الجلسة
    const s = this.sess; if (!s) return;
    if (t.closest('[data-hf-exit]')) { if (s.results.length && !confirm('إنهاء الجلسة؟ لن تُحفظ المقاطع غير المكتملة.')) return; this.queue = null; clearTimeout(this._auto); this.sess = null; this.endListening(); this.app.player?.stopRange?.(); return this.render(); }
    if (t.closest('[data-hf-replay]') || t.closest('[data-hf-listen-again]')) { if (s.phase === 'result') { s.phase = 'listen'; this.renderSession(); } return this.playChunk(); }
    if (t.closest('[data-hf-torecite]')) { this.app.player?.stopRange?.(); s.phase = 'recite'; return this.renderSession(); }
    if (t.closest('[data-hf-mic]')) { return this.listener?.active ? this.endListening() : this.startListening(); }
    if (t.closest('[data-hf-hint]')) {
      // تلميح على مرحلتين للكلمة التالية: أول حرف، ثم الكلمة كاملة (تُحسب ناقصة)
      const al = s.align; const words = this.chunkWords(); const anchors = this.anchorSet(words);
      const idx = words.findIndex((_, i) => !(al?.words[i] && (al.words[i].status === 'ok' || al.words[i].status === 'close')) && !s.hints.has(i) && !anchors.has(i));
      if (idx >= 0) {
        if ((s.hintStage.get(idx) || 0) === 0) s.hintStage.set(idx, 1);
        else { s.hintStage.set(idx, 2); s.hints.add(idx); }
        this.liveUpdate();
      }
      return;
    }
    if (t.closest('[data-hf-selfmode]')) { this.endListening(); s.mode = 'self'; return this.renderSession(); }
    if (t.closest('[data-hf-done]')) return this.finishAttempt();
    if (t.closest('[data-hf-reveal]')) { s.phase = 'selfrate'; return this.renderSession(); }
    const rate = t.closest('[data-hf-rate]');
    if (rate) { s.manualAcc = Number(rate.dataset.hfRate); s.align = null; s.phase = 'result'; return this.renderSession(); }
    if (t.closest('[data-hf-retry]')) { s.phase = 'recite'; s.hints = new Set(); s.hintStage = new Map(); s.autoDone = false; clearTimeout(this._auto); s.align = null; s.transcript = ''; this.listener?.reset(); return this.renderSession(); }
    if (t.closest('[data-hf-next]')) return this.nextChunk();
    if (t.closest('[data-hf-finish]')) return this.finishSession();
    if (t.closest('[data-hf-drill]')) {
      const weak = s.results.map((r, i) => (r && r.acc < 70 ? i : -1)).filter(i => i >= 0);
      if (!weak.length) return;
      s.order = weak; s.oi = 0; s.ci = weak[0]; s.drill = true;
      return this.beginChunk();
    }
    const vl = t.closest('[data-hf-vlisten]');
    if (vl) { const n = Number(vl.dataset.hfVlisten.split(':')[1]); this.app.player.playRange(s.surah, n, n, 1, this.hifzReciter(), {}); return; }
  }
}
