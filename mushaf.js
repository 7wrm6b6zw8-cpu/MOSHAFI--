import { API_BASE } from './config.js';
import { JUZ_START } from './data.js';
import { getPageVerses } from './quran-api.js';

export class MushafManager {
  constructor(storage, tafsirManager, onSelectVerseForAudio, onNotify) {
    this.storage = storage;
    this.tafsirManager = tafsirManager;
    this.onSelectVerseForAudio = onSelectVerseForAudio;
    this.onNotify = onNotify;

    this.chapters = [];
    this.currentPage = 1;
    this.currentSurah = 1;
    this.mode = 'page'; // 'page' | 'verse'
    this.selectedVerseKey = null;
    this.pageVerses = [];
    this.activePlayingVerseKey = null;
    this.loadSeq = 0;
    this.loadFailed = false;
  }

  async init(chapters) {
    this.chapters = chapters;
    const settings = this.storage.getSettings();
    this.mode = settings.mushafMode || 'page';
    this.currentPage = settings.lastReading?.page || 1;
    this.currentSurah = settings.lastReading?.surah || 1;
    this.bindEvents();
    // لو فشل التحميل بسبب انقطاع الاتصال، نعيد المحاولة تلقائيًا عند رجوعه
    window.addEventListener('online', () => { if (this.loadFailed) this.loadPage(this.currentPage); });
    this.updateModeButtons();
    return this.loadPage(this.currentPage, settings.lastReading?.ayah ? `${this.currentSurah}:${settings.lastReading.ayah}` : null);
  }

  bindEvents() {
    // أدوات القارئ (تظهر عند الطلب فقط حتى تبقى الصفحة كاملة)
    const toolsBtn = document.getElementById('btn-reader-tools');
    toolsBtn.addEventListener('click', () => {
      const panel = document.getElementById('reader-tools');
      const open = panel.classList.toggle('hidden') === false;
      toolsBtn.setAttribute('aria-expanded', String(open));
      requestAnimationFrame(() => this.fitPage());
    });

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => this.fitPage(), 120);
    });

    document.getElementById('btn-mode-page').addEventListener('click', () => this.setMode('page'));
    document.getElementById('btn-mode-verse').addEventListener('click', () => this.setMode('verse'));

    document.getElementById('btn-prev-page').addEventListener('click', () => {
      if (this.currentPage > 1) this.loadPage(this.currentPage - 1);
    });

    document.getElementById('btn-next-page').addEventListener('click', () => {
      if (this.currentPage < 604) this.loadPage(this.currentPage + 1);
    });

    document.getElementById('btn-go-page').addEventListener('click', () => {
      const p = parseInt(document.getElementById('mushaf-page-input').value, 10);
      if (p >= 1 && p <= 604) this.loadPage(p);
    });

    document.getElementById('mushaf-surah-select').addEventListener('change', (e) => {
      const surahId = parseInt(e.target.value, 10);
      const ch = this.chapters.find(c => c.id === surahId);
      if (ch && ch.pages && ch.pages[0]) {
        this.loadPage(ch.pages[0], `${surahId}:1`);
      }
    });

    document.getElementById('mushaf-juz-select').addEventListener('change', async (e) => {
      const juzNum = parseInt(e.target.value, 10);
      await this.goToJuz(juzNum);
    });

    document.getElementById('btn-close-tafsir').addEventListener('click', () => {
      document.getElementById('inline-tafsir-panel').classList.add('hidden');
      document.querySelector('.mushaf-workspace').classList.remove('with-tafsir');
    });

    document.getElementById('tafsir-source-select').addEventListener('change', (e) => {
      const tafsirId = parseInt(e.target.value, 10);
      this.storage.saveSettings({ tafsirId });
      if (this.selectedVerseKey) {
        const vObj = this.pageVerses.find(v => v.verse_key === this.selectedVerseKey);
        this.openVerseTafsir(this.selectedVerseKey, vObj?.text_uthmani || '');
      }
    });

    document.getElementById('btn-play-selected-verse').addEventListener('click', () => {
      if (this.selectedVerseKey && this.onSelectVerseForAudio) {
        this.onSelectVerseForAudio(this.selectedVerseKey);
      }
    });

    document.getElementById('btn-fav-selected-verse').addEventListener('click', () => {
      if (!this.selectedVerseKey) return;
      const vObj = this.pageVerses.find(v => v.verse_key === this.selectedVerseKey);
      this.addFavoriteVerse(this.selectedVerseKey, vObj?.text_uthmani || '');
    });

    document.getElementById('btn-bookmark-page').addEventListener('click', () => {
      this.addPageBookmark(this.currentPage);
    });

    // Swipe navigation on mobile/tablet
    let touchStartX = 0;
    const readerEl = document.getElementById('mushaf-content');
    readerEl.addEventListener('touchstart', (e) => {
      touchStartX = e.changedTouches[0].screenX;
    }, { passive: true });
    readerEl.addEventListener('touchend', (e) => {
      const diff = e.changedTouches[0].screenX - touchStartX;
      // In RTL: swipe right -> next page, swipe left -> prev page
      if (diff > 65 && this.currentPage < 604) {
        this.loadPage(this.currentPage + 1);
      } else if (diff < -65 && this.currentPage > 1) {
        this.loadPage(this.currentPage - 1);
      }
    }, { passive: true });
  }

  setMode(mode) {
    this.mode = mode;
    this.storage.saveSettings({ mushafMode: mode });
    this.updateModeButtons();
    this.renderPage();
  }

  updateModeButtons() {
    document.getElementById('btn-mode-page').classList.toggle('active', this.mode === 'page');
    document.getElementById('btn-mode-verse').classList.toggle('active', this.mode === 'verse');
  }

  async goToJuz(juzNumber) {
    const entry = JUZ_START[juzNumber - 1];
    if (!entry) return;
    await this.loadPage(entry[0], entry[1]);
  }

  // صفحة الآية: من الكاش المحلي أولًا، ثم الشبكة، ثم بداية السورة
  async findVerseKeyPage(verseKey) {
    const [sId, aNum] = verseKey.split(':').map(Number);
    const ch = this.chapters.find(c => c.id === sId);
    if (!ch) return 1;
    const [from, to] = ch.pages;
    for (let p = from; p <= to; p++) {
      const rec = await this.storage.getRecord('pages_cache', p);
      if (rec?.verses?.some(v => v.verse_key === verseKey)) return p;
    }
    if (navigator.onLine) {
      try {
        const res = await fetch(`${API_BASE}/verses/by_key/${verseKey}`);
        if (res.ok) {
          const data = await res.json();
          if (data?.verse?.page_number) return data.verse.page_number;
        }
      } catch {}
    }
    // تقدير تقريبي داخل نطاق صفحات السورة إذا لم تتوفر بيانات
    if (aNum > 1 && to > from) return Math.min(to, from + Math.floor(((aNum - 1) / ch.verses_count) * (to - from + 1)));
    return from;
  }

  async loadPage(pageNumber, highlightVerseKey = null) {
    this.currentPage = Math.max(1, Math.min(604, pageNumber));
    document.getElementById('mushaf-page-input').value = this.currentPage;
    document.getElementById('pagination-indicator').textContent = `صفحة ${this.currentPage} / 604`;
    document.getElementById('meta-page-num').textContent = `صفحة ${this.currentPage}`;

    const container = document.getElementById('mushaf-content');
    const seq = ++this.loadSeq;
    // نعرض رسالة التحميل فقط لو تأخر الجلب (الصفحات المحفوظة تظهر فورًا بلا وميض)
    const loadingTimer = setTimeout(() => {
      if (seq === this.loadSeq) container.innerHTML = '<div class="loading-state">جارٍ تحميل الصفحة بالرسم العثماني الموثق...</div>';
    }, 150);
    let verses;
    try {
      verses = await getPageVerses(this.storage, this.currentPage);
    } catch (err) {
      clearTimeout(loadingTimer);
      if (seq === this.loadSeq) this.showLoadError(err, highlightVerseKey);
      return;
    }
    clearTimeout(loadingTimer);
    if (seq !== this.loadSeq) return; // وصل طلب أحدث
    this.loadFailed = false;

    this.pageVerses = verses;
    if (verses.length > 0) {
      const first = verses[0];
      this.currentSurah = first.chapter_id;
      const ch = this.chapters.find(c => c.id === first.chapter_id);
      document.getElementById('meta-surah-name').textContent = ch ? `سورة ${ch.name_arabic}` : `سورة ${first.chapter_id}`;
      document.getElementById('meta-juz-info').textContent = `الجزء ${first.juz_number}`;
      document.getElementById('mushaf-surah-select').value = first.chapter_id;
      document.getElementById('mushaf-juz-select').value = first.juz_number;

      this.storage.saveSettings({
        lastReading: {
          surah: first.chapter_id,
          ayah: first.verse_number,
          page: this.currentPage
        }
      });
    }

    this.renderPage(highlightVerseKey);
    this.prefetchAdjacent();

    // الصفحة تُحتسب مقروءة بعد 15 ثانية من فتحها
    clearTimeout(this.readTimer);
    const viewed = this.currentPage;
    this.readTimer = setTimeout(() => this.onPageViewed && this.onPageViewed(viewed), 15000);
  }

  // تحميل الصفحة التالية ثم السابقة بهدوء بعد استقرار الصفحة الحالية (يتخطى الشبكات البطيئة ووضع توفير البيانات)
  prefetchAdjacent() {
    clearTimeout(this.prefetchTimer);
    const around = this.currentPage;
    this.prefetchTimer = setTimeout(async () => {
      const conn = navigator.connection;
      if (!navigator.onLine || conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType || '')) return;
      for (const p of [around + 1, around - 1]) {
        if (this.currentPage !== around) return; // المستخدم انتقل، نوقف
        if (p < 1 || p > 604) continue;
        try { await getPageVerses(this.storage, p); } catch { return; }
      }
    }, 800);
  }

  // رسالة خطأ صادقة: لا نقول «غير متصل» إلا لو المتصفح فعلًا غير متصل، ونعرض سبب الفشل وزر إعادة المحاولة
  showLoadError(err, highlightVerseKey = null) {
    this.loadFailed = true;
    const container = document.getElementById('mushaf-content');
    const offline = navigator.onLine === false;

    const box = document.createElement('div');
    box.className = 'notice-bar';
    const msg = document.createElement('div');
    msg.textContent = offline
      ? 'هذه الصفحة غير محفوظة محليًا وأنت غير متصل بالإنترنت حاليًا. نزّل السورة من قسم التنزيلات لتصبح صفحاتها متاحة بدون إنترنت.'
      : 'تعذّر تحميل الصفحة رغم وجود اتصال بالإنترنت. جرّب مرة أخرى، وإن استمرت المشكلة فقد يكون هناك VPN أو حاجب إعلانات أو شبكة تمنع الوصول لخادم المصحف.';
    box.appendChild(msg);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.style.marginTop = '10px';
    btn.innerHTML = '<span>إعادة المحاولة</span>';
    btn.addEventListener('click', () => this.loadPage(this.currentPage, highlightVerseKey));
    box.appendChild(btn);

    if (!offline) {
      const detail = document.createElement('div');
      detail.className = 'notice-detail';
      const code = err?.status ? `HTTP ${err.status}` : (err?.name === 'AbortError' ? 'انتهت مهلة الاتصال' : (err?.message || 'خطأ غير معروف'));
      detail.textContent = `تفاصيل: ${code}`;
      box.appendChild(detail);
    }
    container.innerHTML = '';
    container.appendChild(box);
  }

  toArabicDigits(num) {
    return String(num).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
  }

  renderPage(highlightVerseKey = null) {
    const container = document.getElementById('mushaf-content');
    if (!this.pageVerses || this.pageVerses.length === 0) return;

    let html = '';
    let lastChapter = null;

    if (this.mode === 'page') {
      for (const v of this.pageVerses) {
        if (v.chapter_id !== lastChapter) {
          lastChapter = v.chapter_id;
          if (v.verse_number === 1) {
            const ch = this.chapters.find(c => c.id === v.chapter_id);
            html += `<div class="surah-banner-ornament">سُورَةُ ${ch ? ch.name_arabic : ''}</div>`;
            if (v.chapter_id !== 1 && v.chapter_id !== 9) {
              html += `<div class="bismillah-line">بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ</div>`;
            }
          }
        }
        const isActive = (highlightVerseKey === v.verse_key || this.activePlayingVerseKey === v.verse_key) ? 'active-ayah' : '';
        html += `<span class="ayah-inline ${isActive}" data-verse-key="${v.verse_key}" title="اضغط لعرض التفسير وخيارات الآية">${v.text_uthmani} <span class="ayah-end-symbol">﴿${this.toArabicDigits(v.verse_number)}﴾</span> </span>`;
      }
    } else {
      for (const v of this.pageVerses) {
        if (v.chapter_id !== lastChapter) {
          lastChapter = v.chapter_id;
          if (v.verse_number === 1) {
            const ch = this.chapters.find(c => c.id === v.chapter_id);
            html += `<div class="surah-banner-ornament">سُورَةُ ${ch ? ch.name_arabic : ''}</div>`;
            if (v.chapter_id !== 1 && v.chapter_id !== 9) {
              html += `<div class="bismillah-line">بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ</div>`;
            }
          }
        }
        const isActive = (highlightVerseKey === v.verse_key || this.activePlayingVerseKey === v.verse_key) ? 'active-ayah' : '';
        html += `
          <div class="ayah-card-item ${isActive}" data-verse-key="${v.verse_key}">
            <div class="ayah-card-header">
              <span>الآية ${v.verse_key}</span>
              <div class="ayah-card-actions">
                <button class="btn btn-outline btn-sm btn-verse-tafsir" data-verse-key="${v.verse_key}" type="button"><span>التفسير</span></button>
                <button class="btn btn-primary btn-sm btn-verse-play" data-verse-key="${v.verse_key}" type="button"><span>استماع</span></button>
              </div>
            </div>
            <div class="ayah-card-body">${v.text_uthmani} <span class="ayah-end-symbol">﴿${this.toArabicDigits(v.verse_number)}﴾</span></div>
          </div>
        `;
      }
    }

    container.innerHTML = html;
    container.classList.toggle('mode-verse', this.mode === 'verse');
    container.style.fontSize = '';
    container.scrollTop = 0;
    if (this.mode === 'page') {
      this.fitPage();
      if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(() => this.fitPage());
    }

    // Bind clicks on verses
    container.querySelectorAll('[data-verse-key]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.btn-verse-play')) {
          const vk = e.target.closest('.btn-verse-play').dataset.verseKey;
          this.onSelectVerseForAudio(vk);
          return;
        }
        const vk = el.dataset.verseKey;
        const vObj = this.pageVerses.find(item => item.verse_key === vk);
        this.openVerseTafsir(vk, vObj?.text_uthmani || '');
      });
    });

    if (highlightVerseKey) {
      const targetEl = container.querySelector(`[data-verse-key="${highlightVerseKey}"]`);
      if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // يضبط حجم الخط ليظهر نص الصفحة كاملًا في الشاشة بدون تمرير، مثل المصحف الورقي.
  // ثم يُطبَّق عليه معامل تكبير/تصغير يختاره المستخدم (pageFontScale): أقل من 1 يصغّر الخط،
  // وأكثر من 1 يكبّره فيصير الإطار قابلًا للتمرير داخل الصفحة.
  pageScale() {
    const v = Number(this.storage.getSettings().pageFontScale);
    return Number.isFinite(v) && v > 0 ? Math.min(1.8, Math.max(0.7, v)) : 1;
  }

  // يزيد/ينقص معامل الخط في وضع الصفحات. يرجع المعامل الجديد (أو null إن بلغ الحد).
  stepPageScale(dir) {
    const cur = this.pageScale();
    const next = Math.round((cur + dir * 0.1) * 10) / 10;
    if (next < 0.7 || next > 1.8) return null;
    this.storage.saveSettings({ pageFontScale: next });
    this.fitPage();
    return next;
  }

  fitPage() {
    const el = document.getElementById('mushaf-content');
    if (!el || this.mode !== 'page' || !el.querySelector('.ayah-inline')) return;
    if (el.clientHeight < 120) return; // القسم مخفي حاليًا
    const scale = this.pageScale();
    // القياس يتم على الحالة غير المكبّرة حتى نحصل على أكبر خط يتّسع للصفحة كلها
    el.classList.remove('zoomed');
    let lo = 12, hi = 34, best = 12;
    while (hi - lo > 0.25) {
      const mid = (lo + hi) / 2;
      el.style.fontSize = `${mid}px`;
      if (el.scrollHeight <= el.clientHeight + 1) { best = mid; lo = mid; } else { hi = mid; }
    }
    el.style.fontSize = `${(best * scale).toFixed(2)}px`;
    el.classList.toggle('zoomed', scale > 1.001);
    if (scale > 1.001) el.scrollTop = 0;
  }

  highlightPlayingVerse(verseKey) {
    this.activePlayingVerseKey = verseKey;
    const container = document.getElementById('mushaf-content');
    container.querySelectorAll('.active-ayah').forEach(el => el.classList.remove('active-ayah'));
    const target = container.querySelector(`[data-verse-key="${verseKey}"]`);
    if (target) {
      target.classList.add('active-ayah');
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    }
  }

  async openVerseTafsir(verseKey, arabicText) {
    this.selectedVerseKey = verseKey;
    const workspace = document.querySelector('.mushaf-workspace');
    const panel = document.getElementById('inline-tafsir-panel');
    workspace.classList.add('with-tafsir');
    panel.classList.remove('hidden');

    const settings = this.storage.getSettings();
    const tafsirId = parseInt(document.getElementById('tafsir-source-select').value || settings.tafsirId || 16, 10);

    document.getElementById('tafsir-verse-title').textContent = `تفسير الآية (${verseKey})`;
    document.getElementById('tafsir-verse-arabic').textContent = arabicText;
    document.getElementById('tafsir-body-text').textContent = 'جارٍ تحميل التفسير الموثق...';

    const result = await this.tafsirManager.getAyahTafsir(verseKey, tafsirId);
    document.getElementById('tafsir-source-badge').textContent = result.sourceName;
    document.getElementById('tafsir-body-text').textContent = result.text;
  }

  addPageBookmark(page) {
    const settings = this.storage.getSettings();
    const ch = this.chapters.find(c => c.id === this.currentSurah);
    const list = settings.pageBookmarks || [];
    if (list.some(b => b.page === page)) {
      this.onNotify(`الصفحة ${page} محفوظة بالفعل في العلامات المرجعية.`);
      return;
    }
    list.unshift({
      page,
      surahName: ch ? ch.name_arabic : '',
      createdAt: new Date().toLocaleDateString('ar-EG')
    });
    this.storage.saveSettings({ pageBookmarks: list });
    this.onNotify(`تم حفظ علامة مرجعية للصفحة ${page}.`);
  }

  addFavoriteVerse(verseKey, arabicText) {
    const settings = this.storage.getSettings();
    const list = settings.favoriteVerses || [];
    if (list.some(f => f.verseKey === verseKey)) {
      this.onNotify(`الآية ${verseKey} موجودة بالفعل في المفضلة.`);
      return;
    }
    list.unshift({
      verseKey,
      arabicText,
      note: '',
      createdAt: new Date().toLocaleDateString('ar-EG')
    });
    this.storage.saveSettings({ favoriteVerses: list });
    this.onNotify(`تم حفظ الآية ${verseKey} في المفضلة.`);
  }
}
