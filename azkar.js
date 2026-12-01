import { AZKAR, AZKAR_CATEGORIES, TASBIH_PRESETS } from './azkar-data.js';
import { icon } from './icons.js';
import { escapeHtml as esc } from './data.js';

const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const nf = new Intl.NumberFormat('ar-EG');

export class AzkarManager {
  constructor(app) {
    this.app = app;
    this.storage = app.storage;
    this.root = document.getElementById('view-azkar');
    this.tab = 'list';          // list | tasbih | favs
    this.openCat = null;        // معرّف التصنيف المفتوح
  }

  // ===== الحالة =====
  _s() {
    const s = this.storage.getSettings();
    return {
      progress: s.azkarProgress || {},
      favs: s.azkarFavs || [],
      font: s.azkarFont || 26,
      tasbih: s.tasbih || { preset: 0, count: 0, total: 0 },
      vibrate: s.azkarVibrate !== false
    };
  }
  _save(partial) { this.storage.saveSettings(partial); }

  doneToday(id) { return (this._s().progress[dayKey()] || {})[id] || 0; }

  // ملخص تصنيف لليوم: { done, total } حيث total = عدد الأذكار و done = المكتمل منها
  catSummary(catId) {
    const items = AZKAR.filter(z => z.cat === catId);
    const p = this._s().progress[dayKey()] || {};
    const done = items.filter(z => (p[z.id] || 0) >= z.c).length;
    return { done, total: items.length };
  }

  tap(id) {
    const z = AZKAR.find(x => x.id === id);
    if (!z) return null;
    const st = this._s();
    const progress = { ...st.progress };
    const k = dayKey();
    const today = { ...(progress[k] || {}) };
    if ((today[id] || 0) >= z.c) return { done: today[id], finished: true };
    today[id] = (today[id] || 0) + 1;
    progress[k] = today;
    const keys = Object.keys(progress).sort();
    while (keys.length > 14) delete progress[keys.shift()];
    this._save({ azkarProgress: progress });
    if (st.vibrate && navigator.vibrate) navigator.vibrate(today[id] >= z.c ? [18, 40, 18] : 12);
    return { done: today[id], finished: today[id] >= z.c };
  }

  toggleFav(id) {
    const favs = new Set(this._s().favs);
    favs.has(id) ? favs.delete(id) : favs.add(id);
    this._save({ azkarFavs: [...favs] });
    return favs.has(id);
  }

  // ===== الرسم =====
  init() {
    this.root.innerHTML = `
      <div class="az-head">
        <div class="seg seg-wide" role="tablist" aria-label="أقسام الأذكار">
          <button class="btn btn-toggle btn-sm active" data-az-tab="list" role="tab" type="button"><span>الأذكار</span></button>
          <button class="btn btn-toggle btn-sm" data-az-tab="tasbih" role="tab" type="button"><span>المسبحة</span></button>
          <button class="btn btn-toggle btn-sm" data-az-tab="favs" role="tab" type="button"><span>المفضلة</span></button>
        </div>
      </div>
      <div id="az-body"></div>`;
    this.body = this.root.querySelector('#az-body');
    this.root.addEventListener('click', (e) => this.onClick(e));
    this.bindChanges();
    this.render();
  }

  show(catId = null) {
    this.openCat = catId;
    if (catId) this.tab = 'list';
    this.syncTabs();
    this.render();
  }

  syncTabs() {
    this.root.querySelectorAll('[data-az-tab]').forEach(b => {
      const on = b.dataset.azTab === this.tab && !this.openCat;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    this.root.querySelector('.az-head').classList.toggle('hidden', !!this.openCat);
  }

  render() {
    this.syncTabs();
    if (this.openCat) return this.renderReader(this.openCat);
    if (this.tab === 'tasbih') return this.renderTasbih();
    if (this.tab === 'favs') return this.renderFavs();
    this.renderCategories();
  }

  renderCategories() {
    const cards = AZKAR_CATEGORIES.map(c => {
      const { done, total } = this.catSummary(c.id);
      const pct = total ? Math.round((done / total) * 100) : 0;
      return `
        <button class="az-cat" data-az-open="${c.id}" type="button">
          <span class="az-cat-ico">${icon(c.icon)}</span>
          <span class="az-cat-text">
            <strong>${c.name}</strong>
            <small>${c.sub}</small>
            <span class="az-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
          </span>
          <span class="az-cat-count" aria-label="أُنجز ${done} من ${total}">${nf.format(done)}<small>/${nf.format(total)}</small></span>
        </button>`;
    }).join('');
    this.body.innerHTML = `<div class="az-cats">${cards}</div>
      <p class="subtitle az-note">يُحسب تقدمك لليوم الحالي ويبدأ من جديد كل يوم. المصادر مذكورة تحت كل ذكر؛ وللحكم على الأسانيد يُرجى الرجوع إلى أهل العلم.</p>`;
  }

  zCard(z, st, { showCat = false } = {}) {
    const done = (st.progress[dayKey()] || {})[z.id] || 0;
    const left = Math.max(0, z.c - done);
    const fav = st.favs.includes(z.id);
    const finished = left === 0;
    const catName = showCat ? AZKAR_CATEGORIES.find(c => c.id === z.cat)?.name : '';
    return `
      <article class="az-card ${finished ? 'is-done' : ''}" data-az-id="${z.id}">
        ${catName ? `<span class="az-card-cat">${catName}</span>` : ''}
        <div class="az-text" style="font-size:${st.font}px">${esc(z.t).replace(/\n/g, '<br>')}</div>
        ${z.f ? `<details class="az-virtue"><summary>الفضل</summary><p>${esc(z.f)}</p></details>` : ''}
        <div class="az-source">${esc(z.s)}</div>
        <div class="az-actions">
          <button class="az-fav ${fav ? 'on' : ''}" data-az-fav="${z.id}" type="button" aria-pressed="${fav}" aria-label="${fav ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}">${icon(fav ? 'heartFill' : 'heart')}</button>
          ${z.ref ? `<button class="az-ref" data-az-ref="${z.ref[0]}:${z.ref[1]}" type="button">${icon('book')}<span>في المصحف</span></button>` : ''}
          <button class="az-count ${finished ? 'done' : ''}" data-az-tap="${z.id}" type="button" aria-label="${finished ? 'مكتمل' : `اضغط للعدّ، المتبقي ${left}`}" ${finished ? 'disabled' : ''}>
            ${finished ? icon('check') : `<b>${nf.format(left)}</b><small>${z.c > 1 ? 'متبقٍّ' : 'اضغط'}</small>`}
          </button>
        </div>
      </article>`;
  }

  renderReader(catId) {
    const cat = AZKAR_CATEGORIES.find(c => c.id === catId);
    const st = this._s();
    const items = AZKAR.filter(z => z.cat === catId);
    const { done, total } = this.catSummary(catId);
    this.body.innerHTML = `
      <div class="az-reader-bar">
        <button class="icon-btn icon-btn-quiet" data-az-back type="button" aria-label="رجوع">${icon('back')}</button>
        <div class="az-reader-title"><strong>${cat.name}</strong><small>${nf.format(done)} من ${nf.format(total)} مكتمل</small></div>
        <div class="az-font">
          <button class="icon-btn icon-btn-quiet" data-az-font="-2" type="button" aria-label="تصغير الخط">${icon('minus')}</button>
          <button class="icon-btn icon-btn-quiet" data-az-font="2" type="button" aria-label="تكبير الخط">${icon('plus')}</button>
        </div>
      </div>
      <div class="az-list">${items.map(z => this.zCard(z, st)).join('')}</div>
      <div class="az-foot"><button class="btn btn-outline btn-sm" data-az-reset="${catId}" type="button"><span>إعادة عدّ هذا القسم</span></button></div>`;
    window.scrollTo(0, 0);
  }

  renderFavs() {
    const st = this._s();
    const items = AZKAR.filter(z => st.favs.includes(z.id));
    this.body.innerHTML = items.length
      ? `<div class="az-list">${items.map(z => this.zCard(z, st, { showCat: true })).join('')}</div>`
      : `<p class="empty-state">لم تضف أذكارًا إلى المفضلة بعد. اضغط على القلب في أي ذكر لحفظه هنا.</p>`;
  }

  renderTasbih() {
    const st = this._s();
    const t = st.tasbih;
    const p = TASBIH_PRESETS[t.preset] || TASBIH_PRESETS[0];
    const target = t.target || p.target;
    const pct = Math.min(100, Math.round((t.count / target) * 100));
    const R = 108, C = 2 * Math.PI * R;
    this.body.innerHTML = `
      <div class="tasbih">
        <div class="tasbih-text" style="font-size:${Math.max(22, st.font)}px">${esc(p.t)}</div>
        <button id="tasbih-btn" class="tasbih-btn" type="button" aria-label="عدّ تسبيحة">
          <svg viewBox="0 0 240 240" aria-hidden="true">
            <circle cx="120" cy="120" r="${R}" class="tb-track"/>
            <circle id="tb-arc" cx="120" cy="120" r="${R}" class="tb-arc" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct / 100)}" transform="rotate(-90 120 120)"/>
          </svg>
          <span class="tb-num" id="tb-num">${nf.format(t.count)}</span>
          <span class="tb-target">من ${nf.format(target)}</span>
        </button>
        <div class="tasbih-row">
          <button class="btn btn-outline btn-sm" id="tb-reset" type="button"><span>تصفير</span></button>
          <span class="tb-total">إجمالي التسبيح: <b id="tb-total">${nf.format(t.total)}</b></span>
        </div>
        <label class="tb-label" for="tb-preset">الذكر</label>
        <select id="tb-preset" class="select">${TASBIH_PRESETS.map((x, i) => `<option value="${i}" ${i === t.preset ? 'selected' : ''}>${esc(x.t)}</option>`).join('')}</select>
        <label class="tb-label" for="tb-target">عدد مرات التكرار المطلوب</label>
        <div class="tb-target-row">
          <input id="tb-target" class="input input-sm" type="number" min="1" max="10000" inputmode="numeric" value="${target}" />
          <label class="tb-vib"><input type="checkbox" id="tb-vib" ${st.vibrate ? 'checked' : ''}/> اهتزاز عند العدّ</label>
        </div>
      </div>`;
  }

  // ===== أحداث =====
  onClick(e) {
    const t = e.target;
    const tabBtn = t.closest('[data-az-tab]');
    if (tabBtn) { this.tab = tabBtn.dataset.azTab; this.openCat = null; return this.render(); }
    const open = t.closest('[data-az-open]');
    if (open) { this.openCat = open.dataset.azOpen; return this.render(); }
    if (t.closest('[data-az-back]')) { this.openCat = null; return this.render(); }

    const tap = t.closest('[data-az-tap]');
    if (tap) return this.onTap(tap);

    const fav = t.closest('[data-az-fav]');
    if (fav) {
      const on = this.toggleFav(fav.dataset.azFav);
      fav.classList.toggle('on', on);
      fav.setAttribute('aria-pressed', String(on));
      fav.innerHTML = icon(on ? 'heartFill' : 'heart');
      if (this.tab === 'favs' && !this.openCat && !on) this.renderFavs();
      return;
    }
    const ref = t.closest('[data-az-ref]');
    if (ref) {
      const [s, a] = ref.dataset.azRef.split(':').map(Number);
      return this.app.openVerse(s, a);
    }
    const fnt = t.closest('[data-az-font]');
    if (fnt) {
      const next = Math.max(18, Math.min(44, this._s().font + Number(fnt.dataset.azFont)));
      this._save({ azkarFont: next });
      this.root.querySelectorAll('.az-text,.tasbih-text').forEach(el => { el.style.fontSize = `${next}px`; });
      return;
    }
    const reset = t.closest('[data-az-reset]');
    if (reset) return this.resetCat(reset.dataset.azReset);

    if (t.closest('#tasbih-btn')) return this.tasbihTap();
    if (t.closest('#tb-reset')) {
      const st = this._s();
      this._save({ tasbih: { ...st.tasbih, count: 0 } });
      return this.renderTasbih();
    }
  }

  onTap(btn) {
    const id = btn.dataset.azTap;
    const r = this.tap(id);
    if (!r) return;
    const z = AZKAR.find(x => x.id === id);
    const card = btn.closest('.az-card');
    const left = Math.max(0, z.c - r.done);
    if (r.finished) {
      card.classList.add('is-done');
      btn.classList.add('done');
      btn.disabled = true;
      btn.innerHTML = icon('check');
      btn.setAttribute('aria-label', 'مكتمل');
      // التمرير للذكر التالي بسلاسة
      const next = card.nextElementSibling;
      if (next) setTimeout(() => next.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
      const sub = this.root.querySelector('.az-reader-title small');
      if (sub && this.openCat) { const s = this.catSummary(this.openCat); sub.textContent = `${nf.format(s.done)} من ${nf.format(s.total)} مكتمل`; if (s.done === s.total) this.app.showToast('أتممت هذا القسم. تقبّل الله منك.'); }
    } else {
      btn.querySelector('b').textContent = nf.format(left);
      btn.classList.remove('pulse'); void btn.offsetWidth; btn.classList.add('pulse');
    }
  }

  resetCat(catId) {
    const st = this._s();
    const progress = { ...st.progress };
    const today = { ...(progress[dayKey()] || {}) };
    AZKAR.filter(z => z.cat === catId).forEach(z => delete today[z.id]);
    progress[dayKey()] = today;
    this._save({ azkarProgress: progress });
    this.renderReader(catId);
  }

  tasbihTap() {
    const st = this._s();
    const p = TASBIH_PRESETS[st.tasbih.preset] || TASBIH_PRESETS[0];
    const target = st.tasbih.target || p.target;
    let count = st.tasbih.count + 1;
    const total = st.tasbih.total + 1;
    let reached = false;
    if (count >= target) reached = true;
    this._save({ tasbih: { ...st.tasbih, count: reached ? target : count, total, target } });
    if (st.vibrate && navigator.vibrate) navigator.vibrate(reached ? [30, 50, 30] : 10);
    const R = 108, C = 2 * Math.PI * R;
    const c = reached ? target : count;
    document.getElementById('tb-num').textContent = nf.format(c);
    document.getElementById('tb-total').textContent = nf.format(total);
    document.getElementById('tb-arc').setAttribute('stroke-dashoffset', String(C * (1 - Math.min(1, c / target))));
    if (reached) {
      this.app.showToast(`اكتملت ${nf.format(target)} تسبيحة. تقبّل الله.`);
      // نبدأ دورة جديدة عند الضغطة التالية
      this._save({ tasbih: { ...this._s().tasbih, count: 0 } });
      setTimeout(() => { if (this.tab === 'tasbih' && !this.openCat) this.renderTasbih(); }, 900);
    }
  }

  // ربط حقول المسبحة (change لا يمر عبر click)
  bindChanges() {
    this.root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'tb-preset') {
        const i = Number(t.value);
        this._save({ tasbih: { ...this._s().tasbih, preset: i, count: 0, target: TASBIH_PRESETS[i].target } });
        this.renderTasbih();
      } else if (t.id === 'tb-target') {
        const v = Math.max(1, Math.min(10000, parseInt(t.value, 10) || 33));
        this._save({ tasbih: { ...this._s().tasbih, target: v, count: 0 } });
        this.renderTasbih();
      } else if (t.id === 'tb-vib') {
        this._save({ azkarVibrate: t.checked });
      }
    });
  }
}
