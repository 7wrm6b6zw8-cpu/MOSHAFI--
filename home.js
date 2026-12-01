import { PRAYER_NAMES, formatCountdown, formatTime } from './prayer-calc.js';
import { AZKAR_CATEGORIES, suggestedCategory } from './azkar-data.js';
import { icon } from './icons.js';
import { escapeHtml as esc } from './data.js';

const nf = new Intl.NumberFormat('ar-EG');

// الصفحة الرئيسية: «الآن» (الصلاة القادمة) ثم ما يخصك اليوم، ثم وصول سريع. هادئة: كل بطاقة تعرض شيئًا واحدًا فقط وتفتح قسمها.
export class HomeDashboard {
  constructor(app) { this.app = app; }

  init() {
    this.quick();
    this.today();
    this.app.prayer.onChange((st) => this.tick(st));
    this.tick(this.app.prayer.state());
  }

  tick(st) {
    const name = document.getElementById('now-name'); if (!name) return;
    document.getElementById('now-label').textContent = st.nextDay ? 'الصلاة القادمة (غدًا)' : 'الصلاة القادمة';
    name.textContent = PRAYER_NAMES[st.next.key];
    document.getElementById('now-count').textContent = formatCountdown(st.msLeft);
    const c = st.cfg;
    document.getElementById('now-sub').textContent = `${formatTime(st.next.at, c.loc.mode === 'gps' ? undefined : c.loc.zone, c.hour12)} · ${c.loc.name}${c.loc.isDefault ? ' (حدّد موقعك)' : ''}`;
  }

  quick() {
    const items = [
      ['qibla', 'qibla', 'القبلة', 'compass'], ['radio', 'radio', 'الإذاعة', 'radio'],
      ['reciters', 'reciters', 'القراء', 'user'], ['tasbih', 'tasbih', 'المسبحة', 'counter']
    ];
    document.getElementById('quick-grid').innerHTML = items.map(([k, , l, ic]) =>
      `<button class="quick-item" data-quick="${k}" type="button"><span>${icon(ic)}</span><b>${l}</b></button>`).join('');
    document.getElementById('quick-grid').addEventListener('click', (e) => {
      const q = e.target.closest('[data-quick]')?.dataset.quick; if (!q) return;
      if (q === 'qibla') this.app.switchView('qibla');
      else if (q === 'radio') this.app.openListenTab('radio');
      else if (q === 'reciters') this.app.openListenTab('reciters');
      else if (q === 'tasbih') { this.app.switchView('azkar'); this.app.azkar.tab = 'tasbih'; this.app.azkar.show(null); }
    });
  }

  today() {
    const el = document.getElementById('home-today'); if (!el) return;
    const p = this.app.progress.summary();
    const cat = AZKAR_CATEGORIES.find(c => c.id === suggestedCategory(new Date()));
    const az = this.app.azkar.catSummary(cat.id);
    const due = this.app.hifz.dueItems().length;
    const plan = this.app.hifz.d().plan;
    const planR = plan ? this.app.hifz.planRange(plan) : null;
    const cards = [
      `<button class="today-card" data-today="wird" type="button"><span class="today-ico">${icon('book')}</span><span class="today-text"><strong>وردك اليوم</strong><small>${nf.format(p.todayCount)} من ${nf.format(p.target)} صفحة${p.streak ? ` · ${nf.format(p.streak)} أيام متتالية` : ''}</small><progress max="${p.target}" value="${Math.min(p.target, p.todayCount)}"></progress></span></button>`,
      `<button class="today-card" data-today="azkar:${cat.id}" type="button"><span class="today-ico">${icon(cat.icon)}</span><span class="today-text"><strong>${cat.name}</strong><small>${nf.format(az.done)} من ${nf.format(az.total)} مكتمل</small><progress max="${az.total}" value="${az.done}"></progress></span></button>`,
      (due || planR) ? `<button class="today-card ${due ? 'is-due' : ''}" data-today="hifz" type="button"><span class="today-ico">${icon('brain')}</span><span class="today-text"><strong>${due ? 'مراجعة المحفوظات' : 'ورد الحفظ'}</strong><small>${due ? `${nf.format(due)} ${due === 1 ? 'مقطع مستحق' : 'مقاطع مستحقة'} اليوم` : `${esc(this.app.chapters[plan.surah - 1].name_arabic)}: الآيات ${nf.format(planR.from)}–${nf.format(planR.to)}`}</small></span></button>`
        : `<button class="today-card" data-today="hifz" type="button"><span class="today-ico">${icon('brain')}</span><span class="today-text"><strong>الحفظ والتسميع</strong><small>ابدأ خطتك الأولى وسجّل محفوظاتك</small></span></button>`
    ];
    el.innerHTML = cards.join('');
    if (!this._bound) {
      this._bound = true;
      el.addEventListener('click', (e) => {
        const t = e.target.closest('[data-today]')?.dataset.today; if (!t) return;
        if (t === 'wird') this.app.switchView('more');
        else if (t === 'hifz') this.app.switchView('hifz');
        else if (t.startsWith('azkar:')) { this.app.switchView('azkar'); this.app.azkar.show(t.split(':')[1]); }
      });
    }
  }
}
