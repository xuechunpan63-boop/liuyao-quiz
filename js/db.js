/**
 * 双引擎离线数据仓库（Memory-First + IndexedDB 持久化 + LocalStorage 兜底）
 * 1. 首屏从预置 seed.js 0ms 瞬时加载 5 科 1,764 题（同时支持双击 index.html 本地直开与 HTTPS PWA 离线运行）；
 * 2. 所有做题进度、错题本、连对清零计数、收藏、个人笔记、增量导入题库及模拟考记录双写持久化至 IndexedDB。
 */
window.QuizDB = (function () {
  const DB_NAME = 'LiuYaoQuizOfflineDB';
  const DB_VERSION = 1;
  const DATA_REVISION = 'qb_v4_20261217';
  const PREF_PREFIX = 'liuyao_quiz_pref_';
  const LS_PROG_KEY = 'liuyao_quiz_progress_v1';
  const LS_EXAMS_KEY = 'liuyao_quiz_exams_v1';

  let dbInstance = null;
  let memSubjects = [];
  let memQuestions = [];
  let memProgress = new Map(); // question_id -> progress record
  let memExams = [];
  let initialized = false;

  function openDBWithTimeout(timeoutMs = 1500) {
    if (dbInstance) return Promise.resolve(dbInstance);
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; resolve(null); }
      }, timeoutMs);

      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('subjects')) {
            db.createObjectStore('subjects', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('questions')) {
            const qs = db.createObjectStore('questions', { keyPath: 'id' });
            qs.createIndex('by_subject', 'subject_id', { unique: false });
            qs.createIndex('by_fingerprint', 'fingerprint', { unique: false });
          }
          if (!db.objectStoreNames.contains('progress')) {
            db.createObjectStore('progress', { keyPath: 'question_id' });
          }
          if (!db.objectStoreNames.contains('exams')) {
            db.createObjectStore('exams', { keyPath: 'id', autoIncrement: true });
          }
        };
        req.onsuccess = (e) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            dbInstance = e.target.result;
            resolve(dbInstance);
          }
        };
        req.onerror = () => {
          clearTimeout(timer);
          if (!settled) { settled = true; resolve(null); }
        };
        req.onblocked = () => {
          clearTimeout(timer);
          if (!settled) { settled = true; resolve(null); }
        };
      } catch (_) {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(null); }
      }
    });
  }

  function reqPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txPromise(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  function loadSeedIntoMemory(manifest, questions) {
    memSubjects = (manifest.subjects || []).map((s, idx) => ({
      id: s.id,
      name: s.name,
      short_name: s.short_name || s.name,
      icon: s.icon || '📘',
      sort_order: idx + 1,
      source_file: s.source_file || '',
      raw_parsed_count: s.raw_parsed_count || s.deduplicated_count || 0,
      total_count: s.deduplicated_count || 0,
      answered_count: s.answered_count || 0
    }));

    memQuestions = (questions || []).map((q, idx) => ({
      id: q.id,
      subject_id: q.subject_id,
      subject_name: q.subject_name,
      seq_index: q.index || q.seq_index || idx + 1,
      type: q.type || 'single',
      type_label: q.type_label || LocalScanner.mapTypeLabel(q.type),
      stem: q.stem,
      options: q.options || [],
      answer: q.answer || '',
      has_answer: Boolean(q.has_answer),
      read_only: Boolean(q.read_only),
      explanation: q.explanation || '',
      chapter: q.chapter || '',
      source_paper: q.source_paper || '',
      fingerprint: q.fingerprint || (LocalScanner.buildFingerprint(q.type, q.stem) + '::' + q.subject_id)
    }));
  }

  function syncProgressBackupToLocalStorage() {
    try {
      localStorage.setItem(LS_PROG_KEY, JSON.stringify(Array.from(memProgress.values())));
    } catch (_) {}
  }

  function loadFallbackFromLocalStorage() {
    try {
      const rawP = localStorage.getItem(LS_PROG_KEY);
      if (rawP) {
        JSON.parse(rawP).forEach((p) => {
          if (p && p.question_id) memProgress.set(p.question_id, p);
        });
      }
      const rawE = localStorage.getItem(LS_EXAMS_KEY);
      if (rawE) memExams = JSON.parse(rawE) || [];
    } catch (_) {}
  }

  async function ensureSeeded() {
    if (initialized) return;

    // 1. Instant 0ms load from bundled window.__QUIZ_SEED__ (or fetch fallback)
    if (window.__QUIZ_SEED__ && window.__QUIZ_SEED__.manifest) {
      loadSeedIntoMemory(window.__QUIZ_SEED__.manifest, window.__QUIZ_SEED__.questions);
    } else {
      const [mResp, qResp] = await Promise.all([
        fetch('./data/manifest.json'),
        fetch('./data/questions_all.json')
      ]);
      loadSeedIntoMemory(await mResp.json(), await qResp.json());
    }
    loadFallbackFromLocalStorage();
    initialized = true;

    // 2. Background IndexedDB hydration & persistence (non-blocking!)
    (async () => {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
      const db = await openDBWithTimeout(1200);
      if (!db) return;

      try {
        const txRead = db.transaction(['subjects', 'questions', 'progress', 'exams'], 'readonly');
        const [dbSubjs, dbQs, dbProgs, dbExams] = await Promise.all([
          reqPromise(txRead.objectStore('subjects').getAll()),
          reqPromise(txRead.objectStore('questions').getAll()),
          reqPromise(txRead.objectStore('progress').getAll()),
          reqPromise(txRead.objectStore('exams').getAll())
        ]);

        let changed = false;
        if (dbProgs && dbProgs.length) {
          dbProgs.forEach((p) => memProgress.set(p.question_id, p));
          changed = true;
        }
        if (dbExams && dbExams.length) {
          memExams = dbExams;
        }

        const savedRev = localStorage.getItem(PREF_PREFIX + 'data_rev');
        const isCurrentRev = savedRev === DATA_REVISION;

        if (isCurrentRev && dbQs && dbQs.length >= memQuestions.length) {
          if (dbQs.length > memQuestions.length) changed = true;
          memQuestions = dbQs;
          if (dbSubjs && dbSubjs.length) {
            dbSubjs.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
            memSubjects = dbSubjs;
          }
        } else {
          const seedById = new Map(memQuestions.map((q) => [q.id, q]));
          (dbQs || []).forEach((old) => {
            const fresh = seedById.get(old.id);
            if (!fresh) {
              memQuestions.push(old);
            } else if (!fresh.answer && old.answer) {
              fresh.answer = old.answer;
              fresh.has_answer = true;
              fresh.read_only = old.read_only;
            }
          });

          const staleReads = [];
          memProgress.forEach((p, qid) => {
            const q = seedById.get(qid);
            if (q && !q.read_only && p.last_choice === '阅') {
              p.last_choice = '';
              p.is_correct = -1;
              p.attempt_count = 0;
              staleReads.push(p);
            }
          });
          if (staleReads.length) syncProgressBackupToLocalStorage();

          const txWrite = db.transaction(['subjects', 'questions', 'progress'], 'readwrite');
          const sStore = txWrite.objectStore('subjects');
          const qStore = txWrite.objectStore('questions');
          const pStore = txWrite.objectStore('progress');
          sStore.clear();
          qStore.clear();
          memSubjects.forEach((s) => sStore.put(s));
          memQuestions.forEach((q) => qStore.put(q));
          staleReads.forEach((p) => pStore.put(p));
          await txPromise(txWrite);
          try { localStorage.setItem(PREF_PREFIX + 'data_rev', DATA_REVISION); } catch (_) {}
          changed = true;
        }
        if (changed && window.App && window.App.showHome) {
          window.dispatchEvent(new CustomEvent('quizdb-hydrated'));
        }
      } catch (_) {}
    })();
  }

  function normalizeTypeFilter(questionType) {
    if (questionType === 'judge' || questionType === 'multiple' || questionType === 'single') {
      return questionType;
    }
    return 'all';
  }

  function getTypeDisplayName(questionType) {
    if (questionType === 'judge') return '判断题';
    if (questionType === 'multiple') return '多选题';
    if (questionType === 'single') return '单选题';
    return '所有题型';
  }

  async function getAllSubjectsAndStats() {
    await ensureSeeded();
    const statMap = new Map();
    memSubjects.forEach((s) => {
      statMap.set(s.id, {
        ...s,
        totalCount: 0,
        answeredCount: 0,
        unansweredCount: 0,
        practicedCount: 0,
        correctCount: 0,
        wrongBookCount: 0,
        favoriteCount: 0,
        judgeCount: 0,
        multipleCount: 0,
        singleCount: 0,
        caseCount: 0
      });
    });

    memQuestions.forEach((q) => {
      const st = statMap.get(q.subject_id);
      if (!st) return;
      st.totalCount++;
      if (q.has_answer) st.answeredCount++;
      else st.unansweredCount++;

      if (q.type === 'judge') st.judgeCount++;
      else if (q.type === 'multiple') st.multipleCount++;
      else if (q.type === 'single') st.singleCount++;
      else st.caseCount++;

      const p = memProgress.get(q.id);
      if (p) {
        if (p.attempt_count > 0) st.practicedCount++;
        if (p.is_correct === 1) st.correctCount++;
        if (p.in_wrong_book) st.wrongBookCount++;
        if (p.is_favorite) st.favoriteCount++;
      }
    });

    return Array.from(statMap.values());
  }

  async function getFilteredScopeStats(subjectId = 'all', questionType = 'all') {
    await ensureSeeded();
    const normType = normalizeTypeFilter(questionType);
    const out = {
      totalCount: 0,
      answeredCount: 0,
      unansweredCount: 0,
      practicedCount: 0,
      correctCount: 0,
      wrongBookCount: 0,
      favoriteCount: 0,
      judgeCount: 0,
      multipleCount: 0,
      singleCount: 0,
      caseCount: 0
    };

    memQuestions.forEach((q) => {
      if (subjectId && subjectId !== 'all' && q.subject_id !== subjectId) return;
      if (q.type === 'judge') out.judgeCount++;
      else if (q.type === 'multiple') out.multipleCount++;
      else if (q.type === 'single') out.singleCount++;
      else out.caseCount++;

      if (normType !== 'all' && q.type !== normType) return;
      out.totalCount++;
      if (q.has_answer) out.answeredCount++;
      else out.unansweredCount++;

      const p = memProgress.get(q.id);
      if (p) {
        if (p.attempt_count > 0) out.practicedCount++;
        if (p.is_correct === 1) out.correctCount++;
        if (p.in_wrong_book) out.wrongBookCount++;
        if (p.is_favorite) out.favoriteCount++;
      }
    });
    return out;
  }

  function mergeQuestionWithProgress(q) {
    const p = memProgress.get(q.id);
    return {
      ...q,
      lastChoice: p ? p.last_choice || '' : '',
      isCorrect: p && p.is_correct !== undefined ? p.is_correct : -1,
      attemptCount: p ? p.attempt_count || 0 : 0,
      wrongCount: p ? p.wrong_count || 0 : 0,
      inWrongBook: p ? Boolean(p.in_wrong_book) : false,
      wrongClearStreak: p ? p.wrong_clear_streak || 0 : 0,
      isFavorite: p ? Boolean(p.is_favorite) : false,
      userNote: p ? p.user_note || '' : ''
    };
  }

  async function queryQuestions({ subjectId = 'all', questionType = 'all', mode = 'seq', keyword = '', limit = 0 } = {}) {
    await ensureSeeded();
    const normType = normalizeTypeFilter(questionType);
    let list = memQuestions
      .filter((q) => (!subjectId || subjectId === 'all' || q.subject_id === subjectId) && (normType === 'all' || q.type === normType))
      .map(mergeQuestionWithProgress);

    if (mode === 'wrong') {
      list = list.filter((q) => q.inWrongBook);
      list.sort((a, b) => (b.wrongCount - a.wrongCount) || (a.seq_index - b.seq_index));
    } else if (mode === 'fav') {
      list = list.filter((q) => q.isFavorite);
      list.sort((a, b) => a.subject_id.localeCompare(b.subject_id) || a.seq_index - b.seq_index);
    } else {
      list.sort((a, b) => a.subject_id.localeCompare(b.subject_id) || a.seq_index - b.seq_index);
    }

    if (keyword && keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      list = list.filter(
        (q) =>
          q.stem.toLowerCase().includes(kw) ||
          (q.options || []).some((o) => (o.text || '').toLowerCase().includes(kw)) ||
          (q.explanation || '').toLowerCase().includes(kw)
      );
    }

    if (mode === 'rand') {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }

    if (limit > 0 && list.length > limit) {
      list = list.slice(0, limit);
    }
    return list;
  }

  function matchesAnswer(q, userChoice) {
    if (!userChoice || !q.answer) return false;
    if (q.type === 'judge') {
      const u = LocalScanner.normalizeJudge(userChoice);
      const a = LocalScanner.normalizeJudge(q.answer);
      return Boolean(u) && u === a;
    }
    return LocalScanner.normalizeLetters(userChoice) === LocalScanner.normalizeLetters(q.answer);
  }

  async function saveProgressRecord(q) {
    const rec = {
      question_id: q.id,
      last_choice: q.lastChoice,
      is_correct: q.isCorrect,
      attempt_count: q.attemptCount,
      wrong_count: q.wrongCount,
      in_wrong_book: q.inWrongBook ? 1 : 0,
      wrong_clear_streak: q.wrongClearStreak,
      is_favorite: q.isFavorite ? 1 : 0,
      user_note: q.userNote || '',
      updated_at: Date.now()
    };
    memProgress.set(q.id, rec);
    syncProgressBackupToLocalStorage();

    const db = await openDBWithTimeout(600);
    if (db) {
      try {
        const tx = db.transaction('progress', 'readwrite');
        tx.objectStore('progress').put(rec);
        await txPromise(tx);
      } catch (_) {}
    }
  }

  async function recordAnswer(q, choice, correct) {
    q.lastChoice = choice;
    q.isCorrect = correct ? 1 : 0;
    q.attemptCount = (q.attemptCount || 0) + 1;

    let autoRemoved = false;
    if (!q.read_only) {
      if (!correct) {
        q.wrongCount = (q.wrongCount || 0) + 1;
        q.inWrongBook = true;
        q.wrongClearStreak = 0;
      } else if (q.inWrongBook) {
        q.wrongClearStreak = (q.wrongClearStreak || 0) + 1;
        if (getPrefBool('auto_remove_wrong', true) && q.wrongClearStreak >= 2) {
          q.inWrongBook = false;
          q.wrongClearStreak = 0;
          autoRemoved = true;
        }
      }
    }
    await saveProgressRecord(q);
    return autoRemoved;
  }

  async function toggleWrong(q) {
    q.inWrongBook = !q.inWrongBook;
    q.wrongClearStreak = 0;
    if (q.inWrongBook && !q.wrongCount) q.wrongCount = 1;
    await saveProgressRecord(q);
    return q.inWrongBook;
  }

  async function toggleFavorite(q) {
    q.isFavorite = !q.isFavorite;
    await saveProgressRecord(q);
    return q.isFavorite;
  }

  async function saveUserNote(q, note) {
    q.userNote = (note || '').trim();
    await saveProgressRecord(q);
  }

  async function resetPracticeProgress(subjectId = 'all', questionType = 'all') {
    const normType = normalizeTypeFilter(questionType);
    let allowedIds = null;
    if ((subjectId && subjectId !== 'all') || normType !== 'all') {
      allowedIds = new Set(
        memQuestions
          .filter(
            (q) =>
              (!subjectId || subjectId === 'all' || q.subject_id === subjectId) &&
              (normType === 'all' || q.type === normType)
          )
          .map((q) => q.id)
      );
    }
    memProgress.forEach((p, qid) => {
      if (!allowedIds || allowedIds.has(qid)) {
        p.last_choice = '';
        p.is_correct = -1;
        p.attempt_count = 0;
      }
    });
    syncProgressBackupToLocalStorage();

    const db = await openDBWithTimeout(600);
    if (db) {
      try {
        const tx = db.transaction('progress', 'readwrite');
        const store = tx.objectStore('progress');
        memProgress.forEach((p) => store.put(p));
        await txPromise(tx);
      } catch (_) {}
    }
  }

  async function buildMockExamPaper(subjectId, subjectTitle) {
    const pool = await queryQuestions({ subjectId, mode: 'rand' });
    const objective = pool.filter((q) => q.has_answer && !q.read_only);
    const singles = objective.filter((q) => q.type === 'single');
    const multiples = objective.filter((q) => q.type === 'multiple');
    const judges = objective.filter((q) => q.type === 'judge');

    const hasJudge = judges.length > 0;
    const questions = [];
    if (hasJudge) {
      questions.push(...singles.slice(0, 20));
      questions.push(...multiples.slice(0, 15));
      questions.push(...judges.slice(0, 20));
    } else {
      questions.push(...singles.slice(0, 40));
      questions.push(...multiples.slice(0, 20));
    }

    return {
      subjectId,
      subjectTitle,
      hasJudgeSection: hasJudge,
      durationMinutes: hasJudge ? 90 : 60,
      questions,
      getScoreWeight(q) {
        if (q.type === 'multiple') return 2.0;
        if (q.type === 'single') return hasJudge ? 2.0 : 1.5;
        return 1.5;
      }
    };
  }

  async function saveExamRecord(rec) {
    const entry = {
      ...rec,
      created_at: new Date().toLocaleString('zh-CN', { hour12: false })
    };
    memExams.push(entry);
    try { localStorage.setItem(LS_EXAMS_KEY, JSON.stringify(memExams)); } catch (_) {}

    const db = await openDBWithTimeout(600);
    if (db) {
      try {
        const tx = db.transaction('exams', 'readwrite');
        tx.objectStore('exams').add(entry);
        await txPromise(tx);
      } catch (_) {}
    }
  }

  async function getRecentExams(limit = 8) {
    await ensureSeeded();
    return [...memExams].reverse().slice(0, limit);
  }

  async function importBankFile(file, targetSubjectId, targetSubjectName) {
    await ensureSeeded();
    const scanned = await LocalScanner.scanFile(file, targetSubjectId, targetSubjectName);
    const summary = { scanned: scanned.length, inserted: 0, merged: 0, backfilled: 0 };
    if (!scanned.length) return summary;

    const fpMap = new Map();
    let maxSeq = 0;
    memQuestions.forEach((q) => {
      fpMap.set(q.fingerprint, q);
      if (q.subject_id === targetSubjectId && q.seq_index > maxSeq) maxSeq = q.seq_index;
    });

    const dirtyItems = [];
    scanned.forEach((q) => {
      const sid = q.subject_id && q.subject_id !== 'all' ? q.subject_id : targetSubjectId;
      const sname = q.subject_name || targetSubjectName;
      const fp = LocalScanner.buildFingerprint(q.type, q.stem) + '::' + sid;
      const exist = fpMap.get(fp);

      if (exist) {
        summary.merged++;
        if (!exist.answer && q.answer) {
          exist.answer = q.answer;
          exist.has_answer = true;
          exist.read_only = exist.type === 'case';
          dirtyItems.push(exist);
          summary.backfilled++;
        }
      } else {
        maxSeq++;
        const newObj = {
          id: `${sid}_u${Date.now()}_${maxSeq}`,
          subject_id: sid,
          subject_name: sname,
          seq_index: maxSeq,
          type: q.type,
          type_label: q.type_label || LocalScanner.mapTypeLabel(q.type),
          stem: q.stem,
          options: q.options || [],
          answer: q.answer || '',
          has_answer: Boolean(q.answer),
          read_only: !q.answer || q.type === 'case',
          explanation: q.explanation || '',
          chapter: q.chapter || '',
          source_paper: q.source_paper || file.name,
          fingerprint: fp
        };
        memQuestions.push(newObj);
        fpMap.set(fp, newObj);
        dirtyItems.push(newObj);
        summary.inserted++;
      }
    });

    const db = await openDBWithTimeout(800);
    if (db && dirtyItems.length) {
      try {
        const tx = db.transaction('questions', 'readwrite');
        const qStore = tx.objectStore('questions');
        dirtyItems.forEach((item) => qStore.put(item));
        await txPromise(tx);
      } catch (_) {}
    }
    return summary;
  }

  async function exportBackupJson() {
    await ensureSeeded();
    const progress = Array.from(memProgress.values());
    return JSON.stringify(
      {
        app: '刘瑶的App',
        backup_time: new Date().toLocaleString('zh-CN', { hour12: false }),
        resume: getResumeCheckpoint(),
        records_count: progress.length,
        progress,
        exams: memExams
      },
      null,
      2
    );
  }

  async function restoreBackupJson(jsonStr) {
    const data = JSON.parse(jsonStr);
    if (!Array.isArray(data.progress)) throw new Error('无效的进度备份格式');
    data.progress.forEach((item) => {
      if (item && item.question_id) memProgress.set(item.question_id, item);
    });
    syncProgressBackupToLocalStorage();

    if (data.resume && data.resume.subjectId) {
      saveResumeCheckpoint(data.resume.subjectId, data.resume.subjectTitle, data.resume.index, data.resume.total);
    }

    const db = await openDBWithTimeout(800);
    if (db) {
      try {
        const tx = db.transaction('progress', 'readwrite');
        const store = tx.objectStore('progress');
        data.progress.forEach((item) => {
          if (item && item.question_id) store.put(item);
        });
        await txPromise(tx);
      } catch (_) {}
    }
    return data.progress.length;
  }

  function saveResumeCheckpoint(subjectId, questionTypeOrTitle, titleOrIndex, indexOrTotal, maybeTotal) {
    let normSubj = subjectId || 'all';
    let normType = 'all';
    let subjectTitle = '全部';
    let index = 0;
    let total = 0;

    if (typeof maybeTotal === 'number') {
      normType = normalizeTypeFilter(questionTypeOrTitle);
      subjectTitle = titleOrIndex;
      index = indexOrTotal;
      total = maybeTotal;
    } else {
      subjectTitle = questionTypeOrTitle;
      index = titleOrIndex;
      total = indexOrTotal;
    }

    const obj = { subjectId: normSubj, questionType: normType, subjectTitle, index, total };
    try {
      localStorage.setItem(PREF_PREFIX + 'resume', JSON.stringify(obj));
      localStorage.setItem(`${PREF_PREFIX}idx_${normSubj}_${normType}`, String(index));
      if (normType === 'all') {
        localStorage.setItem(PREF_PREFIX + 'idx_' + normSubj, String(index));
      }
    } catch (_) {}
  }

  function getResumeCheckpoint() {
    try {
      const s = localStorage.getItem(PREF_PREFIX + 'resume');
      if (!s) return null;
      const parsed = JSON.parse(s);
      if (parsed && !parsed.questionType) parsed.questionType = 'all';
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function getSavedSubjectIndex(subjectId, questionType = 'all') {
    const normSubj = subjectId || 'all';
    const normType = normalizeTypeFilter(questionType);
    try {
      const scopedRaw = localStorage.getItem(`${PREF_PREFIX}idx_${normSubj}_${normType}`);
      if (scopedRaw !== null) {
        const v = parseInt(scopedRaw, 10);
        return Number.isFinite(v) && v >= 0 ? v : 0;
      }
      if (normType === 'all') {
        const v = parseInt(localStorage.getItem(PREF_PREFIX + 'idx_' + normSubj) || '0', 10);
        return Number.isFinite(v) && v >= 0 ? v : 0;
      }
      return 0;
    } catch (_) {
      return 0;
    }
  }

  function getPrefBool(key, defaultVal) {
    try {
      const v = localStorage.getItem(PREF_PREFIX + key);
      if (v === null) return defaultVal;
      return v === '1';
    } catch (_) {
      return defaultVal;
    }
  }

  function setPrefBool(key, val) {
    try {
      localStorage.setItem(PREF_PREFIX + key, val ? '1' : '0');
    } catch (_) {}
  }

  return {
    ensureSeeded,
    normalizeTypeFilter,
    getTypeDisplayName,
    getAllSubjectsAndStats,
    getFilteredScopeStats,
    queryQuestions,
    matchesAnswer,
    recordAnswer,
    toggleWrong,
    toggleFavorite,
    saveUserNote,
    resetPracticeProgress,
    buildMockExamPaper,
    saveExamRecord,
    getRecentExams,
    importBankFile,
    exportBackupJson,
    restoreBackupJson,
    saveResumeCheckpoint,
    getResumeCheckpoint,
    getSavedSubjectIndex,
    getPrefBool,
    setPrefBool
  };
})();
