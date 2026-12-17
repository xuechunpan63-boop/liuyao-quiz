/**
 * 刘瑶的App · 高校教师资格证 5 科本地离线 PWA 核心交互控制器
 */
window.App = (function () {
  const TYPE_KEYS = ['all', 'judge', 'multiple', 'single'];

  let subjects = [];
  let selectedSubjectId = 'all';
  let selectedQuestionType = 'all'; // 'all' | 'judge' | 'multiple' | 'single'
  let currentScopeStats = null;

  // Quiz state
  let currentView = 'home'; // home | quiz | exam | manage
  let quizMode = 'seq';
  let quizQuestionType = 'all';
  let quizTypeCounts = { all: 0, judge: 0, multiple: 0, single: 0 };
  let isReciteMode = false;
  let quizList = [];
  let quizIdx = 0;
  let multiDraft = new Set();
  let sessionAttempts = new Map(); // qid -> { choice, ok, autoRemoved, fromHistory }
  let reattemptSet = new Set();    // qids explicitly unlocked via "重做本题"
  let autoNextTimer = null;

  // Exam state
  let examPaper = null;
  let examIdx = 0;
  let examChoices = new Map(); // qid -> Set
  let examSubmitted = false;
  let examStartMs = 0;
  let examTimerId = null;

  // Sheet context ('home' | 'quiz' | 'exam')
  let sheetContext = 'quiz';
  let pickerList = [];
  let pickerCurrentIdx = -1;
  let pickerFilter = 'all'; // 'all' | 'blank' | 'err' | 'ok'
  let pickerChunk = 0;
  let searchDebounce = null;
  let toastTimer = null;
  let splashTimer = null;

  async function init() {
    scheduleSplashAutoDismiss();
    registerServiceWorker();
    checkIosInstallBanner();
    setupTouchSwipe();
    setupKeyboardShortcuts();

    try {
      await QuizDB.ensureSeeded((msg) => {
        document.getElementById('subjectSummaryLine').textContent = msg;
      });
      await refreshHomeDashboard();
    } catch (err) {
      console.error(err);
      showToast('题库初始化异常：' + err.message);
    }

    window.addEventListener('online', updateNetworkBadge);
    window.addEventListener('offline', updateNetworkBadge);
    window.addEventListener('quizdb-hydrated', () => {
      if (currentView === 'home') refreshHomeDashboard();
    });
    updateNetworkBadge();
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function updateNetworkBadge() {
    const el = document.getElementById('offlineStatusText');
    el.textContent = navigator.onLine ? '本地离线库已就绪' : '纯离线模式运行中';
  }

  function checkIosInstallBanner() {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    const dismissed = localStorage.getItem('liuyao_hide_install_tip') === '1';
    if (!isStandalone && !dismissed) {
      document.getElementById('iosInstallBanner').classList.remove('hidden');
    }
  }

  function dismissInstallBanner() {
    localStorage.setItem('liuyao_hide_install_tip', '1');
    document.getElementById('iosInstallBanner').classList.add('hidden');
  }

  function scheduleSplashAutoDismiss() {
    const el = document.getElementById('splashOverlay');
    if (!el) return;
    // Allow tap anywhere after heart pops (1.2s) to enter immediately
    setTimeout(() => {
      if (el && !el.classList.contains('hidden')) {
        el.addEventListener('click', dismissSplash, { once: true });
      }
    }, 1250);
    splashTimer = setTimeout(dismissSplash, 2560);
  }

  function dismissSplash() {
    clearTimeout(splashTimer);
    const el = document.getElementById('splashOverlay');
    if (!el || el.classList.contains('fade-out')) return;
    el.classList.add('fade-out');
    setTimeout(() => el.classList.add('hidden'), 380);
  }

  function showToast(msg) {
    const el = document.getElementById('toastEl');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2100);
  }

  function switchViewLayout(view) {
    currentView = view;
    ['Home', 'Quiz', 'Exam', 'Manage'].forEach((name) => {
      const low = name.toLowerCase();
      document.getElementById('topNav' + name).classList.toggle('hidden', low !== view);
      document.getElementById('view' + name).classList.toggle('hidden', low !== view);
    });
    document.getElementById('bottomBarHome').classList.toggle('hidden', view !== 'home');
    document.getElementById('bottomBarQuiz').classList.toggle('hidden', view !== 'quiz');
    document.getElementById('bottomBarExam').classList.toggle('hidden', view !== 'exam');
  }

  async function showHome() {
    clearTimeout(autoNextTimer);
    switchViewLayout('home');
    await refreshHomeDashboard();
  }

  function getSelectedSubjectOverview() {
    if (selectedSubjectId !== 'all') {
      const found = subjects.find((s) => s.id === selectedSubjectId);
      if (found) return found;
    }
    return subjects.reduce(
      (acc, s) => {
        acc.totalCount += s.totalCount;
        acc.answeredCount += s.answeredCount;
        acc.unansweredCount += s.unansweredCount;
        acc.practicedCount += s.practicedCount;
        acc.correctCount += s.correctCount;
        acc.wrongBookCount += s.wrongBookCount;
        acc.favoriteCount += s.favoriteCount;
        acc.judgeCount += s.judgeCount || 0;
        acc.multipleCount += s.multipleCount || 0;
        acc.singleCount += s.singleCount || 0;
        acc.caseCount += s.caseCount || 0;
        return acc;
      },
      {
        id: 'all',
        name: '全部 5 科题库',
        short_name: '全部',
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
      }
    );
  }

  function getCountForSubjectType(subjObj, typeKey) {
    if (typeKey === 'judge') return subjObj.judgeCount || 0;
    if (typeKey === 'multiple') return subjObj.multipleCount || 0;
    if (typeKey === 'single') return subjObj.singleCount || 0;
    return subjObj.totalCount || 0;
  }

  function getScopeShortTitle(subjShortName, typeKey) {
    if (!typeKey || typeKey === 'all') return subjShortName;
    return `${subjShortName}·${QuizDB.getTypeDisplayName(typeKey)}`;
  }

  async function refreshHomeDashboard() {
    subjects = await QuizDB.getAllSubjectsAndStats();
    const allStat = subjects.reduce(
      (a, s) => ({
        total: a.total + s.totalCount,
        practiced: a.practiced + s.practicedCount
      }),
      { total: 0, practiced: 0 }
    );
    const cur = getSelectedSubjectOverview();
    if (selectedQuestionType !== 'all' && getCountForSubjectType(cur, selectedQuestionType) <= 0) {
      selectedQuestionType = 'all';
    }
    currentScopeStats = await QuizDB.getFilteredScopeStats(selectedSubjectId, selectedQuestionType);

    document.getElementById('heroSubText').textContent =
      `全部 ${allStat.total} 题 · ${subjects.length}科切换 · 手机离线随手刷`;

    const rc = QuizDB.getResumeCheckpoint();
    document.getElementById('resumeStripText').textContent =
      rc && rc.total > 0
        ? `⏱ 上次刷到：${rc.subjectTitle} 第 ${Math.min(rc.index + 1, rc.total)}/${rc.total} 题`
        : '⏱ 尚未开始刷题，点击从第 1 题开始';

    const pct = allStat.total > 0 ? Math.round((allStat.practiced * 100) / allStat.total) : 0;
    document.getElementById('totalProgressText').textContent =
      `已刷 ${allStat.practiced}/${allStat.total} 题 (${pct}%)`;

    const typeLabel = QuizDB.getTypeDisplayName(selectedQuestionType);
    if (selectedQuestionType === 'all') {
      document.getElementById('subjectSummaryLine').innerHTML =
        `共 <b>${cur.totalCount}</b> 题（判断 <b>${cur.judgeCount}</b> · 多选 <b>${cur.multipleCount}</b> · 单选 <b>${cur.singleCount}</b> · 阅读 <b>${cur.caseCount}</b>）· 已刷 <b>${cur.practicedCount}</b> 题`;
    } else {
      document.getElementById('subjectSummaryLine').innerHTML =
        `当前：<b>${cur.short_name} · ${typeLabel}</b> — 共 <b>${currentScopeStats.totalCount}</b> 题 · 已刷 <b>${currentScopeStats.practicedCount}</b> 题 · 错题 <b>${currentScopeStats.wrongBookCount}</b> · 收藏 <b>${currentScopeStats.favoriteCount}</b>`;
    }

    document.getElementById('practiceBoxTitle').textContent = `开始刷题（${cur.short_name} · ${typeLabel}）`;
    document.getElementById('homeWrongBtn').textContent = `📕 错题(${currentScopeStats.wrongBookCount})`;
    document.getElementById('homeFavBtn').textContent = `⭐ 收藏(${currentScopeStats.favoriteCount})`;

    // Render subject pills
    const pillsHtml = [
      `<button class="subj-pill ${selectedSubjectId === 'all' ? 'active' : ''}" onclick="App.selectSubject('all')">全部 ${allStat.total}</button>`
    ].concat(
      subjects.map(
        (s) =>
          `<button class="subj-pill ${selectedSubjectId === s.id ? 'active' : ''}" onclick="App.selectSubject('${s.id}')">${s.short_name}</button>`
      )
    );
    document.getElementById('subjectPillsRow').innerHTML = pillsHtml.join('');

    // Render 4 question type pills: 所有题型 / 判断题 / 多选题 / 单选题
    document.getElementById('typePillsRow').innerHTML = TYPE_KEYS.map((tKey) => {
      const cnt = getCountForSubjectType(cur, tKey);
      const tName = QuizDB.getTypeDisplayName(tKey);
      const cls = `type-pill ${selectedQuestionType === tKey ? 'active' : ''} ${cnt <= 0 ? 'disabled' : ''}`;
      return `<button class="${cls}" onclick="App.selectQuestionType('${tKey}')">${tName} ${cnt}</button>`;
    }).join('');

    // Render 2+2+1 Grid
    document.getElementById('subjectCardsGrid').innerHTML = subjects
      .map((s, idx) => {
        const isLastOdd = idx === subjects.length - 1 && subjects.length % 2 === 1;
        const p = s.totalCount > 0 ? Math.min(100, Math.round((s.practicedCount * 100) / s.totalCount)) : 0;
        const cntText = isLastOdd ? `${s.totalCount}题 · 已刷${s.practicedCount}` : `${s.totalCount}题`;
        return `
          <button class="subj-card ${selectedSubjectId === s.id ? 'active' : ''} ${isLastOdd ? 'span-2' : ''}" onclick="App.onSubjectCardTap('${s.id}')">
            <div class="subj-card-top">
              <span class="subj-name">${s.icon} ${s.short_name}</span>
              <span class="subj-cnt">${cntText}</span>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${p}%"></div></div>
          </button>
        `;
      })
      .join('');
  }

  function selectSubject(id) {
    selectedSubjectId = id;
    refreshHomeDashboard();
  }

  function selectQuestionType(typeKey) {
    const cur = getSelectedSubjectOverview();
    const cnt = getCountForSubjectType(cur, typeKey);
    const tName = QuizDB.getTypeDisplayName(typeKey);
    if (cnt <= 0) {
      showToast(`「${cur.short_name}」题库中暂无${tName}`);
      return;
    }
    if (selectedQuestionType !== typeKey) {
      selectedQuestionType = typeKey;
      refreshHomeDashboard();
    }
  }

  function onSubjectCardTap(id) {
    if (selectedSubjectId === id) {
      startPractice('seq');
    } else {
      selectedSubjectId = id;
      refreshHomeDashboard();
    }
  }

  async function resumePractice() {
    const rc = QuizDB.getResumeCheckpoint();
    if (rc && rc.subjectId) {
      selectedSubjectId = rc.subjectId;
      selectedQuestionType = QuizDB.normalizeTypeFilter(rc.questionType || 'all');
    }
    await startPractice('seq', true);
  }

  async function refreshQuizTypeCounts() {
    const queryMode = quizMode === 'recite' ? 'seq' : quizMode;
    const allInMode = await QuizDB.queryQuestions({
      subjectId: selectedSubjectId,
      questionType: 'all',
      mode: queryMode
    });
    let j = 0, m = 0, s = 0;
    allInMode.forEach((q) => {
      if (q.type === 'judge') j++;
      else if (q.type === 'multiple') m++;
      else if (q.type === 'single') s++;
    });
    quizTypeCounts = { all: allInMode.length, judge: j, multiple: m, single: s };
    renderQuizTypeTabsBar();
  }

  function renderQuizTypeTabsBar() {
    const bar = document.getElementById('quizTypeTabsBar');
    if (!bar) return;
    bar.innerHTML = TYPE_KEYS.map((tKey) => {
      const cnt = quizTypeCounts[tKey] || 0;
      const tName = QuizDB.getTypeDisplayName(tKey);
      const cls = `quiz-type-tab ${quizQuestionType === tKey ? 'active' : ''} ${cnt <= 0 ? 'disabled' : ''}`;
      return `<button class="${cls}" onclick="App.switchQuizQuestionType('${tKey}')">${tName} ${cnt}</button>`;
    }).join('');
  }

  async function switchQuizQuestionType(typeKey) {
    const cnt = quizTypeCounts[typeKey] || 0;
    const tName = QuizDB.getTypeDisplayName(typeKey);
    if (cnt <= 0) {
      showToast(`当前范围暂无${tName}`);
      return;
    }
    if (quizQuestionType === typeKey) return;
    quizQuestionType = typeKey;
    selectedQuestionType = typeKey;

    const queryMode = quizMode === 'recite' ? 'seq' : quizMode;
    quizList = await QuizDB.queryQuestions({
      subjectId: selectedSubjectId,
      questionType: quizQuestionType,
      mode: queryMode
    });
    quizIdx = 0;
    if (quizMode === 'seq' || quizMode === 'recite') {
      const saved = QuizDB.getSavedSubjectIndex(selectedSubjectId, quizQuestionType);
      if (saved < quizList.length) quizIdx = saved;
    }
    multiDraft.clear();
    renderQuizTypeTabsBar();
    renderQuizQuestion();
  }

  async function startPractice(mode, useSavedCheckpoint = true) {
    const scopeStats = currentScopeStats || (await QuizDB.getFilteredScopeStats(selectedSubjectId, selectedQuestionType));
    if (mode === 'wrong' && scopeStats.wrongBookCount <= 0) {
      showToast('当前科目与题型下暂无错题，快去刷题吧！');
      return;
    }
    if (mode === 'fav' && scopeStats.favoriteCount <= 0) {
      showToast('当前科目与题型下暂无收藏，可点击底部「⭐ 收藏」添加');
      return;
    }

    quizMode = mode;
    quizQuestionType = selectedQuestionType;
    isReciteMode = mode === 'recite';
    const queryMode = mode === 'recite' ? 'seq' : mode;
    await refreshQuizTypeCounts();
    quizList = await QuizDB.queryQuestions({
      subjectId: selectedSubjectId,
      questionType: quizQuestionType,
      mode: queryMode
    });
    if (!quizList.length) {
      showToast('当前分类条件下暂无题目');
      return;
    }

    quizIdx = 0;
    if (useSavedCheckpoint && (mode === 'seq' || mode === 'recite')) {
      const saved = QuizDB.getSavedSubjectIndex(selectedSubjectId, quizQuestionType);
      if (saved < quizList.length) quizIdx = saved;
    }

    multiDraft.clear();
    sessionAttempts.clear();
    reattemptSet.clear();
    switchViewLayout('quiz');
    renderQuizQuestion();
  }

  function setReciteMode(val) {
    isReciteMode = val;
    renderQuizQuestion();
  }

  function getEffectiveQuizAttempt(q) {
    if (!q) return null;
    const live = sessionAttempts.get(q.id);
    if (live) return live;
    if (reattemptSet.has(q.id)) return null;
    if (
      quizMode !== 'wrong' &&
      !q.read_only &&
      (q.isCorrect === 1 || q.isCorrect === 0) &&
      q.lastChoice &&
      String(q.lastChoice).trim() &&
      q.lastChoice !== '阅'
    ) {
      return { choice: q.lastChoice, ok: q.isCorrect === 1, autoRemoved: false, fromHistory: true };
    }
    return null;
  }

  function redoCurrentQuestion() {
    const q = quizList[quizIdx];
    if (!q) return;
    sessionAttempts.delete(q.id);
    reattemptSet.add(q.id);
    multiDraft.clear();
    renderQuizQuestion();
    showToast('已开启本题重做，请重新选择答案');
  }

  function renderQuizQuestion() {
    clearTimeout(autoNextTimer);
    const q = quizList[quizIdx];
    if (!q) return;

    if (quizMode === 'seq' || quizMode === 'recite') {
      const cur = getSelectedSubjectOverview();
      const scopeTitle = getScopeShortTitle(cur.short_name, quizQuestionType);
      QuizDB.saveResumeCheckpoint(selectedSubjectId, quizQuestionType, scopeTitle, quizIdx, quizList.length);
    }

    document.getElementById('segBtnAnswer').classList.toggle('active', !isReciteMode);
    document.getElementById('segBtnRecite').classList.toggle('active', isReciteMode);

    const badgeEl = document.getElementById('quizTypeBadge');
    badgeEl.textContent = q.read_only && q.type !== 'case' ? `${q.type_label} · 仅阅读` : q.type_label;
    badgeEl.className = 'q-badge' + (q.read_only ? ' read' : '');

    document.getElementById('quizSubjectLabel').textContent =
      q.subject_name + (q.chapter ? ` · ${q.chapter}` : '');
    document.getElementById('quizCounterText').textContent = `${quizIdx + 1} / ${quizList.length} ▾`;
    document.getElementById('quizProgressBar').style.width =
      `${Math.max(1, ((quizIdx + 1) * 100) / quizList.length)}%`;
    document.getElementById('quizStemText').textContent = `${quizIdx + 1}. ${q.stem}`;

    const attempt = getEffectiveQuizAttempt(q);
    const reveal = isReciteMode || Boolean(attempt) || q.read_only;

    renderOptionsList('quizOptionsList', q, attempt ? attempt.choice : '', reveal, false, Boolean(attempt));

    document.getElementById('btnConfirmMulti').classList.toggle(
      'hidden',
      !(q.type === 'multiple' && !q.read_only && !reveal)
    );
    document.getElementById('quizReadOnlyBox').classList.toggle('hidden', !q.read_only);
    if (q.read_only) {
      const readDone = sessionAttempts.has(q.id) || q.isCorrect === 1;
      document.getElementById('btnQuizReadMastered').textContent = readDone ? '✓ 已标记阅读掌握' : '✓ 已阅读掌握';
    }

    // Feedback box
    const fbCard = document.getElementById('quizFeedbackCard');
    const redoBtn = document.getElementById('btnRedoQuizQuestion');
    if (reveal) {
      fbCard.classList.remove('hidden');
      const ansHeadline = document.getElementById('quizAnswerHeadline');
      const statusTag = document.getElementById('quizJudgeStatusTag');

      if (q.read_only) {
        ansHeadline.textContent = q.has_answer ? `📖 参考答案：${q.answer}` : '📖 原文未标客观答案（阅读自评）';
        statusTag.textContent = q.isCorrect === 1 ? '✓ 已阅读掌握' : '不计入错题率';
        statusTag.style.color = q.isCorrect === 1 ? '#16a34a' : '#7e22ce';
        redoBtn.classList.add('hidden');
      } else {
        const dispAns =
          q.type === 'judge'
            ? LocalScanner.normalizeJudge(q.answer) === '对'
              ? '正确（√ / A）'
              : '错误（× / B）'
            : q.answer;
        let userDisp = '';
        if (attempt && attempt.choice) {
          userDisp =
            q.type === 'judge'
              ? LocalScanner.normalizeJudge(attempt.choice) === '对'
                ? 'A(正确)'
                : 'B(错误)'
              : LocalScanner.normalizeLetters(attempt.choice);
        }
        ansHeadline.textContent = userDisp
          ? `💡 正确答案：${dispAns}   |   已选：${userDisp}`
          : `💡 正确答案：${dispAns}`;
        if (attempt) {
          statusTag.textContent = attempt.ok
            ? attempt.autoRemoved
              ? '🎉 连对2次已移出错题本'
              : attempt.fromHistory
              ? '✓ 已作答 · 正确'
              : '✓ 回答正确'
            : attempt.fromHistory
            ? '✕ 已作答 · 错误'
            : '✕ 已自动加入错题本';
          statusTag.style.color = attempt.ok ? '#16a34a' : '#c92a2a';
          redoBtn.classList.toggle('hidden', isReciteMode);
        } else {
          statusTag.textContent = '👁️ 背题速览';
          statusTag.style.color = '#2260a8';
          redoBtn.classList.add('hidden');
        }
      }

      document.getElementById('quizSourceLine').textContent =
        `来源：${q.source_paper || q.subject_name}` +
        (q.wrongCount > 0 ? `  |  历史答错 ${q.wrongCount} 次` : '');
      document.getElementById('quizExpText').textContent =
        q.explanation && q.explanation.trim()
          ? q.explanation.trim()
          : '考点记忆提示：可结合正确选项对比速记，或点击右下角「✎ 个人笔记」记录口诀。';

      const noteBox = document.getElementById('quizUserNoteBox');
      if (q.userNote) {
        noteBox.textContent = '📝 我的笔记：' + q.userNote;
        noteBox.classList.remove('hidden');
      } else {
        noteBox.classList.add('hidden');
      }
      document.getElementById('chkAutoNextInline').checked = QuizDB.getPrefBool('auto_next', true);
    } else {
      fbCard.classList.add('hidden');
    }

    // Bottom buttons
    const wrongBtn = document.getElementById('btnQuizWrong');
    wrongBtn.textContent = q.inWrongBook ? '✕ 移出错题' : '✕ 错题';
    wrongBtn.className = 'b-pill ' + (q.inWrongBook ? 'wrong-active' : 'wrong');

    const favBtn = document.getElementById('btnQuizFav');
    favBtn.textContent = q.isFavorite ? '⭐ 已收藏' : '⭐ 收藏';
    favBtn.className = 'b-pill ' + (q.isFavorite ? 'fav-active' : 'fav-idle');

    document.getElementById('btnQuizPrev').style.opacity = quizIdx > 0 ? '1' : '0.45';
    document.getElementById('btnQuizNext').style.opacity = quizIdx < quizList.length - 1 ? '1' : '0.45';
    document.getElementById('viewQuiz').scrollTop = 0;
  }

  function renderOptionsList(containerId, q, submittedChoice, reveal, isExamContext, hasAttempt = false) {
    const el = document.getElementById(containerId);
    if (!q.options || !q.options.length) {
      el.innerHTML = '';
      return;
    }
    const stdAns =
      q.type === 'judge'
        ? LocalScanner.normalizeJudge(q.answer) === '对'
          ? 'A'
          : 'B'
        : LocalScanner.normalizeLetters(q.answer);

    let normPicked = '';
    if (submittedChoice) {
      if (q.type === 'judge') {
        const nj = LocalScanner.normalizeJudge(submittedChoice);
        normPicked = nj === '对' ? 'A' : nj === '错' ? 'B' : LocalScanner.normalizeLetters(submittedChoice);
      } else {
        normPicked = LocalScanner.normalizeLetters(submittedChoice);
      }
    }

    el.innerHTML = q.options
      .map((opt) => {
        const isStd = Boolean(stdAns) && stdAns.includes(opt.label);
        const isPicked = reveal
          ? normPicked.includes(opt.label)
          : isExamContext
          ? (examChoices.get(q.id) || new Set()).has(opt.label)
          : multiDraft.has(opt.label);

        let cls = 'opt-btn';
        let circle = escapeHtml(opt.label);
        let tag = '';

        if (reveal && !q.read_only) {
          if (isStd && (!hasAttempt && !isExamContext && isReciteMode ? true : isPicked)) {
            cls += ' correct';
            circle = '✓';
            if ((hasAttempt || isExamContext) && isPicked) tag = '  [已选]';
          } else if (isStd) {
            cls += q.type === 'multiple' ? ' missed' : ' correct';
            circle = '✓';
            tag = q.type === 'multiple' ? '  [漏选]' : '  [正确答案]';
          } else if (isPicked) {
            cls += ' wrong';
            circle = '✕';
            tag = '  [错选]';
          }
        } else if (isPicked) {
          cls += ' selected';
        }

        const handler = isExamContext
          ? `App.onExamOptionTap('${opt.label}')`
          : `App.onQuizOptionTap('${opt.label}')`;
        return `
          <button class="${cls}" ${reveal || q.read_only ? '' : `onclick="${handler}"`}>
            <span class="opt-circle">${circle}</span>
            <span>${escapeHtml(opt.label)}. ${escapeHtml(opt.text)}${tag}</span>
          </button>
        `;
      })
      .join('');
  }

  async function onQuizOptionTap(label) {
    const q = quizList[quizIdx];
    if (!q || isReciteMode || Boolean(getEffectiveQuizAttempt(q))) return;

    if (q.type === 'multiple') {
      if (multiDraft.has(label)) multiDraft.delete(label);
      else multiDraft.add(label);
      renderOptionsList('quizOptionsList', q, '', false, false);
    } else {
      await evaluateQuizChoice(q, label);
    }
  }

  async function submitMultiChoice() {
    const q = quizList[quizIdx];
    if (!q) return;
    if (!multiDraft.size) {
      showToast('请至少选择一个选项');
      return;
    }
    const choice = Array.from(multiDraft).sort().join('');
    multiDraft.clear();
    await evaluateQuizChoice(q, choice);
  }

  async function evaluateQuizChoice(q, choice) {
    reattemptSet.delete(q.id);
    const ok = QuizDB.matchesAnswer(q, choice);
    const autoRemoved = await QuizDB.recordAnswer(q, choice, ok);
    sessionAttempts.set(q.id, { choice, ok, autoRemoved, fromHistory: false });
    if (autoRemoved) {
      showToast('🎉 连续答对 2 次，已自动移出错题本！');
    }
    renderQuizQuestion();
    if (ok && q.type !== 'multiple' && QuizDB.getPrefBool('auto_next', true) && quizIdx < quizList.length - 1) {
      autoNextTimer = setTimeout(() => nextQuestion(), 420);
    }
  }

  async function markReadDone(addFav) {
    const q = quizList[quizIdx];
    if (!q) return;
    if (addFav && !q.isFavorite) {
      await QuizDB.toggleFavorite(q);
      showToast('⭐ 已加入重点收藏');
    }
    await QuizDB.recordAnswer(q, '阅', true);
    sessionAttempts.set(q.id, { choice: '阅', ok: true, autoRemoved: false });
    nextQuestion();
  }

  function prevQuestion() {
    if (quizIdx > 0) {
      quizIdx--;
      multiDraft.clear();
      renderQuizQuestion();
    } else {
      showToast('已经是第一题了');
    }
  }

  function nextQuestion() {
    if (quizIdx < quizList.length - 1) {
      quizIdx++;
      multiDraft.clear();
      renderQuizQuestion();
    } else {
      showToast('🎉 已刷完本组最后一题！');
    }
  }

  async function toggleCurrentWrong() {
    const q = quizList[quizIdx];
    if (!q) return;
    const nowIn = await QuizDB.toggleWrong(q);
    showToast(nowIn ? '已加入错题本' : '已从错题本移出');
    renderQuizQuestion();
  }

  async function toggleCurrentFav() {
    const q = quizList[quizIdx];
    if (!q) return;
    const nowFav = await QuizDB.toggleFavorite(q);
    showToast(nowFav ? '⭐ 已收藏本题' : '已取消收藏');
    renderQuizQuestion();
  }

  // Circular-Disc Question Picker Panel (Home & Quiz & Exam)
  function getPickerQuestionState(q) {
    if (sheetContext === 'quiz') {
      const sa = sessionAttempts.get(q.id);
      const st = sa ? (sa.ok ? 1 : 0) : q.isCorrect;
      return st === 1 ? 1 : st === 0 ? 0 : -1;
    }
    return q.isCorrect === 1 ? 1 : q.isCorrect === 0 ? 0 : -1;
  }

  async function openHomePicker() {
    const cur = getSelectedSubjectOverview();
    const list = await QuizDB.queryQuestions({
      subjectId: selectedSubjectId,
      questionType: selectedQuestionType,
      mode: 'seq'
    });
    if (!list.length) {
      showToast('当前分类下暂无题目');
      return;
    }
    sheetContext = 'home';
    pickerList = list;
    const saved = QuizDB.getSavedSubjectIndex(selectedSubjectId, selectedQuestionType);
    pickerCurrentIdx = saved >= 0 && saved < list.length ? saved : -1;
    pickerFilter = 'all';
    pickerChunk = pickerCurrentIdx >= 0 ? Math.floor(pickerCurrentIdx / 100) : 0;

    const scopeTitle = getScopeShortTitle(cur.short_name, selectedQuestionType);
    document.getElementById('sheetTitleText').textContent = `🔢 选题面板 · ${scopeTitle}`;
    document.getElementById('sheetResetBtn').classList.remove('hidden');
    renderCircularPickerPanel(true);
    document.getElementById('answerSheetOverlay').classList.remove('hidden');
  }

  function openAnswerSheet() {
    if (!quizList.length) return;
    const cur = getSelectedSubjectOverview();
    sheetContext = 'quiz';
    pickerList = quizList;
    pickerCurrentIdx = quizIdx;
    pickerFilter = 'all';
    pickerChunk = Math.floor(quizIdx / 100);

    const scopeTitle = getScopeShortTitle(cur.short_name, quizQuestionType);
    document.getElementById('sheetTitleText').textContent = `🔢 选题面板 · ${scopeTitle}`;
    document.getElementById('sheetResetBtn').classList.remove('hidden');
    renderCircularPickerPanel(true);
    document.getElementById('answerSheetOverlay').classList.remove('hidden');
  }

  function renderCircularPickerPanel(autoScrollToCurrent) {
    const total = pickerList.length;
    let okCnt = 0, errCnt = 0, blankCnt = 0;
    const states = new Array(total);

    for (let i = 0; i < total; i++) {
      const st = getPickerQuestionState(pickerList[i]);
      states[i] = st;
      if (st === 1) okCnt++;
      else if (st === 0) errCnt++;
      else blankCnt++;
    }

    // Legend with true circular disc icons
    const curLegend = pickerCurrentIdx >= 0 && pickerCurrentIdx < total
      ? `<span class="legend-item"><span class="legend-disc cur"></span>当前 #${pickerCurrentIdx + 1}</span>`
      : '';
    document.getElementById('sheetLegendText').innerHTML =
      `<span class="legend-item"><span class="legend-disc ok"></span>正确 ${okCnt}</span>` +
      `<span class="legend-item"><span class="legend-disc err"></span>错误 ${errCnt}</span>` +
      `<span class="legend-item"><span class="legend-disc blank"></span>未做 ${blankCnt}</span>` +
      curLegend;

    // 4 Filter chips
    const filterBar = document.getElementById('sheetFilterBar');
    filterBar.classList.remove('hidden');
    const filterDefs = [
      { key: 'all', label: `全部 ${total}` },
      { key: 'blank', label: `未做 ${blankCnt}` },
      { key: 'err', label: `错误 ${errCnt}` },
      { key: 'ok', label: `正确 ${okCnt}` }
    ];
    filterBar.innerHTML = filterDefs
      .map(
        (f) =>
          `<button class="sheet-filter-chip ${pickerFilter === f.key ? 'active' : ''}" onclick="App.setPickerFilter('${f.key}')">${f.label}</button>`
      )
      .join('');

    // 100-question Range quick jump bar
    const rangeBar = document.getElementById('sheetRangeBar');
    const chunkSize = 100;
    if (total > chunkSize && pickerFilter === 'all') {
      rangeBar.classList.remove('hidden');
      const chunks = Math.ceil(total / chunkSize);
      const rHtml = [];
      for (let c = 0; c < chunks; c++) {
        const startN = c * chunkSize + 1;
        const endN = Math.min(total, (c + 1) * chunkSize);
        rHtml.push(
          `<button class="sheet-range-chip ${pickerChunk === c ? 'active' : ''}" onclick="App.scrollPickerRange(${c})">${startN}-${endN}</button>`
        );
      }
      rangeBar.innerHTML = rHtml.join('');
    } else {
      rangeBar.classList.add('hidden');
    }

    // Build visible circular discs
    const cellsHtml = [];
    for (let i = 0; i < total; i++) {
      const st = states[i];
      if (
        pickerFilter === 'all' ||
        (pickerFilter === 'blank' && st === -1) ||
        (pickerFilter === 'err' && st === 0) ||
        (pickerFilter === 'ok' && st === 1)
      ) {
        const num = i + 1;
        let cls = 'sheet-cell';
        if (num >= 1000) cls += ' four-digits';
        if (st === 1) cls += ' ok';
        else if (st === 0) cls += ' err';
        else cls += ' blank';
        if (i === pickerCurrentIdx) cls += ' cur';
        cellsHtml.push(
          `<button class="${cls}" data-qidx="${i}" onclick="App.jumpFromSheet(${i})">${num}</button>`
        );
      }
    }

    const emptyEl = document.getElementById('sheetEmptyHint');
    const gridEl = document.getElementById('sheetCellsGrid');
    if (!cellsHtml.length) {
      gridEl.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      emptyEl.textContent =
        pickerFilter === 'err'
          ? '🎉 太棒了，当前没有做错的题目！'
          : pickerFilter === 'ok'
          ? '当前还没有已做对的题目，点击任意空白圆饼开始刷题吧！'
          : '🎉 当前题目已全部刷完！';
    } else {
      emptyEl.classList.add('hidden');
      gridEl.classList.remove('hidden');
      gridEl.innerHTML = cellsHtml.join('');

      if (autoScrollToCurrent && pickerCurrentIdx > 6) {
        requestAnimationFrame(() => {
          const curBtn = gridEl.querySelector(`.sheet-cell[data-qidx="${pickerCurrentIdx}"]`);
          if (curBtn) curBtn.scrollIntoView({ block: 'center' });
        });
      } else if (!autoScrollToCurrent) {
        gridEl.scrollTop = 0;
      }
    }
  }

  function setPickerFilter(filterKey) {
    if (pickerFilter === filterKey) return;
    pickerFilter = filterKey;
    renderCircularPickerPanel(false);
  }

  function scrollPickerRange(chunkIdx) {
    pickerChunk = chunkIdx;
    const rangeBar = document.getElementById('sheetRangeBar');
    Array.from(rangeBar.children).forEach((btn, idx) => {
      btn.classList.toggle('active', idx === chunkIdx);
    });
    const targetIdx = chunkIdx * 100;
    const gridEl = document.getElementById('sheetCellsGrid');
    const targetBtn = gridEl.querySelector(`.sheet-cell[data-qidx="${targetIdx}"]`);
    if (targetBtn) {
      targetBtn.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function closeAnswerSheet() {
    document.getElementById('answerSheetOverlay').classList.add('hidden');
  }

  async function jumpFromSheet(idx) {
    closeAnswerSheet();
    if (sheetContext === 'exam') {
      examIdx = idx;
      renderExamQuestion();
    } else if (sheetContext === 'home') {
      quizMode = 'seq';
      quizQuestionType = selectedQuestionType;
      isReciteMode = false;
      await refreshQuizTypeCounts();
      quizList = pickerList;
      quizIdx = idx;
      multiDraft.clear();
      sessionAttempts.clear();
      reattemptSet.clear();
      switchViewLayout('quiz');
      renderQuizQuestion();
    } else {
      quizIdx = idx;
      multiDraft.clear();
      renderQuizQuestion();
    }
  }

  async function resetCurrentGroup() {
    if (!confirm('确认清空当前科目/题型的已作答标记，恢复为空白未做圆饼吗？（收藏与个人笔记保留）')) return;
    const activeType = sheetContext === 'home' ? selectedQuestionType : quizQuestionType;
    await QuizDB.resetPracticeProgress(selectedSubjectId, activeType);
    sessionAttempts.clear();
    reattemptSet.clear();
    if (sheetContext === 'home') {
      closeAnswerSheet();
      await refreshHomeDashboard();
      showToast('已清空当前范围作答状态');
    } else {
      quizList.forEach((q) => {
        q.isCorrect = -1;
        q.lastChoice = '';
        q.attemptCount = 0;
      });
      closeAnswerSheet();
      renderQuizQuestion();
      showToast('已重置本组作答进度');
    }
  }

  // Personal Note Modal
  function openNoteModal() {
    const q = quizList[quizIdx];
    if (!q) return;
    document.getElementById('noteTextarea').value = q.userNote || '';
    document.getElementById('noteModalOverlay').classList.remove('hidden');
  }

  function closeNoteModal() {
    document.getElementById('noteModalOverlay').classList.add('hidden');
  }

  async function saveNoteFromModal() {
    const q = quizList[quizIdx];
    if (!q) return;
    const val = document.getElementById('noteTextarea').value;
    await QuizDB.saveUserNote(q, val);
    closeNoteModal();
    renderQuizQuestion();
    showToast('📝 笔记已保存至本地');
  }

  // Mock Exam
  async function startMockExam() {
    const cur = getSelectedSubjectOverview();
    examPaper = await QuizDB.buildMockExamPaper(selectedSubjectId, cur.short_name);
    if (!examPaper.questions.length) {
      showToast('当前范围有效客观题不足，无法组卷');
      return;
    }
    examIdx = 0;
    examChoices.clear();
    examSubmitted = false;
    examStartMs = Date.now();

    document.getElementById('examNavTitle').textContent = `模拟考 · ${cur.short_name}`;
    document.getElementById('examSubmitTopBtn').textContent = '交卷';
    document.getElementById('examScoreBanner').classList.add('hidden');
    switchViewLayout('exam');
    startExamTimer(examPaper.durationMinutes * 60);
    renderExamQuestion();
  }

  function startExamTimer(totalSec) {
    clearInterval(examTimerId);
    let remain = totalSec;
    const tick = () => {
      const m = String(Math.floor(remain / 60)).padStart(2, '0');
      const s = String(remain % 60).padStart(2, '0');
      document.getElementById('examTimerText').textContent = `⏱ 剩余 ${m}:${s} · 满分 100 分`;
      if (remain <= 0) {
        clearInterval(examTimerId);
        if (!examSubmitted) {
          showToast('考试时间到，已自动交卷！');
          performExamSubmit();
        }
      }
      remain--;
    };
    tick();
    examTimerId = setInterval(tick, 1000);
  }

  function getExamFormattedChoice(qid) {
    const s = examChoices.get(qid);
    return s && s.size ? Array.from(s).sort().join('') : '';
  }

  function renderExamQuestion() {
    const q = examPaper.questions[examIdx];
    if (!q) return;
    const w = examPaper.getScoreWeight(q);
    document.getElementById('examTypeBadge').textContent =
      `${q.type_label} · ${w.toFixed(1)}分` + (q.type === 'multiple' ? '（少选/错选不得分）' : '');
    document.getElementById('examCounterText').textContent = `${examIdx + 1} / ${examPaper.questions.length}`;
    document.getElementById('examStemText').textContent = `${examIdx + 1}. ${q.stem}`;

    let ansCnt = 0;
    examChoices.forEach((set) => { if (set.size) ansCnt++; });
    document.getElementById('btnExamSheetCount').textContent =
      `🔢 选题卡 (${ansCnt}/${examPaper.questions.length})`;

    const uChoice = getExamFormattedChoice(q.id);
    renderOptionsList('examOptionsList', q, uChoice, examSubmitted, true);

    const revCard = document.getElementById('examReviewCard');
    if (examSubmitted) {
      revCard.classList.remove('hidden');
      const ok = QuizDB.matchesAnswer(q, uChoice);
      const stdDisp =
        q.type === 'judge'
          ? LocalScanner.normalizeJudge(q.answer) === '对'
            ? 'A（正确 √）'
            : 'B（错误 ×）'
          : q.answer;
      const hl = document.getElementById('examReviewHeadline');
      hl.textContent = `标准答案：${stdDisp}  |  您的作答：${uChoice || '未作答'}（${ok ? '得分 ✓' : '不得分 ✕'}）`;
      hl.style.color = ok ? '#16a34a' : '#c92a2a';
      document.getElementById('examReviewExp').textContent =
        q.explanation || `所属科目：${q.subject_name} · ${q.source_paper || ''}`;
    } else {
      revCard.classList.add('hidden');
    }
    document.getElementById('viewExam').scrollTop = 0;
  }

  function onExamOptionTap(label) {
    if (examSubmitted) return;
    const q = examPaper.questions[examIdx];
    if (!examChoices.has(q.id)) examChoices.set(q.id, new Set());
    const set = examChoices.get(q.id);

    if (q.type === 'multiple') {
      if (set.has(label)) set.delete(label);
      else set.add(label);
      renderExamQuestion();
    } else {
      set.clear();
      set.add(label);
      renderExamQuestion();
      if (examIdx < examPaper.questions.length - 1) {
        setTimeout(() => {
          if (!examSubmitted && examIdx < examPaper.questions.length - 1) {
            examIdx++;
            renderExamQuestion();
          }
        }, 260);
      }
    }
  }

  function examPrev() {
    if (examIdx > 0) { examIdx--; renderExamQuestion(); }
  }

  function examNext() {
    if (examPaper && examIdx < examPaper.questions.length - 1) { examIdx++; renderExamQuestion(); }
  }

  function openExamSheet() {
    sheetContext = 'exam';
    document.getElementById('sheetTitleText').textContent = examSubmitted
      ? '🔢 成绩选题卡（点击圆饼复盘）'
      : '🔢 模拟考选题卡（点击圆饼跳题）';
    document.getElementById('sheetResetBtn').classList.add('hidden');
    document.getElementById('sheetFilterBar').classList.add('hidden');
    document.getElementById('sheetRangeBar').classList.add('hidden');
    document.getElementById('sheetEmptyHint').classList.add('hidden');
    document.getElementById('sheetCellsGrid').classList.remove('hidden');

    let ansCnt = 0, okCnt = 0, errCnt = 0, blankCnt = 0;
    const html = examPaper.questions
      .map((q, i) => {
        const ch = getExamFormattedChoice(q.id);
        if (ch) ansCnt++;
        let cls = 'sheet-cell';
        if (i + 1 >= 1000) cls += ' four-digits';
        if (examSubmitted) {
          if (!ch) {
            cls += ' blank';
            blankCnt++;
          } else if (QuizDB.matchesAnswer(q, ch)) {
            cls += ' ok';
            okCnt++;
          } else {
            cls += ' err';
            errCnt++;
          }
        } else if (ch) {
          cls += ' ans';
        } else {
          cls += ' blank';
        }
        if (i === examIdx) cls += ' cur';
        return `<button class="${cls}" onclick="App.jumpFromSheet(${i})">${i + 1}</button>`;
      })
      .join('');

    document.getElementById('sheetLegendText').innerHTML = examSubmitted
      ? `<span class="legend-item"><span class="legend-disc ok"></span>正确 ${okCnt}</span>` +
        `<span class="legend-item"><span class="legend-disc err"></span>错误 ${errCnt}</span>` +
        `<span class="legend-item"><span class="legend-disc blank"></span>未做 ${blankCnt}</span>`
      : `已作答 <b>${ansCnt}</b> 题 · 未作答 <b>${examPaper.questions.length - ansCnt}</b> 题（交卷后显示淡绿/红色圆饼）`;
    document.getElementById('sheetCellsGrid').innerHTML = html;
    document.getElementById('answerSheetOverlay').classList.remove('hidden');
  }

  function confirmSubmitExam() {
    if (examSubmitted) {
      showHome();
      return;
    }
    let ansCnt = 0;
    examChoices.forEach((s) => { if (s.size) ansCnt++; });
    const remain = examPaper.questions.length - ansCnt;
    const msg = remain > 0
      ? `还有 ${remain} 道题未作答，确认现在交卷判分吗？`
      : '已完成全部题目，确认交卷判分吗？';
    if (confirm(msg)) performExamSubmit();
  }

  async function performExamSubmit() {
    examSubmitted = true;
    clearInterval(examTimerId);
    const durationSec = Math.max(1, Math.round((Date.now() - examStartMs) / 1000));

    let earned = 0, maxScore = 0, rightCnt = 0;
    for (const q of examPaper.questions) {
      const w = examPaper.getScoreWeight(q);
      maxScore += w;
      const ch = getExamFormattedChoice(q.id);
      const ok = Boolean(ch) && QuizDB.matchesAnswer(q, ch);
      if (ok) {
        rightCnt++;
        earned += w;
      }
      await QuizDB.recordAnswer(q, ch, ok);
    }

    await QuizDB.saveExamRecord({
      subject_id: examPaper.subjectId,
      subject_name: examPaper.subjectTitle,
      score: earned,
      total_score: maxScore,
      correct_count: rightCnt,
      total_count: examPaper.questions.length,
      duration_sec: durationSec
    });

    document.getElementById('examTimerText').textContent = '已交卷 · 逐题对比复盘模式';
    document.getElementById('examSubmitTopBtn').textContent = '完成';
    const banner = document.getElementById('examScoreBanner');
    banner.classList.remove('hidden');
    document.getElementById('examBannerHeadline').textContent =
      `🏆 模拟考得分：${earned.toFixed(1)} / ${maxScore.toFixed(0)} 分`;
    const mm = String(Math.floor(durationSec / 60)).padStart(2, '0');
    const ss = String(durationSec % 60).padStart(2, '0');
    document.getElementById('examBannerSub').textContent =
      `答对 ${rightCnt}/${examPaper.questions.length} 题 · 用时 ${mm}:${ss} · 错题已自动入错题本`;

    examIdx = 0;
    renderExamQuestion();
  }

  function exitExam() {
    if (examSubmitted || confirm('尚未交卷，退出后本次模拟作答不会保存，确认退出吗？')) {
      clearInterval(examTimerId);
      showHome();
    }
  }

  // Search & Bank Management
  async function openManage(tab = 'search') {
    switchViewLayout('manage');
    await switchManageTab(tab);
  }

  async function switchManageTab(tab) {
    const isSearch = tab === 'search';
    document.getElementById('segTabSearch').classList.toggle('active', isSearch);
    document.getElementById('segTabManage').classList.toggle('active', !isSearch);
    document.getElementById('subpanelSearch').classList.toggle('hidden', !isSearch);
    document.getElementById('subpanelManage').classList.toggle('hidden', isSearch);

    if (isSearch) {
      await executeSearch(document.getElementById('searchInputBox').value);
    } else {
      await renderManagePanel();
    }
  }

  function onSearchInput(val) {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => executeSearch(val), 120);
  }

  async function executeSearch(kw) {
    const clean = (kw || '').trim();
    const hits = await QuizDB.queryQuestions({ subjectId: 'all', keyword: clean, limit: 100 });
    document.getElementById('searchCountText').textContent = clean
      ? `关键词「${clean}」毫秒检索命中 ${hits.length} 题（点击直达原题背诵）`
      : `展示前 ${hits.length} 道题预览 · 输入关键词检索全量本地题库`;

    document.getElementById('searchResultsList').innerHTML = hits
      .map((q) => {
        const ansStr = q.read_only ? '📖 阅读自评题' : `✓ 答案：${q.answer}`;
        const optsLine = (q.options || []).map((o) => `${o.label}.${o.text}`).join('   ');
        return `
          <div class="card" style="cursor:pointer;padding:12px 13px;margin-top:9px;" onclick="App.jumpToSearchedQuestion('${q.subject_id}','${q.id}')">
            <div style="display:flex;justify-content:space-between;font-size:11.5px;font-weight:800;color:${q.read_only ? '#7e22ce' : '#2260a8'};">
              <span>[${escapeHtml(q.subject_name)} · ${escapeHtml(q.type_label)} #${q.seq_index}]</span>
              <span>${escapeHtml(ansStr)}</span>
            </div>
            <div style="font-size:13.5px;font-weight:700;margin-top:5px;line-height:1.5;">${highlightHtml(q.stem, clean)}</div>
            ${optsLine ? `<div style="font-size:12px;color:#475569;margin-top:4px;">${highlightHtml(optsLine, clean)}</div>` : ''}
          </div>
        `;
      })
      .join('');
  }

  async function jumpToSearchedQuestion(subjId, qid) {
    selectedSubjectId = subjId;
    selectedQuestionType = 'all';
    quizQuestionType = 'all';
    quizMode = 'recite';
    isReciteMode = true;
    await refreshQuizTypeCounts();
    quizList = await QuizDB.queryQuestions({ subjectId: subjId, questionType: 'all', mode: 'seq' });
    const foundIdx = quizList.findIndex((q) => q.id === qid);
    quizIdx = foundIdx >= 0 ? foundIdx : 0;
    switchViewLayout('quiz');
    renderQuizQuestion();
  }

  async function renderManagePanel() {
    document.getElementById('chkSettingAutoNext').checked = QuizDB.getPrefBool('auto_next', true);
    document.getElementById('chkSettingAutoRemove').checked = QuizDB.getPrefBool('auto_remove_wrong', true);

    subjects = await QuizDB.getAllSubjectsAndStats();
    document.getElementById('localBankListContainer').innerHTML = subjects
      .map(
        (s) => `
        <div style="border:1px solid #e2e8f0;border-radius:11px;padding:9px 11px;background:#f8fafc;">
          <div style="font-size:12.5px;font-weight:800;">✅ ${s.icon} ${s.name} → 净入库 ${s.totalCount} 题（原 ${Math.max(s.totalCount, s.raw_parsed_count || 0)} 题）</div>
          <div style="font-size:11px;color:#64748b;margin-top:3px;">有答案 ${s.answeredCount} · 阅读题 ${s.unansweredCount}  |  已刷 ${s.practicedCount} · 错题 ${s.wrongBookCount} · 收藏 ${s.favoriteCount}</div>
        </div>
      `
      )
      .join('');

    document.getElementById('importSubjectSelect').innerHTML = subjects
      .map((s) => `<option value="${s.id}">${s.icon} ${s.short_name}</option>`)
      .join('');

    const exams = await QuizDB.getRecentExams(8);
    document.getElementById('recentExamsBox').innerHTML = exams.length
      ? exams
          .map((e) => {
            const mm = String(Math.floor((e.duration_sec || 0) / 60)).padStart(2, '0');
            const ss = String((e.duration_sec || 0) % 60).padStart(2, '0');
            return `• ${e.created_at} | <b>${escapeHtml(e.subject_name)}</b> · ${Number(e.score).toFixed(1)}/${e.total_score}分（对 ${e.correct_count}/${e.total_count} 题，用时 ${mm}:${ss}）`;
          })
          .join('<br/>')
      : '暂无模拟考记录，可在首页点击「📝 模拟考试」体验真题组卷。';
  }

  function toggleAutoNext(val) {
    QuizDB.setPrefBool('auto_next', val);
  }

  function toggleAutoRemoveWrong(val) {
    QuizDB.setPrefBool('auto_remove_wrong', val);
  }

  async function handleBankFileSelected(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const sel = document.getElementById('importSubjectSelect');
    const targetId = sel.value;
    const targetObj = subjects.find((s) => s.id === targetId) || subjects[0];

    try {
      showToast('正在本地扫描清洗并去重入库...');
      const res = await QuizDB.importBankFile(file, targetObj.id, targetObj.name);
      alert(
        `✅ 本地题库扫描入库完成！\n\n归属科目：${targetObj.name}\n• 扫描识别题目：${res.scanned} 题\n• 新增净入库：${res.inserted} 题\n• 指纹重复自动合并：${res.merged} 题\n• 跨卷补全答案：${res.backfilled} 题`
      );
      await renderManagePanel();
    } catch (err) {
      alert('导入失败：' + err.message);
    } finally {
      input.value = '';
    }
  }

  async function exportBackup() {
    const json = await QuizDB.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `刘瑶的App_刷题进度备份_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('✅ 进度备份文件已导出');
  }

  async function restoreBackupFromFile(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const cnt = await QuizDB.restoreBackupJson(text);
      showToast(`✅ 已成功恢复 ${cnt} 条学习记录！`);
      await renderManagePanel();
    } catch (err) {
      alert('恢复失败：' + err.message);
    } finally {
      input.value = '';
    }
  }

  async function confirmResetProgress() {
    if (!confirm('确认清空全部科目的已作答状态重新开刷吗？（您的收藏夹与个人笔记将完整保留）')) return;
    await QuizDB.resetPracticeProgress('all');
    showToast('已重置作答进度');
    await renderManagePanel();
  }

  // Touch Swipe & Desktop Keyboard Support
  function setupTouchSwipe() {
    let sx = 0, sy = 0;
    document.addEventListener('touchstart', (e) => {
      if (!e.touches.length) return;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
      if (!e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 72 && Math.abs(dx) > Math.abs(dy) * 1.7) {
        if (currentView === 'quiz') {
          if (dx < 0) nextQuestion();
          else prevQuestion();
        } else if (currentView === 'exam') {
          if (dx < 0) examNext();
          else examPrev();
        }
      }
    }, { passive: true });
  }

  function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (currentView === 'quiz') {
        if (e.key === 'ArrowLeft') prevQuestion();
        else if (e.key === 'ArrowRight') nextQuestion();
      } else if (currentView === 'exam') {
        if (e.key === 'ArrowLeft') examPrev();
        else if (e.key === 'ArrowRight') examNext();
      }
    });
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function highlightHtml(text, kw) {
    const safe = escapeHtml(text);
    if (!kw) return safe;
    const escKw = escapeHtml(kw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return safe.replace(new RegExp(escKw, 'gi'), (m) => `<mark class="hl">${m}</mark>`);
  }

  window.addEventListener('DOMContentLoaded', init);

  return {
    showHome,
    selectSubject,
    selectQuestionType,
    onSubjectCardTap,
    resumePractice,
    startPractice,
    switchQuizQuestionType,
    redoCurrentQuestion,
    setReciteMode,
    onQuizOptionTap,
    submitMultiChoice,
    markReadDone,
    prevQuestion,
    nextQuestion,
    toggleCurrentWrong,
    toggleCurrentFav,
    openHomePicker,
    openAnswerSheet,
    setPickerFilter,
    scrollPickerRange,
    closeAnswerSheet,
    jumpFromSheet,
    resetCurrentGroup,
    openNoteModal,
    closeNoteModal,
    saveNoteFromModal,
    startMockExam,
    onExamOptionTap,
    examPrev,
    examNext,
    openExamSheet,
    confirmSubmitExam,
    exitExam,
    openManage,
    switchManageTab,
    onSearchInput,
    jumpToSearchedQuestion,
    toggleAutoNext,
    toggleAutoRemoveWrong,
    handleBankFileSelected,
    exportBackup,
    restoreBackupFromFile,
    confirmResetProgress,
    dismissInstallBanner,
    dismissSplash
  };
})();
