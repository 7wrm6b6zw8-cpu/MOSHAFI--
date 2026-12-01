// عناوين الواجهات وإعدادات الامتثال.
// الأفضل للنشر: انشر worker/index.js (يحمل مفاتيح Quran Foundation على الخادم فقط) ثم ضع عنوانه هنا مرة واحدة:
const DEFAULT_WORKER = '';   // مثال: 'https://moshafi-api.YOUR-NAME.workers.dev'
const ls = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const WORKER = ls('moshafi_worker', DEFAULT_WORKER).replace(/\/$/, '');

// Quran.com القديم بلا مفاتيح (api.quran.com) يوصف في توثيق Quran Foundation بأنه «الواجهة القديمة غير الموثّقة بمفاتيح».
// مع وجود Worker يُستخدم الـ API الرسمي الجديد تلقائيًا بنفس المسارات والاستجابات.
export const API_BASE = ls('moshafi_api_base', WORKER ? `${WORKER}/qc` : 'https://api.quran.com/api/v4');
// نستخدم www مباشرة: العنوان بدون www يحوّل (301) وقد يفشل مع CORS.
export const MQ_BASE = ls('moshafi_mq_base', WORKER ? `${WORKER}/mq` : 'https://www.mp3quran.net/api/v3');

// شروط Quran Foundation: لا يُحفظ محتوى منها (آيات/تفسير/توقيت) أكثر من أسبوع إلا عبر Content Sync.
// الوضع الافتراضي صارم (متوافق). لإيقافه لتجربتك الشخصية فقط: localStorage.moshafi_qf_strict = '0'
export const QF_STRICT = ls('moshafi_qf_strict', '1') !== '0';
export const QF_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

// روابط ملفات الأذان (اختياري). اتركها فارغة لاستخدام ملف تختاره من جهازك داخل التطبيق، أو ضع ملفات
// adhan/adhan.mp3 و adhan/adhan-fajr.mp3 بجانب التطبيق. يجب أن يكون الرابط لملف تملك حق استخدامه ويسمح بالتشغيل من موقعك.
export const ADHAN_URLS = {
  general: ls('moshafi_adhan_url', ''),
  fajr: ls('moshafi_adhan_fajr_url', '')
};
