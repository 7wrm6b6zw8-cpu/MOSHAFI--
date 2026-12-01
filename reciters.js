// مكتبة القراء الموحّدة.
// المصدر 1 (qc): Quran.com API — سبعة قراء مع توقيت الكلمات (النظام الأصلي في التطبيق، لم يُحذف).
// المصدر 2 (mq): واجهة mp3quran.net الرسمية للمطورين — مئات القراء وروايات متعددة. تُجلب القائمة حيًّا وتُخبَّأ محليًا،
//                فلا توجد أي روابط مكتوبة يدويًا في الكود، وكل ما يظهر في التطبيق موجود فعلًا في مصدره.
// الصور: لا تُستخدم صور أشخاص لعدم وجود مصدر مرخّص؛ تُعرض أيقونة بالحرف الأول من الاسم.
import { API_BASE, MQ_BASE } from './config.js';
import { normalizeArabic } from './data.js';

export const QC_RECITERS = [
  { id: 7, name: 'مشاري راشد العفاسي', style: 'مرتل' },
  { id: 2, name: 'عبد الباسط عبد الصمد', style: 'مرتل' },
  { id: 3, name: 'عبد الرحمن السديس', style: 'مرتل' },
  { id: 4, name: 'أبو بكر الشاطري', style: 'مرتل' },
  { id: 5, name: 'هاني الرفاعي', style: 'مرتل' },
  { id: 6, name: 'محمود خليل الحصري', style: 'مرتل' },
  { id: 10, name: 'سعود الشريم', style: 'مرتل' }
];

// تصنيف «الأجيال»: يطابق على الاسم بعد التطبيع وحذف المسافات، فلا نحتاج أرقام تعريف ثابتة.
// القائمتان قابلتان للتوسعة: أضف جزءًا مميزًا من اسم القارئ (يُطابق بدون مسافات وبدون همزات).
export const OLD_MASTERS = [
  'عبدالباسطعبدالصمد', 'المنشاوي', 'محمودخليلالحصري', 'مصطفياسماعيل', 'محمودعليالبنا', 'محمدرفعت',
  'الطبلاوي', 'شعيشع', 'عليحجاجالسويسي', 'محمودعبدالحكم', 'عبدالفتاحالشعشاعي', 'محمودالشيخالمنشاوي',
  'ابراهيمالاخضر', 'عليالحذيفي', 'محمدايوب', 'عبداللهالمطرود', 'خليفةالطنيجي', 'صديقالمنشاوي', 'احمدنعينع'
];
export const CONTEMPORARY = [
  'مشاريراشدالعفاسي', 'مشاريالعفاسي', 'ماهرالمعيقلي', 'عبدالرحمنالسديس', 'سعودالشريم', 'ياسرالدوسري', 'هانيالرفاعي',
  'فارسعباد', 'ادريسابكر', 'عبداللهالجهني', 'ناصرالقطامي', 'سعدالغامدي', 'احمدالعجمي', 'صلاحالبدير', 'بدرالتركي',
  'محمدالمحيسني', 'عبداللهبصفر', 'ياسرسلامه', 'محمدالبراك', 'ابوبكرالشاطري', 'توفيقالصايغ', 'ماجدالزامل',
  'عبدالودودحنيف', 'اسلامصبحي', 'رعدالكردي', 'خالدالجليل', 'منصورالسالمي', 'محمداللحيدان', 'ابراهيمالجرمي',
  'عبدالعزيزالزهراني', 'فهدالكندري', 'مشاريالخراز', 'نبيلالرفاعي', 'احمدالنفيس', 'وديعاليمني'
];

const squash = (s) => normalizeArabic(s).replace(/\s+/g, '');
const matchAny = (name, list) => { const n = squash(name); return list.some(p => n.includes(p)); };

const CACHE_KEY = 'mq_reciters_v1';
const CACHE_TTL = 7 * 24 * 3600 * 1000;
const pad3 = (n) => String(n).padStart(3, '0');

async function jget(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

export class ReciterLibrary {
  constructor() {
    this.storage = null;
    this.reciters = [];        // [{ key, name, gen:'old'|'modern'|'other', recitations:[...] }]
    this.byKey = new Map();    // recitation key → recitation (مع reciter)
    this.status = 'idle';      // idle | loading | ready | offline-cache | error
    this.timingReads = null;   // خريطة folder_url → read id (للتوقيتات)
    this._listeners = new Set();
    this._seedQc();
  }

  attach(storage) { this.storage = storage; }
  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  _emit() { this._listeners.forEach(fn => { try { fn(); } catch {} }); }

  _seedQc() {
    for (const r of QC_RECITERS) {
      const rec = { key: String(r.id), provider: 'qc', qcId: r.id, riwaya: 'حفص عن عاصم', style: r.style, label: `${r.name} (${r.style})`, hasWordSync: true };
      const reciter = { key: `qc:${r.id}`, name: r.name, gen: this._gen(r.name), recitations: [rec], source: 'Quran.com' };
      rec.reciter = reciter;
      this.byKey.set(rec.key, rec);
      this.reciters.push(reciter);
    }
  }

  _gen(name) { return matchAny(name, OLD_MASTERS) ? 'old' : matchAny(name, CONTEMPORARY) ? 'modern' : 'other'; }

  // تحميل قائمة mp3quran: من الكاش فورًا، ثم تحديث من الشبكة إن كان قديمًا
  async load({ force = false } = {}) {
    if (this.status === 'loading') return;
    this.status = 'loading';
    let cached = null;
    if (this.storage) cached = await this.storage.kvGet(CACHE_KEY);
    if (cached?.value?.length) {
      this._ingest(cached.value);
      this.status = 'ready';
      this._emit();
    }
    const fresh = cached && (Date.now() - cached.savedAt) < CACHE_TTL;
    if (fresh && !force) return;
    try {
      const json = await jget(`${MQ_BASE}/reciters?language=ar`);
      const list = json?.reciters || [];
      if (!list.length) throw new Error('empty');
      // نحفظ الحقول اللازمة فقط لتقليل الحجم
      const slim = list.map(r => ({
        id: r.id, name: r.name,
        moshaf: (r.moshaf || []).map(m => ({ id: m.id, name: m.name, server: m.server, surah_list: m.surah_list, surah_total: m.surah_total }))
      }));
      if (this.storage) await this.storage.kvSet(CACHE_KEY, slim);
      this._ingest(slim);
      this.status = 'ready';
    } catch {
      this.status = this.reciters.length > QC_RECITERS.length ? 'offline-cache' : 'error';
    }
    this._emit();
  }

  _ingest(list) {
    // نحذف القديم من mq ثم نعيد البناء
    this.reciters = this.reciters.filter(r => r.recitations[0].provider === 'qc');
    this.reciters.forEach(r => { r.recitations = r.recitations.filter(x => x.provider === 'qc'); });
    for (const k of [...this.byKey.keys()]) if (k.startsWith('mq:')) this.byKey.delete(k);
    const qcByName = new Map(this.reciters.map(r => [squash(r.name), r]));
    for (const r of list) {
      const nm = String(r.name || '').trim();
      // قارئ موجود أصلًا في النظام الأساسي (Quran.com): نضيف تسجيلاته/رواياته إليه بدل تكرار الاسم
      const existing = qcByName.get(squash(nm));
      const reciter = existing || { key: `mq:r${r.id}`, name: nm, gen: null, recitations: [], source: 'mp3quran.net' };
      if (!existing) reciter.gen = this._gen(reciter.name);
      for (const m of (r.moshaf || [])) {
        if (!m.server || !m.surah_list) continue;
        const [riwaya, style] = String(m.name || '').split(' - ').map(s => s.trim());
        const rec = {
          key: `mq:${m.id}`, provider: 'mq', server: m.server.endsWith('/') ? m.server : m.server + '/',
          riwaya: riwaya || 'حفص عن عاصم', style: style || '', surahList: m.surah_list, _set: null,
          label: `${reciter.name} — ${m.name}`, hasWordSync: false, reciter
        };
        reciter.recitations.push(rec);
        this.byKey.set(rec.key, rec);
      }
      if (!existing && reciter.recitations.length) this.reciters.push(reciter);
    }
    this.reciters.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }

  // ---- استعلامات ----
  get(key) { return this.byKey.get(String(key)) || null; }
  getReciterByRecKey(key) { return this.get(key)?.reciter || null; }
  nameOf(key) { const r = this.get(key); return r ? r.reciter.name : 'قارئ'; }
  riwayaOf(key) { return this.get(key)?.riwaya || ''; }
  styleOf(key) { return this.get(key)?.style || ''; }

  hasSurah(rec, surahId) {
    if (!rec) return false;
    if (rec.provider === 'qc') return true;
    if (!rec._set) rec._set = new Set(String(rec.surahList).split(',').map(x => parseInt(x, 10)).filter(Number.isFinite));
    return rec._set.has(surahId);
  }

  // قائمة الروايات المتاحة في المكتبة
  riwayat() {
    const s = new Map();
    for (const r of this.byKey.values()) s.set(r.riwaya, (s.get(r.riwaya) || 0) + 1);
    return [...s.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  }

  // بحث بالاسم + فلاتر
  search({ q = '', gen = 'all', riwaya = 'all' } = {}) {
    const nq = squash(q);
    return this.reciters.filter(r => {
      if (gen !== 'all' && r.gen !== gen) return false;
      if (riwaya !== 'all' && !r.recitations.some(x => x.riwaya === riwaya)) return false;
      return !nq || squash(r.name).includes(nq);
    });
  }

  // أفضل تسجيل افتراضي لقارئ (حفص أولًا ثم الأكثر اكتمالًا)
  defaultRecitation(reciter, riwaya = null) {
    const list = reciter.recitations.filter(x => !riwaya || x.riwaya === riwaya);
    const hafs = list.filter(x => /حفص/.test(x.riwaya));
    const pool = hafs.length ? hafs : list;
    const cnt = (x) => x.surahList ? String(x.surahList).split(',').filter(Boolean).length : 114;
    return pool.slice().sort((a, b) => cnt(b) - cnt(a))[0] || list[0];
  }

  // ---- الحصول على التلاوة (رابط الصوت + بيانات التوقيت) ----
  async getRecitation(key, surahId) {
    const rec = this.get(key);
    if (!rec) throw new Error('قارئ غير معروف');
    if (rec.provider === 'qc') {
      const json = await jget(`${API_BASE}/chapter_recitations/${rec.qcId}/${surahId}?segments=true`);
      const meta = json.audio_file;
      if (!meta?.audio_url) throw new Error('لا يوجد ملف صوتي');
      return { audioUrl: meta.audio_url, audioFileMeta: meta, rec };
    }
    if (!this.hasSurah(rec, surahId)) throw new Error('هذه السورة غير متوفرة لهذا القارئ');
    const audioUrl = `${rec.server}${pad3(surahId)}.mp3`;
    const meta = await this._mqTiming(rec, surahId).catch(() => null);
    return { audioUrl, audioFileMeta: meta, rec };
  }

  // توقيتات الآيات من واجهة mp3quran (متوفرة لبعض القراء فقط). عند الغياب يستخدم المشغل تمييزًا تقريبيًا مع إشعار واضح.
  async _mqTiming(rec, surahId) {
    if (!this.timingReads) {
      const cached = this.storage ? await this.storage.kvGet('mq_timing_reads_v1') : null;
      if (cached?.value && (Date.now() - cached.savedAt) < CACHE_TTL) this.timingReads = cached.value;
      else {
        const reads = await jget(`${MQ_BASE}/ayat_timing/reads`);
        const map = {};
        for (const r of (Array.isArray(reads) ? reads : [])) if (r.folder_url) map[String(r.folder_url).replace(/\/?$/, '/')] = r.id;
        this.timingReads = map;
        if (this.storage) await this.storage.kvSet('mq_timing_reads_v1', map);
      }
    }
    const readId = this.timingReads[rec.server];
    if (!readId) return null;
    const arr = await jget(`${MQ_BASE}/ayat_timing?surah=${surahId}&read=${readId}`);
    const vt = (Array.isArray(arr) ? arr : [])
      .filter(a => a.ayah >= 1 && Number.isFinite(Number(a.start_time)) && Number.isFinite(Number(a.end_time)))
      .map(a => ({ verse_key: `${surahId}:${a.ayah}`, timestamp_from: Number(a.start_time), timestamp_to: Number(a.end_time), segments: [] }));
    return vt.length ? { verse_timings: vt, source: 'mp3quran-timing' } : null;
  }
}

export const library = new ReciterLibrary();

// أيقونة القارئ (الحرف الأول) بدل الصور
export function reciterInitial(name) {
  const clean = String(name || '').replace(/^(الشيخ|الدكتور|د\.|أ\.د\.|القارئ)\s+/, '').trim();
  return clean ? [...clean][0] : '؟';
}
