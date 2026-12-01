import { library, reciterInitial } from './reciters.js';
import { icon } from './icons.js';
import { escapeHtml as esc } from './data.js';

const PAGE = 60;

// مكتبة القراء: قائمة بحث وتصنيف + صفحة خاصة لكل قارئ. تستخدم نفس نظام القراء والمشغل الموجودَين.
export class RecitersUI {
  constructor(app) {
    this.app = app;
    this.pane = document.getElementById('listen-pane-reciters');
    this.page = document.getElementById('view-reciter');
    this.q = ''; this.gen = 'all'; this.riwaya = 'all'; this.limit = PAGE;
    this.cur = null; this.curRec = null;
  }

  favs() { return this.app.storage.getSettings().reciterFavs || []; }

  init() {
    this.pane.innerHTML = `
      <div id="rc-status" class="notice-bar hidden"></div>
      <input id="rc-q" class="input" type="search" placeholder="ابحث عن قارئ بالاسم" aria-label="بحث عن قارئ" />
      <div class="chip-row" id="rc-gen">
        ${[['all', 'الكل'], ['favs', 'المفضلة'], ['old', 'كبار القراء'], ['modern', 'المعاصرون']].map(([v, l], i) => `<button class="chip ${i === 0 ? 'active' : ''}" data-rc-gen="${v}" type="button">${l}</button>`).join('')}
      </div>
      <select id="rc-riwaya" class="select select-sm" aria-label="الرواية"><option value="all">كل الروايات</option></select>
      <div id="rc-list" class="rc-list"></div>`;
    this.pane.addEventListener('input', (e) => { if (e.target.id === 'rc-q') { this.q = e.target.value; this.limit = PAGE; this.renderList(); } });
    this.pane.addEventListener('change', (e) => { if (e.target.id === 'rc-riwaya') { this.riwaya = e.target.value; this.limit = PAGE; this.renderList(); } });
    this.pane.addEventListener('click', (e) => this.onPaneClick(e));
    this.page.addEventListener('click', (e) => this.onPageClick(e));
    library.onChange(() => { this.fillRiwaya(); this.renderList(); });
    this.fillRiwaya();
    this.renderList();
  }

  fillRiwaya() {
    const sel = document.getElementById('rc-riwaya'); if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="all">كل الروايات</option>' + library.riwayat().map(r => `<option value="${esc(r.name)}">${esc(r.name)} (${r.count})</option>`).join('');
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : 'all';
  }

  avatar(name) { return `<span class="rc-avatar" aria-hidden="true">${esc(reciterInitial(name))}</span>`; }

  renderList() {
    const st = document.getElementById('rc-status'); if (!st) return;
    if (library.status === 'loading') { st.textContent = 'جارٍ تحميل مكتبة القراء…'; st.classList.remove('hidden'); }
    else if (library.status === 'error') { st.innerHTML = 'تعذر تحميل مكتبة القراء الكاملة، وتظهر القراء الأساسيون فقط. <button class="link-btn" data-rc-retry type="button">أعد المحاولة</button>'; st.classList.remove('hidden'); }
    else if (library.status === 'offline-cache') { st.textContent = 'تظهر القائمة المحفوظة على جهازك (لا يوجد اتصال حاليًا).'; st.classList.remove('hidden'); }
    else st.classList.add('hidden');

    const favs = this.favs();
    let list = library.search({ q: this.q, gen: this.gen === 'favs' ? 'all' : this.gen, riwaya: this.riwaya });
    if (this.gen === 'favs') list = list.filter(r => favs.includes(r.key));
    // الأجيال: المصنَّفون أولًا ثم البقية أبجديًا
    if (this.gen === 'all' && !this.q) list = [...list.filter(r => r.gen !== 'other'), ...list.filter(r => r.gen === 'other')];
    const shown = list.slice(0, this.limit);
    const el = document.getElementById('rc-list');
    if (!shown.length) { el.innerHTML = `<p class="empty-state">${this.gen === 'favs' ? 'لم تضف قراء إلى المفضلة بعد.' : 'لا يوجد قارئ بهذا الاسم.'}</p>`; return; }
    el.innerHTML = shown.map(r => {
      const rw = [...new Set(r.recitations.map(x => x.riwaya))];
      const fav = favs.includes(r.key);
      return `<div class="rc-row" data-rc-open="${esc(r.key)}" role="button" tabindex="0">
        ${this.avatar(r.name)}
        <span class="rc-info"><strong>${esc(r.name)}</strong><small>${rw.length > 1 ? `${rw.length} روايات` : esc(rw[0] || '')}${r.gen === 'old' ? ' · من كبار القراء' : ''}</small></span>
        <button class="az-fav ${fav ? 'on' : ''}" data-rc-fav="${esc(r.key)}" type="button" aria-pressed="${fav}" aria-label="مفضلة">${icon(fav ? 'heartFill' : 'heart')}</button>
        <span class="rc-go">${icon('chevron')}</span></div>`;
    }).join('') + (list.length > shown.length ? `<button class="btn btn-outline btn-sm rc-more" data-rc-more type="button"><span>عرض المزيد (${list.length - shown.length})</span></button>` : '');
  }

  toggleFav(key) {
    const s = new Set(this.favs()); s.has(key) ? s.delete(key) : s.add(key);
    this.app.storage.saveSettings({ reciterFavs: [...s] });
    return s.has(key);
  }

  onPaneClick(e) {
    const t = e.target;
    const g = t.closest('[data-rc-gen]');
    if (g) { this.gen = g.dataset.rcGen; this.limit = PAGE; this.pane.querySelectorAll('[data-rc-gen]').forEach(b => b.classList.toggle('active', b === g)); return this.renderList(); }
    if (t.closest('[data-rc-retry]')) return library.load({ force: true });
    if (t.closest('[data-rc-more]')) { this.limit += PAGE; return this.renderList(); }
    const fav = t.closest('[data-rc-fav]');
    if (fav) { e.stopPropagation(); this.toggleFav(fav.dataset.rcFav); return this.renderList(); }
    const row = t.closest('[data-rc-open]');
    if (row) this.openReciter(row.dataset.rcOpen);
  }

  // ===== صفحة القارئ =====
  openReciter(key) {
    const r = library.reciters.find(x => x.key === key);
    if (!r) return;
    this.cur = r;
    this.curRec = library.defaultRecitation(r);
    this.renderPage();
    this.app.switchView('reciter');
  }

  renderPage() {
    const r = this.cur, rec = this.curRec;
    const fav = this.favs().includes(r.key);
    const isDefault = String(this.app.storage.getSettings().reciterId) === rec.key;
    const surahs = this.app.chapters.filter(c => library.hasSurah(rec, c.id));
    const rwList = [...new Set(r.recitations.map(x => x.riwaya))];
    const variants = r.recitations.filter(x => x.riwaya === rec.riwaya);
    this.page.innerHTML = `
      <div class="rp-head">
        <button class="icon-btn icon-btn-quiet" data-rp-back type="button" aria-label="رجوع">${icon('back')}</button>
        <button class="az-fav ${fav ? 'on' : ''}" data-rp-fav type="button" aria-pressed="${fav}" aria-label="مفضلة">${icon(fav ? 'heartFill' : 'heart')}</button>
      </div>
      <div class="rp-hero">
        <span class="rc-avatar rc-avatar-lg" aria-hidden="true">${esc(reciterInitial(r.name))}</span>
        <h2>${esc(r.name)}</h2>
        <p class="subtitle">${esc(rec.riwaya)}${rec.style ? ' · ' + esc(rec.style) : ''} · ${surahs.length} سورة${rec.hasWordSync ? ' · تمييز الكلمات' : ''}</p>
        <div class="rp-actions">
          <button class="btn btn-primary" data-rp-playall type="button">${icon('play')}<span>تشغيل الكل</span></button>
          <button class="btn ${isDefault ? 'btn-gold' : 'btn-outline'}" data-rp-default type="button"><span>${isDefault ? 'قارئي الافتراضي' : 'اجعله قارئي'}</span></button>
        </div>
      </div>
      ${rwList.length > 1 ? `<div class="chip-row">${rwList.map(w => `<button class="chip ${w === rec.riwaya ? 'active' : ''}" data-rp-riwaya="${esc(w)}" type="button">${esc(w)}</button>`).join('')}</div>` : ''}
      ${variants.length > 1 ? `<div class="chip-row">${variants.map(v => `<button class="chip ${v.key === rec.key ? 'active' : ''}" data-rp-var="${esc(v.key)}" type="button">${esc((v.style || 'تسجيل ' + v.key.replace('mq:', '')) + (v.hasWordSync ? ' · تمييز الكلمات' : ''))}</button>`).join('')}</div>` : ''}
      <div class="rp-list">${surahs.map(c => `
        <div class="surah-card"><div class="surah-card-top"><span class="surah-number">${c.id}</span>
          <span class="surah-info"><span class="surah-name-ar">سورة ${c.name_arabic}</span><span class="surah-meta">${c.verses_count} آية</span></span></div>
          <div class="surah-card-actions">
            <button class="row-btn row-btn-read" data-rp-play="${c.id}" type="button" aria-label="تشغيل سورة ${c.name_arabic}">${icon('play')}</button>
            <button class="row-btn" data-rp-queue="${c.id}" type="button" aria-label="أضف إلى القائمة" title="أضف إلى القائمة">${icon('list')}</button>
            <button class="dl-btn" data-rp-dl="${c.id}" type="button"><span>تنزيل</span></button>
          </div></div>`).join('')}</div>`;
    this.app.markDownloaded?.(this.page, rec.key);
  }

  onPageClick(e) {
    const t = e.target, rec = this.curRec;
    if (t.closest('[data-rp-back]')) return history.back();
    if (t.closest('[data-rp-fav]')) { this.toggleFav(this.cur.key); return this.renderPage(); }
    const rw = t.closest('[data-rp-riwaya]'); if (rw) { this.curRec = library.defaultRecitation(this.cur, rw.dataset.rpRiwaya); return this.renderPage(); }
    const v = t.closest('[data-rp-var]'); if (v) { this.curRec = library.get(v.dataset.rpVar); return this.renderPage(); }
    if (t.closest('[data-rp-default]')) {
      this.app.storage.saveSettings({ reciterId: rec.key });
      this.app.player.currentReciterId = rec.key; this.app.player.updateHeaderDisplay();
      this.app.populateSelectors(); this.app.showToast(`صار ${this.cur.name} قارئك الافتراضي.`); return this.renderPage();
    }
    const play = t.closest('[data-rp-play]'); if (play) return this.app.player.loadAndPlaySurah(Number(play.dataset.rpPlay), 1, rec.key);
    if (t.closest('[data-rp-playall]')) {
      const ids = this.app.chapters.filter(c => library.hasSurah(rec, c.id)).map(c => c.id);
      this.app.player.clearQueue(); ids.forEach(id => this.app.player.queue.push({ surah: id, reciterKey: rec.key }));
      this.app.player.persistQueue(); return this.app.player.playQueueIndex(0);
    }
    const q = t.closest('[data-rp-queue]'); if (q) return this.app.player.addToQueue(Number(q.dataset.rpQueue), rec.key);
    const dl = t.closest('[data-rp-dl]'); if (dl) return this.app.triggerSurahDownload(Number(dl.dataset.rpDl), dl, rec.key);
  }
}
