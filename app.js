import { StorageManager } from './storage.js';
import { TafsirManager } from './tafsir.js';
import { WordSyncEngine } from './word-sync.js';
import { MushafManager } from './mushaf.js';
import { AudioPlayerManager } from './audio.js';
import { library } from './reciters.js';
import { QF_STRICT } from './config.js';
import { PrayerManager } from './prayer.js';
import { AzkarManager } from './azkar.js';
import { QiblaManager } from './qibla.js';
import { HifzManager } from './hifz.js';
import { RecitersUI } from './reciters-ui.js';
import { RadioManager } from './radio.js';
import { HomeDashboard } from './home.js';
import { icon } from './icons.js';
import { SearchManager } from './search.js';

import { CHAPTERS, escapeHtml as esc, normalizeArabic } from './data.js';
import { ProgressTracker } from './progress.js';
import { initAnalytics, track } from './analytics.js';

const ICO_READ = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2V4zm20 0h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8V4z"/></svg>';
const ICO_LISTEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>';
const ICO_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';

class MoshafiApp {
  constructor() {
    this.storage = new StorageManager();
    this.tafsirManager = new TafsirManager(this.storage);
    this.wordSync = new WordSyncEngine();
    this.progress = new ProgressTracker(this.storage);
    this.chapters = [];
  }

  async init() {
    await this.storage.init();
    this.loadChapters(); // ثابتة محليًا، لا تنتظر الشبكة
    this.applySettingsToUI();
    this.setupNetworkListeners();
    this.setupPWAInstall();
    initAnalytics();
    this.setupHistory();

    this.mushaf = new MushafManager(
      this.storage,
      this.tafsirManager,
      (verseKey) => {
        const [sId, aNum] = verseKey.split(':').map(Number);
        this.player.loadAndPlaySurah(sId, aNum);
      },
      (msg) => this.showToast(msg)
    );

    this.player = new AudioPlayerManager(
      this.storage,
      this.tafsirManager,
      this.wordSync,
      (verseKey) => this.followPlayingVerse(verseKey),
      (verseKey) => this.jumpToVerseInMushaf(verseKey),
      (msg) => this.showToast(msg)
    );

    this.search = new SearchManager(
      this.storage,
      this.chapters,
      (item) => this.handleSearchResultClick(item)
    );

    // الواجهة أولًا: القوائم ثم ربط الأحداث، قبل أي عملية تعتمد على الشبكة
    this.populateSelectors();
    this.renderHomeSurahs();
    this.renderListenSurahs();
    this.renderBookmarksView();
    this.bindGlobalEvents();
    this.injectExtras();
    this.mushaf.onPageViewed = (page) => this.onPageRead(page);
    this.player.init(this.chapters);

    // تعبئة مسار شريط التقدم بلون العلامة (تُرسم بمتغير CSS)
    const seek = document.getElementById('player-seek-bar');
    const paintSeek = () => seek.style.setProperty('--p', `${seek.value}%`);
    seek.addEventListener('input', paintSeek);
    this.player.audio.addEventListener('timeupdate', paintSeek);
    this.player.audio.addEventListener('loadedmetadata', paintSeek);
    this.search.init();

    // امتثال شروط Quran Foundation: لا نبقي نصوصها المخزّنة أكثر من أسبوع (الصوت المنزّل لا يتأثر)
    if (QF_STRICT) {
      const purge = () => { this.storage.purgeExpiredQfContent(); navigator.serviceWorker?.controller?.postMessage({ type: 'purge-qf' }); };
      purge();
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') purge(); });
    }

    // الأقسام الجديدة (كلها تستخدم نفس التخزين والمشغل والتنقل)
    library.attach(this.storage);
    this.prayer = new PrayerManager(this);
    this.azkar = new AzkarManager(this);
    this.qibla = new QiblaManager(this);
    this.hifz = new HifzManager(this);
    this.recitersUI = new RecitersUI(this);
    this.radio = new RadioManager(this);
    this.home = new HomeDashboard(this);
    this.prayer.init(); this.prayer.start();
    this.azkar.init(); this.qibla.init(); this.hifz.init();
    this.recitersUI.init(); this.radio.init();
    this.home.init();
    this.bindNewEvents();
    this.setupPlayerExtras();
    this.updateHifzBadge();
    library.onChange(() => this.populateSelectors());
    setTimeout(() => library.load().catch(() => {}), 1200); // قائمة القراء بعد ظهور الواجهة

    // الصفحة الأولى أولًا؛ أما تسجيل الـ service worker وقراءة السور المنزّلة (ثقيلة) فبعد ظهور الصفحة وفي وقت الفراغ
    let deferredDone = false;
    const runDeferred = () => {
      if (deferredDone) return;
      deferredDone = true;
      this.registerServiceWorker();
      this.refreshDownloadsView().catch(() => {});
    };
    const idle = (fn) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 2500 }) : setTimeout(fn, 800));
    setTimeout(runDeferred, 6000); // ضمان: لا نتأخر أكثر من ذلك حتى لو الشبكة بطيئة
    this.mushaf.init(this.chapters)
      .catch(() => {
        this.showToast('تعذر تحميل الصفحة. يمكنك التنقل بين الصفحات والسور.');
      })
      .finally(() => idle(runDeferred));
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  setupNetworkListeners() {
    const updateBadge = () => {
      const badge = document.getElementById('connection-badge');
      if (navigator.onLine) {
        badge.textContent = 'متصل';
        badge.className = 'badge badge-online';
      } else {
        badge.textContent = 'بدون إنترنت';
        badge.className = 'badge badge-offline';
      }
    };
    window.addEventListener('online', updateBadge);
    window.addEventListener('offline', updateBadge);
    updateBadge();
  }

  setupPWAInstall() {
    let deferredPrompt = null;
    const installBtn = document.getElementById('btn-install-pwa');
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      installBtn.classList.remove('hidden');
    });
    installBtn.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      installBtn.classList.add('hidden');
    });
  }

  loadChapters() {
    this.chapters = CHAPTERS;
  }

  // زر الرجوع في أندرويد: كل تبويب له مدخل في history
  setupHistory() {
    history.replaceState({ view: 'home' }, '');
    window.addEventListener('popstate', (e) => {
      const modal = document.getElementById('app-modal');
      modal.classList.add('hidden');
      this.switchView(e.state?.view || 'home', false);
    });
  }

  // الشاشة تظل مضاءة أثناء القراءة فقط (إن كان المتصفح يدعم Wake Lock)
  async updateWakeLock() {
    if (!('wakeLock' in navigator)) return;
    const reading = document.getElementById('view-mushaf')?.classList.contains('active') && !document.hidden;
    try {
      if (reading && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
      } else if (!reading && this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {}
  }

  applySettingsToUI() {
    const s = this.storage.getSettings();
    document.documentElement.setAttribute('data-theme', s.theme);
    document.documentElement.style.setProperty('--quran-font-size', `${s.quranFontSize}px`);
    document.documentElement.style.setProperty('--ui-font-size', `${s.uiFontSize}px`);
    document.body.classList.toggle('simple-mode', Boolean(s.simpleMode));

    document.getElementById('btn-theme-toggle').querySelector('span').textContent =
      s.theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي';

    document.getElementById('setting-theme').value = s.theme;
    document.getElementById('setting-quran-font-size').value = s.quranFontSize;
    document.getElementById('lbl-quran-size').textContent = s.quranFontSize;
    document.getElementById('setting-ui-font-size').value = s.uiFontSize;
    document.getElementById('lbl-ui-size').textContent = s.uiFontSize;
    document.getElementById('setting-mushaf-mode').value = s.mushafMode;
    document.getElementById('setting-tafsir').value = s.tafsirId;
    document.getElementById('tafsir-source-select').value = s.tafsirId;
    document.getElementById('setting-playback-rate').value = s.playbackRate;
    document.getElementById('player-speed').value = s.playbackRate;
    this.player?.syncOptionChips?.();
    document.getElementById('setting-simple-mode').checked = Boolean(s.simpleMode);

    // Home resume buttons
    const lastCh = this.chapters.find(c => c.id === s.lastListening?.surah);
    const lastReadCh = this.chapters.find(c => c.id === s.lastReading?.surah);
    document.getElementById('resume-reading-sub').textContent =
      `${lastReadCh ? 'سورة ' + lastReadCh.name_arabic + ' · ' : ''}صفحة ${s.lastReading?.page || 1}`;
    document.getElementById('resume-listening-sub').textContent =
      lastCh ? `سورة ${lastCh.name_arabic} · آية ${s.lastListening?.ayah || 1}` : 'سورة الفاتحة';
  }

  populateSelectors() {
    // Mushaf Surah select
    const surahSelect = document.getElementById('mushaf-surah-select');
    surahSelect.innerHTML = this.chapters.map(c =>
      `<option value="${c.id}">${c.id}. سورة ${c.name_arabic}</option>`
    ).join('');

    // Juz select (1..30)
    const juzSelect = document.getElementById('mushaf-juz-select');
    juzSelect.innerHTML = Array.from({ length: 30 }, (_, i) =>
      `<option value="${i + 1}">الجزء ${i + 1}</option>`
    ).join('');

    // Reciters selects
    const cur = String(this.storage.getSettings().reciterId || 7);
    const html = this.reciterOptionsHtml(cur);
    ['listen-reciter-select', 'setting-reciter', 'player-reciter-select'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.innerHTML = html; el.value = cur; }
    });
  }

  // خيارات القراء: القارئ الحالي أولًا ثم القراء الأساسيون ثم باقي المكتبة
  reciterOptionsHtml(curKey) {
    const seen = new Set();
    const opt = (rec, label) => { if (!rec || seen.has(rec.key)) return ''; seen.add(rec.key); return `<option value="${esc(rec.key)}">${esc(label)}</option>`; };
    let out = '';
    const curRec = library.get(curKey);
    if (curRec) out += opt(curRec, curRec.label);
    out += `<optgroup label="قراء بتمييز الكلمات">${library.reciters.filter(r => r.recitations[0].provider === 'qc').map(r => opt(r.recitations[0], `${r.name} (${r.recitations[0].style})`)).join('')}</optgroup>`;
    const mq = library.reciters.filter(r => r.recitations[0].provider === 'mq');
    if (mq.length) out += `<optgroup label="مكتبة القراء">${mq.map(r => { const rec = library.defaultRecitation(r); return opt(rec, `${r.name}${rec.riwaya && !/حفص/.test(rec.riwaya) ? ' — ' + rec.riwaya : ''}`); }).join('')}</optgroup>`;
    return out;
  }

  switchView(viewName, push = true) {
    const cur = document.querySelector('.view.active')?.id.replace('view-', '');
    if (cur !== viewName) track('view', { name: viewName });
    if (push && cur !== viewName) history.pushState({ view: viewName }, '');
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(btn => {
      const inMore = ['bookmarks', 'settings', 'search', 'downloads', 'azkar', 'prayer', 'qibla'].includes(viewName);
      const navView = viewName === 'reciter' ? 'listen' : inMore ? 'more' : viewName;
      btn.classList.toggle('active', btn.dataset.view === navView);
    });
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add('active');

    // وضع القراءة: الصفحة كلها للمصحف (بدون الشريط العلوي)
    document.body.classList.toggle('reading', viewName === 'mushaf');
    window.scrollTo(0, 0);
    if (viewName === 'mushaf') requestAnimationFrame(() => this.mushaf.fitPage());

    this.updateWakeLock();
    if (cur === 'qibla' && viewName !== 'qibla') this.qibla?.hide();
    if (cur === 'hifz' && viewName !== 'hifz') this.hifz?.hide();
    if (viewName === 'qibla') this.qibla?.show();
    if (viewName === 'hifz') this.hifz?.show();
    if (viewName === 'prayer') this.prayer?.show();
    if (viewName === 'azkar' && push !== 'keep') { if (!this._azkarDirect) this.azkar.show(null); this._azkarDirect = false; }
    if (viewName === 'home') { this.applySettingsToUI(); this.home?.today(); }
    if (viewName === 'bookmarks') this.renderBookmarksView();
    if (viewName === 'downloads') this.refreshDownloadsView();
  }

  renderHomeSurahs(filterText = '') {

    const listEl = document.getElementById('home-surah-list');
    const q = normalizeArabic(filterText);
    const filtered = this.chapters.filter(c =>
      !q || normalizeArabic(c.name_arabic).includes(q) || String(c.id) === q
    );

    listEl.innerHTML = filtered.map(c => `
      <div class="surah-card">
        <div class="surah-card-top">
          <span class="surah-number">${c.id}</span>
          <span class="surah-info">
            <span class="surah-name-ar">سورة ${c.name_arabic}</span>
            <span class="surah-meta">${c.verses_count} آية · صفحة ${c.pages?.[0] ?? ''}</span>
          </span>
        </div>
        <div class="surah-card-actions">
          <button class="row-btn row-btn-read" data-open-surah="${c.id}" type="button" aria-label="قراءة سورة ${c.name_arabic}" title="قراءة">${ICO_READ}</button>
          <button class="row-btn row-btn-listen" data-play-surah="${c.id}" type="button" aria-label="استماع لسورة ${c.name_arabic}" title="استماع">${ICO_LISTEN}</button>
        </div>
      </div>
    `).join('');

    document.querySelectorAll('[data-open-surah]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sId = parseInt(btn.dataset.openSurah, 10);
        const ch = this.chapters.find(c => c.id === sId);
        this.switchView('mushaf');
        this.mushaf.loadPage(ch?.pages?.[0] || 1, `${sId}:1`);
      });
    });

    document.querySelectorAll('[data-play-surah]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sId = parseInt(btn.dataset.playSurah, 10);
        this.player.loadAndPlaySurah(sId, 1);
      });
    });
  }

  renderListenSurahs() {
    const listEl = document.getElementById('listen-surah-list');
    listEl.innerHTML = this.chapters.map(c => `
      <div class="surah-card">
        <div class="surah-card-top">
          <span class="surah-number">${c.id}</span>
          <span class="surah-info">
            <span class="surah-name-ar">سورة ${c.name_arabic}</span>
            <span class="surah-meta">${c.verses_count} آية · صفحة ${c.pages?.[0] ?? ''}</span>
          </span>
        </div>
        <div class="surah-card-actions">
          <button class="row-btn row-btn-read" data-listen-surah="${c.id}" type="button" aria-label="تشغيل سورة ${c.name_arabic}" title="تشغيل التلاوة">${ICO_PLAY}</button>
          <button class="dl-btn" data-dl-surah="${c.id}" type="button"><span>تنزيل</span></button>
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-listen-surah]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sId = parseInt(btn.dataset.listenSurah, 10);
        const recId = document.getElementById('listen-reciter-select').value;
        this.player.loadAndPlaySurah(sId, 1, recId);
      });
    });

    listEl.querySelectorAll('[data-dl-surah]').forEach(btn => {
      btn.addEventListener('click', () => this.triggerSurahDownload(parseInt(btn.dataset.dlSurah, 10), btn));
    });
  }

  async triggerSurahDownload(surahId, triggerBtn = null, recKey = null) {
    navigator.storage?.persist?.().catch(() => {});
    const recId = String(recKey || this.storage.getSettings().reciterId || 7);
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.dataset.busy = '1';
      triggerBtn.querySelector('span').textContent = '0%';
    }
    try {
      await this.player.downloadSurahForOffline(surahId, recId, (pct) => {
        if (triggerBtn) triggerBtn.querySelector('span').textContent = `${pct}%`;
      });
      this.showToast('اكتمل تنزيل السورة (الصوت + صفحات المصحف + التفسير + التوقيتات) للعمل بدون إنترنت.');
      if (triggerBtn) delete triggerBtn.dataset.busy;
      await this.refreshDownloadsView();
    } catch (err) {
      this.showToast(err?.message?.includes('CORS') ? err.message : 'تعذر إكمال التنزيل. تحقق من الاتصال بالإنترنت.');
      if (triggerBtn) {
        delete triggerBtn.dataset.busy;
        triggerBtn.disabled = false;
        triggerBtn.querySelector('span').textContent = 'تنزيل';
      }
    }
  }

  async refreshDownloadsView() {
    const packages = await this.storage.getAllRecords('surah_packages');
    const usage = await this.storage.estimateStorageUsage();
    document.getElementById('storage-usage-text').textContent =
      `${usage.usedMB} ميجابايت مستخدمة · ${packages.length} سورة منزّلة`;

    this.downloadedSurahIds = new Set(packages.filter(p => String(p.reciterId) === String(this.storage.getSettings().reciterId || 7)).map(p => p.surahId));
    const dlList = document.getElementById('downloaded-surahs-list');
    if (packages.length === 0) {
      dlList.innerHTML = '<p class="empty-state">لا توجد سور منزّلة بعد.</p>';
    } else {
      // نفس شكل صفوف «كل السور»: دائرة الرقم + الاسم + أزرار على شكل حبة
      const ico = (d) => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
      const playIco = ico('<polygon points="7 4 19 12 7 20 7 4" fill="currentColor"/>');
      const trashIco = ico('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>');
      dlList.innerHTML = [...packages].sort((a, b) => a.surahId - b.surahId).map(pkg => `
        <div class="surah-card dl-row">
          <div class="surah-card-top">
            <span class="surah-number">${pkg.surahId}</span>
            <div class="dl-name-wrap">
              <span class="surah-name-ar">سورة ${esc(pkg.surahName)}</span>
              <span class="dl-sub">${(pkg.sizeBytes / (1024 * 1024)).toFixed(1)} MB · ${esc(pkg.reciterName)}${pkg.riwaya && !/حفص/.test(pkg.riwaya) ? ' · ' + esc(pkg.riwaya) : ''}</span>
            </div>
          </div>
          <div class="surah-card-actions">
            <button class="dl-btn dl-play" data-play-offline="${pkg.surahId}" data-rec="${pkg.reciterId}" type="button" aria-label="تشغيل سورة ${esc(pkg.surahName)}">${playIco}<span>تشغيل</span></button>
            <button class="dl-btn dl-del" data-del-pkg="${pkg.key}" type="button" aria-label="حذف سورة ${esc(pkg.surahName)}">${trashIco}<span>حذف</span></button>
          </div>
        </div>
      `).join('');

      dlList.querySelectorAll('[data-play-offline]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.player.loadAndPlaySurah(parseInt(btn.dataset.playOffline, 10), 1, btn.dataset.rec);
        });
      });

      dlList.querySelectorAll('[data-del-pkg]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const key = btn.dataset.delPkg;
          const pkg = await this.storage.getRecord('surah_packages', key);
          if (pkg?.audioUrl) await this.storage.deleteOfflineAudio(pkg.audioUrl);
          await this.storage.deleteRecord('surah_packages', key);
          this.showToast('تم حذف السورة من التخزين المحلي.');
          await this.refreshDownloadsView();
        });
      });
    }

    const availEl = document.getElementById('available-downloads-list');
    const dlIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/></svg>';
    availEl.innerHTML = this.chapters.map(c => `
      <div class="surah-card" data-name="${normalizeArabic(c.name_arabic)}" data-id="${c.id}">
        <div class="surah-card-top">
          <span class="surah-number">${c.id}</span>
          <span class="surah-info">
            <span class="surah-name-ar">سورة ${c.name_arabic}</span>
            <span class="surah-meta">${c.verses_count} آية</span>
          </span>
        </div>
        <button class="dl-btn" data-dl-pkg-surah="${c.id}" type="button">${dlIcon}<span>تنزيل</span></button>
      </div>
    `).join('');

    availEl.querySelectorAll('[data-dl-pkg-surah]').forEach(btn => {
      btn.addEventListener('click', () => this.triggerSurahDownload(parseInt(btn.dataset.dlPkgSurah, 10), btn));
    });
    this.applyDownloadFilter();

    document.querySelectorAll('[data-dl-pkg-surah], [data-dl-surah]').forEach(btn => {
      const id = parseInt(btn.dataset.dlPkgSurah || btn.dataset.dlSurah, 10);
      const span = btn.querySelector('span');
      if (this.downloadedSurahIds.has(id)) {
        span.textContent = 'تم التنزيل';
        btn.disabled = true;
        btn.classList.add('is-done');
      } else if (!btn.dataset.busy) {
        span.textContent = 'تنزيل';
        btn.disabled = false;
        btn.classList.remove('is-done');
      }
    });
  }

  applyDownloadFilter() {
    const input = document.getElementById('downloads-filter');
    const q = normalizeArabic(input?.value?.trim() || '');
    document.querySelectorAll('#available-downloads-list .surah-card').forEach(row => {
      row.classList.toggle('hidden', Boolean(q) && !row.dataset.name.includes(q) && row.dataset.id !== q);
    });
  }

  renderBookmarksView() {
    const s = this.storage.getSettings();
    const pagesEl = document.getElementById('page-bookmarks-list');
    const favsEl = document.getElementById('favorite-verses-list');

    if (!s.pageBookmarks || s.pageBookmarks.length === 0) {
      pagesEl.innerHTML = '<p class="empty-state">لا توجد علامات مرجعية للصفحات بعد.</p>';
    } else {
      pagesEl.innerHTML = s.pageBookmarks.map((b, i) => `
        <div class="bookmark-item">
          <div>
            <strong>صفحة ${b.page}</strong> — <span>سورة ${esc(b.surahName)}</span>
            <div class="subtitle">بتاريخ: ${b.createdAt}</div>
          </div>
          <div class="surah-card-actions">
            <button class="btn btn-primary btn-sm" data-goto-bm-page="${b.page}" type="button"><span>فتح</span></button>
            <button class="btn btn-danger btn-sm" data-del-bm-page="${i}" type="button"><span>حذف</span></button>
          </div>
        </div>
      `).join('');

      pagesEl.querySelectorAll('[data-goto-bm-page]').forEach(btn => {
        btn.addEventListener('click', () => {
          this.switchView('mushaf');
          this.mushaf.loadPage(parseInt(btn.dataset.gotoBmPage, 10));
        });
      });
      pagesEl.querySelectorAll('[data-del-bm-page]').forEach(btn => {
        btn.addEventListener('click', () => {
          const list = this.storage.getSettings().pageBookmarks;
          list.splice(parseInt(btn.dataset.delBmPage, 10), 1);
          this.storage.saveSettings({ pageBookmarks: list });
          this.renderBookmarksView();
        });
      });
    }

    if (!s.favoriteVerses || s.favoriteVerses.length === 0) {
      favsEl.innerHTML = '<p class="empty-state">لا توجد آيات في المفضلة بعد.</p>';
    } else {
      favsEl.innerHTML = s.favoriteVerses.map((f, i) => `
        <div class="bookmark-item">
          <div style="flex:1;">
            <strong>الآية ${f.verseKey}</strong>
            <div class="result-arabic">${esc(f.arabicText)}</div>
            ${f.note ? `<div class="notice-bar">ملاحظتي: ${esc(f.note)}</div>` : ''}
          </div>
          <div class="surah-card-actions">
            <button class="btn btn-primary btn-sm" data-goto-fav="${f.verseKey}" type="button"><span>المصحف</span></button>
            <button class="btn btn-outline btn-sm" data-note-fav="${i}" type="button"><span>ملاحظة</span></button>
            <button class="btn btn-danger btn-sm" data-del-fav="${i}" type="button"><span>حذف</span></button>
          </div>
        </div>
      `).join('');

      favsEl.querySelectorAll('[data-goto-fav]').forEach(btn => {
        btn.addEventListener('click', () => this.jumpToVerseInMushaf(btn.dataset.gotoFav));
      });
      favsEl.querySelectorAll('[data-note-fav]').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.noteFav, 10);
          const list = this.storage.getSettings().favoriteVerses;
          const currentNote = list[idx].note || '';
          const modal = document.getElementById('app-modal');
          document.getElementById('modal-title').textContent = `ملاحظة شخصية للآية ${list[idx].verseKey}`;
          document.getElementById('modal-body').innerHTML = `
            <textarea id="fav-note-textarea" class="input" style="width:100%;min-height:110px;">${esc(currentNote)}</textarea>
            <div style="margin-top:12px;">
              <button id="btn-save-fav-note" class="btn btn-primary" type="button"><span>حفظ الملاحظة</span></button>
            </div>
          `;
          modal.classList.remove('hidden');
          document.getElementById('btn-save-fav-note').addEventListener('click', () => {
            list[idx].note = document.getElementById('fav-note-textarea').value.trim();
            this.storage.saveSettings({ favoriteVerses: list });
            modal.classList.add('hidden');
            this.renderBookmarksView();
            this.showToast('تم حفظ الملاحظة.');
          });
        });
      });
      favsEl.querySelectorAll('[data-del-fav]').forEach(btn => {
        btn.addEventListener('click', () => {
          const list = this.storage.getSettings().favoriteVerses;
          list.splice(parseInt(btn.dataset.delFav, 10), 1);
          this.storage.saveSettings({ favoriteVerses: list });
          this.renderBookmarksView();
        });
      });
    }
  }

  // تمييز الآية المشغّلة في المصحف، وقلب الصفحة تلقائيًا عند الانتقال لآية في صفحة أخرى
  async followPlayingVerse(verseKey) {
    const m = this.mushaf;
    const container = document.getElementById('mushaf-content');
    const onPage = (k) => k && container.querySelector(`[data-verse-key="${k}"]`);
    const follow = true; // تتبّع التلاوة دائمًا (أُزيل خيار الإيقاف من الواجهة)
    const mushafActive = document.getElementById('view-mushaf')?.classList.contains('active');
    const prev = m.activePlayingVerseKey;

    if (onPage(verseKey) || !follow || !mushafActive || this.followBusy || (prev && !onPage(prev))) {
      // الآية في الصفحة الحالية، أو المستخدم تصفّح صفحة أخرى عمدًا فلا نسحبه
      m.highlightPlayingVerse(verseKey);
      return;
    }
    this.followBusy = true;
    m.activePlayingVerseKey = verseKey; // ليُميَّز عند إعادة رسم الصفحة
    try {
      const page = await m.findVerseKeyPage(verseKey);
      if (page && page !== m.currentPage) await m.loadPage(page, null);
    } catch {}
    this.followBusy = false;
    m.highlightPlayingVerse(verseKey);
  }

  async jumpToVerseInMushaf(verseKey) {
    this.switchView('mushaf');
    const page = await this.mushaf.findVerseKeyPage(verseKey);
    await this.mushaf.loadPage(page, verseKey);
  }

  injectExtras() {
    // تصدير/استيراد العلامات والمفضلة (localStorage قد يُمسح)
    const bm = document.getElementById('view-bookmarks');
    const box = document.createElement('div');
    box.className = 'surah-card-actions';
    box.style.margin = '12px 0';
    box.innerHTML = `
      <button id="btn-export-data" class="btn btn-outline btn-sm" type="button"><span>تصدير العلامات والمفضلة</span></button>
      <button id="btn-import-data" class="btn btn-outline btn-sm" type="button"><span>استيراد من ملف</span></button>
      <input id="import-data-file" type="file" accept="application/json,.json" hidden />`;
    bm.appendChild(box);
    document.getElementById('btn-export-data').addEventListener('click', () => this.exportUserData());
    document.getElementById('btn-import-data').addEventListener('click', () => document.getElementById('import-data-file').click());
    document.getElementById('import-data-file').addEventListener('change', (e) => this.importUserData(e.target.files[0]));

    // عن التطبيق: الرواية والمصادر
    const st = document.getElementById('view-settings');
    const about = document.createElement('div');
    about.className = 'notice-bar';
    about.style.marginTop = '16px';
    about.innerHTML = `<strong>عن التطبيق</strong><br>
      الرواية الأساسية: حفص عن عاصم. نص الآيات والتفاسير من Quran.com API v4 (Quran Foundation). مكتبة القراء والإذاعات وتوقيتات بعض التلاوات من واجهة mp3quran.net. الأذكار من كتب السنة كما في «حصن المسلم». المواقيت تُحسب على جهازك.
      <br>النص القرآني والتفسير والتلاوات بتوقيت الكلمات: <b>Quran Foundation (Quran.com)</b>. المكتبة الصوتية والإذاعات: <b>MP3Quran.net</b>. الحقوق محفوظة لأصحابها وللقراء المذكورين بأسمائهم.
      <br><a href="./privacy.html">سياسة الخصوصية</a> · <a href="./terms.html">شروط الاستخدام</a>
      التفاسير: الميسر، ابن كثير، الطبري، السعدي. يُعرض النص متصلًا بخط Amiri Quran وليس بتقسيم الـ 15 سطرًا،
      وللتحقق من أي آية يُرجى الرجوع إلى مصحف مطبوع معتمد.`;
    st.appendChild(about);

    document.addEventListener('visibilitychange', () => this.updateWakeLock());

    // الورد اليومي والختمة
    const grid = document.querySelector('#view-more .dashboard-grid');
    const card = document.createElement('div');
    card.className = 'card wird-card';
    card.innerHTML = `
      <h3>الورد اليومي والختمة</h3>
      <p id="wird-text" class="stat-line"></p>
      <progress id="wird-bar" max="100" value="0"></progress>
      <p id="khatma-text" class="stat-line"></p>
      <progress id="khatma-bar" max="100" value="0"></progress>
      <div class="surah-card-actions wird-actions">
        <label for="wird-target">هدفي اليومي (صفحات):</label>
        <input id="wird-target" type="number" min="1" max="60" class="input input-xs" />
        <button id="btn-reset-khatma" class="btn btn-outline btn-sm" type="button"><span>بدء ختمة جديدة</span></button>
      </div>
      <p class="subtitle">تُحتسب الصفحة بعد بقائها مفتوحة 15 ثانية. (20 صفحة = جزء)</p>`;
    if (grid) grid.appendChild(card);
    document.getElementById('wird-target').addEventListener('change', (e) => {
      this.progress.setTarget(e.target.value);
      this.renderProgress();
    });
    document.getElementById('btn-reset-khatma').addEventListener('click', () => {
      if (confirm('سيتم تصفير تقدم الختمة الحالية. هل تريد المتابعة؟')) {
        this.progress.resetKhatma();
        this.renderProgress();
      }
    });
    this.renderProgress();

    // تنزيل مجموعة سور مرة واحدة
    const dv = document.getElementById('view-downloads');
    const groups = {
      amma: { label: 'جزء عمّ (78–114)', ids: Array.from({ length: 37 }, (_, i) => 78 + i) },
      salah: { label: 'سور قصيرة للصلاة (الفاتحة و105–114)', ids: [1, ...Array.from({ length: 10 }, (_, i) => 105 + i)] },
      masnun: { label: 'الكهف والسجدة ويس والملك', ids: [18, 32, 36, 67] }
    };
    const batch = document.createElement('div');
    batch.className = 'card';
    batch.innerHTML = `
      <h3>تنزيل مجموعة سور</h3>
      <div class="surah-card-actions">
        <select id="batch-group-select" class="select select-sm">
          ${Object.entries(groups).map(([k, g]) => `<option value="${k}">${g.label}</option>`).join('')}
        </select>
        <button id="btn-batch-download" class="btn btn-primary btn-sm" type="button"><span>تنزيل المجموعة</span></button>
      </div>
      <p class="subtitle">يُنزَّل بالقارئ الحالي، وتُتخطى السور المنزّلة مسبقًا. المساحة قد تكون كبيرة، فتأكد من اتصال Wi-Fi.</p>`;
    dv.insertBefore(batch, dv.children[1] || null);
    document.getElementById('btn-batch-download').addEventListener('click', (e) => {
      const key = document.getElementById('batch-group-select').value;
      this.downloadBatch(groups[key].ids, e.currentTarget);
    });
  }

  onPageRead(page) {
    if (document.hidden || !document.getElementById('view-mushaf')?.classList.contains('active')) return;
    const r = this.progress.markPage(page);
    this.renderProgress();
    if (r.completedNow) this.showToast('ما شاء الله! أتممت ختمة كاملة. تقبّل الله منك.');
    else if (r.added && r.todayCount === r.target) this.showToast('أتممت وردك اليومي. بارك الله فيك.');
  }

  renderProgress() {
    const s = this.progress.summary();
    const set = (id, fn) => { const el = document.getElementById(id); if (el) fn(el); };
    set('wird-text', el => el.textContent = `اليوم: ${s.todayCount} / ${s.target} صفحة — أيام متتالية: ${s.streak}`);
    set('wird-bar', el => el.value = Math.min(100, Math.round((s.todayCount / s.target) * 100)));
    set('khatma-text', el => el.textContent = `الختمة الحالية: ${s.khatmaRead} / 604 صفحة (${s.khatmaPct}%) — ختمات مكتملة: ${s.completed}`);
    set('khatma-bar', el => el.value = s.khatmaPct);
    set('wird-target', el => { if (document.activeElement !== el) el.value = s.target; });
  }

  async downloadBatch(ids, btn) {
    navigator.storage?.persist?.().catch(() => {});
    const recId = String(this.storage.getSettings().reciterId || 7);
    const todo = ids.filter(id => !this.downloadedSurahIds?.has(id));
    if (!todo.length) { this.showToast('كل سور هذه المجموعة منزّلة بالفعل.'); return; }
    btn.disabled = true;
    let done = 0;
    try {
      for (const id of todo) {
        await this.player.downloadSurahForOffline(id, recId, (pct) => {
          btn.querySelector('span').textContent = `(${done + 1}/${todo.length}) ${pct}%`;
        });
        done++;
      }
      this.showToast(`اكتمل تنزيل ${done} سورة.`);
    } catch (err) {
      this.showToast(`توقف التنزيل بعد ${done} من ${todo.length} سورة. ${err?.message?.includes('CORS') ? err.message : 'تحقق من الاتصال ثم أعد المحاولة.'}`);
    }
    btn.disabled = false;
    btn.querySelector('span').textContent = 'تنزيل المجموعة';
    await this.refreshDownloadsView();
  }

  exportUserData() {
    const s = this.storage.getSettings();
    const payload = {
      app: 'moshafi', version: 1, exportedAt: new Date().toISOString(),
      pageBookmarks: s.pageBookmarks || [], favoriteVerses: s.favoriteVerses || [],
      lastReading: s.lastReading, lastListening: s.lastListening,
      extra: Object.fromEntries(['hifzItems', 'hifzPlan', 'hifzGoals', 'hifzLog', 'azkarFavs', 'reciterFavs', 'radioFavs', 'radioCustom', 'prayerLoc', 'prayerMethod', 'prayerAsr', 'tasbih'].filter(k => s[k] !== undefined).map(k => [k, s[k]]))
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `moshafi-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async importUserData(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data?.app !== 'moshafi') throw new Error('bad file');
      const s = this.storage.getSettings();
      const pages = [...(s.pageBookmarks || [])];
      for (const b of Array.isArray(data.pageBookmarks) ? data.pageBookmarks : []) {
        const page = Number(b?.page);
        if (page >= 1 && page <= 604 && !pages.some(x => x.page === page)) {
          pages.push({ page, surahName: String(b.surahName || ''), createdAt: String(b.createdAt || '') });
        }
      }
      const favs = [...(s.favoriteVerses || [])];
      for (const f of Array.isArray(data.favoriteVerses) ? data.favoriteVerses : []) {
        const key = String(f?.verseKey || '');
        if (/^\d{1,3}:\d{1,3}$/.test(key) && !favs.some(x => x.verseKey === key)) {
          favs.push({ verseKey: key, arabicText: String(f.arabicText || ''), note: String(f.note || ''), createdAt: String(f.createdAt || '') });
        }
      }
      const ex = data.extra && typeof data.extra === 'object' ? data.extra : {};
      const union = (a, b) => [...new Set([...(a || []), ...(Array.isArray(b) ? b : [])])];
      const items = [...(s.hifzItems || [])];
      for (const it of (Array.isArray(ex.hifzItems) ? ex.hifzItems : [])) if (it?.id && Number.isInteger(it.surah) && !items.some(x => x.id === it.id)) items.push(it);
      this.storage.saveSettings({
        pageBookmarks: pages, favoriteVerses: favs, hifzItems: items,
        azkarFavs: union(s.azkarFavs, ex.azkarFavs), reciterFavs: union(s.reciterFavs, ex.reciterFavs), radioFavs: union(s.radioFavs, ex.radioFavs),
        ...(ex.hifzPlan && !s.hifzPlan ? { hifzPlan: ex.hifzPlan } : {}), ...(ex.hifzGoals ? { hifzGoals: ex.hifzGoals } : {}),
        ...(Array.isArray(ex.radioCustom) ? { radioCustom: [...(s.radioCustom || []), ...ex.radioCustom.filter(c => c?.url && !(s.radioCustom || []).some(x => x.id === c.id))] } : {})
      });
      this.renderBookmarksView();
      this.showToast('تم استيراد بياناتك (العلامات والمفضلة والمحفوظات).'); this.hifz?.render(); this.recitersUI?.renderList();
    } catch {
      this.showToast('الملف غير صالح.');
    }
    document.getElementById('import-data-file').value = '';
  }

  handleSearchResultClick(item) {
    if (item.page) {
      this.switchView('mushaf');
      this.mushaf.loadPage(item.page, item.verseKey);
    } else if (item.verseKey) {
      this.jumpToVerseInMushaf(item.verseKey);
    }
  }

  bindGlobalEvents() {
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => this.switchView(btn.dataset.view));
    });
    document.querySelectorAll('[data-goto]').forEach(btn => {
      btn.addEventListener('click', () => this.switchView(btn.dataset.goto));
    });

    document.getElementById('home-surah-filter').addEventListener('input', (e) => {
      this.renderHomeSurahs(e.target.value.trim());
    });

    document.getElementById('btn-resume-reading').addEventListener('click', () => {
      const s = this.storage.getSettings();
      this.switchView('mushaf');
      this.mushaf.loadPage(s.lastReading?.page || 1, `${s.lastReading?.surah || 1}:${s.lastReading?.ayah || 1}`);
    });

    document.getElementById('btn-resume-listening').addEventListener('click', () => {
      const s = this.storage.getSettings();
      const l = s.lastListening || {};
      this.player.loadAndPlaySurah(l.surah || 1, l.ayah || 1, String(l.reciterId || s.reciterId || 7), l.time || null);
    });

    document.getElementById('btn-download-current-surah').addEventListener('click', (e) => {
      this.triggerSurahDownload(this.mushaf.currentSurah, e.currentTarget);
    });

    document.getElementById('downloads-filter').addEventListener('input', () => this.applyDownloadFilter());
    document.getElementById('btn-clear-all-downloads').addEventListener('click', async () => {
      await this.storage.clearAllOfflineData();
      this.showToast('تم حذف جميع التنزيلات.');
      await this.refreshDownloadsView();
    });

    // Font Size & Theme & Simple Mode Controls
    // في وضع الصفحات الخط يُضبط تلقائيًا ليتسع للصفحة، فالأزرار تغيّر معامل التكبير. في وضع الآيات تغيّر الحجم مباشرة.
    const stepFont = (dir) => {
      if (this.mushaf.mode === 'page') {
        const next = this.mushaf.stepPageScale(dir);
        if (next === null) return this.showToast(dir > 0 ? 'هذا أكبر حجم للخط.' : 'هذا أصغر حجم للخط.');
        this.showToast(`حجم الخط ${Math.round(next * 100)}٪`);
        return;
      }
      const cur = this.storage.getSettings().quranFontSize;
      const next = cur + dir * 2;
      if (next < 20 || next > 48) return this.showToast(dir > 0 ? 'هذا أكبر حجم للخط.' : 'هذا أصغر حجم للخط.');
      this.storage.saveSettings({ quranFontSize: next });
      this.applySettingsToUI();
    };
    document.getElementById('btn-font-inc').addEventListener('click', () => stepFont(1));
    document.getElementById('btn-font-dec').addEventListener('click', () => stepFont(-1));

    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      const next = this.storage.getSettings().theme === 'dark' ? 'light' : 'dark';
      this.storage.saveSettings({ theme: next });
      this.applySettingsToUI();
    });

    // Settings view inputs
    document.getElementById('setting-theme').addEventListener('change', (e) => {
      this.storage.saveSettings({ theme: e.target.value });
      this.applySettingsToUI();
    });
    document.getElementById('setting-quran-font-size').addEventListener('input', (e) => {
      this.storage.saveSettings({ quranFontSize: parseInt(e.target.value, 10) });
      this.applySettingsToUI();
    });
    document.getElementById('setting-ui-font-size').addEventListener('input', (e) => {
      this.storage.saveSettings({ uiFontSize: parseInt(e.target.value, 10) });
      this.applySettingsToUI();
    });
    document.getElementById('setting-mushaf-mode').addEventListener('change', (e) => {
      this.storage.saveSettings({ mushafMode: e.target.value });
      this.mushaf.setMode(e.target.value);
    });
    document.getElementById('setting-reciter').addEventListener('change', (e) => {
      const recId = e.target.value;
      this.storage.saveSettings({ reciterId: recId });
      this.populateSelectors();
      this.player.currentReciterId = recId;
      this.player.updateHeaderDisplay();
    });
    document.getElementById('listen-reciter-select').addEventListener('change', (e) => {
      const recId = e.target.value;
      this.storage.saveSettings({ reciterId: recId });
      this.populateSelectors();
      this.player.currentReciterId = recId;
      this.player.updateHeaderDisplay();
    });
    document.getElementById('setting-tafsir').addEventListener('change', (e) => {
      const tId = parseInt(e.target.value, 10);
      this.storage.saveSettings({ tafsirId: tId });
      document.getElementById('tafsir-source-select').value = tId;
    });
    document.getElementById('setting-playback-rate').addEventListener('change', (e) => {
      const r = parseFloat(e.target.value);
      this.storage.saveSettings({ playbackRate: r });
      this.player.audio.playbackRate = r;
      document.getElementById('player-speed').value = r;
      this.player.syncOptionChips();
    });
    document.getElementById('setting-simple-mode').addEventListener('change', (e) => {
      this.storage.saveSettings({ simpleMode: e.target.checked });
      this.applySettingsToUI();
    });

    document.getElementById('btn-close-modal').addEventListener('click', () => {
      document.getElementById('app-modal').classList.add('hidden');
    });
  }

  // ===== دوال تربط الأقسام الجديدة =====
  openListenTab(tab) {
    this.switchView('listen');
    document.querySelectorAll('[data-listen-tab]').forEach(b => b.classList.toggle('active', b.dataset.listenTab === tab));
    document.querySelectorAll('.listen-pane').forEach(p => p.classList.toggle('hidden', p.id !== `listen-pane-${tab}`));
  }

  openVerse(surah, ayah) { this.jumpToVerseInMushaf(`${surah}:${ayah}`); }

  updateHifzBadge() {
    const n = this.hifz ? this.hifz.dueItems().length : 0;
    document.getElementById('hifz-dot')?.classList.toggle('hidden', !n);
  }

  // تعليم السور المنزّلة في صفحة القارئ
  async markDownloaded(container, recKey) {
    try {
      const pkgs = await this.storage.getAllRecords('surah_packages');
      const done = new Set(pkgs.filter(p => String(p.reciterId) === String(recKey)).map(p => p.surahId));
      container.querySelectorAll('[data-rp-dl]').forEach(btn => {
        if (done.has(Number(btn.dataset.rpDl))) { btn.querySelector('span').textContent = 'تم التنزيل'; btn.disabled = true; btn.classList.add('is-done'); }
      });
    } catch {}
  }

  bindNewEvents() {
    document.querySelectorAll('[data-listen-tab]').forEach(b => b.addEventListener('click', () => this.openListenTab(b.dataset.listenTab)));
    // لا نشغّل الإذاعة والتلاوة معًا
    this.player.audio.addEventListener('play', () => { if (this.radio.state !== 'stopped') this.radio.stop(); });
    // تنبيه المراجعة: مرة واحدة عند الفتح إن كان هناك مقاطع مستحقة
    const due = this.hifz.dueItems().length;
    if (due) setTimeout(() => this.showToast(`لديك ${due} ${due === 1 ? 'مقطع' : 'مقاطع'} للمراجعة اليوم في قسم الحفظ.`), 3500);
  }

  // قائمة التشغيل واختيار القارئ داخل المشغل
  setupPlayerExtras() {
    const sel = document.getElementById('player-reciter-select');
    sel.addEventListener('change', (e) => { this.storage.saveSettings({ reciterId: e.target.value }); this.player.switchReciter(e.target.value); this.populateSelectors(); });
    const q = document.getElementById('player-queue');
    const render = () => {
      const { queue, queueIndex } = this.player;
      q.innerHTML = queue.length ? queue.map((it, i) => {
        const ch = this.chapters.find(c => c.id === it.surah);
        return `<div class="pq-row ${i === queueIndex ? 'is-on' : ''}"><button class="pq-play" data-pq-play="${i}" type="button">${i === queueIndex ? icon('pause') : icon('play')}<span>سورة ${esc(ch?.name_arabic || it.surah)}<small>${esc(library.nameOf(it.reciterKey))}</small></span></button><button class="icon-btn icon-btn-quiet" data-pq-del="${i}" type="button" aria-label="حذف من القائمة">${icon('trash')}</button></div>`;
      }).join('') + '<button class="btn btn-outline btn-sm" data-pq-clear type="button"><span>مسح القائمة</span></button>' : '<p class="subtitle">القائمة فارغة. أضف سورًا من صفحة أي قارئ.</p>';
    };
    this.player.onQueueChange = render; render();
    q.addEventListener('click', (e) => {
      const p = e.target.closest('[data-pq-play]'); if (p) return this.player.playQueueIndex(Number(p.dataset.pqPlay));
      const d = e.target.closest('[data-pq-del]'); if (d) { this.player.removeFromQueue(Number(d.dataset.pqDel)); return render(); }
      if (e.target.closest('[data-pq-clear]')) { this.player.clearQueue(); render(); }
    });
  }

  showToast(message) {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new MoshafiApp();
  app.init();
});
