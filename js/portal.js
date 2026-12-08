import {
  isFirebaseConfigured,
  getFirebase,
  watchAuth,
  signInWithGoogle,
  completeRedirectSignIn,
  signOutUser,
  ensureProfile,
  listProgressForUser,
  completeReading,
  submitCreditAssignment,
  submitStreamIntent,
  submitQuiz,
  submitReflection,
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

let currentUser = null;
let currentProfile = null;
let progressMap = {};

function $(id) {
  return document.getElementById(id);
}

function setStatus(msg, isError) {
  const el = $("cp-status-line");
  if (!el) return;
  el.textContent = msg || "";
  el.style.color = isError ? "#991b1b" : "";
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
        <span>${escapeHtml(role)} · ${escapeHtml(currentProfile?.className || "未分班")}${currentProfile?.seatNo ? "／座號 " + escapeHtml(currentProfile.seatNo) : ""}</span>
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
  const list = $("checkpoint-list");
  const hint = $("cp-login-hint");
  if (!list) return;

  if (!isFirebaseConfigured()) {
    if (hint) {
      hint.hidden = false;
      hint.textContent = "Firebase 尚未設定：複製 js/firebase-config.example.js 為 firebase-config.js 並填入專案金鑰。";
    }
    list.innerHTML = "";
    return;
  }

  if (!currentUser) {
    if (hint) {
      hint.hidden = false;
      hint.textContent = "登入學校 Google 帳號後，即可依序完成強制檢核點；未登入仍可自由閱讀手冊內容。";
    }
    list.innerHTML = "";
    return;
  }

  if (hint) hint.hidden = true;

  if (currentProfile?.role === "pending") {
    list.innerHTML = `
      <li class="checkpoint-item">
        <div class="checkpoint-item-head"><strong>帳號待綁定名冊</strong><span class="cp-badge wait">pending</span></div>
        <p>你的信箱尚未出現在 roster 名冊。請聯繫課諮／教務匯入後再重新登入。管理員可開啟 roster-admin.html 匯入。</p>
      </li>`;
    return;
  }

  list.innerHTML = CHECKPOINTS.map((cp, index) => {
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
    renderAuthBar();
    renderCheckpoints();
    setStatus("已登出。");
  } catch (err) {
    setStatus(err.message || String(err), true);
  }
}

async function handleUser(user) {
  currentUser = user;
  if (!user) {
    currentProfile = null;
    progressMap = {};
    renderAuthBar();
    renderCheckpoints();
    return;
  }
  try {
    currentProfile = await ensureProfile(user);
    progressMap = await listProgressForUser(user.uid);
    renderAuthBar();
    renderCheckpoints();
    setStatus(`已登入：${user.email}（${currentProfile.role}）`);
  } catch (err) {
    console.error(err);
    currentProfile = null;
    progressMap = {};
    // 仍顯示已登入帳號，避免又看起來像「跳回 Google 登入」
    renderAuthBar();
    renderCheckpoints();
    setStatus(
      `Google 已登入（${user.email}），但讀寫 Firestore 失敗：${err.code || ""} ${err.message || err}。請確認 Firestore「規則」已發布。`,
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
