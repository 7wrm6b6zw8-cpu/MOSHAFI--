// إحصائيات الاستخدام (Umami) — بدون كوكيز وبدون أي بيانات شخصية
const HEARTBEAT_MS = 60000; // نبضة كل دقيقة لحساب مدة الاستخدام الفعلية
const queue = [];           // أحداث قبل جاهزية سكريبت Umami (يُحمَّل async)

function flush() {
  while (queue.length && window.umami) {
    const [name, data] = queue.shift();
    try { window.umami.track(name, data); } catch {}
  }
}

export function track(name, data) {
  if (window.umami) { flush(); try { window.umami.track(name, data); } catch {} }
  else if (queue.length < 50) queue.push([name, data]);
}

// هل التطبيق شغال كتطبيق مثبّت (أندرويد / آيفون / كمبيوتر) أم في المتصفح؟
function getLaunchMode() {
  const installed =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches ||
    window.navigator.standalone === true; // آيفون (الشاشة الرئيسية)
  return installed ? 'installed' : 'browser';
}

export function initAnalytics() {
  const mode = getLaunchMode();
  track('app_open', { mode });
  window.addEventListener('appinstalled', () => track('app_installed'));

  // نفرّغ الطابور أول ما يجهز Umami (حد أقصى ~10 ثواني)
  let tries = 0;
  const waiter = setInterval(() => {
    if (window.umami) { flush(); clearInterval(waiter); }
    else if (++tries > 20) clearInterval(waiter);
  }, 500);

  // كل دقيقة استخدام = حدث واحد (قراءة أو استماع، حتى لو الشاشة مقفولة أثناء الاستماع)
  const audio = document.getElementById('quran-audio-element');
  setInterval(() => {
    const listening = !!audio && !audio.paused && !audio.ended;
    if (document.visibilityState === 'visible' || listening) {
      track('active_minute', { mode, activity: listening ? 'listening' : 'reading' });
    }
  }, HEARTBEAT_MS);
}
