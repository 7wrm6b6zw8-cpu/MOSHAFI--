// حساب مواقيت الصلاة محليًا (فلكيًا) بدون أي خدمة خارجية، فيعمل بدون إنترنت.
// الخوارزمية: معادلات الموقع الشمسي القياسية (Jean Meeus المبسّطة) كما في مكتبات حساب المواقيت المعروفة.
// زوايا الفجر والعشاء حسب الجهة المنظِّمة لكل طريقة.

export const METHODS = {
  MWL:      { name: 'رابطة العالم الإسلامي', fajr: 18, isha: 17 },
  EGYPT:    { name: 'الهيئة المصرية العامة للمساحة', fajr: 19.5, isha: 17.5 },
  KARACHI:  { name: 'جامعة العلوم الإسلامية — كراتشي', fajr: 18, isha: 18 },
  ISNA:     { name: 'أمريكا الشمالية (ISNA)', fajr: 15, isha: 15 },
  UMM_ALQURA: { name: 'أم القرى — مكة المكرمة', fajr: 18.5, ishaMinutes: 90 },
  GULF:     { name: 'منطقة الخليج', fajr: 19.5, ishaMinutes: 90 },
  KUWAIT:   { name: 'الكويت', fajr: 18, isha: 17.5 },
  QATAR:    { name: 'قطر', fajr: 18, ishaMinutes: 90 },
  TURKEY:   { name: 'رئاسة الشؤون الدينية — تركيا', fajr: 18, isha: 17 },
  MOROCCO:  { name: 'وزارة الأوقاف — المغرب', fajr: 19, isha: 17 }
};

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const sin = d => Math.sin(d * D2R), cos = d => Math.cos(d * D2R), tan = d => Math.tan(d * D2R);
const asin = x => Math.asin(x) * R2D, acos = x => Math.acos(x) * R2D, atan2 = (y, x) => Math.atan2(y, x) * R2D;
const fix = (a, b) => { a -= b * Math.floor(a / b); return a < 0 ? a + b : a; };

function julian(y, m, d) {
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100), B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

// الميل الشمسي ومعادلة الزمن عند يوليان jd
function sunPosition(jd) {
  const D = jd - 2451545.0;
  const g = fix(357.529 + 0.98560028 * D, 360);
  const q = fix(280.459 + 0.98564736 * D, 360);
  const L = fix(q + 1.915 * sin(g) + 0.020 * sin(2 * g), 360);
  const e = 23.439 - 0.00000036 * D;
  const RA = atan2(cos(e) * sin(L), cos(L)) / 15;
  const eqt = q / 15 - fix(RA, 24);
  const decl = asin(sin(e) * sin(L));
  return { decl, eqt: eqt > 12 ? eqt - 24 : eqt < -12 ? eqt + 24 : eqt };
}

// الزمن (بالساعات) الذي تبلغ فيه الشمس زاوية ارتفاع معيّنة (سالبة تحت الأفق)
function timeForAngle(angle, jdNoon, lat, lng, tz, ccw) {
  const { decl, eqt } = sunPosition(jdNoon);
  const noon = 12 - lng / 15 - eqt + tz; // الزوال بتوقيت المنطقة
  const cosH = (-sin(angle) - sin(lat) * sin(decl)) / (cos(lat) * cos(decl));
  if (cosH > 1 || cosH < -1) return NaN; // لا يحدث (قطبي)
  const H = acos(cosH) / 15;
  return noon + (ccw ? -H : H);
}

function asrTime(factor, jdNoon, lat, lng, tz) {
  const { decl, eqt } = sunPosition(jdNoon);
  const noon = 12 - lng / 15 - eqt + tz;
  const angle = -Math.atan(1 / (factor + tan(Math.abs(lat - decl)))) * R2D; // ارتفاع الشمس عند العصر
  const cosH = (-sin(angle) - sin(lat) * sin(decl)) / (cos(lat) * cos(decl));
  if (cosH > 1 || cosH < -1) return NaN;
  return noon + acos(cosH) / 15;
}

// القاعدة عند خطوط العرض العالية: نقطة منتصف الليل/سُبع الليل/زاوية الليل عندما لا تبلغ الشمس زاوية الفجر أو العشاء
function nightPortion(angle, mode) {
  return mode === 'angle' ? angle / 60 : mode === 'oneSeventh' ? 1 / 7 : 0.5;
}

/**
 * يحسب مواقيت يوم محدد.
 * @param {Date} date التاريخ (يوم التقويم المحلي للموقع)
 * @param {{lat:number,lng:number}} loc
 * @param {{method?:string, asr?:'standard'|'hanafi', tz?:number, highLat?:'angle'|'oneSeventh'|'middle', adjust?:Object}} opts
 *   tz: فرق التوقيت عن UTC بالساعات (بما فيه التوقيت الصيفي) لذلك اليوم. افتراضيًا من جهاز المستخدم.
 * @returns {Object} أزمنة بالساعات العشرية بتوقيت المنطقة + كائنات Date
 */
export function computePrayerTimes(date, loc, opts = {}) {
  const method = METHODS[opts.method] || METHODS.MWL;
  const y = date.getFullYear(), m = date.getMonth() + 1, d = date.getDate();
  const tz = opts.tz ?? (opts.zone ? zoneOffsetHours(opts.zone, y, m, d) : -new Date(y, m - 1, d, 12).getTimezoneOffset() / 60);
  const jd = julian(y, m, d);
  const noonJd = jd + 0.5 - loc.lng / 360;

  const dhuhr0 = (() => { const { eqt } = sunPosition(noonJd); return 12 - loc.lng / 15 - eqt + tz; })();
  let fajr = timeForAngle(method.fajr, noonJd, loc.lat, loc.lng, tz, true);
  let sunrise = timeForAngle(0.833, noonJd, loc.lat, loc.lng, tz, true);
  let sunset = timeForAngle(0.833, noonJd, loc.lat, loc.lng, tz, false);
  const asr = asrTime(opts.asr === 'hanafi' ? 2 : 1, noonJd, loc.lat, loc.lng, tz);
  let maghrib = sunset;
  let isha = method.ishaMinutes ? maghrib + method.ishaMinutes / 60
    : timeForAngle(method.isha, noonJd, loc.lat, loc.lng, tz, false);

  // خطوط العرض العالية
  const hl = opts.highLat || (Math.abs(loc.lat) > 48 ? 'angle' : null);
  if (hl && Number.isFinite(sunrise) && Number.isFinite(sunset)) {
    const night = fix(sunrise - sunset, 24);
    const fp = nightPortion(method.fajr, hl) * night;
    if (!Number.isFinite(fajr) || fix(sunrise - fajr, 24) > fp) fajr = sunrise - fp;
    if (!method.ishaMinutes) {
      const ip = nightPortion(method.isha, hl) * night;
      if (!Number.isFinite(isha) || fix(isha - sunset, 24) > ip) isha = sunset + ip;
    }
  }

  const adj = opts.adjust || {};
  const out = {
    fajr: fajr + (adj.fajr || 0) / 60,
    sunrise: sunrise + (adj.sunrise || 0) / 60,
    dhuhr: dhuhr0 + 1 / 60 + (adj.dhuhr || 0) / 60, // دقيقة احتياطًا بعد الزوال
    asr: asr + (adj.asr || 0) / 60,
    maghrib: maghrib + 1 / 60 + (adj.maghrib || 0) / 60, // دقيقة احتياطًا بعد الغروب
    isha: isha + (adj.isha || 0) / 60
  };
  const dates = {};
  for (const [k, h] of Object.entries(out)) dates[k] = Number.isFinite(h) ? hoursToDate(date, h, tz) : null;
  return { hours: out, dates, tz, method: opts.method || 'MWL' };
}

// فرق التوقيت (بالساعات) لمنطقة زمنية IANA في ظهر يوم معيّن، شاملًا التوقيت الصيفي — عبر Intl المدمج
export function zoneOffsetHours(zone, y, m, d) {
  try {
    const t = Date.UTC(y, m - 1, d, 12);
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      .formatToParts(new Date(t)).reduce((a, p) => (a[p.type] = Number(p.value), a), {});
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return (asUtc - t) / 3600000;
  } catch { return -new Date(y, m - 1, d, 12).getTimezoneOffset() / 60; }
}

// يحوّل الساعات العشرية (بتوقيت المنطقة tz) إلى Date مطلق
function hoursToDate(date, hours, tz) {
  const base = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return new Date(base + (hours - tz) * 3600000);
}

export const PRAYER_ORDER = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
export const PRAYER_NAMES = { fajr: 'الفجر', sunrise: 'الشروق', dhuhr: 'الظهر', asr: 'العصر', maghrib: 'المغرب', isha: 'العشاء' };

/** الصلاة الحالية والقادمة (مع احتساب فجر الغد بعد العشاء). */
export function currentAndNext(now, loc, opts) {
  const today = computePrayerTimes(now, loc, opts);
  const list = PRAYER_ORDER.map(k => ({ key: k, at: today.dates[k] })).filter(x => x.at);
  let next = list.find(x => x.at > now);
  let current = null;
  for (const x of list) if (x.at <= now && x.key !== 'sunrise') current = x;
  let nextDay = false;
  if (!next) {
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
    const t = computePrayerTimes(tomorrow, loc, opts);
    next = { key: 'fajr', at: t.dates.fajr };
    nextDay = true;
  }
  if (!current) {
    // قبل فجر اليوم: العشاء السابقة هي الحالية
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    const y = computePrayerTimes(yest, loc, opts);
    current = { key: 'isha', at: y.dates.isha };
  }
  return { current, next, nextDay, today };
}

/**
 * ملف تقويم (.ics) بمواقيت الصلوات الخمس لعدد من الأيام، مع تنبيه (VALARM) قبل كل صلاة بعدد دقائق.
 * بعد استيراده في تقويم الجهاز تصلك التنبيهات حتى والتطبيق مغلق (لا تحتاج أي خادم إشعارات).
 */
export function buildICS(startDate, days, loc, opts = {}, beforeMinutes = 0, label = '') {
  const pad = n => String(n).padStart(2, '0');
  const stamp = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
  const esc = s => String(s).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  const now = stamp(new Date());
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Moshafi//Prayer Times//AR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc('مواقيت الصلاة — مصحفي')}`];
  for (let i = 0; i < days; i++) {
    const day = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i, 12);
    const t = computePrayerTimes(day, loc, opts);
    for (const key of ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha']) {
      const at = t.dates[key]; if (!at) continue;
      const end = new Date(at.getTime() + 15 * 60000);
      out.push('BEGIN:VEVENT', `UID:${key}-${stamp(at)}@moshafi`, `DTSTAMP:${now}`, `DTSTART:${stamp(at)}`, `DTEND:${stamp(end)}`,
        `SUMMARY:${esc('صلاة ' + PRAYER_NAMES[key])}`, `DESCRIPTION:${esc(label || 'مواقيت محسوبة بواسطة مصحفي')}`,
        'BEGIN:VALARM', `TRIGGER:-PT${Math.max(0, beforeMinutes)}M`, 'ACTION:DISPLAY', `DESCRIPTION:${esc('صلاة ' + PRAYER_NAMES[key])}`, 'END:VALARM', 'END:VEVENT');
    }
  }
  out.push('END:VCALENDAR');
  // سطور ics تنتهي بـ CRLF، وتُطوى عند 75 بايت (UTF-8)
  const enc = new TextEncoder();
  const fold = (line) => {
    if (enc.encode(line).length <= 75) return line;
    const parts = []; let cur = '';
    for (const ch of line) { if (enc.encode(cur + ch).length > (parts.length ? 74 : 75)) { parts.push(cur); cur = ch; } else cur += ch; }
    parts.push(cur); return parts.join('\r\n ');
  };
  return out.map(fold).join('\r\n') + '\r\n';
}

export function formatTime(date, tzLabel = undefined, hour12 = true) {
  if (!date) return '--:--';
  return new Intl.DateTimeFormat('ar-EG', { hour: 'numeric', minute: '2-digit', hour12, timeZone: tzLabel }).format(date);
}

export function formatCountdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = n => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(sec)}`;
}

// التاريخ الهجري (أم القرى) والميلادي — مدمجان في المتصفح ويعملان بدون إنترنت
export function hijriDate(date = new Date(), adjustDays = 0) {
  const d = new Date(date.getTime() + adjustDays * 86400000);
  try {
    return new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  } catch { return ''; }
}
export function gregorianDate(date = new Date()) {
  return new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

// طريقة مقترحة تلقائيًا حسب الموقع التقريبي (يمكن للمستخدم تغييرها)
export function suggestMethod(lat, lng) {
  const inBox = (la0, la1, lo0, lo1) => lat >= la0 && lat <= la1 && lng >= lo0 && lng <= lo1;
  // الأضيق أولًا (وإلا ابتلعت أم القرى الكويت وقطر)
  if (inBox(28.5, 30.2, 46.5, 48.5)) return 'KUWAIT';
  if (inBox(24, 26.5, 50.5, 52)) return 'QATAR';
  if (inBox(22, 31.8, 24, 34.3)) return 'EGYPT';              // مصر (دون فلسطين)
  if (inBox(16, 32.2, 36.5, 56)) return 'UMM_ALQURA';         // الجزيرة العربية
  if (inBox(35.5, 42.5, 26, 45)) return 'TURKEY';
  if (inBox(27, 36, -13.5, -1)) return 'MOROCCO';
  if (inBox(24, 50, -130, -60)) return 'ISNA';
  if (inBox(23, 37, 60, 78)) return 'KARACHI';
  return 'MWL';
}

const CITY_ZONES = {
  'السعودية': 'Asia/Riyadh',
  'مصر': 'Africa/Cairo',
  'الإمارات': 'Asia/Dubai',
  'الكويت': 'Asia/Kuwait',
  'قطر': 'Asia/Qatar',
  'البحرين': 'Asia/Bahrain',
  'عُمان': 'Asia/Muscat',
  'اليمن': 'Asia/Aden',
  'الأردن': 'Asia/Amman',
  'فلسطين': 'Asia/Jerusalem',
  'لبنان': 'Asia/Beirut',
  'سوريا': 'Asia/Damascus',
  'العراق': 'Asia/Baghdad',
  'السودان': 'Africa/Khartoum',
  'ليبيا': 'Africa/Tripoli',
  'تونس': 'Africa/Tunis',
  'الجزائر': 'Africa/Algiers',
  'المغرب': 'Africa/Casablanca',
  'موريتانيا': 'Africa/Nouakchott',
  'تركيا': 'Europe/Istanbul',
  'إيران': 'Asia/Tehran',
  'باكستان': 'Asia/Karachi',
  'بنغلاديش': 'Asia/Dhaka',
  'إندونيسيا': 'Asia/Jakarta',
  'ماليزيا': 'Asia/Kuala_Lumpur',
  'المملكة المتحدة': 'Europe/London',
  'فرنسا': 'Europe/Paris',
  'ألمانيا': 'Europe/Berlin',
  'النمسا': 'Europe/Vienna',
  'كندا': 'America/Toronto',
  'أستراليا': 'Australia/Sydney',
  'نيويورك': 'America/New_York', 'لوس أنجلوس': 'America/Los_Angeles'
};

// مدن شائعة (إحداثيات تقريبية لمراكز المدن) للاختيار اليدوي بدون إنترنت
export const CITIES = [
  ['مكة المكرمة', 'السعودية', 21.3891, 39.8579], ['المدينة المنورة', 'السعودية', 24.4686, 39.6142],
  ['الرياض', 'السعودية', 24.7136, 46.6753], ['جدة', 'السعودية', 21.4858, 39.1925], ['الدمام', 'السعودية', 26.4207, 50.0888],
  ['القاهرة', 'مصر', 30.0444, 31.2357], ['الإسكندرية', 'مصر', 31.2001, 29.9187], ['الجيزة', 'مصر', 30.0131, 31.2089],
  ['الإسماعيلية', 'مصر', 30.5965, 32.2715], ['أبو صوير', 'مصر', 30.5833, 32.0833], ['الزقازيق', 'مصر', 30.5877, 31.502],
  ['بورسعيد', 'مصر', 31.2653, 32.3019], ['السويس', 'مصر', 29.9668, 32.5498], ['الأقصر', 'مصر', 25.6872, 32.6396],
  ['أسيوط', 'مصر', 27.1809, 31.1837], ['شرم الشيخ', 'مصر', 27.9158, 34.33],
  ['أسوان', 'مصر', 24.0889, 32.8998], ['طنطا', 'مصر', 30.7865, 31.0004], ['المنصورة', 'مصر', 31.0409, 31.3785],
  ['دبي', 'الإمارات', 25.2048, 55.2708], ['أبوظبي', 'الإمارات', 24.4539, 54.3773], ['الكويت', 'الكويت', 29.3759, 47.9774],
  ['الدوحة', 'قطر', 25.2854, 51.531], ['المنامة', 'البحرين', 26.2285, 50.586], ['مسقط', 'عُمان', 23.588, 58.3829],
  ['صنعاء', 'اليمن', 15.3694, 44.191], ['عدن', 'اليمن', 12.7855, 45.0187], ['عمّان', 'الأردن', 31.9454, 35.9284],
  ['القدس', 'فلسطين', 31.7683, 35.2137], ['غزة', 'فلسطين', 31.5017, 34.4668], ['بيروت', 'لبنان', 33.8938, 35.5018],
  ['دمشق', 'سوريا', 33.5138, 36.2765], ['حلب', 'سوريا', 36.2021, 37.1343], ['بغداد', 'العراق', 33.3152, 44.3661],
  ['البصرة', 'العراق', 30.5085, 47.7835], ['الخرطوم', 'السودان', 15.5007, 32.5599], ['طرابلس', 'ليبيا', 32.8872, 13.1913],
  ['بنغازي', 'ليبيا', 32.1194, 20.0868], ['تونس', 'تونس', 36.8065, 10.1815], ['الجزائر', 'الجزائر', 36.7538, 3.0588],
  ['الرباط', 'المغرب', 34.0209, -6.8416], ['الدار البيضاء', 'المغرب', 33.5731, -7.5898], ['نواكشوط', 'موريتانيا', 18.0735, -15.9582],
  ['إسطنبول', 'تركيا', 41.0082, 28.9784], ['أنقرة', 'تركيا', 39.9334, 32.8597], ['طهران', 'إيران', 35.6892, 51.389],
  ['كراتشي', 'باكستان', 24.8607, 67.0011], ['إسلام آباد', 'باكستان', 33.6844, 73.0479], ['دكا', 'بنغلاديش', 23.8103, 90.4125],
  ['جاكرتا', 'إندونيسيا', -6.2088, 106.8456], ['كوالالمبور', 'ماليزيا', 3.139, 101.6869],
  ['لندن', 'المملكة المتحدة', 51.5072, -0.1276], ['باريس', 'فرنسا', 48.8566, 2.3522], ['برلين', 'ألمانيا', 52.52, 13.405],
  ['إمست (تيرول)', 'النمسا', 47.2394, 10.7389], ['إنسبروك', 'النمسا', 47.2692, 11.4041], ['فيينا', 'النمسا', 48.2082, 16.3738],
  ['سالزبورغ', 'النمسا', 47.8095, 13.055], ['غراتس', 'النمسا', 47.0707, 15.4395], ['لينز', 'النمسا', 48.3069, 14.2858],
  ['نيويورك', 'الولايات المتحدة', 40.7128, -74.006], ['لوس أنجلوس', 'الولايات المتحدة', 34.0522, -118.2437],
  ['تورونتو', 'كندا', 43.6532, -79.3832], ['سيدني', 'أستراليا', -33.8688, 151.2093]
].map(([name, country, lat, lng]) => ({ name, country, lat, lng, zone: CITY_ZONES[name] || CITY_ZONES[country] || null }));
