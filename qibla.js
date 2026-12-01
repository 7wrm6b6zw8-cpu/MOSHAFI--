import { icon } from './icons.js';
import { escapeHtml as esc } from './data.js';

// الكعبة المشرفة
export const KAABA = { lat: 21.422487, lng: 39.826206 };
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const norm360 = (a) => ((a % 360) + 360) % 360;

// اتجاه القبلة (درجات من الشمال الحقيقي مع عقارب الساعة) — أقصر قوس على الكرة الأرضية
export function qiblaBearing(lat, lng) {
  const p1 = lat * D2R, p2 = KAABA.lat * D2R, dl = (KAABA.lng - lng) * D2R;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return norm360(Math.atan2(y, x) * R2D);
}

export function distanceToKaaba(lat, lng) {
  const dLat = (KAABA.lat - lat) * D2R, dLng = (KAABA.lng - lng) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat * D2R) * Math.cos(KAABA.lat * D2R) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

// موضع الشمس (سمت وارتفاع) — يُستخدم كطريقة بديلة بدون حساسات: وجّه نفسك نحو الشمس ثم انحرف بالزاوية المعروضة
export function sunAzimuthAltitude(date, lat, lng) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const D = jd - 2451545.0;
  const g = norm360(357.529 + 0.98560028 * D);
  const q = norm360(280.459 + 0.98564736 * D);
  const L = norm360(q + 1.915 * Math.sin(g * D2R) + 0.020 * Math.sin(2 * g * D2R));
  const e = 23.439 - 0.00000036 * D;
  const RA = Math.atan2(Math.cos(e * D2R) * Math.sin(L * D2R), Math.cos(L * D2R)) * R2D / 15;
  const decl = Math.asin(Math.sin(e * D2R) * Math.sin(L * D2R)) * R2D;
  const gmst = norm360(280.46061837 + 360.98564736629 * D);
  const H = norm360(gmst + lng - RA * 15) * D2R; // الزاوية الساعية
  const phi = lat * D2R, d = decl * D2R;
  const alt = Math.asin(Math.sin(phi) * Math.sin(d) + Math.cos(phi) * Math.cos(d) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H) * Math.cos(d), Math.cos(phi) * Math.sin(d) - Math.sin(phi) * Math.cos(d) * Math.cos(H));
  return { azimuth: norm360(az * R2D), altitude: alt * R2D };
}

const dirWord = (deg) => ['شمال', 'شمال شرق', 'شرق', 'جنوب شرق', 'جنوب', 'جنوب غرب', 'غرب', 'شمال غرب'][Math.round(norm360(deg) / 45) % 8];
const nf = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 0 });

export class QiblaManager {
  constructor(app) {
    this.app = app;
    this.root = document.getElementById('view-qibla');
    this.heading = null;       // الاتجاه الحالي للجهاز (درجات)
    this.smooth = null;
    this.listening = false;
    this.sensorKind = null;    // 'ios' | 'abs' | 'rel' | null
    this.aligned = false;
    this._h = null;
  }

  loc() { return this.app.prayer.cfg().loc; }

  init() {
    this.root.addEventListener('click', (e) => {
      if (e.target.closest('[data-q-start]')) this.startSensors();
      if (e.target.closest('[data-q-loc]')) this.app.prayer.openLocationPicker();
      if (e.target.closest('[data-q-calib]')) this.toggleCalib();
    });
    this.render();
  }

  show() { this.render(); if (this.listening) this.attach(); }
  hide() { this.detach(); }

  render() {
    const loc = this.loc();
    const bearing = qiblaBearing(loc.lat, loc.lng);
    const dist = distanceToKaaba(loc.lat, loc.lng);
    const sun = sunAzimuthAltitude(new Date(), loc.lat, loc.lng);
    const sunUp = sun.altitude > 5;
    // الزاوية من الشمس إلى القبلة (موجبة = يمين الشمس مع عقارب الساعة)
    let rel = norm360(bearing - sun.azimuth); if (rel > 180) rel -= 360;

    const ticks = Array.from({ length: 72 }, (_, i) => {
      const a = i * 5, long = a % 30 === 0;
      return `<line x1="150" y1="${long ? 14 : 18}" x2="150" y2="${long ? 28 : 24}" transform="rotate(${a} 150 150)" class="${long ? 'cp-tick-l' : 'cp-tick'}"/>`;
    }).join('');

    this.root.innerHTML = `
      <div class="q-top">
        <button class="pr-loc" data-q-loc type="button">${icon('pin')}<span>${esc(loc.name)}</span><small>تغيير</small></button>
        <div class="q-info"><strong>${nf.format(bearing)}°</strong><span>${dirWord(bearing)} · ${nf.format(dist)} كم عن الكعبة</span></div>
      </div>

      ${loc.isDefault ? '<div class="notice-bar">لم تحدّد موقعك بعد، والاتجاه المعروض لمكة المكرمة. اضغط «تغيير» لتحديد موقعك أو اختيار مدينتك.</div>' : ''}
      <div class="q-stage" id="q-stage">
        <div class="q-pointer" aria-hidden="true"></div>
        <svg id="q-dial" viewBox="0 0 300 300" class="q-dial" role="img" aria-label="بوصلة القبلة">
          <g id="q-rot" style="transform-origin:150px 150px">
            <circle cx="150" cy="150" r="140" class="cp-ring"/>
            <circle cx="150" cy="150" r="104" class="cp-inner"/>
            ${ticks}
            <text x="150" y="50" class="cp-card cp-n">شمال</text>
            <text x="244" y="156" class="cp-card">شرق</text>
            <text x="150" y="258" class="cp-card">جنوب</text>
            <text x="56" y="156" class="cp-card">غرب</text>
            <g id="q-mark" transform="rotate(${bearing} 150 150)">
              <path d="M150 20 l10 20 h-20z" class="cp-qibla-tip"/>
              <rect x="137" y="40" width="26" height="26" rx="3" class="cp-kaaba"/>
              <path d="M137 49h26" class="cp-kaaba-band"/>
              <line x1="150" y1="66" x2="150" y2="150" class="cp-qibla-line"/>
            </g>
            <circle cx="150" cy="150" r="5" class="cp-hub"/>
          </g>
        </svg>
      </div>

      <div class="q-status" id="q-status" role="status" aria-live="polite">${this.listening ? 'جارٍ قراءة الحساسات… حرّك الجهاز بهدوء' : 'اضغط «تشغيل البوصلة» ثم أمسك الجهاز أفقيًا.'}</div>
      <button class="btn btn-primary q-start" data-q-start type="button">${icon('compass')}<span>${this.listening ? 'إعادة تشغيل البوصلة' : 'تشغيل البوصلة'}</span></button>

      <section class="q-card" aria-label="الطريقة البديلة">
        <h3>بدون حساسات</h3>
        <p>اتجاه القبلة من موقعك: <b>${nf.format(bearing)}°</b> من الشمال الحقيقي (${dirWord(bearing)}) مع عقارب الساعة.</p>
        ${sunUp
          ? `<p>الشمس الآن باتجاه <b>${nf.format(sun.azimuth)}°</b>. قِف مواجهًا الشمس ثم انحرف <b>${nf.format(Math.abs(rel))}°</b> نحو ${rel >= 0 ? 'اليمين' : 'اليسار'}؛ فتكون مواجهًا القبلة.</p>`
          : '<p>الطريقة بالشمس تعمل نهارًا فقط (عندما تكون الشمس مرتفعة). ليلًا يمكنك استخدام النجم القطبي شمالًا مع الزاوية أعلاه، أو خريطة جوالك.</p>'}
        <p class="subtitle">تتغير هذه الحسبة تلقائيًا مع موقعك المحفوظ في قسم المواقيت. يمكنك تعديل الموقع من الزر أعلاه.</p>
      </section>

      <details class="q-card q-calib" id="q-calib">
        <summary>${icon('reset')}<span>معايرة البوصلة وتحسين الدقة</span></summary>
        <ol>
          <li>أبعد الجهاز عن المعادن والمغناطيس والأغطية المغناطيسية وسماعات الرأس.</li>
          <li>حرّك الجوال في الهواء على شكل رقم ٨ عدة مرات.</li>
          <li>أمسك الجهاز أفقيًا ومسطّحًا عند القياس.</li>
          <li>الداخل المغلق والمباني الحديدية تشوّش الحساس؛ جرّب قرب نافذة أو في الخارج.</li>
          <li>قد يوجد انحراف بسيط (الانحراف المغناطيسي) يصل لبضع درجات في بعض المدن. إن شككت، قارن بالطريقة البديلة أعلاه.</li>
        </ol>
      </details>`;
    this._h = { bearing };
    this.updateDial();
  }

  toggleCalib() { const d = this.root.querySelector('#q-calib'); if (d) d.open = !d.open; }

  // ===== الحساسات =====
  async startSensors() {
    const status = document.getElementById('q-status');
    let permDenied = false;
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission(); // iOS يشترط ضغطة مستخدم؛ بعض متصفحات أندرويد تعرّفها أيضًا
        if (r !== 'granted') permDenied = true;
      }
    } catch { permDenied = true; }
    if (!('ondeviceorientation' in window) && !('ondeviceorientationabsolute' in window)) {
      if (status) status.textContent = 'جهازك أو متصفحك لا يوفّر حساس الاتجاه. استخدم الطريقة البديلة أدناه.';
      return;
    }
    // نبدأ الاستماع حتى لو رُفض الإذن: بعض المتصفحات ترجع «مرفوض» ثم تُرسل القراءات فعلًا. الرسالة تظهر فقط إن لم تصل أي قراءة.
    this.heading = null; this.smooth = null;
    this.listening = true;
    this.attach();
    if (status) status.textContent = 'جارٍ قراءة الحساسات… حرّك الجهاز بهدوء';
    clearTimeout(this._wait);
    this._wait = setTimeout(() => {
      if (this.heading === null && status) {
        status.textContent = permDenied
          ? 'لم يُسمح بالوصول للحساسات. فعّل إذن «حساسات الحركة والاتجاه» من إعدادات المتصفح أو الموقع، أو استخدم الطريقة البديلة أدناه.'
          : 'لم تصل أي قراءة من الحساسات (قد يكون جهازك بدون بوصلة). استخدم الطريقة البديلة أدناه.';
      }
    }, 3500);
    const btn = this.root.querySelector('.q-start span'); if (btn) btn.textContent = 'إعادة تشغيل البوصلة';
  }

  attach() {
    this.detach();
    this._onAbs = (e) => this.onOrient(e, 'abs');
    this._onRel = (e) => this.onOrient(e, 'rel');
    window.addEventListener('deviceorientationabsolute', this._onAbs, true);
    window.addEventListener('deviceorientation', this._onRel, true);
  }

  detach() {
    if (this._onAbs) window.removeEventListener('deviceorientationabsolute', this._onAbs, true);
    if (this._onRel) window.removeEventListener('deviceorientation', this._onRel, true);
    this._onAbs = this._onRel = null;
  }

  onOrient(e, kind) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) { h = e.webkitCompassHeading; this.sensorKind = 'ios'; }
    else if (kind === 'abs' && typeof e.alpha === 'number') { h = 360 - e.alpha; this.sensorKind = 'abs'; }
    else if (kind === 'rel' && e.absolute === true && typeof e.alpha === 'number' && this.sensorKind !== 'abs') { h = 360 - e.alpha; this.sensorKind = 'abs'; }
    else return; // الاتجاه النسبي غير مفيد للقبلة، نتجاهله
    const ang = (screen.orientation && screen.orientation.angle) || 0;
    h = norm360(h + ang);
    // تنعيم دائري (يتجاوز القفزة 359→0)
    if (this.smooth === null) this.smooth = h;
    else { const d = ((h - this.smooth + 540) % 360) - 180; this.smooth = norm360(this.smooth + d * 0.18); }
    this.heading = this.smooth;
    this.updateDial();
  }

  updateDial() {
    const rot = document.getElementById('q-rot');
    const status = document.getElementById('q-status');
    if (!rot || !this._h) return;
    if (this.heading === null) { rot.style.transform = 'rotate(0deg)'; return; }
    rot.style.transform = `rotate(${-this.heading}deg)`;
    const diff = ((this._h.bearing - this.heading + 540) % 360) - 180; // موجب = القبلة على يمينك
    const aligned = Math.abs(diff) <= 3;
    const stage = document.getElementById('q-stage');
    stage?.classList.toggle('aligned', aligned);
    if (aligned && !this.aligned && navigator.vibrate) navigator.vibrate(30);
    this.aligned = aligned;
    if (status) status.textContent = aligned
      ? 'أنت تواجه القبلة'
      : `أدر الجهاز ${nf.format(Math.abs(diff))}° نحو ${diff > 0 ? 'اليمين' : 'اليسار'}`;
  }
}
