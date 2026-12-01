import { buildICS, computePrayerTimes, currentAndNext, METHODS, CITIES, PRAYER_ORDER, PRAYER_NAMES, formatTime, formatCountdown, hijriDate, gregorianDate, suggestMethod } from './prayer-calc.js';
import { icon } from './icons.js';
import { escapeHtml as esc, normalizeArabic } from './data.js';
import { AdhanPlayer, BUILTIN } from './adhan.js';

const DEFAULT_LOC = { mode: 'city', name: 'مكة المكرمة', lat: 21.3891, lng: 39.8579, zone: 'Asia/Riyadh', isDefault: true };
const rad = (d) => d * Math.PI / 180;

function distKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(x));
}

export class PrayerManager {
  constructor(app) {
    this.app = app;
    this.storage = app.storage;
    this.root = document.getElementById('view-prayer');
    this.listeners = new Set();
    this.cache = { key: null, value: null };
    this.fired = new Set();      // مفاتيح التنبيهات التي أُطلقت (حتى لا تتكرر)
    this.timer = null;
    this.adhan = new AdhanPlayer(app.storage, () => this.onAdhanChange());
    this.adhanSrc = undefined;   // وصف مصدر ملف الأذان (يُحمَّل بشكل غير متزامن)
  }

  // ===== الإعدادات =====
  cfg() {
    const s = this.storage.getSettings();
    const loc = s.prayerLoc || DEFAULT_LOC;
    return {
      loc,
      method: s.prayerMethod || 'auto',
      asr: s.prayerAsr || 'standard',
      adjust: s.prayerAdjust || {},
      hijriAdj: s.hijriAdjust || 0,
      notify: { adhan: false, keepAlive: false, volume: 1, ...(s.prayerNotify || { enabled: false, before: 0, prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true }, sound: true }) },
      hour12: s.prayerHour12 !== false
    };
  }
  save(partial) { this.storage.saveSettings(partial); this.cache = { key: null, value: null }; this.emit(); }

  resolvedMethod(c = this.cfg()) { return c.method === 'auto' ? suggestMethod(c.loc.lat, c.loc.lng) : c.method; }
  calcOpts(c = this.cfg()) { return { method: this.resolvedMethod(c), asr: c.asr, adjust: c.adjust, zone: c.loc.mode === 'gps' ? null : c.loc.zone }; }

  // الحالة الحالية (للصفحة الرئيسية وللمواقيت)
  state(now = new Date()) {
    const c = this.cfg();
    const k = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}|${Math.floor(now.getTime() / 60000)}|${JSON.stringify(c)}`;
    if (this.cache.key !== k) {
      const opts = this.calcOpts(c);
      const cn = currentAndNext(now, c.loc, opts);
      this.cache = { key: k, value: { ...cn, cfg: c, opts } };
    }
    const v = this.cache.value;
    return { ...v, msLeft: v.next.at - now };
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { this.listeners.forEach(fn => { try { fn(this.state()); } catch {} }); }

  // ===== دورة الساعة: تحديث العدّاد وإطلاق التنبيهات =====
  start() {
    if (this.timer) return;
    const tick = () => {
      const st = this.state();
      this.tickUI(st);
      this.checkNotifications(st);
      this.listeners.forEach(fn => { try { fn(st); } catch {} });
    };
    tick();
    this.timer = setInterval(tick, 1000);
    this.armUnlock();
  }

  // المتصفحات تمنع تشغيل الصوت تلقائيًا حتى يلمس المستخدم الشاشة مرة بعد فتح التطبيق؛ نفتح القفل عند أول لمسة
  armUnlock() {
    const n = this.cfg().notify;
    if (this._armed || !n.enabled || !n.adhan) return;
    this._armed = true;
    const h = async () => {
      document.removeEventListener('click', h, true); document.removeEventListener('touchend', h, true);
      this._armed = false;
      await this.adhan.unlock();
      if (this.cfg().notify.keepAlive) this.adhan.startKeepAlive();
    };
    document.addEventListener('click', h, true);
    document.addEventListener('touchend', h, true);
  }

  // ===== التنبيهات والأذان (تعمل والتطبيق مفتوح أو في الخلفية؛ لا يمكن للمتصفحات تشغيل صوت والتطبيق مغلق تمامًا) =====
  checkNotifications(st) {
    const n = st.cfg.notify;
    if (!n.enabled) return;
    const now = Date.now();
    const today = st.today.dates;
    const dayId = new Date().toDateString();
    const before = n.before || 0;
    for (const key of ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha']) {
      if (!n.prayers?.[key] || !today[key]) continue;
      const t = today[key].getTime();
      // تذكير قبل الوقت (إن اخترته)
      if (before > 0) {
        const at = t - before * 60000, id = `${dayId}|${key}|rem${before}`;
        if (now >= at && now - at < 90000 && !this.fired.has(id)) { this.fired.add(id); this.notify(key, before, n.sound); }
      }
      // عند دخول الوقت: الأذان إن فُعّل، وإلا تنبيه عادي. لا نطلق ما فات منذ أكثر من 90 ثانية
      const id2 = `${dayId}|${key}|now`;
      if (now >= t && now - t < 90000 && !this.fired.has(id2)) {
        this.fired.add(id2);
        if (n.adhan) this.callToPrayer(key, n);
        else if (before === 0) this.notify(key, 0, n.sound);
      }
    }
  }

  async callToPrayer(key, n) {
    const body = `حان الآن موعد صلاة ${PRAYER_NAMES[key]}`;
    this.app.showToast(body);
    this.systemNotify(body, key);
    const ok = await this.adhan.play(key, n.volume ?? 1);
    if (!ok && n.sound !== false) this.chime(); // لا يوجد ملف أذان أو مُنع التشغيل: نغمة هادئة بدلًا منه
  }

  async notify(key, before, sound) {
    const name = PRAYER_NAMES[key];
    const body = before > 0 ? `بقي ${before} دقيقة على صلاة ${name}` : `حان الآن موعد صلاة ${name}`;
    this.app.showToast(body);
    if (sound) this.chime();
    this.systemNotify(body, key);
  }

  async systemNotify(body, key) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      const opts = { body, icon: './icon-192.png', badge: './icon-192.png', tag: `prayer-${key}`, lang: 'ar', dir: 'rtl', renotify: true };
      if (reg?.showNotification) await reg.showNotification('مصحفي — مواقيت الصلاة', opts);
      else new Notification('مصحفي — مواقيت الصلاة', opts);
    } catch {}
  }

  // نغمة تنبيه هادئة مولّدة بالكود (بدون ملفات صوتية)
  chime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const g = ctx.createGain();
      g.connect(ctx.destination);
      [523.25, 659.25, 783.99].forEach((f, i) => {
        const o = ctx.createOscillator();
        o.type = 'sine'; o.frequency.value = f;
        const t0 = ctx.currentTime + i * 0.32;
        const og = ctx.createGain();
        og.gain.setValueAtTime(0, t0);
        og.gain.linearRampToValueAtTime(0.18, t0 + 0.05);
        og.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.1);
        o.connect(og); og.connect(g);
        o.start(t0); o.stop(t0 + 1.2);
      });
      setTimeout(() => ctx.close(), 2500);
    } catch {}
  }

  async enableNotifications() {
    if (typeof Notification === 'undefined') {
      this.app.showToast('متصفحك لا يدعم الإشعارات. سيظهر تنبيه داخل التطبيق فقط وهو مفتوح.');
      return true;
    }
    if (Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission === 'denied') {
      this.app.showToast('الإشعارات محظورة من إعدادات المتصفح. فعّلها من إعدادات الموقع ثم أعد المحاولة.');
      return false;
    }
    return true;
  }

  // ===== بطاقة الأذان =====
  notifPerm() { return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission; }

  adhanCardHTML(c) {
    const n = c.notify;
    const on = !!(n.enabled && n.adhan);
    const perm = this.notifPerm();
    const permTxt = perm === 'granted' ? ['ok', 'الإشعارات مسموحة'] : perm === 'denied' ? ['bad', 'الإشعارات محظورة: فعّلها من إعدادات المتصفح أو الموقع'] : perm === 'unsupported' ? ['warn', 'الإشعارات غير مدعومة هنا (على iPhone ثبّت التطبيق على الشاشة الرئيسية أولًا)'] : ['warn', 'الإشعارات لم تُفعَّل بعد'];
    if (!on) {
      return `
      <section class="ad-card" aria-label="الأذان">
        <div class="ad-head"><span class="ad-ico">${icon('bell')}</span><div><strong>الأذان عند دخول الوقت</strong><small>اضغط مرة واحدة ويتولى التطبيق الباقي</small></div></div>
        <button class="btn btn-primary ad-main" data-ad-enable type="button"><span>تفعيل الأذان</span></button>
        <p class="subtitle">يطلب إذن الإشعارات ويفتح الصوت ويفعّل الصلوات الخمس معًا. يمكنك لاحقًا إيقاف أي صلاة بالجرس بجانبها.</p>
      </section>`;
    }
    const soundTxt = this.adhan.unlocked ? ['ok', 'الصوت جاهز'] : ['warn', 'الصوت يحتاج لمسة واحدة على الشاشة بعد فتح التطبيق'];
    return `
      <section class="ad-card is-on" aria-label="الأذان">
        <div class="ad-head"><span class="ad-ico">${icon('bell')}</span><div><strong>الأذان مفعّل</strong><small>يُرفع عند دخول وقت كل صلاة مفعّلة بالجرس</small></div>
          <button class="btn btn-outline btn-sm" data-ad-off type="button"><span>إيقاف</span></button></div>
        <ul class="ad-checks">
          <li class="${permTxt[0]}">${permTxt[1]}</li>
          <li class="${soundTxt[0]}">${soundTxt[1]}${this.adhan.unlocked ? '' : ' <button class="ad-link" data-ad-unlock type="button">افتح الصوت الآن</button>'}</li>
          <li class="${this.adhanSrc ? 'ok' : 'warn'}" id="ad-src">${this.adhanSrc === undefined ? 'جارٍ فحص ملف الأذان…' : this.adhanSrc ? `ملف الأذان: ${esc(this.adhanSrc.name)}` : 'لا يوجد أذان متاح. اختر من القائمة أدناه.'}</li>
        </ul>
        <div class="ad-btns">
          <button class="btn btn-secondary btn-sm" data-ad-test type="button"><span>تجربة الأذان</span></button>
          ${this.adhan.playing ? '<button class="btn btn-danger btn-sm" data-ad-stop type="button"><span>إيقاف الصوت</span></button>' : ''}
        </div>
        <details class="ad-more">
          <summary>خيارات الأذان</summary>
          <div class="ad-more-body">
            <label class="pr-lab">اختر الأذان</label>
            <div class="ad-sounds">${BUILTIN.map(b => `
              <div class="ad-sound">
                <label class="pr-check"><input type="radio" name="ad-sound" value="${b.id}" ${this.adhan.choice('general') === b.id ? 'checked' : ''}/> <span>${esc(b.name)}<small>${esc(b.credit)}</small></span></label>
                <button class="btn btn-outline btn-sm" data-ad-prev="${b.id}" type="button"><span>استماع</span></button>
              </div>`).join('')}</div>
            <label class="pr-lab" for="ad-sound-fajr">أذان الفجر</label>
            <select id="ad-sound-fajr" class="select"><option value="same" ${this.adhan.choice('fajr') === 'same' ? 'selected' : ''}>نفس الأذان العام</option>${BUILTIN.map(b => `<option value="${b.id}" ${this.adhan.choice('fajr') === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
            <p class="subtitle">هذه تسجيلات برخص مفتوحة من ويكيميديا كومنز. تُحفظ على جهازك بعد أول تشغيل لتعمل بدون إنترنت. للأذان الذي تفضّله (مكة، المدينة، مصر…) اختر ملفه من جهازك بالزر التالي، وله الأولوية.</p>
            <label class="pr-lab">ملف الأذان (من جهازك)</label>
            <div class="ad-file-row">
              <label class="btn btn-outline btn-sm ad-pick"><span>اختيار ملف الأذان</span><input id="ad-file" type="file" accept="audio/*" hidden /></label>
              <label class="btn btn-outline btn-sm ad-pick"><span>أذان مختلف للفجر</span><input id="ad-file-fajr" type="file" accept="audio/*" hidden /></label>
              <button class="btn btn-outline btn-sm" data-ad-clear type="button"><span>حذف الملفات</span></button>
            </div>
            <label class="pr-lab" for="ad-volume">مستوى الصوت</label>
            <input id="ad-volume" type="range" min="0.2" max="1" step="0.1" value="${n.volume ?? 1}" />
            <label class="pr-check"><input type="checkbox" id="ad-keep" ${n.keepAlive ? 'checked' : ''}/> وضع الانتظار: يبقي التطبيق نشطًا في الخلفية بصوت صامت (يستهلك بطارية أكثر)</label>
            <p class="subtitle">لا يستطيع أي تطبيق ويب تشغيل صوت وهو مغلق تمامًا. لضمان الأذان بعد إغلاق التطبيق استخدم «تصدير التقويم» في الإعدادات أسفل الصفحة أو منبّه الجوال.</p>
          </div>
        </details>
      </section>`;
  }

  async refreshAdhanInfo() {
    try { this.adhanSrc = await this.adhan.describeSource(); } catch { this.adhanSrc = null; }
    const el = document.getElementById('ad-src');
    if (el) {
      el.className = this.adhanSrc ? 'ok' : 'warn';
      el.textContent = this.adhanSrc ? `ملف الأذان: ${this.adhanSrc.name}` : 'لا يوجد أذان متاح. اختر من القائمة أدناه.';
    }
  }

  renderAdhanSlot() {
    const slot = document.getElementById('adhan-slot');
    if (!slot) return;
    const open = slot.querySelector('.ad-more')?.open;
    slot.innerHTML = this.adhanCardHTML(this.cfg());
    if (open) { const d = slot.querySelector('.ad-more'); if (d) d.open = true; }
    this.refreshAdhanInfo();
  }

  // شريط عائم يظهر أثناء الأذان ليتيح إيقافه من أي صفحة
  onAdhanChange() {
    let bar = document.getElementById('adhan-bar');
    if (this.adhan.playing) {
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'adhan-bar'; bar.className = 'adhan-bar'; bar.setAttribute('role', 'alert');
        bar.innerHTML = '<span>الأذان يُرفع الآن</span><button type="button" class="btn btn-gold btn-sm"><span>إيقاف</span></button>';
        bar.querySelector('button').addEventListener('click', () => this.adhan.stop());
        document.body.appendChild(bar);
      }
    } else bar?.remove();
    if (this.root.classList.contains('active')) this.renderAdhanSlot();
  }

  // يُستدعى من داخل ضغطة المستخدم: يبدأ فتح الصوت وطلب الإشعارات معًا قبل أي انتظار (شرط المتصفحات)
  async enableAdhan() {
    const pUnlock = this.adhan.unlock();
    const pPerm = (typeof Notification !== 'undefined' && Notification.permission === 'default')
      ? Notification.requestPermission().catch(() => 'default') : Promise.resolve(this.notifPerm());
    const [unlocked, perm] = await Promise.all([pUnlock, pPerm]);
    const c = this.cfg();
    const has = c.notify.enabled && Object.values(c.notify.prayers || {}).some(Boolean);
    const prayers = has ? c.notify.prayers : { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true };
    this.save({ prayerNotify: { ...c.notify, enabled: true, adhan: true, prayers } });
    this.armUnlock();
    this.adhan.cacheBuiltin(this.adhan.choice('general')); // حفظ الأذان الافتراضي للعمل بدون إنترنت
    this.render();
    const notes = [];
    if (perm === 'denied') notes.push('الإشعارات محظورة من إعدادات المتصفح');
    else if (perm === 'unsupported' || typeof Notification === 'undefined') notes.push('الإشعارات غير مدعومة هنا (على iPhone ثبّت التطبيق على الشاشة الرئيسية)');
    if (!unlocked) notes.push('لم يُفتح الصوت، المس الشاشة مرة بعد فتح التطبيق');
    this.app.showToast(notes.length ? `تم تفعيل الأذان. ملاحظة: ${notes.join('، ')}.` : 'تم تفعيل الأذان لجميع الصلوات.');
  }

  async testAdhan() {
    await this.adhan.unlock(); // ضغطة المستخدم تفتح القفل
    const n = this.cfg().notify;
    const ok = await this.adhan.play('general', n.volume ?? 1);
    if (!ok) { this.app.showToast('لا يوجد ملف أذان. اختر ملفًا من «خيارات الأذان». سيُشغَّل الآن نغمة التنبيه.'); this.chime(); }
  }

  async pickAdhanFile(slot, input) {
    const f = input.files && input.files[0]; input.value = '';
    if (!f) return;
    try {
      await this.adhan.saveCustom(slot, f);
      this.app.showToast(slot === 'fajr' ? 'تم حفظ أذان الفجر على جهازك.' : 'تم حفظ ملف الأذان على جهازك.');
      this.refreshAdhanInfo();
    } catch (e) { this.app.showToast(e.message || 'تعذر حفظ الملف.'); }
  }

  // ===== الموقع =====
  locateGPS() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('المتصفح لا يدعم تحديد الموقع'));
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude: lat, longitude: lng } = pos.coords;
          const nearest = CITIES.map(c => ({ c, d: distKm({ lat, lng }, c) })).sort((a, b) => a.d - b.d)[0];
          const name = nearest && nearest.d < 60 ? nearest.c.name : `موقعي (${lat.toFixed(2)}، ${lng.toFixed(2)})`;
          resolve({ mode: 'gps', name, lat, lng, zone: null });
        },
        (err) => reject(new Error(err.code === 1 ? 'لم يُسمح بتحديد الموقع. اختر مدينتك يدويًا.' : 'تعذر تحديد موقعك. اختر مدينتك يدويًا.')),
        { enableHighAccuracy: false, timeout: 15000, maximumAge: 3600000 }
      );
    });
  }

  async useGPS() {
    try {
      const loc = await this.locateGPS();
      this.save({ prayerLoc: loc });
      this.app.showToast(`تم تحديد الموقع: ${loc.name}`);
      this.render();
    } catch (e) { this.app.showToast(e.message); }
  }

  // ===== الواجهة =====
  init() {
    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('change', (e) => this.onChange2(e));
    this.root.addEventListener('input', (e) => { if (e.target.id === 'pr-city-q') this.renderCityList(e.target.value); });
    this.render();
  }

  show() { this.render(); }

  render() {
    const st = this.state();
    const c = st.cfg;
    const m = METHODS[this.resolvedMethod(c)];
    const t = st.today.dates;
    const hijri = hijriDate(new Date(), c.hijriAdj);
    const rows = PRAYER_ORDER.map(k => {
      const isNext = st.next.key === k && !st.nextDay;
      const isCur = st.current?.key === k;
      const bellable = k !== 'sunrise';
      const on = c.notify.enabled && c.notify.prayers?.[k];
      return `
        <li class="pr-row ${isNext ? 'is-next' : ''} ${isCur ? 'is-current' : ''}" data-pr-key="${k}">
          <span class="pr-name">${PRAYER_NAMES[k]}${isCur ? '<small>الآن</small>' : isNext ? '<small>القادمة</small>' : ''}</span>
          <span class="pr-time">${formatTime(t[k], this.tzFor(c), c.hour12)}</span>
          ${bellable ? `<button class="pr-bell ${on ? 'on' : ''}" data-pr-bell="${k}" type="button" aria-pressed="${!!on}" aria-label="تنبيه ${PRAYER_NAMES[k]}">${icon('bell')}</button>` : '<span class="pr-bell-ph"></span>'}
        </li>`;
    }).join('');

    this.root.innerHTML = `
      <div class="pr-top">
        <button class="pr-loc" data-pr-loc type="button" aria-label="تغيير الموقع">${icon('pin')}<span>${esc(c.loc.name)}</span><small>تغيير</small></button>
        <div class="pr-dates"><strong>${hijri}</strong><span>${gregorianDate()}</span></div>
      </div>

      <section class="pr-hero" aria-live="off">
        <div class="pr-hero-label">${st.nextDay ? 'الصلاة القادمة (غدًا)' : 'الصلاة القادمة'}</div>
        <div class="pr-hero-name" id="pr-next-name">${PRAYER_NAMES[st.next.key]}</div>
        <div class="pr-hero-time" id="pr-next-time">${formatTime(st.next.at, this.tzFor(c), c.hour12)}</div>
        <div class="pr-countdown" id="pr-countdown" dir="ltr">${formatCountdown(st.msLeft)}</div>
        <div class="pr-hero-sub">${st.current ? `الصلاة الحالية: ${PRAYER_NAMES[st.current.key]}` : ''}</div>
      </section>

      <div id="adhan-slot">${this.adhanCardHTML(c)}</div>

      <ul class="pr-list">${rows}</ul>

      <details class="pr-settings">
        <summary>${icon('settings')}<span>إعدادات المواقيت والتنبيهات</span></summary>
        <div class="pr-set-body">
          <label class="pr-lab" for="pr-method">طريقة الحساب</label>
          <select id="pr-method" class="select">
            <option value="auto" ${c.method === 'auto' ? 'selected' : ''}>تلقائي حسب الموقع (${m.name})</option>
            ${Object.entries(METHODS).map(([k, v]) => `<option value="${k}" ${c.method === k ? 'selected' : ''}>${v.name}</option>`).join('')}
          </select>
          <label class="pr-lab" for="pr-asr">وقت العصر</label>
          <select id="pr-asr" class="select">
            <option value="standard" ${c.asr === 'standard' ? 'selected' : ''}>الجمهور (ظل المثل)</option>
            <option value="hanafi" ${c.asr === 'hanafi' ? 'selected' : ''}>الحنفي (ظل المثلين)</option>
          </select>
          <label class="pr-lab" for="pr-hijri-adj">تعديل التاريخ الهجري</label>
          <select id="pr-hijri-adj" class="select">${[-2, -1, 0, 1, 2].map(n => `<option value="${n}" ${c.hijriAdj === n ? 'selected' : ''}>${n === 0 ? 'بدون تعديل' : (n > 0 ? `+${n} يوم` : `${n} يوم`)}</option>`).join('')}</select>
          <label class="pr-check"><input type="checkbox" id="pr-hour12" ${c.hour12 ? 'checked' : ''}/> عرض الوقت بنظام 12 ساعة</label>

          <div class="pr-sep"></div>
          <label class="pr-check"><input type="checkbox" id="pr-notify" ${c.notify.enabled ? 'checked' : ''}/> تفعيل تنبيهات الصلاة</label>
          <label class="pr-lab" for="pr-before">وقت التنبيه</label>
          <select id="pr-before" class="select">
            ${[[0, 'عند دخول الوقت'], [5, 'قبل 5 دقائق'], [10, 'قبل 10 دقائق'], [15, 'قبل 15 دقيقة'], [30, 'قبل 30 دقيقة']].map(([v, l]) => `<option value="${v}" ${(c.notify.before || 0) === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <label class="pr-check"><input type="checkbox" id="pr-sound" ${c.notify.sound !== false ? 'checked' : ''}/> نغمة هادئة مع التنبيه</label>
          <button class="btn btn-outline btn-sm" data-pr-test type="button"><span>تجربة التنبيه</span></button>
          <button class="btn btn-secondary btn-sm" data-pr-ics type="button"><span>تصدير 30 يومًا إلى التقويم (تنبيهات تعمل والتطبيق مغلق)</span></button>
          <p class="subtitle">يُنشئ ملف تقويم بمواقيت الصلاة وتنبيه قبل/عند كل صلاة حسب اختيارك أعلاه. افتحه من جهازك ليُضاف إلى تطبيق التقويم، وجدّده كل شهر أو إذا غيّرت موقعك أو طريقة الحساب.</p>
          <p class="subtitle">ملاحظة: تنبيهات التطبيق نفسه تعمل والتطبيق مفتوح أو في الخلفية. المتصفحات لا تسمح بتنبيه محلي والتطبيق مغلق تمامًا بدون خادم إشعارات، فاستخدم منبّه الجوال للأذان إن احتجت لذلك.</p>
          <p class="subtitle">المواقيت تُحسب على جهازك فلكيًا ولا تحتاج إنترنت. قارنها بجدول رسمي في بلدك، وعدّل طريقة الحساب إن اختلفت بدقائق.</p>
        </div>
      </details>`;
    this.tickUI(st);
    this.refreshAdhanInfo();
  }

  tzFor(c) { return c.loc.mode === 'gps' ? undefined : (c.loc.zone || undefined); }

  tickUI(st) {
    if (!this.root.classList.contains('active')) return;
    const el = document.getElementById('pr-countdown');
    if (!el) return;
    el.textContent = formatCountdown(st.msLeft);
    // تغيّرت الصلاة القادمة → أعد الرسم
    const nm = document.getElementById('pr-next-name');
    if (nm && nm.textContent !== PRAYER_NAMES[st.next.key]) this.render();
  }

  // ===== اختيار المدينة =====
  openLocationPicker() {
    const modal = document.getElementById('app-modal');
    document.getElementById('modal-title').textContent = 'اختيار الموقع';
    const body = document.getElementById('modal-body');
    body.innerHTML = `
      <div class="pr-pick">
        <button class="btn btn-primary" data-pr-gps type="button">${icon('pin')}<span>استخدام موقعي الحالي</span></button>
        <p class="subtitle">لن يُطلب إذن الموقع إلا بعد ضغطك على هذا الزر، ولا يُرسل موقعك لأي خادم.</p>
        <input id="pr-city-q" class="input" type="search" placeholder="ابحث عن مدينة" aria-label="بحث عن مدينة" />
        <ul id="pr-city-list" class="pr-city-list"></ul>
        <details class="pr-manual"><summary>إدخال الإحداثيات يدويًا</summary>
          <div class="pr-manual-row">
            <input id="pr-lat" class="input input-sm" type="number" step="any" placeholder="خط العرض" />
            <input id="pr-lng" class="input input-sm" type="number" step="any" placeholder="خط الطول" />
            <button class="btn btn-secondary btn-sm" data-pr-manual type="button"><span>حفظ</span></button>
          </div>
        </details>
      </div>`;
    modal.classList.remove('hidden');
    this.renderCityList('');
    body.onclick = (e) => {
      if (e.target.closest('[data-pr-gps]')) { modal.classList.add('hidden'); this.useGPS(); }
      const city = e.target.closest('[data-pr-city]');
      if (city) {
        const c = CITIES[Number(city.dataset.prCity)];
        this.save({ prayerLoc: { mode: 'city', name: c.name, lat: c.lat, lng: c.lng, zone: c.zone } });
        modal.classList.add('hidden');
        this.render();
      }
      if (e.target.closest('[data-pr-manual]')) {
        const lat = parseFloat(document.getElementById('pr-lat').value), lng = parseFloat(document.getElementById('pr-lng').value);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return this.app.showToast('أدخل إحداثيات صحيحة.');
        this.save({ prayerLoc: { mode: 'gps', name: `موقع مخصص (${lat.toFixed(2)}، ${lng.toFixed(2)})`, lat, lng, zone: null } });
        modal.classList.add('hidden');
        this.render();
      }
    };
    body.oninput = (e) => { if (e.target.id === 'pr-city-q') this.renderCityList(e.target.value); };
  }

  renderCityList(q) {
    const list = document.getElementById('pr-city-list');
    if (!list) return;
    const nq = normalizeArabic(q || '');
    const items = CITIES.map((c, i) => ({ c, i })).filter(({ c }) => !nq || normalizeArabic(c.name).includes(nq) || normalizeArabic(c.country).includes(nq));
    list.innerHTML = items.length
      ? items.map(({ c, i }) => `<li><button class="pr-city" data-pr-city="${i}" type="button"><strong>${esc(c.name)}</strong><small>${esc(c.country)}</small></button></li>`).join('')
      : '<li class="empty-state">لا توجد نتيجة. جرّب «استخدام موقعي الحالي» أو أدخل الإحداثيات يدويًا.</li>';
  }

  onClick(e) {
    if (e.target.closest('[data-pr-loc]')) return this.openLocationPicker();
    const bell = e.target.closest('[data-pr-bell]');
    if (bell) return this.toggleBell(bell.dataset.prBell);
    if (e.target.closest('[data-pr-ics]')) return this.exportICS();
    if (e.target.closest('[data-pr-test]')) return this.notify('fajr', 0, this.cfg().notify.sound !== false);
    if (e.target.closest('[data-ad-enable]')) return this.enableAdhan();
    if (e.target.closest('[data-ad-unlock]')) return this.adhan.unlock().then(() => this.renderAdhanSlot());
    if (e.target.closest('[data-ad-test]')) return this.testAdhan();
    if (e.target.closest('[data-ad-stop]')) return this.adhan.stop();
    const prev = e.target.closest('[data-ad-prev]');
    if (prev) { this.adhan.unlock().then(() => this.adhan.previewBuiltin(prev.dataset.adPrev)).then(ok => { if (!ok) this.app.showToast('تعذر تشغيل هذا الأذان. تحقق من الاتصال بالإنترنت أو اختر ملفًا من جهازك.'); }); return; }
    if (e.target.closest('[data-ad-off]')) { const c = this.cfg(); this.adhan.stop(); this.adhan.stopKeepAlive(); this.save({ prayerNotify: { ...c.notify, adhan: false, keepAlive: false } }); return this.render(); }
    if (e.target.closest('[data-ad-clear]')) { if (confirm('حذف ملفات الأذان المحفوظة على جهازك؟')) { Promise.all([this.adhan.deleteCustom('general'), this.adhan.deleteCustom('fajr')]).then(() => { this.app.showToast('حُذفت ملفات الأذان.'); this.refreshAdhanInfo(); }); } return; }
  }

  exportICS() {
    const c = this.cfg();
    const ics = buildICS(new Date(), 30, c.loc, this.calcOpts(c), c.notify.before || 0, `${c.loc.name} — ${METHODS[this.resolvedMethod(c)].name}`);
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'moshafi-prayer-times.ics';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    this.app.showToast('تم إنشاء ملف التقويم. افتحه لإضافته إلى تقويم جهازك.');
  }

  async toggleBell(key) {
    const c = this.cfg();
    const n = { ...c.notify, prayers: { ...(c.notify.prayers || {}) } };
    if (!n.enabled) {
      const ok = await this.enableNotifications();
      if (!ok) return;
      n.enabled = true;
      n.prayers = { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false };
    }
    n.prayers[key] = !n.prayers[key];
    this.save({ prayerNotify: n });
    this.render();
  }

  async onChange2(e) {
    const id = e.target.id;
    const c = this.cfg();
    if (id === 'ad-file') return this.pickAdhanFile('general', e.target);
    if (id === 'ad-file-fajr') return this.pickAdhanFile('fajr', e.target);
    if (e.target.name === 'ad-sound') { this.adhan.setChoice('general', e.target.value); this.adhan.cacheBuiltin(e.target.value).then(ok => { if (ok) this.app.showToast('حُفظ الأذان على جهازك للعمل بدون إنترنت.'); }); this.refreshAdhanInfo(); return; }
    if (id === 'ad-sound-fajr') { this.adhan.setChoice('fajr', e.target.value); if (e.target.value !== 'same') this.adhan.cacheBuiltin(e.target.value); return; }
    if (id === 'ad-volume') { this.save({ prayerNotify: { ...c.notify, volume: Number(e.target.value) } }); return; }
    if (id === 'ad-keep') {
      this.save({ prayerNotify: { ...c.notify, keepAlive: e.target.checked } });
      if (e.target.checked) { const ok = await this.adhan.startKeepAlive(); this.app.showToast(ok ? 'وضع الانتظار يعمل. أوقفه إن لاحظت استهلاكًا للبطارية.' : 'تعذر تشغيل وضع الانتظار. المس الشاشة ثم أعد المحاولة.'); }
      else this.adhan.stopKeepAlive();
      return;
    }
    if (id === 'pr-method') this.save({ prayerMethod: e.target.value });
    else if (id === 'pr-asr') this.save({ prayerAsr: e.target.value });
    else if (id === 'pr-hijri-adj') this.save({ hijriAdjust: Number(e.target.value) });
    else if (id === 'pr-hour12') this.save({ prayerHour12: e.target.checked });
    else if (id === 'pr-notify') {
      if (e.target.checked && !(await this.enableNotifications())) { e.target.checked = false; return; }
      const prayers = e.target.checked && !Object.values(c.notify.prayers || {}).some(Boolean) ? { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true } : c.notify.prayers;
      this.save({ prayerNotify: { ...c.notify, enabled: e.target.checked, prayers } });
    }
    else if (id === 'pr-before') this.save({ prayerNotify: { ...c.notify, before: Number(e.target.value) } });
    else if (id === 'pr-sound') this.save({ prayerNotify: { ...c.notify, sound: e.target.checked } });
    else return;
    this.render();
    const d = this.root.querySelector('.pr-settings'); if (d) d.open = true;
  }
}
