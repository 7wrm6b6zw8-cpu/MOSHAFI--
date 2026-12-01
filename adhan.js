// مشغّل الأذان.
// - يعمل والتطبيق مفتوح أو في الخلفية. لا يمكن لأي موقع/PWA تشغيل صوت والتطبيق مغلق تمامًا (قيد من المتصفحات)،
//   لذلك يوجد خيار «وضع الانتظار» (صوت صامت متواصل) لإبقاء التطبيق حيًّا، وتصدير التقويم كبديل يعمل والتطبيق مغلق.
// - ملف الأذان: يُبحث عنه بالترتيب: ملف اخترتَه من جهازك ← روابط ADHAN_URLS في config.js ← مجلد ./adhan/ بجانب التطبيق.
//   وإن لم يوجد أي ملف تُشغَّل نغمة تنبيه هادئة بدلًا منه.
import { ADHAN_URLS } from './config.js';

const LOCAL_FILES = { general: './adhan/adhan.mp3', fajr: './adhan/adhan-fajr.mp3' };

// أذانات جاهزة من ويكيميديا كومنز برخص مفتوحة (الاستخدام مشروط بنسبة التسجيل لصاحبه، وهي معروضة في الواجهة).
// الروابط عبر Special:FilePath (تحويل ثابت لملف الأصل). تُحفَظ نسخة على الجهاز عند أول تشغيل ناجح ليعمل بدون إنترنت.
const FP = 'https://commons.wikimedia.org/wiki/Special:FilePath/';
export const BUILTIN = [
  { id: 'aaqib', name: 'أذان (عاقب عزيز)', url: FP + 'The_Adhan_-_Muslim_Call_to_Prayer_-_Aaqib_Azeez.mp3', credit: 'عاقب عزيز — CC BY-SA 4.0 — ويكيميديا كومنز' },
  { id: 'azan', name: 'أذان (تسجيل أندرولر)', url: FP + 'Azan.ogg', credit: 'Andrewler — CC BY-SA 4.0 — ويكيميديا كومنز' },
  { id: 'wiki', name: 'أذان قصير (٢٧ ثانية)', url: FP + 'Adhan_wiki.oga', credit: 'ويكيميديا كومنز — CC BY-SA 2.5' }
];

// ملف WAV صامت مولَّد بالكود (ثانية واحدة) — لفتح قفل الصوت في iOS ولوضع الانتظار
function makeSilentWav(seconds = 1, rate = 8000) {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  w(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128); // 128 = صمت في 8 بت
  return new Blob([buf], { type: 'audio/wav' });
}

export class AdhanPlayer {
  constructor(storage, onChange = () => {}) {
    this.storage = storage;
    this.onChange = onChange;
    this.el = null;            // عنصر الصوت الرئيسي (يُفتح قفله بضغطة المستخدم ثم يُعاد استخدامه)
    this.keepEl = null;        // عنصر الصوت الصامت لوضع الانتظار
    this.unlocked = false;
    this.playing = false;
    this.keeping = false;
    this._silentUrl = null;
    this._blobUrls = [];
  }

  silentUrl() {
    if (!this._silentUrl) this._silentUrl = URL.createObjectURL(makeSilentWav());
    return this._silentUrl;
  }

  // يجب استدعاؤه من داخل ضغطة مستخدم (شرط iOS وأغلب المتصفحات)
  async unlock() {
    try {
      if (!this.el) { this.el = new Audio(); this.el.preload = 'auto'; this.el.setAttribute('playsinline', ''); }
      this.el.src = this.silentUrl();
      await this.el.play();
      this.el.pause();
      this.unlocked = true;
    } catch { this.unlocked = false; }
    this.onChange();
    return this.unlocked;
  }

  // ===== ملفات الأذان المخصصة (محفوظة على الجهاز في IndexedDB) =====
  async getCustom(slot) {
    const rec = await this.storage.kvGet(`adhan_${slot}`);
    return rec?.value?.blob ? rec.value : null;
  }
  async saveCustom(slot, file) {
    if (!file) return false;
    if (file.size > 25 * 1024 * 1024) throw new Error('الملف كبير جدًا (الحد 25 ميجابايت).');
    if (file.type && !file.type.startsWith('audio/') && !/\.(mp3|m4a|aac|wav|ogg|opus)$/i.test(file.name)) throw new Error('اختر ملفًا صوتيًا (mp3 أو m4a أو wav).');
    const ok = await this.storage.kvSet(`adhan_${slot}`, { name: file.name, type: file.type || 'audio/mpeg', blob: file });
    this.onChange();
    return ok;
  }
  async deleteCustom(slot) {
    try { await this.storage.deleteRecord('kv', `adhan_${slot}`); } catch {}
    this.onChange();
  }

  // هل يوجد ملف أذان متاح الآن؟ يرجع وصفًا للمصدر المستخدم أو null
  async describeSource() {
    const g = await this.getCustom('general');
    if (g) return { kind: 'custom', name: g.name };
    const b = this.builtinById(this.choice('general'));
    if (b) return { kind: 'builtin', name: b.name };
    if (ADHAN_URLS.general) return { kind: 'remote', name: 'رابط مضبوط في الإعدادات' };
    try {
      const r = await fetch(LOCAL_FILES.general, { method: 'HEAD', cache: 'no-store' });
      const type = r.headers.get('content-type') || '';
      if (r.ok && !type.includes('text/html')) return { kind: 'bundled', name: 'adhan.mp3' };
    } catch {}
    return null;
  }

  // ===== الأذانات الجاهزة =====
  builtinById(id) { return BUILTIN.find(b => b.id === id) || null; }
  // الاختيار المحفوظ: general = الأذان العام، fajr = أذان الفجر ('same' = نفس العام)
  choice(slot) {
    const st = this.storage.getSettings();
    return slot === 'fajr' ? (st.adhanSoundFajr || 'same') : (st.adhanSound || BUILTIN[0].id);
  }
  setChoice(slot, id) { this.storage.saveSettings(slot === 'fajr' ? { adhanSoundFajr: id } : { adhanSound: id }); this.onChange(); }

  // رابط تشغيل الأذان الجاهز: النسخة المحفوظة على الجهاز إن وُجدت، وإلا الرابط المباشر
  async builtinUrl(id) {
    const b = this.builtinById(id); if (!b) return null;
    const rec = await this.storage.kvGet(`adhan_b_${id}`);
    if (rec?.value?.blob) { const u = URL.createObjectURL(rec.value.blob); this._blobUrls.push(u); return u; }
    return b.url;
  }
  async isCached(id) { return !!(await this.storage.kvGet(`adhan_b_${id}`))?.value?.blob; }

  // يحفظ الأذان الجاهز على الجهاز للعمل بدون إنترنت. يرجع true عند النجاح
  async cacheBuiltin(id) {
    const b = this.builtinById(id); if (!b) return false;
    try {
      const r = await fetch(b.url);
      if (!r.ok) return false;
      const blob = await r.blob();
      if (!blob.size || (blob.type && blob.type.includes('text'))) return false;
      return await this.storage.kvSet(`adhan_b_${id}`, { blob });
    } catch { return false; }
  }

  async previewBuiltin(id) {
    if (!this.el) { this.el = new Audio(); this.el.setAttribute('playsinline', ''); }
    this.stop(true);
    const u = await this.builtinUrl(id); if (!u) return false;
    const ok = await this._tryPlay(u, 1);
    if (ok) { this.playing = true; this.el.onended = () => { this.playing = false; this.onChange(); }; this.onChange(); }
    return ok;
  }

  async candidates(key) {
    const out = [];
    const add = async (slot) => {
      const c = await this.getCustom(slot);
      if (c) { const u = URL.createObjectURL(c.blob); this._blobUrls.push(u); out.push(u); }
    };
    if (key === 'fajr') { await add('fajr'); if (ADHAN_URLS.fajr) out.push(ADHAN_URLS.fajr); }
    await add('general');
    // الأذان الجاهز المختار (للفجر: المختار للفجر إن وُجد)، ثم بقية الجاهزة كاحتياط
    const pick = key === 'fajr' && this.choice('fajr') !== 'same' ? this.choice('fajr') : this.choice('general');
    const order = [pick, ...BUILTIN.map(b => b.id).filter(i => i !== pick)];
    for (const id of order) { const u = await this.builtinUrl(id); if (u) out.push(u); }
    if (ADHAN_URLS.general) out.push(ADHAN_URLS.general);
    if (key === 'fajr') out.push(LOCAL_FILES.fajr);
    out.push(LOCAL_FILES.general);
    return out;
  }

  _tryPlay(url, volume) {
    return new Promise((resolve) => {
      const a = this.el; let done = false;
      const fin = (ok) => { if (!done) { done = true; resolve(ok); } };
      a.onerror = () => fin(false);
      a.loop = false; a.muted = false; a.volume = volume;
      a.src = url;
      const p = a.play();
      if (p && p.then) p.then(() => fin(true)).catch(() => fin(false)); else fin(true);
      setTimeout(() => fin(false), 8000);
    });
  }

  // يشغّل الأذان للصلاة key. يرجع true إن بدأ الصوت، وfalse إن لم يتوفر ملف أو مُنع التشغيل (فيُستخدم بديل)
  async play(key = 'general', volume = 1) {
    if (!this.el) { this.el = new Audio(); this.el.setAttribute('playsinline', ''); }
    this.stop(true);
    for (const url of await this.candidates(key)) {
      if (await this._tryPlay(url, volume)) {
        const b = BUILTIN.find(x => x.url === url);
        if (b) this.cacheBuiltin(b.id); // أول تشغيل ناجح عبر الإنترنت: نحفظ نسخة للعمل بدونه
        this.playing = true;
        this.el.onended = () => { this.playing = false; this.setMedia(false); this.onChange(); };
        this.setMedia(true, key);
        this.onChange();
        return true;
      }
    }
    return false;
  }

  stop(silent = false) {
    try { if (this.el) { this.el.pause(); this.el.currentTime = 0; } } catch {}
    this.playing = false;
    this.setMedia(false);
    if (!silent) this.onChange();
  }

  setMedia(on, key) {
    try {
      if (!('mediaSession' in navigator)) return;
      if (on) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'الأذان', artist: 'مصحفي', artwork: [{ src: './icon-512.png', sizes: '512x512', type: 'image/png' }] });
        navigator.mediaSession.setActionHandler('pause', () => this.stop());
        navigator.mediaSession.setActionHandler('stop', () => this.stop());
      } else {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.setActionHandler('pause', null);
        navigator.mediaSession.setActionHandler('stop', null);
      }
    } catch {}
  }

  // ===== وضع الانتظار: صوت صامت متواصل يبقي التطبيق نشطًا في الخلفية قدر ما يسمح النظام =====
  async startKeepAlive() {
    try {
      if (!this.keepEl) {
        this.keepEl = new Audio(this.silentUrl());
        this.keepEl.loop = true; this.keepEl.volume = 0.01;
        this.keepEl.setAttribute('playsinline', '');
      }
      await this.keepEl.play();
      this.keeping = true;
    } catch { this.keeping = false; }
    this.onChange();
    return this.keeping;
  }
  stopKeepAlive() {
    try { this.keepEl?.pause(); } catch {}
    this.keeping = false;
    this.onChange();
  }
}
