import { alignRecitation, normalizeWord, chunkVerses, boxAfterReview, nextReviewAfter, REVIEW_DAYS } from './hifz-engine.js';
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
  constructor({ onText, onState, onError }) { Object.assign(this, { onText, onState, onError }); this.base = ''; this.live = ''; this.active = false; this.rec = null; this.restarts = 0; }
  static get supported() { return !!SR; }
  text() { return `${this.base} ${this.live}`.trim(); }
  start() {
    if (!SR) return this.onError('unsupported');
    this.active = true; this.restarts = 0; this._open();
  }
  _open() {
    const r = new SR();
    r.lang = 'ar-SA'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = (e) => {
      let t = '';
      for (let i = 0; i < e.results.length; i++) t += ' ' + e.results[i][0].transcript;
      this.live = t.trim();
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
    const plan = this.d().plan;
    const todayRange = plan ? this.planRange(plan) : null;
    this.body.innerHTML = `
      ${due.length ? `<button class="hf-due" data-hf-review type="button">${icon('clock')}<span><strong>مراجعة اليوم</strong><small>${nf.format(due.length)} ${due.length === 1 ? 'مقطع مستحق' : 'مقاطع مستحقة'} للمراجعة</small></span>${icon('chevron')}</button>` : ''}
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
    this.sess = { surah, from, to, reps, kind, itemId, chunks, ci: 0, phase: 'listen', results: [], hints: new Set(), mode: Listener.supported ? 'mic' : 'self', transcript: '', align: null, rep: 0 };
    this.lastSurah = surah; this.chunkN = chunkN; this.repsN = reps;
    this.beginChunk();
  }

  chunkWords() { return this.sess.chunks[this.sess.ci].flatMap(v => v.words); }
  chunkRange() { const c = this.sess.chunks[this.sess.ci]; return [Number(c[0].verse_key.split(':')[1]), Number(c[c.length - 1].verse_key.split(':')[1])]; }

  beginChunk() {
    const s = this.sess; s.hints = new Set(); s.transcript = ''; s.align = null; s.rep = 0;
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

  wordHtml(i, w, cls = '', extra = '') { return `<span class="hf-w ${cls}" data-i="${i}">${esc(w.show)}${extra}</span>`; }

  renderSession() {
    const s = this.sess; const words = this.chunkWords(); const [a, b] = this.chunkRange();
    const name = this.app.chapters[s.surah - 1].name_arabic;
    let text = '';
    let controls = '';
    if (s.phase === 'listen') {
      text = words.map((w, i) => this.wordHtml(i, w)).join(' ');
      controls = `<div class="hf-status" id="hf-rep" role="status">الاستماع: المرة ${nf.format(s.rep || 1)} من ${nf.format(s.reps)}</div>
        <div class="hf-btns"><button class="btn btn-outline" data-hf-replay type="button"><span>أعد الاستماع</span></button>
        <button class="btn btn-primary" data-hf-torecite type="button">${icon('eyeOff')}<span>أخفِ وابدأ التسميع</span></button></div>`;
    } else if (s.phase === 'recite') {
      const al = s.align;
      text = words.map((w, i) => {
        const st = al?.words[i]?.status;
        if (st === 'ok') return this.wordHtml(i, w, 'w-ok');
        if (st === 'close') return this.wordHtml(i, w, 'w-close');
        if (s.hints.has(i)) return this.wordHtml(i, w, 'w-hint');
        return this.wordHtml(i, w, 'w-hidden');
      }).join(' ');
      controls = s.mode === 'mic' ? `
        <div class="hf-status" id="hf-live" role="status">${this.listener?.active ? 'أسمعك… اقرأ المقطع من حفظك' : 'اضغط الميكروفون وابدأ التسميع'}</div>
        <button class="hf-mic ${this.listener?.active ? 'on' : ''}" data-hf-mic type="button" aria-label="الميكروفون">${icon('mic')}</button>
        <div class="hf-btns">
          <button class="btn btn-outline btn-sm" data-hf-hint type="button"><span>تلميح</span></button>
          <button class="btn btn-outline btn-sm" data-hf-selfmode type="button"><span>بدون ميكروفون</span></button>
          <button class="btn btn-primary btn-sm" data-hf-done type="button">${icon('check')}<span>انتهيت</span></button>
        </div>` : `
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
      controls = `
        <div class="hf-score"><b>${nf.format(acc)}٪</b><span>${acc >= 90 ? 'ما شاء الله، حفظ متقن' : acc >= 70 ? 'جيد، راجع الكلمات الملوّنة' : 'تحتاج مزيدًا من التكرار'}</span></div>
        ${sum ? `<ul class="hf-legend"><li class="w-ok">صحيحة ${nf.format(sum.ok)}</li><li class="w-close">قريبة ${nf.format(sum.close)}</li><li class="w-wrong">مختلفة ${nf.format(sum.wrong)}</li><li class="w-missed">منسية ${nf.format(sum.missed)}</li>${sum.extra ? `<li>زائدة ${nf.format(sum.extra)}</li>` : ''}</ul>
        <p class="subtitle">الكلمة «القريبة» قد تكون خطأ في فهم الصوت وليس في حفظك. اسمع المقطع للتأكد.</p>` : ''}
        <div class="hf-btns"><button class="btn btn-outline btn-sm" data-hf-listen-again type="button"><span>استمع</span></button>
        <button class="btn btn-outline btn-sm" data-hf-retry type="button"><span>أعد التسميع</span></button>
        <button class="btn btn-primary btn-sm" data-hf-next type="button"><span>${s.ci < s.chunks.length - 1 ? 'المقطع التالي' : 'إنهاء'}</span></button></div>`;
    }
    this.root.innerHTML = `
      <div class="hf-bar">
        <button class="icon-btn icon-btn-quiet" data-hf-exit type="button" aria-label="إنهاء الجلسة">${icon('back')}</button>
        <div class="hf-bar-title"><strong>سورة ${esc(name)}</strong><small>الآيات ${nf.format(a)}–${nf.format(b)} · المقطع ${nf.format(s.ci + 1)} من ${nf.format(s.chunks.length)}</small></div>
      </div>
      <progress class="hf-prog" max="${s.chunks.length}" value="${s.ci + (s.phase === 'result' ? 1 : 0)}"></progress>
      <div class="hf-text" id="hf-text">${text}</div>
      <div class="hf-controls">${controls}</div>
      ${s.phase === 'recite' && s.mode === 'mic' ? '<p class="hf-note">قد يُرسَل الصوت إلى خدمة التعرف الصوتي في متصفحك لتحويله إلى نص. لا يُحفظ شيء في مصحفي.</p>' : ''}
      ${s.phase === 'result' ? this.disclaimer() : ''}`;
  }

  // تحديث الكلمات أثناء التسميع بدون إعادة رسم كاملة (لا نقطع الميكروفون)
  liveUpdate() {
    const s = this.sess; if (!s || s.phase !== 'recite') return;
    const words = this.chunkWords();
    s.align = alignRecitation(words.map(w => w.ref), s.transcript, { prefixOnly: true });
    const el = document.getElementById('hf-text'); if (!el) return;
    el.querySelectorAll('.hf-w').forEach(sp => {
      const i = Number(sp.dataset.i); const st = s.align.words[i]?.status;
      sp.classList.toggle('w-ok', st === 'ok'); sp.classList.toggle('w-close', st === 'close');
      sp.classList.toggle('w-hidden', st !== 'ok' && st !== 'close' && !s.hints.has(i));
      sp.classList.toggle('w-hint', st !== 'ok' && st !== 'close' && s.hints.has(i));
    });
    if (s.align.summary.judged && s.align.summary.judged >= words.length && s.align.words.every(w => w.status === 'ok' || w.status === 'close')) {
      const live = document.getElementById('hf-live'); if (live) live.textContent = 'أحسنت! أتممت المقطع. اضغط «انتهيت».';
    }
  }

  startListening() {
    const s = this.sess;
    if (!this.listener) this.listener = new Listener({
      onText: (t) => { s.transcript = t; this.liveUpdate(); },
      onState: (on) => { const m = this.root.querySelector('[data-hf-mic]'); m?.classList.toggle('on', on); const l = document.getElementById('hf-live'); if (l && this.sess?.phase === 'recite') l.textContent = on ? 'أسمعك… اقرأ المقطع من حفظك' : 'توقف الاستماع. اضغط الميكروفون للمتابعة.'; },
      onError: (err) => {
        const msg = { 'not-allowed': 'لم يُسمح باستخدام الميكروفون. فعّل الإذن من إعدادات المتصفح، أو استخدم التسميع بدون ميكروفون.', 'service-not-allowed': 'خدمة التعرف الصوتي غير متاحة في هذا المتصفح أو التطبيق. استخدم التسميع بدون ميكروفون.', network: 'التعرف الصوتي يحتاج اتصالًا بالإنترنت. استخدم التسميع بدون ميكروفون.', 'audio-capture': 'لم يُعثر على ميكروفون.', unsupported: 'متصفحك لا يدعم التعرف على الكلام.' }[err] || 'تعذر تشغيل التعرف الصوتي. يمكنك المتابعة بالتسميع بدون ميكروفون.';
        this.app.showToast(msg);
        if (['service-not-allowed', 'unsupported', 'network'].includes(err) && this.sess) { this.sess.mode = 'self'; this.renderSession(); }
      }
    });
    this.app.player?.audio.pause();
    this.listener.reset(); s.transcript = '';
    this.listener.start();
  }

  endListening() { try { this.listener?.stop(); } catch {} }

  finishAttempt() {
    const s = this.sess; this.endListening();
    const words = this.chunkWords();
    const al = alignRecitation(words.map(w => w.ref), s.transcript, { prefixOnly: false });
    // الكلمات التي طُلب تلميحها تُحسب منسية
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
    if (s.ci < s.chunks.length - 1) { s.ci++; this.beginChunk(); }
    else this.finishSession();
  }

  finishSession() {
    const s = this.sess;
    const accs = s.results.map(r => r.acc);
    const avg = Math.round(accs.reduce((a, b) => a + b, 0) / accs.length);
    const { items, plan } = this.d();
    const id = `${s.surah}:${s.from}-${s.to}`;
    const existing = items.find(i => i.id === id);
    const box = existing ? boxAfterReview(existing.box, avg) : (avg >= 70 ? 0 : 0);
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
    this.tab = 'saved'; this.render();
    this.app.showToast(avg >= 70 ? `حُفظ المقطع. المراجعة القادمة بعد ${nf.format(days)} ${days === 1 ? 'يوم' : 'أيام'} بإذن الله.` : 'سُجّل المقطع كقيد الحفظ وسيظهر للمراجعة غدًا.');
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
        <progress max="${TOTAL_AYAT}" value="${mem}"></progress><p class="stat-line">${nf.format(Number(pct))}٪ من القرآن الكريم</p></div>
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
    if (chip) { const g = chip.parentElement; g.querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c === chip)); const v = Number(chip.dataset.v); if (g.dataset.hfChip === 'chunk') this.chunkN = v; else this.repsN = v; return; }

    if (t.closest('[data-hf-start]')) {
      const surah = Number(document.getElementById('hf-surah').value);
      const max = this.app.chapters[surah - 1].verses_count;
      const from = Math.max(1, Math.min(max, parseInt(document.getElementById('hf-from').value, 10) || 1));
      const to = Math.max(from, Math.min(max, parseInt(document.getElementById('hf-to').value, 10) || from));
      return this.startSession({ surah, from, to, chunkN: this.chunkN || 2, reps: this.repsN ?? 3 });
    }
    if (t.closest('[data-hf-review]')) { const it = this.dueItems()[0]; if (it) this.startSession({ surah: it.surah, from: it.from, to: it.to, chunkN: this.chunkN || 3, reps: 1, kind: 'review', itemId: it.id }); return; }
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
    if (t.closest('[data-hf-exit]')) { if (s.results.length && !confirm('إنهاء الجلسة؟ لن تُحفظ المقاطع غير المكتملة.')) return; this.sess = null; this.endListening(); this.app.player?.stopRange?.(); return this.render(); }
    if (t.closest('[data-hf-replay]') || t.closest('[data-hf-listen-again]')) { if (s.phase === 'result') { s.phase = 'listen'; this.renderSession(); } return this.playChunk(); }
    if (t.closest('[data-hf-torecite]')) { this.app.player?.stopRange?.(); s.phase = 'recite'; return this.renderSession(); }
    if (t.closest('[data-hf-mic]')) { return this.listener?.active ? this.endListening() : this.startListening(); }
    if (t.closest('[data-hf-hint]')) {
      const al = s.align; const words = this.chunkWords();
      const idx = words.findIndex((_, i) => !(al?.words[i] && (al.words[i].status === 'ok' || al.words[i].status === 'close')) && !s.hints.has(i));
      if (idx >= 0) { s.hints.add(idx); const sp = document.querySelector(`.hf-w[data-i="${idx}"]`); sp?.classList.remove('w-hidden'); sp?.classList.add('w-hint'); }
      return;
    }
    if (t.closest('[data-hf-selfmode]')) { this.endListening(); s.mode = 'self'; return this.renderSession(); }
    if (t.closest('[data-hf-done]')) return this.finishAttempt();
    if (t.closest('[data-hf-reveal]')) { s.phase = 'selfrate'; return this.renderSession(); }
    const rate = t.closest('[data-hf-rate]');
    if (rate) { s.manualAcc = Number(rate.dataset.hfRate); s.align = null; s.phase = 'result'; return this.renderSession(); }
    if (t.closest('[data-hf-retry]')) { s.phase = 'recite'; s.hints = new Set(); s.align = null; s.transcript = ''; this.listener?.reset(); return this.renderSession(); }
    if (t.closest('[data-hf-next]')) return this.nextChunk();
  }
}
