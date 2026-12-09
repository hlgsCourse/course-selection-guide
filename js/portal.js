import {
  isFirebaseConfigured,
  getFirebase,
  watchAuth,
  signInWithGoogle,
  completeRedirectSignIn,
  signOutUser,
  ensureProfile,
  listProgressForUser,
  isEmailDomainAllowed,
  completeReading,
  submitCreditAssignment,
  submitStreamIntent,
  submitQuiz,
  submitReflection,
  getClassAssignment,
  listRoster,
  listClassAssignments,
  classAssignmentMap,
  resolveStudentTeachers,
  resolveTeacherCharge,
  CHECKPOINTS,
} from "./firebase-app.js";

const STATUS_LABEL = {
  locked: { text: "未解鎖", cls: "" },
  open: { text: "進行中", cls: "wait" },
  completed: { text: "已完成", cls: "ok" },
  submitted: { text: "待批改", cls: "wait" },
  approved: { text: "已通過", cls: "ok" },
  rejected: { text: "請修正", cls: "no" },
  failed: { text: "未及格", cls: "no" },
};

const ROLE_ZH = {
  student: "學生",
  teacher: "教師",
  admin: "管理員",
  pending: "待綁定",
};

function roleLabel(role) {
  return ROLE_ZH[role] || role || "pending";
}

function isStaffRole(role) {
  return role === "teacher" || role === "admin";
}

let currentUser = null;
let currentProfile = null;
let progressMap = {};
let studentView = "tasks"; // tasks | grades
let portalCollapsed = sessionStorage.getItem("cpPortalCollapsed") === "1";
let portalUiBound = false;
let studentCare = null; // { homeroom..., counselor... }
let teacherCharge = null; // { homeroomClasses, counselorClasses, counselorStudents }
let careLoading = false;

function $(id) {
  return document.getElementById(id);
}

function setStatus(msg, isError) {
  const el = $("cp-status-line");
  if (!el) return;
  el.textContent = msg || "";
  el.style.color = isError ? "#991b1b" : "";
}

function setPortalVisible(visible) {
  const portal = $("top-bar-portal");
  if (portal) portal.hidden = !visible;
}

function applyCollapseState() {
  const panel = $("checkpoint-panel");
  const btn = $("cp-collapse-btn");
  if (!panel || !btn) return;
  panel.classList.toggle("is-collapsed", portalCollapsed);
  btn.setAttribute("aria-expanded", portalCollapsed ? "false" : "true");
  btn.textContent = portalCollapsed ? "展開" : "收合";
}

function setStudentTabsVisible(visible) {
  const tabs = $("cp-view-tabs");
  if (tabs) tabs.hidden = !visible;
}

function syncStudentTabs() {
  document.querySelectorAll(".cp-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === studentView);
  });
}

function bindPortalUi() {
  if (portalUiBound) return;
  portalUiBound = true;
  $("cp-collapse-btn")?.addEventListener("click", () => {
    portalCollapsed = !portalCollapsed;
    sessionStorage.setItem("cpPortalCollapsed", portalCollapsed ? "1" : "0");
    applyCollapseState();
  });
  $("cp-view-tabs")?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".cp-tab");
    if (!btn) return;
    studentView = btn.dataset.view === "grades" ? "grades" : "tasks";
    syncStudentTabs();
    renderCheckpoints();
    if (portalCollapsed) {
      portalCollapsed = false;
      sessionStorage.setItem("cpPortalCollapsed", "0");
      applyCollapseState();
    }
  });
}

function formatPayloadSummary(cp, data) {
  const payload = data?.payload;
  if (!payload) return "";
  if (cp.id === "cp-radar-cohort") {
    const note = String(payload.note || "");
    const cohort = note.replace(/^cohort:/, "");
    return cohort ? `已確認屆別：${cohort}` : "";
  }
  if (cp.id === "cp-credit-calc") {
    return `班別樣態 ${payload.pattern || "—"}；部定 ${payload.moe ?? "—"}、校訂 ${payload.sch ?? "—"}、選修 ${payload.ele ?? "—"}`;
  }
  if (cp.id === "cp-stream-intent") {
    const streamMap = { A: "自然組（班群 A）", B: "社會組（班群 B）", undecided: "尚在探索" };
    const mathMap = { A: "數學 A", B: "數學 B", undecided: "尚未決定" };
    return `選組：${streamMap[payload.stream] || payload.stream || "—"}；數學：${mathMap[payload.math] || payload.math || "—"}`;
  }
  if (cp.id === "cp-portfolio-quiz" && typeof data.score === "number") {
    return `測驗得分：${data.score}/3`;
  }
  if (cp.id === "cp-consult-note" && payload.text) {
    const text = String(payload.text);
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  }
  return "";
}

function renderGradesView() {
  const host = $("grades-panel");
  const list = $("checkpoint-list");
  if (!host || !list) return;
  list.hidden = true;
  host.hidden = false;

  const rows = CHECKPOINTS.map((cp) => {
    const mine = progressMap[cp.id];
    const status = mine?.status || "open";
    const label = STATUS_LABEL[status] || STATUS_LABEL.open;
    const summary = formatPayloadSummary(cp, mine);
    const comment = mine?.reviewComment ? `老師回饋：${mine.reviewComment}` : "";
    const scoreLine =
      typeof mine?.score === "number" && cp.type === "quiz"
        ? `成績：${mine.score}/3${mine.score >= 2 ? "（通過）" : "（未達標）"}`
        : "";
    return `
      <article class="grade-card">
        <div class="grade-card-head">
          <strong>${cp.order}. ${escapeHtml(cp.title)}</strong>
          <span class="cp-badge ${label.cls}">${label.text}</span>
        </div>
        <p class="grade-meta">${escapeHtml(cp.description)}</p>
        ${scoreLine ? `<p class="grade-meta">${escapeHtml(scoreLine)}</p>` : ""}
        ${summary ? `<p class="grade-meta">${escapeHtml(summary)}</p>` : ""}
        ${comment ? `<p class="grade-meta">${escapeHtml(comment)}</p>` : ""}
        ${!mine ? `<p class="grade-meta">尚未送出</p>` : ""}
      </article>`;
  }).join("");

  const doneCount = CHECKPOINTS.filter((cp) => {
    const s = progressMap[cp.id]?.status;
    return s === "completed" || s === "approved";
  }).length;

  host.innerHTML = `
    <div class="grade-card">
      <div class="grade-card-head">
        <strong>成績總覽</strong>
        <span class="cp-badge ${doneCount === CHECKPOINTS.length ? "ok" : "wait"}">${doneCount} / ${CHECKPOINTS.length} 關已通過</span>
      </div>
      <p class="grade-meta">可查看各關狀態、測驗分數與老師批改回饋。需修正的項目請回到「進行檢核」重送。</p>
    </div>
    ${rows || `<div class="grade-empty">尚無成績資料。</div>`}
  `;
}

function isPassed(status) {
  return status === "completed" || status === "approved";
}

function resolveItemState(cp, index) {
  const prev = index === 0 ? null : CHECKPOINTS[index - 1];
  const prevStatus = prev ? progressMap[prev.id]?.status : null;
  const prevOk = index === 0 || isPassed(prevStatus);
  const mine = progressMap[cp.id];
  if (!prevOk) return { locked: true, status: "locked" };
  if (!mine) return { locked: false, status: "open" };
  return { locked: false, status: mine.status || "open", data: mine };
}

function readCalcSnapshot() {
  const moe = $("inp-moe")?.value;
  const sch = $("inp-sch")?.value;
  const ele = $("inp-ele")?.value;
  const pattern = window.currentCalcPattern || "regular";
  const out = $("calc-output")?.innerText || "";
  return {
    pattern,
    moe: Number(moe || 0),
    sch: Number(sch || 0),
    ele: Number(ele || 0),
    resultText: out,
    capturedAt: new Date().toISOString(),
  };
}

function renderAuthBar() {
  const host = $("auth-bar");
  if (!host) return;

  if (!isFirebaseConfigured()) {
    host.innerHTML = `<span class="auth-config-warn">請先設定 js/firebase-config.js</span>`;
    return;
  }

  if (!currentUser) {
    host.innerHTML = `
      <button type="button" class="auth-btn primary" id="btn-google-login">Google 登入</button>
    `;
    $("btn-google-login")?.addEventListener("click", onLogin);
    return;
  }

  const role = currentProfile?.role || "pending";
  const name = currentProfile?.displayName || currentUser.displayName || currentUser.email;
  const photo = currentUser.photoURL || "";
  host.innerHTML = `
    <div class="auth-user-chip" title="${currentUser.email}">
      ${photo ? `<img src="${photo}" alt="">` : ""}
      <div class="auth-user-meta">
        <strong>${escapeHtml(name)}</strong>
        <span>${escapeHtml(roleLabel(role))} · ${escapeHtml(currentProfile?.className || "未分班")}${currentProfile?.seatNo ? "／座號 " + escapeHtml(currentProfile.seatNo) : ""}</span>
      </div>
    </div>
    <button type="button" class="auth-btn" id="btn-google-logout">登出</button>
  `;
  $("btn-google-logout")?.addEventListener("click", onLogout);
}

function escapeHtml(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderCheckpoints() {
  bindPortalUi();
  applyCollapseState();

  const list = $("checkpoint-list");
  const hint = $("cp-login-hint");
  const grades = $("grades-panel");
  const panelTitle = $("cp-panel-title");
  const panelLead = $("cp-panel-lead");
  if (!list) return;

  if (!currentUser) {
    setPortalVisible(false);
    setStudentTabsVisible(false);
    list.innerHTML = "";
    if (grades) {
      grades.hidden = true;
      grades.innerHTML = "";
    }
    if (hint) hint.hidden = true;
    return;
  }

  setPortalVisible(true);

  if (!isFirebaseConfigured()) {
    setStudentTabsVisible(false);
    if (hint) {
      hint.hidden = false;
      hint.textContent = "Firebase 尚未設定：複製 js/firebase-config.example.js 為 firebase-config.js 並填入專案金鑰。";
    }
    list.hidden = false;
    list.innerHTML = "";
    if (grades) grades.hidden = true;
    return;
  }

  if (hint) hint.hidden = true;

  if (currentProfile?.role === "pending") {
    setStudentTabsVisible(false);
    if (panelTitle) panelTitle.textContent = "選課輔導強制檢核點";
    if (panelLead) {
      panelLead.textContent = "你的帳號已登入，但尚未綁定名冊。";
    }
    list.hidden = false;
    if (grades) grades.hidden = true;
    list.innerHTML = `
      <li class="checkpoint-item">
        <div class="checkpoint-item-head"><strong>帳號待綁定名冊</strong><span class="cp-badge wait">待綁定</span></div>
        <p>你的信箱尚未出現在 roster 名冊。請聯繫課諮／教務匯入後再重新整理。管理員可至「名冊管理」匯入。</p>
      </li>`;
    return;
  }

  if (isStaffRole(currentProfile?.role)) {
    setStudentTabsVisible(false);
    const isAdmin = currentProfile.role === "admin";
    if (panelTitle) panelTitle.textContent = "教師／管理員工作台";
    if (panelLead) {
      panelLead.textContent = isAdmin
        ? "你目前以管理員身分登入。請由此進入作業批改、名冊或導師／課諮指派後台。"
        : "你目前以教師身分登入。請由此進入作業批改後台，並查看你的責任班級／責任學生。";
    }
    list.hidden = false;
    if (grades) grades.hidden = true;
    const charge = teacherCharge;
    const chargeHtml = charge
      ? `<li class="checkpoint-item staff-entry">
        <div class="checkpoint-item-head">
          <strong>我的帶班與責任名單</strong>
          <span class="cp-badge ok">已載入</span>
        </div>
        <p>導師班：${escapeHtml(charge.homeroomClasses.join("、") || "無")}</p>
        <p>責任班級：${escapeHtml(charge.counselorClasses.join("、") || "無")}</p>
        <p>責任學生：${charge.counselorStudents.length} 人${
          charge.counselorStudents.length
            ? "（" +
              escapeHtml(
                charge.counselorStudents
                  .slice(0, 8)
                  .map((s) => `${s.className} ${s.displayName}`)
                  .join("、")
              ) +
              (charge.counselorStudents.length > 8 ? "…" : "") +
              "）"
            : ""
        }</p>
      </li>`
      : careLoading
        ? `<li class="checkpoint-item"><div class="checkpoint-item-head"><strong>責任名單</strong><span class="cp-badge wait">載入中</span></div><p>正在讀取導師班／責任班級／責任學生…</p></li>`
        : `<li class="checkpoint-item"><div class="checkpoint-item-head"><strong>責任名單</strong><span class="cp-badge">尚未載入</span></div><p>若剛完成指派，重新整理頁面後即可看到最新名單。</p></li>`;
    list.innerHTML = `
      <li class="checkpoint-item staff-entry">
        <div class="checkpoint-item-head">
          <strong>作業批改</strong>
          <span class="cp-badge wait">教師／管理員</span>
        </div>
        <p>審核學生送出的畢業學分試算與選組／數學意向，可批准通過或退回修正。</p>
        <div class="checkpoint-actions">
          <a class="auth-btn primary" href="teacher-review.html">前往作業批改 →</a>
        </div>
      </li>
      ${chargeHtml}
      ${
        isAdmin
          ? `<li class="checkpoint-item staff-entry">
        <div class="checkpoint-item-head">
          <strong>名冊管理</strong>
          <span class="cp-badge ok">僅管理員</span>
        </div>
        <p>維護師生登入名冊（匯入 CSV、新增／修改身分與班級）。</p>
        <div class="checkpoint-actions">
          <a class="auth-btn primary" href="roster-admin.html">前往名冊管理 →</a>
        </div>
      </li>
      <li class="checkpoint-item staff-entry">
        <div class="checkpoint-item-head">
          <strong>導師／課諮指派</strong>
          <span class="cp-badge ok">僅管理員</span>
        </div>
        <p>整班或單一指定導師與課程諮詢教師，亦可依教師一次設定責任班／責任學生。</p>
        <div class="checkpoint-actions">
          <a class="auth-btn primary" href="assignment-admin.html">前往指派設定 →</a>
        </div>
      </li>`
          : ""
      }
      <li class="checkpoint-item">
        <div class="checkpoint-item-head">
          <strong>學生檢核流程</strong>
          <span class="cp-badge">說明</span>
        </div>
        <p>學生登入後會依序完成閱讀確認、學分試算、選組意向、測驗與課諮反思；需批改的項目會出現在「作業批改」佇列。</p>
      </li>`;
    return;
  }

  // 學生
  setStudentTabsVisible(true);
  syncStudentTabs();
  if (panelTitle) panelTitle.textContent = "選課輔導強制檢核點";
  if (panelLead) {
    panelLead.textContent =
      studentView === "grades"
        ? "查看各關作業狀態、測驗分數與老師回饋。"
        : "採「閱讀門檻＋作業送出」雙軌。完成前一關後才解鎖下一關；試算／選組意向需老師批改。";
  }

  if (studentView === "grades") {
    renderGradesView();
    return;
  }

  list.hidden = false;
  if (grades) {
    grades.hidden = true;
    grades.innerHTML = "";
  }

  const careCard = studentCare
    ? `<li class="checkpoint-item staff-entry">
        <div class="checkpoint-item-head">
          <strong>我的教師</strong>
          <span class="cp-badge ok">${escapeHtml(currentProfile?.className || "班級")}</span>
        </div>
        <p>導師：${escapeHtml(studentCare.homeroomTeacherName || studentCare.homeroomTeacherEmail || "尚未指定")}</p>
        <p>責任教師：${escapeHtml(studentCare.counselorTeacherName || studentCare.counselorTeacherEmail || "尚未指定")}</p>
      </li>`
    : careLoading
      ? `<li class="checkpoint-item"><div class="checkpoint-item-head"><strong>我的教師</strong><span class="cp-badge wait">載入中</span></div></li>`
      : "";

  list.innerHTML =
    careCard +
    CHECKPOINTS.map((cp, index) => {
    const state = resolveItemState(cp, index);
    const label = STATUS_LABEL[state.status] || STATUS_LABEL.open;
    const lockedCls = state.locked ? "locked" : "";
    return `
      <li class="checkpoint-item ${lockedCls}" data-cp="${cp.id}">
        <div class="checkpoint-item-head">
          <strong>${cp.order}. ${escapeHtml(cp.title)}</strong>
          <span class="cp-badge ${label.cls}">${label.text} · ${cp.type}</span>
        </div>
        <p>${escapeHtml(cp.description)}</p>
        <div class="checkpoint-actions" id="actions-${cp.id}"></div>
      </li>`;
  }).join("");

  CHECKPOINTS.forEach((cp, index) => {
    const state = resolveItemState(cp, index);
    const box = $(`actions-${cp.id}`);
    if (!box || state.locked || isPassed(state.status)) {
      if (box && isPassed(state.status)) {
        box.innerHTML = `<span class="cp-badge ok">此關已完成</span>`;
      }
      return;
    }
    box.innerHTML = actionHtml(cp, state);
    bindActions(cp);
  });
}

async function loadCareInfo() {
  studentCare = null;
  teacherCharge = null;
  if (!currentProfile || currentProfile.role === "pending") return;
  careLoading = true;
  try {
    if (currentProfile.role === "student") {
      const classRow = currentProfile.className
        ? await getClassAssignment(currentProfile.className)
        : null;
      const classMap = classAssignmentMap(classRow ? [classRow] : []);
      studentCare = resolveStudentTeachers(
        {
          className: currentProfile.className || "",
          counselorTeacherEmail: currentProfile.counselorTeacherEmail || "",
          counselorTeacherName: currentProfile.counselorTeacherName || "",
        },
        classMap
      );
    } else if (isStaffRole(currentProfile.role)) {
      const [rosterRows, classRows] = await Promise.all([
        listRoster(),
        listClassAssignments(),
      ]);
      teacherCharge = resolveTeacherCharge(
        currentProfile.email || currentUser?.email,
        rosterRows,
        classRows
      );
    }
  } catch (err) {
    console.warn("loadCareInfo failed:", err);
    studentCare = null;
    teacherCharge = null;
  } finally {
    careLoading = false;
  }
}

function actionHtml(cp, state) {
  if (cp.id === "cp-radar-cohort") {
    return `
      <select id="cohort-select" aria-label="選擇入學屆別">
        <option value="">選擇妳的屆別</option>
        <option value="115">115 入學（現高一）</option>
        <option value="114">114 入學（現高二）</option>
        <option value="113">113 入學（現高三）</option>
      </select>
      <button type="button" class="auth-btn primary" data-action="reading">確認已閱讀並送出</button>`;
  }
  if (cp.id === "cp-credit-calc") {
    return `
      <button type="button" class="auth-btn primary" data-action="credit">送出目前試算結果</button>
      <span style="font-size:12px;color:var(--text-muted);">請先在上方試算器調整班別與學分</span>`;
  }
  if (cp.id === "cp-stream-intent") {
    return `
      <select id="stream-select">
        <option value="">選組意向</option>
        <option value="A">班群 A 自然組</option>
        <option value="B">班群 B 社會組</option>
        <option value="undecided">尚在探索</option>
      </select>
      <select id="math-select">
        <option value="">數學版本意向</option>
        <option value="A">數學 A</option>
        <option value="B">數學 B</option>
        <option value="undecided">尚未決定</option>
      </select>
      <button type="button" class="auth-btn primary" data-action="stream">送出意向</button>`;
  }
  if (cp.id === "cp-portfolio-quiz") {
    return `
      <div class="cp-quiz-q">Q1. 課程學習成果每學期最多可勾選提交幾件到中央資料庫？
        <select id="quiz-q1"><option value="">選擇</option><option value="1">1</option><option value="3">3</option><option value="10">10</option></select>
      </div>
      <div class="cp-quiz-q">Q2. 自主學習／社團成果應放在？
        <select id="quiz-q2"><option value="">選擇</option><option value="course">課程學習成果</option><option value="multi">多元表現</option></select>
      </div>
      <div class="cp-quiz-q">Q3. 文件檔上傳上限？
        <select id="quiz-q3"><option value="">選擇</option><option value="4mb">4MB（PDF/PNG/JPG）</option><option value="40mb">40MB</option></select>
      </div>
      <button type="button" class="auth-btn primary" data-action="quiz">送出測驗</button>
      ${state.status === "failed" ? `<span class="cp-badge no">上次未達標，可重考</span>` : ""}`;
  }
  if (cp.id === "cp-consult-note") {
    return `
      <textarea id="reflect-text" placeholder="本學期最想問課諮的一件事（至少 20 字）"></textarea>
      <button type="button" class="auth-btn primary" data-action="reflect">送出反思</button>`;
  }
  return "";
}

function bindActions(cp) {
  const box = $(`actions-${cp.id}`);
  const btn = box?.querySelector("[data-action]");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const action = btn.getAttribute("data-action");
    btn.disabled = true;
    try {
      if (action === "reading") {
        const cohort = $("cohort-select")?.value;
        if (!cohort) throw new Error("請先選擇屆別");
        await completeReading(currentUser.uid, cp.id, `cohort:${cohort}`);
        setStatus("已記錄閱讀確認。");
      } else if (action === "credit") {
        const snap = readCalcSnapshot();
        await submitCreditAssignment(currentUser.uid, snap);
        setStatus("試算結果已送出，待老師批改。");
      } else if (action === "stream") {
        const stream = $("stream-select")?.value;
        const math = $("math-select")?.value;
        if (!stream || !math) throw new Error("請完整選擇選組與數學意向");
        await submitStreamIntent(currentUser.uid, { stream, math });
        setStatus("選組意向已送出，待老師批改。");
      } else if (action === "quiz") {
        const a1 = $("quiz-q1")?.value;
        const a2 = $("quiz-q2")?.value;
        const a3 = $("quiz-q3")?.value;
        if (!a1 || !a2 || !a3) throw new Error("請答完三題");
        let score = 0;
        if (a1 === "3") score += 1;
        if (a2 === "multi") score += 1;
        if (a3 === "4mb") score += 1;
        await submitQuiz(currentUser.uid, score, { a1, a2, a3 });
        setStatus(score >= 2 ? `測驗通過（${score}/3）` : `未達標（${score}/3），請再試一次`, score < 2);
      } else if (action === "reflect") {
        const text = ($("reflect-text")?.value || "").trim();
        if (text.length < 20) throw new Error("請至少撰寫 20 字");
        await submitReflection(currentUser.uid, text);
        setStatus("反思已送出。");
      }
      progressMap = await listProgressForUser(currentUser.uid);
      renderCheckpoints();
    } catch (err) {
      console.error(err);
      setStatus(err.message || String(err), true);
    } finally {
      btn.disabled = false;
    }
  });
}

async function onLogin() {
  try {
    setStatus("正在開啟 Google 登入…");
    await signInWithGoogle();
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), true);
  }
}

async function onLogout() {
  try {
    await signOutUser();
    currentUser = null;
    currentProfile = null;
    progressMap = {};
    studentCare = null;
    teacherCharge = null;
    careLoading = false;
    studentView = "tasks";
    renderAuthBar();
    renderCheckpoints();
  } catch (err) {
    setStatus(err.message || String(err), true);
  }
}

async function handleUser(user) {
  currentUser = user;
  if (!user) {
    currentProfile = null;
    progressMap = {};
    studentCare = null;
    teacherCharge = null;
    careLoading = false;
    renderAuthBar();
    renderCheckpoints();
    return;
  }

  if (!isEmailDomainAllowed(user.email)) {
    try {
      await signOutUser();
    } catch (_) {
      /* ignore */
    }
    currentUser = null;
    currentProfile = null;
    progressMap = {};
    studentCare = null;
    teacherCharge = null;
    renderAuthBar();
    renderCheckpoints();
    setStatus(
      `請使用學校 Google 帳號登入。目前帳號：${user.email}`,
      true
    );
    return;
  }

  try {
    currentProfile = await ensureProfile(user);
    try {
      progressMap = await listProgressForUser(user.uid);
    } catch (progressErr) {
      console.warn("listProgressForUser failed:", progressErr);
      progressMap = {};
    }
    renderAuthBar();
    renderCheckpoints();
    await loadCareInfo();
    renderCheckpoints();
    if (currentProfile?.role === "pending") {
      setStatus(
        `已登入：${user.email}。此信箱尚未出現在名冊，請待課諮／教務匯入後再重新整理。`
      );
    } else {
      setStatus(`已登入：${user.email}（${roleLabel(currentProfile.role)}）`);
    }
  } catch (err) {
    console.error(err);
    currentProfile = {
      role: "pending",
      displayName: user.displayName || "",
      email: user.email || "",
      className: "",
    };
    progressMap = {};
    studentCare = null;
    teacherCharge = null;
    // 仍顯示已登入帳號，避免又看起來像「跳回 Google 登入」
    renderAuthBar();
    renderCheckpoints();
    const denied = err?.code === "permission-denied" || /permission-denied|insufficient permissions/i.test(String(err?.message || err));
    setStatus(
      denied
        ? `已登入：${user.email}。目前無法讀寫檢核資料（權限不足）。若你是學生，請確認信箱已匯入名冊；管理員請至 Firebase Console 發布最新 Firestore 規則。`
        : `Google 已登入（${user.email}），但讀寫資料失敗：${err.code || ""} ${err.message || err}`,
      true
    );
  }
}

async function boot() {
  renderAuthBar();
  renderCheckpoints();

  if (!isFirebaseConfigured()) return;

  try {
    getFirebase();
    await completeRedirectSignIn().catch(() => null);
    watchAuth(handleUser);
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), true);
  }
}

boot();
