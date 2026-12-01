import { MQ_BASE } from './config.js';
import { icon } from './icons.js';
import { escapeHtml as esc, normalizeArabic } from './data.js';

const CACHE_KEY = 'mq_radios_v1';
const TTL = 3 * 24 * 3600 * 1000;

// الإذاعات: القائمة تُجلب حيًّا من واجهة mp3quran.net الرسمية (لا روابط مكتوبة يدويًا)، ويمكن للمستخدم إضافة بثّ يملك حق استخدامه.
export class RadioManager {
  constructor(app) {
    this.app = app;
    this.storage = app.storage;
    this.pane = document.getElementById('listen-pane-radio');
    this.stations = [];
    this.status = 'idle';
    this.filter = 'all';
    this.q = '';
    this.current = null;
    this.state = 'stopped'; // stopped | loading | playing
    this.audio = document.createElement('audio');
    this.audio.preload = 'none';
    this.audio.id = 'radio-audio';
    document.body.appendChild(this.audio);
    this.triedHttps = false;
  }

  s() { const s = this.storage.getSettings(); return { favs: s.radioFavs || [], custom: s.radioCustom || [], last: s.radioLast || null }; }
  all() { const { custom } = this.s(); return [...custom.map(c => ({ ...c, custom: true })), ...this.stations]; }

  async init() {
    this.pane.addEventListener('click', (e) => this.onClick(e));
    this.pane.addEventListener('input', (e) => { if (e.target.id === 'rd-q') { this.q = e.target.value; this.renderList(); } });
    this.pane.addEventListener('submit', (e) => { e.preventDefault(); this.addCustom(); });
    const a = this.audio;
    a.addEventListener('playing', () => this.setState('playing'));
    a.addEventListener('waiting', () => { if (this.state !== 'stopped') this.setState('loading'); });
    a.addEventListener('pause', () => { if (this.state !== 'loading') this.setState('stopped'); });
    a.addEventListener('error', () => this.onError());
    this.render();
    this.load();
  }

  async load() {
    this.status = 'loading';
    const cached = await this.storage.kvGet(CACHE_KEY);
    if (cached?.value?.length) { this.stations = cached.value; this.status = 'ready'; this.renderList(); }
    if (cached && Date.now() - cached.savedAt < TTL) return;
    try {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
      const r = await fetch(`${MQ_BASE}/radios?language=ar`, { signal: ctrl.signal }); clearTimeout(t);
      if (!r.ok) throw new Error();
      const list = ((await r.json()).radios || []).filter(x => x.url && x.name).map(x => ({ id: `mq${x.id}`, name: String(x.name).trim(), url: String(x.url).trim() }));
      if (!list.length) throw new Error();
      this.stations = list; this.status = 'ready';
      this.storage.kvSet(CACHE_KEY, list);
    } catch { if (!this.stations.length) this.status = 'error'; }
    this.renderList();
  }

  render() {
    this.pane.innerHTML = `
      <div id="rd-now" class="rd-now hidden"></div>
      <div class="rd-tools">
        <input id="rd-q" class="input" type="search" placeholder="ابحث عن إذاعة أو قارئ" aria-label="بحث في الإذاعات" />
        <div class="seg seg-wide">
          <button class="btn btn-toggle btn-sm active" data-rd-f="all" type="button"><span>الكل</span></button>
          <button class="btn btn-toggle btn-sm" data-rd-f="favs" type="button"><span>المفضلة</span></button>
          <button class="btn btn-toggle btn-sm" data-rd-f="custom" type="button"><span>إذاعاتي</span></button>
        </div>
      </div>
      <div id="rd-list" class="rd-list"></div>
      <details class="note-details rd-add">
        <summary>إضافة إذاعة بالرابط</summary>
        <form class="rd-form">
          <input id="rd-name" class="input" placeholder="اسم الإذاعة" required />
          <input id="rd-url" class="input" type="url" dir="ltr" placeholder="https://…" required />
          <button class="btn btn-secondary btn-sm" type="submit"><span>إضافة</span></button>
        </form>
        <p class="subtitle">أضف روابط بث مباشر (MP3 / AAC) تملك حق استخدامها أو تتيحها جهتها للعموم. تُحفظ على جهازك فقط.</p>
      </details>
      <p class="subtitle rd-credit">قائمة الإذاعات من واجهة موقع mp3quran.net المتاحة للمطورين. البث يحتاج إنترنت.</p>`;
    this.renderList();
    this.renderNow();
  }

  renderList() {
    const el = document.getElementById('rd-list'); if (!el) return;
    const { favs } = this.s();
    const nq = normalizeArabic(this.q);
    let items = this.all();
    if (this.filter === 'favs') items = items.filter(x => favs.includes(x.id));
    if (this.filter === 'custom') items = items.filter(x => x.custom);
    if (nq) items = items.filter(x => normalizeArabic(x.name).includes(nq));
    if (!items.length) {
      el.innerHTML = this.status === 'loading' ? '<p class="empty-state">جارٍ تحميل الإذاعات…</p>'
        : this.status === 'error' && this.filter === 'all' ? '<p class="empty-state">تعذر تحميل قائمة الإذاعات. تحقق من الاتصال ثم <button class="link-btn" data-rd-retry type="button">أعد المحاولة</button>.</p>'
        : '<p class="empty-state">لا توجد إذاعات هنا.</p>';
      return;
    }
    el.innerHTML = items.slice(0, 200).map(x => {
      const on = this.current?.id === x.id && this.state !== 'stopped';
      return `<div class="rd-row ${on ? 'is-on' : ''}" data-rd-id="${esc(x.id)}">
        <button class="rd-play" data-rd-play="${esc(x.id)}" type="button" aria-label="${on ? 'إيقاف' : 'تشغيل'} ${esc(x.name)}">${icon(on ? 'pause' : 'play')}</button>
        <span class="rd-name">${esc(x.name)}${x.custom ? '<small>مضافة</small>' : ''}</span>
        ${x.custom ? `<button class="icon-btn icon-btn-quiet" data-rd-del="${esc(x.id)}" type="button" aria-label="حذف">${icon('trash')}</button>` : ''}
        <button class="az-fav ${favs.includes(x.id) ? 'on' : ''}" data-rd-fav="${esc(x.id)}" type="button" aria-pressed="${favs.includes(x.id)}" aria-label="مفضلة">${icon(favs.includes(x.id) ? 'heartFill' : 'heart')}</button>
      </div>`;
    }).join('') + (items.length > 200 ? '<p class="subtitle">اكتب في البحث لتضييق النتائج.</p>' : '');
  }

  renderNow() {
    const el = document.getElementById('rd-now'); if (!el) return;
    if (!this.current) { el.classList.add('hidden'); return; }
    const txt = { loading: 'جارٍ الاتصال بالبث…', playing: 'بث مباشر', stopped: 'متوقفة' }[this.state];
    el.classList.remove('hidden');
    el.innerHTML = `<div class="rd-eq ${this.state === 'playing' ? 'on' : ''}" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="rd-now-text"><strong>${esc(this.current.name)}</strong><small>${txt}</small></div>
      <button class="icon-btn icon-btn-main" data-rd-toggle type="button" aria-label="${this.state === 'stopped' ? 'تشغيل' : 'إيقاف'}">${icon(this.state === 'stopped' ? 'play' : 'pause')}</button>`;
  }

  setState(s) { this.state = s; this.renderNow(); this.renderList(); this.app.onRadioState?.(s, this.current); }

  play(station) {
    this.app.player?.audio.pause();           // لا نشغّل مصدرين معًا
    this.current = station; this.triedHttps = false;
    this.storage.saveSettings({ radioLast: station.id });
    this.state = 'loading';
    this.audio.src = station.url;
    this.audio.play().catch(() => { /* الخطأ يُعالج في حدث error */ });
    this.setState('loading');
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: station.name, artist: 'بث مباشر', album: 'مصحفي — الإذاعة', artwork: [{ src: './icon-512.png', sizes: '512x512', type: 'image/png' }] });
      navigator.mediaSession.setActionHandler('play', () => this.audio.play());
      navigator.mediaSession.setActionHandler('pause', () => this.stop());
    }
  }

  stop() { this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.state = 'stopped'; this.setState('stopped'); }

  onError() {
    if (!this.current || !this.audio.getAttribute('src')) return;
    if (!this.triedHttps && /^http:\/\//i.test(this.current.url)) { // صفحة https تحجب http: نجرّب https
      this.triedHttps = true; this.audio.src = this.current.url.replace(/^http:/i, 'https:'); this.audio.play().catch(() => {}); return;
    }
    this.state = 'stopped'; this.setState('stopped');
    this.app.showToast('تعذر تشغيل هذه الإذاعة الآن. جرّب إذاعة أخرى أو تحقق من اتصالك.');
  }

  addCustom() {
    const name = document.getElementById('rd-name').value.trim(), url = document.getElementById('rd-url').value.trim();
    if (!name || !/^https?:\/\//i.test(url)) return this.app.showToast('أدخل اسمًا ورابطًا صحيحًا يبدأ بـ https://');
    const { custom } = this.s();
    this.storage.saveSettings({ radioCustom: [...custom, { id: `c${Date.now()}`, name, url }] });
    document.getElementById('rd-name').value = ''; document.getElementById('rd-url').value = '';
    this.filter = 'custom'; this.syncTabs(); this.renderList(); this.app.showToast('أُضيفت الإذاعة.');
  }

  syncTabs() { this.pane.querySelectorAll('[data-rd-f]').forEach(b => b.classList.toggle('active', b.dataset.rdF === this.filter)); }

  onClick(e) {
    const t = e.target;
    const f = t.closest('[data-rd-f]'); if (f) { this.filter = f.dataset.rdF; this.syncTabs(); return this.renderList(); }
    if (t.closest('[data-rd-retry]')) return this.load();
    if (t.closest('[data-rd-toggle]')) return this.state === 'stopped' ? this.play(this.current) : this.stop();
    const p = t.closest('[data-rd-play]');
    if (p) { const st = this.all().find(x => x.id === p.dataset.rdPlay); if (!st) return; return (this.current?.id === st.id && this.state !== 'stopped') ? this.stop() : this.play(st); }
    const fav = t.closest('[data-rd-fav]');
    if (fav) { const id = fav.dataset.rdFav; const s = new Set(this.s().favs); s.has(id) ? s.delete(id) : s.add(id); this.storage.saveSettings({ radioFavs: [...s] }); return this.renderList(); }
    const del = t.closest('[data-rd-del]');
    if (del) { const id = del.dataset.rdDel; if (this.current?.id === id) this.stop(); this.storage.saveSettings({ radioCustom: this.s().custom.filter(c => c.id !== id) }); return this.renderList(); }
  }
}
