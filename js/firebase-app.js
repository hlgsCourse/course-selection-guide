import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  collection,
  query,
  where,
  limit,
  getDocs,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
import {
  firebaseConfig,
  allowedEmailDomains,
  bootstrapAdminEmails,
} from "./firebase-config.js";
import { CHECKPOINTS, progressDocId } from "./checkpoints.js";

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig?.apiKey &&
      firebaseConfig.apiKey !== "YOUR_API_KEY" &&
      firebaseConfig?.projectId &&
      firebaseConfig.projectId !== "YOUR_PROJECT_ID"
  );
}

let app;
let auth;
let db;

export function getFirebase() {
  if (!isFirebaseConfigured()) {
    throw new Error("Firebase 尚未設定：請編輯 js/firebase-config.js");
  }
  if (!app) {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
  }
  return { app, auth, db };
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isEmailDomainAllowed(email) {
  const domains = (allowedEmailDomains || []).map((d) => d.toLowerCase());
  if (!domains.length) return true;
  const e = normalizeEmail(email);
  return domains.some((d) => e.endsWith("@" + d));
}

async function findRosterByEmail(email) {
  const { db } = getFirebase();
  const id = normalizeEmail(email);
  const snap = await getDoc(doc(db, "roster", id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function ensureProfile(user) {
  const { db } = getFirebase();
  const email = normalizeEmail(user.email);
  const profileRef = doc(db, "profiles", user.uid);
  const existing = await getDoc(profileRef);

  // 名冊讀取失敗時仍建立／更新 pending profile，避免學生一登入就整頁錯誤
  let roster = null;
  try {
    roster = await findRosterByEmail(email);
  } catch (err) {
    console.warn("roster lookup failed:", err?.code || err);
  }

  let role = "pending";
  let className = "";
  let seatNo = "";
  let cohort = "";
  let studentNo = "";
  let counselorTeacherEmail = "";
  let counselorTeacherName = "";
  let classCounselorTeacherEmail = "";
  let classCounselorTeacherName = "";
  let homeroomTeacherEmail = "";
  let homeroomTeacherName = "";
  let displayName = user.displayName || "";

  if (roster) {
    role = roster.role || "student";
    className = roster.className || "";
    seatNo = roster.seatNo || "";
    cohort = roster.cohort || "";
    studentNo = roster.studentNo || "";
    counselorTeacherEmail = normalizeEmail(roster.counselorTeacherEmail) || "";
    counselorTeacherName = String(roster.counselorTeacherName || "").trim();
    classCounselorTeacherEmail = normalizeEmail(roster.classCounselorTeacherEmail) || "";
    classCounselorTeacherName = String(roster.classCounselorTeacherName || "").trim();
    homeroomTeacherEmail = normalizeEmail(roster.homeroomTeacherEmail) || "";
    homeroomTeacherName = String(roster.homeroomTeacherName || "").trim();
    displayName = roster.displayName || displayName;
  } else if (bootstrapAdminEmails.map(normalizeEmail).includes(email)) {
    role = "admin";
  }

  const base = {
    uid: user.uid,
    email,
    displayName,
    photoURL: user.photoURL || "",
    role,
    className,
    seatNo,
    cohort,
    studentNo,
    counselorTeacherEmail,
    counselorTeacherName,
    classCounselorTeacherEmail,
    classCounselorTeacherName,
    homeroomTeacherEmail,
    homeroomTeacherName,
    updatedAt: serverTimestamp(),
  };

  if (!existing.exists()) {
    await setDoc(profileRef, { ...base, createdAt: serverTimestamp() });
  } else {
    // 名冊有資料時同步角色與班級；保留既有其他欄位
    const patch = {
      email,
      displayName: displayName || existing.data().displayName || "",
      photoURL: user.photoURL || "",
      updatedAt: serverTimestamp(),
    };
    if (roster) {
      patch.role = role;
      patch.className = className;
      patch.seatNo = seatNo;
      patch.cohort = cohort;
      patch.studentNo = studentNo;
      patch.counselorTeacherEmail = counselorTeacherEmail;
      patch.counselorTeacherName = counselorTeacherName;
      patch.classCounselorTeacherEmail = classCounselorTeacherEmail;
      patch.classCounselorTeacherName = classCounselorTeacherName;
      patch.homeroomTeacherEmail = homeroomTeacherEmail;
      patch.homeroomTeacherName = homeroomTeacherName;
    }
    await updateDoc(profileRef, patch);
  }

  const latest = await getDoc(profileRef);
  return { id: latest.id, ...latest.data() };
}

export async function signInWithGoogle() {
  const { auth } = getFirebase();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    const result = await signInWithPopup(auth, provider);
    const email = result.user?.email;
    if (!isEmailDomainAllowed(email)) {
      const denied = email || "(無 email)";
      await signOut(auth);
      throw new Error(
        `請使用學校 Google 帳號登入（網域不符）。目前帳號：${denied}；允許網域：${(allowedEmailDomains || []).join(", ") || "（未限制）"}`
      );
    }
    return result.user;
  } catch (err) {
    if (err?.message?.includes("網域不符")) throw err;
    // popup 被擋時改 redirect
    if (err?.code === "auth/popup-blocked") {
      await signInWithRedirect(auth, provider);
      return null;
    }
    // 使用者關閉視窗：保留明確訊息，不要靜默
    if (err?.code === "auth/popup-closed-by-user") {
      throw new Error("登入視窗已關閉，請再點一次「Google 登入」。");
    }
    throw err;
  }
}

export async function completeRedirectSignIn() {
  const { auth } = getFirebase();
  const result = await getRedirectResult(auth);
  if (!result?.user) return null;
  if (!isEmailDomainAllowed(result.user.email)) {
    await signOut(auth);
    throw new Error("請使用學校 Google 帳號登入（網域不符）。");
  }
  return result.user;
}

export async function signOutUser() {
  const { auth } = getFirebase();
  await signOut(auth);
}

export function watchAuth(callback) {
  const { auth } = getFirebase();
  return onAuthStateChanged(auth, callback);
}

export async function listProgressForUser(uid) {
  const { db, auth } = getFirebase();
  // 僅允許查自己的進度，符合 Firestore list 規則
  const selfUid = auth.currentUser?.uid;
  if (!selfUid || selfUid !== uid) {
    throw new Error("只能讀取自己的檢核進度。");
  }
  const q = query(collection(db, "progress"), where("uid", "==", uid));
  const snap = await getDocs(q);
  const map = {};
  snap.forEach((d) => {
    map[d.data().checkpointId] = { id: d.id, ...d.data() };
  });
  return map;
}

export async function upsertProgress({ uid, checkpointId, status, payload, score }) {
  const { db } = getFirebase();
  const id = progressDocId(uid, checkpointId);
  const ref = doc(db, "progress", id);
  const prev = await getDoc(ref);
  const body = {
    uid,
    checkpointId,
    status,
    payload: payload || null,
    score: typeof score === "number" ? score : null,
    updatedAt: serverTimestamp(),
  };
  if (!prev.exists()) {
    await setDoc(ref, { ...body, createdAt: serverTimestamp() });
  } else {
    await updateDoc(ref, body);
  }
  const latest = await getDoc(ref);
  return { id: latest.id, ...latest.data() };
}

export async function submitCreditAssignment(uid, calcSnapshot) {
  return upsertProgress({
    uid,
    checkpointId: "cp-credit-calc",
    status: "submitted",
    payload: calcSnapshot,
  });
}

export async function completeReading(uid, checkpointId, note) {
  return upsertProgress({
    uid,
    checkpointId,
    status: "completed",
    payload: { note: note || "confirmed" },
  });
}

export async function submitStreamIntent(uid, intent) {
  return upsertProgress({
    uid,
    checkpointId: "cp-stream-intent",
    status: "submitted",
    payload: intent,
  });
}

export async function submitQuiz(uid, score, answers) {
  const pass = score >= 2;
  return upsertProgress({
    uid,
    checkpointId: "cp-portfolio-quiz",
    status: pass ? "completed" : "failed",
    score,
    payload: { answers },
  });
}

export async function submitReflection(uid, text) {
  return upsertProgress({
    uid,
    checkpointId: "cp-consult-note",
    status: "completed",
    payload: { text },
  });
}

export async function listPendingReviews(className) {
  const { db } = getFirebase();
  const q = query(collection(db, "progress"), where("status", "==", "submitted"));
  const snap = await getDocs(q);
  const rows = [];
  snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
  if (!className) return rows;
  // 需再對 profiles；此處回傳全部 submitted，UI 端可再篩
  return rows;
}

export async function reviewProgress(progressId, reviewerUid, decision, comment) {
  const { db } = getFirebase();
  const ref = doc(db, "progress", progressId);
  await updateDoc(ref, {
    status: decision === "approve" ? "approved" : "rejected",
    reviewedBy: reviewerUid,
    reviewComment: comment || "",
    reviewedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

/** roster 內的 O(1) meta 文件 id（沿用 roster 規則，避免新集合） */
export const META_CLASS_ASSIGNMENTS = "_meta_class_assignments";
export const META_STAFF_DIRECTORY = "_meta_staff_directory";
export const META_CLASS_INDEX = "_meta_class_index";

function isMetaRosterId(id) {
  return String(id || "").startsWith("_meta_");
}

export async function getRosterEntry(email) {
  const { db } = getFirebase();
  const id = normalizeEmail(email);
  if (!id) return null;
  const snap = await getDoc(doc(db, "roster", id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

async function getMetaDoc(metaId) {
  const { db } = getFirebase();
  const snap = await getDoc(doc(db, "roster", metaId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

async function setMetaDoc(metaId, data) {
  const { db } = getFirebase();
  await setDoc(
    doc(db, "roster", metaId),
    {
      ...data,
      email: metaId,
      role: "meta",
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

/** 各班導師／課諮：單次 getDoc */
export async function getClassAssignmentsMeta() {
  const raw = await getMetaDoc(META_CLASS_ASSIGNMENTS);
  const classes = raw?.classes && typeof raw.classes === "object" ? raw.classes : {};
  return { raw, classes };
}

export async function saveClassAssignmentsMeta(classesMap) {
  await setMetaDoc(META_CLASS_ASSIGNMENTS, {
    classes: classesMap || {},
  });
}

/** 教師／管理員目錄：單次 getDoc */
export async function getStaffDirectoryMeta() {
  const raw = await getMetaDoc(META_STAFF_DIRECTORY);
  const staff = Array.isArray(raw?.staff) ? raw.staff : [];
  return { raw, staff };
}

export async function saveStaffDirectoryMeta(staffList) {
  const staff = (staffList || [])
    .map((s) => ({
      email: normalizeEmail(s.email),
      displayName: String(s.displayName || "").trim(),
      role: s.role === "admin" ? "admin" : "teacher",
    }))
    .filter((s) => s.email && !isMetaRosterId(s.email))
    .sort((a, b) =>
      String(a.displayName || a.email).localeCompare(String(b.displayName || b.email), "zh-Hant")
    );
  await setMetaDoc(META_STAFF_DIRECTORY, { staff });
  return staff;
}

/** 班級代碼摘要：單次 getDoc */
export async function getClassIndexMeta() {
  const raw = await getMetaDoc(META_CLASS_INDEX);
  const classes = Array.isArray(raw?.classes) ? raw.classes : [];
  return { raw, classes };
}

export async function saveClassIndexMeta(classEntries) {
  const classes = (classEntries || [])
    .map((c) => ({
      className: String(c.className || c || "").trim(),
      studentCount: Number(c.studentCount) || 0,
    }))
    .filter((c) => /^\d{3}$/.test(c.className))
    .sort((a, b) => a.className.localeCompare(b.className, "zh-Hant", { numeric: true }));
  await setMetaDoc(META_CLASS_INDEX, { classes });
  return classes;
}

/**
 * 以「本次寫入的名冊列」合併更新 meta（不重掃全校）。
 * 批次匯入結束時傳入本批列即可；不會用本批覆蓋掉其他既有教師／班級。
 */
export async function mergeRosterMetaFromRows(rows, { replaceStaff = false } = {}) {
  const people = (rows || []).filter((r) => r?.email && !isMetaRosterId(r.email));

  const fromBatch = people
    .filter((r) => r.role === "teacher" || r.role === "admin")
    .map((r) => ({
      email: normalizeEmail(r.email),
      displayName: r.displayName || "",
      role: r.role === "admin" ? "admin" : "teacher",
    }));

  let staffMap;
  if (replaceStaff) {
    staffMap = new Map(fromBatch.map((s) => [s.email, s]));
  } else {
    const { staff } = await getStaffDirectoryMeta();
    staffMap = new Map(staff.map((s) => [s.email, s]));
    fromBatch.forEach((s) => {
      staffMap.set(s.email, {
        email: s.email,
        displayName: s.displayName || staffMap.get(s.email)?.displayName || "",
        role: s.role,
      });
    });
    // 本批若把某人改成學生，自教師目錄移除
    people
      .filter((r) => r.role === "student")
      .forEach((r) => staffMap.delete(normalizeEmail(r.email)));
  }
  await saveStaffDirectoryMeta([...staffMap.values()]);

  const classNames = new Set();
  people
    .filter((r) => r.role === "student")
    .forEach((r) => {
      const cn = String(r.className || "").trim();
      if (/^\d{3}$/.test(cn)) classNames.add(cn);
    });

  const { classes: index } = await getClassIndexMeta();
  const indexMap = new Map(index.map((c) => [c.className, c]));
  for (const cn of classNames) {
    if (!indexMap.has(cn)) indexMap.set(cn, { className: cn, studentCount: 0 });
  }
  await saveClassIndexMeta([...indexMap.values()]);

  const { classes } = await getClassAssignmentsMeta();
  const next = { ...(classes || {}) };
  for (const cn of classNames) {
    if (!next[cn]) {
      next[cn] = {
        className: cn,
        homeroomTeacherEmail: "",
        homeroomTeacherName: "",
        counselorTeacherEmail: "",
        counselorTeacherName: "",
      };
    }
  }
  await saveClassAssignmentsMeta(next);
  return { staffCount: staffMap.size, classCount: indexMap.size };
}

/** 單班學生：依 className 查詢，禁止為此改掃全校 */
export async function listStudentsByClass(className, { max = 80 } = {}) {
  const { db } = getFirebase();
  const cn = String(className || "").trim();
  if (!/^\d{3}$/.test(cn)) return [];
  const q = query(collection(db, "roster"), where("className", "==", cn), limit(max));
  const snap = await getDocs(q);
  const rows = [];
  snap.forEach((d) => {
    if (isMetaRosterId(d.id)) return;
    const data = d.data();
    if (data.role && data.role !== "student") return;
    rows.push({ id: d.id, ...data });
  });
  rows.sort((a, b) => {
    const sa = Number(a.seatNo) || 0;
    const sb = Number(b.seatNo) || 0;
    if (sa !== sb) return sa - sb;
    return String(a.displayName || "").localeCompare(String(b.displayName || ""), "zh-Hant");
  });
  return rows;
}

/** 某教師的個人課諮覆寫學生（非整班預設） */
export async function listStudentsByCounselor(teacherEmail, { max = 100 } = {}) {
  const { db } = getFirebase();
  const email = normalizeEmail(teacherEmail);
  if (!email) return [];
  const q = query(
    collection(db, "roster"),
    where("counselorTeacherEmail", "==", email),
    limit(max)
  );
  const snap = await getDocs(q);
  const rows = [];
  snap.forEach((d) => {
    if (isMetaRosterId(d.id)) return;
    rows.push({ id: d.id, ...d.data() });
  });
  return rows;
}

export async function upsertRosterEntry(entry, { touchMeta = true } = {}) {
  const { db } = getFirebase();
  const id = normalizeEmail(entry.email);
  if (!id || isMetaRosterId(id)) {
    throw new Error("無效的名冊電子郵件。");
  }
  const body = {
    email: id,
    role: entry.role || "student",
    className: entry.className || "",
    seatNo: entry.seatNo || "",
    cohort: entry.cohort || "",
    studentNo: entry.studentNo || "",
    displayName: entry.displayName || "",
    updatedAt: serverTimestamp(),
  };
  // 僅在明確傳入時更新個人課諮指定，避免一般名冊儲存蓋掉既有指派
  if (Object.prototype.hasOwnProperty.call(entry, "counselorTeacherEmail")) {
    body.counselorTeacherEmail = normalizeEmail(entry.counselorTeacherEmail) || "";
  }
  await setDoc(doc(db, "roster", id), body, { merge: true });

  if (touchMeta) {
    // 單筆儲存：輕量更新目錄／班級索引（各 1 讀 + 1 寫），避免之後為了下拉而掃全校
    if (body.role === "teacher" || body.role === "admin") {
      const { staff } = await getStaffDirectoryMeta();
      const next = staff.filter((s) => s.email !== id);
      next.push({ email: id, displayName: body.displayName, role: body.role });
      await saveStaffDirectoryMeta(next);
    }
    if (body.role === "student" && /^\d{3}$/.test(body.className)) {
      const { classes: assign } = await getClassAssignmentsMeta();
      if (!assign[body.className]) {
        assign[body.className] = {
          className: body.className,
          homeroomTeacherEmail: "",
          homeroomTeacherName: "",
          counselorTeacherEmail: "",
          counselorTeacherName: "",
        };
        await saveClassAssignmentsMeta(assign);
      }
      const { classes: index } = await getClassIndexMeta();
      if (!index.some((c) => c.className === body.className)) {
        index.push({ className: body.className, studentCount: 0 });
        await saveClassIndexMeta(index);
      }
    }
  }
}

/** 只寫入個人課程諮詢教師，不改動其他名冊欄位 */
export async function patchRosterCounselor(
  studentEmail,
  counselorTeacherEmail,
  counselorTeacherName = ""
) {
  const { db } = getFirebase();
  const id = normalizeEmail(studentEmail);
  if (!id) throw new Error("缺少學生電子郵件。");
  const counselor = normalizeEmail(counselorTeacherEmail) || "";
  await setDoc(
    doc(db, "roster", id),
    {
      email: id,
      counselorTeacherEmail: counselor,
      counselorTeacherName: counselor ? String(counselorTeacherName || "").trim() : "",
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

/**
 * @deprecated 全集合讀取，極度耗用免費額度。新程式碼禁止呼叫；見 AGENTS.md。
 * 僅供名冊管理頁在使用者明確按下「讀取資料」時暫時使用。
 */
export async function listRoster() {
  console.warn(
    "[quota] listRoster() 會讀取整份 roster，請改用 meta／依班查詢（見 AGENTS.md）。"
  );
  const { db } = getFirebase();
  const snap = await getDocs(collection(db, "roster"));
  const rows = [];
  snap.forEach((d) => {
    if (isMetaRosterId(d.id)) return;
    rows.push({ id: d.id, ...d.data() });
  });
  rows.sort((a, b) => {
    const c = String(a.className || "").localeCompare(String(b.className || ""), "zh-Hant");
    if (c !== 0) return c;
    const sa = Number(a.seatNo) || String(a.seatNo || "");
    const sb = Number(b.seatNo) || String(b.seatNo || "");
    if (sa !== sb) return sa < sb ? -1 : 1;
    return String(a.email).localeCompare(String(b.email));
  });
  return rows;
}

export async function deleteRosterEntry(email) {
  const { db } = getFirebase();
  const id = normalizeEmail(email);
  if (!id || isMetaRosterId(id)) return;
  await deleteDoc(doc(db, "roster", id));
  const { staff } = await getStaffDirectoryMeta();
  const next = staff.filter((s) => s.email !== id);
  if (next.length !== staff.length) await saveStaffDirectoryMeta(next);
}

function normalizeClassList(values) {
  return [
    ...new Set(
      (Array.isArray(values) ? values : [])
        .map((v) => String(v || "").trim())
        .filter((v) => /^\d{3}$/.test(v))
    ),
  ].sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }));
}

/** 將 meta.classes map 轉成陣列列 */
export function classAssignmentsToRows(classesMap) {
  return Object.keys(classesMap || {})
    .filter((cn) => /^\d{3}$/.test(cn))
    .sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }))
    .map((cn) => {
      const row = classesMap[cn] || {};
      return {
        id: cn,
        className: cn,
        homeroomTeacherEmail: normalizeEmail(row.homeroomTeacherEmail) || "",
        homeroomTeacherName: String(row.homeroomTeacherName || "").trim(),
        counselorTeacherEmail: normalizeEmail(row.counselorTeacherEmail) || "",
        counselorTeacherName: String(row.counselorTeacherName || "").trim(),
      };
    });
}

/** @deprecated 請改用 getClassAssignmentsMeta + classAssignmentsToRows */
export function buildClassAssignmentsFromRoster(rosterRows) {
  console.warn("[quota] buildClassAssignmentsFromRoster 為遺留路徑，請改讀 meta。");
  const byClass = new Map();
  (rosterRows || [])
    .filter((r) => r.role === "teacher" || r.role === "admin")
    .forEach((t) => {
      const email = normalizeEmail(t.email);
      const name = String(t.displayName || "").trim();
      normalizeClassList(t.homeroomClasses).forEach((cn) => {
        const row = byClass.get(cn) || { id: cn, className: cn };
        row.homeroomTeacherEmail = email;
        row.homeroomTeacherName = name || email;
        byClass.set(cn, row);
      });
      normalizeClassList(t.counselorClasses).forEach((cn) => {
        const row = byClass.get(cn) || { id: cn, className: cn };
        row.counselorTeacherEmail = email;
        row.counselorTeacherName = name || email;
        byClass.set(cn, row);
      });
    });
  return [...byClass.values()].sort((a, b) =>
    String(a.className).localeCompare(String(b.className), "zh-Hant", { numeric: true })
  );
}

export async function listClassAssignments() {
  const { classes } = await getClassAssignmentsMeta();
  return classAssignmentsToRows(classes);
}

async function patchTeacherClassLists(teacherEmail, lists) {
  const { db } = getFirebase();
  const id = normalizeEmail(teacherEmail);
  if (!id) return;
  const body = { email: id, updatedAt: serverTimestamp() };
  if (Object.prototype.hasOwnProperty.call(lists, "homeroomClasses")) {
    body.homeroomClasses = normalizeClassList(lists.homeroomClasses);
  }
  if (Object.prototype.hasOwnProperty.call(lists, "counselorClasses")) {
    body.counselorClasses = normalizeClassList(lists.counselorClasses);
  }
  await setDoc(doc(db, "roster", id), body, { merge: true });
}

async function patchStudentClassDefaults(studentEmail, fields) {
  const { db } = getFirebase();
  const id = normalizeEmail(studentEmail);
  if (!id) return;
  await setDoc(
    doc(db, "roster", id),
    {
      email: id,
      ...fields,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

/**
 * 以信箱或姓名解析教師（只靠 staff meta，不掃全校）。
 * @returns {{ email: string, displayName: string, role: string }}
 */
export function resolveStaffRef(token, staffList) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const staff = staffList || [];
  if (raw.includes("@")) {
    const email = normalizeEmail(raw);
    const hit = staff.find((s) => normalizeEmail(s.email) === email);
    if (!hit) {
      throw new Error(`教師目錄找不到信箱：${raw}`);
    }
    return {
      email: normalizeEmail(hit.email),
      displayName: String(hit.displayName || hit.email).trim(),
      role: hit.role || "teacher",
    };
  }
  const name = raw.toLowerCase();
  const hits = staff.filter(
    (s) => String(s.displayName || "").trim().toLowerCase() === name
  );
  if (hits.length === 1) {
    return {
      email: normalizeEmail(hits[0].email),
      displayName: String(hits[0].displayName || hits[0].email).trim(),
      role: hits[0].role || "teacher",
    };
  }
  if (hits.length === 0) {
    // 寬鬆：姓名包含（僅當唯一命中）
    const soft = staff.filter((s) =>
      String(s.displayName || "").toLowerCase().includes(name)
    );
    if (soft.length === 1) {
      return {
        email: normalizeEmail(soft[0].email),
        displayName: String(soft[0].displayName || soft[0].email).trim(),
        role: soft[0].role || "teacher",
      };
    }
    if (soft.length > 1) {
      throw new Error(`教師姓名「${raw}」對應到多位，請改填電子郵件。`);
    }
    throw new Error(`教師目錄找不到姓名：${raw}`);
  }
  throw new Error(`教師姓名「${raw}」對應到多位，請改填電子郵件。`);
}

/** 解析三欄批次列：班級, 導師, 課程諮詢教師 */
export function parseClassAssignmentBatchLine(line) {
  const parts = String(line || "")
    .split(/[,，\t]/)
    .map((s) => s.trim().replace(/^"|"$/g, ""));
  if (parts.length < 3) return null;
  const [className, homeroomToken, counselorToken] = parts;
  return {
    className: String(className || "").trim(),
    homeroomToken: String(homeroomToken || "").trim(),
    counselorToken: String(counselorToken || "").trim(),
  };
}

export function isClassAssignmentBatchHeader(line) {
  const head = String(line || "")
    .split(/[,，\t]/)[0]
    .trim()
    .toLowerCase();
  return ["班級", "class", "classname", "班別"].includes(head);
}

/**
 * 批次套用班級導師／課諮（不需先讀全校名冊）。
 * 讀取：staff meta + class meta 各 1 次；再只讀檔案內班級的學生與受影響教師。
 * 寫入完成後回傳核對列（含該班學生數）。
 */
export async function batchApplyClassAssignments(rawLines, { syncStudents = true, onProgress } = {}) {
  const lines = (rawLines || [])
    .map((l) => String(l || "").trim())
    .filter(Boolean)
    .filter((l) => !isClassAssignmentBatchHeader(l));

  if (!lines.length) {
    throw new Error("沒有可匯入的資料列。格式：班級,導師,課程諮詢教師");
  }

  const report = (msg) => {
    if (typeof onProgress === "function") onProgress(msg);
  };

  report("讀取教師目錄與班級指派索引…");
  const [{ staff }, { classes }] = await Promise.all([
    getStaffDirectoryMeta(),
    getClassAssignmentsMeta(),
  ]);
  if (!staff.length) {
    throw new Error(
      "教師目錄是空的。請先在名冊管理匯入／儲存教師（會建立索引），無需讀取全校名冊。"
    );
  }

  const parsed = [];
  const errors = [];
  lines.forEach((line, idx) => {
    const row = parseClassAssignmentBatchLine(line);
    if (!row) {
      errors.push(`第 ${idx + 1} 行欄位不足：${line}`);
      return;
    }
    if (!/^\d{3}$/.test(row.className)) {
      errors.push(`第 ${idx + 1} 行班級須為三碼數字：${row.className || "（空）"}`);
      return;
    }
    try {
      const homeroom = row.homeroomToken ? resolveStaffRef(row.homeroomToken, staff) : null;
      const counselor = row.counselorToken ? resolveStaffRef(row.counselorToken, staff) : null;
      parsed.push({
        className: row.className,
        homeroomToken: row.homeroomToken,
        counselorToken: row.counselorToken,
        homeroom,
        counselor,
      });
    } catch (e) {
      errors.push(`第 ${idx + 1} 行（${row.className}）：${e.message || e}`);
    }
  });

  if (!parsed.length) {
    throw new Error(`沒有成功解析任何列。\n${errors.slice(0, 8).join("\n")}`);
  }

  // 先在記憶體套用，再一次寫入 meta
  const prevByClass = {};
  const touchedTeachers = new Set();
  for (const row of parsed) {
    const current = classes[row.className] || {};
    prevByClass[row.className] = {
      homeroomTeacherEmail: normalizeEmail(current.homeroomTeacherEmail) || "",
      counselorTeacherEmail: normalizeEmail(current.counselorTeacherEmail) || "",
    };
    if (prevByClass[row.className].homeroomTeacherEmail) {
      touchedTeachers.add(prevByClass[row.className].homeroomTeacherEmail);
    }
    if (prevByClass[row.className].counselorTeacherEmail) {
      touchedTeachers.add(prevByClass[row.className].counselorTeacherEmail);
    }
    const nextHomeroom = row.homeroom?.email || "";
    const nextCounselor = row.counselor?.email || "";
    if (nextHomeroom) touchedTeachers.add(nextHomeroom);
    if (nextCounselor) touchedTeachers.add(nextCounselor);
    classes[row.className] = {
      className: row.className,
      homeroomTeacherEmail: nextHomeroom,
      homeroomTeacherName: row.homeroom?.displayName || "",
      counselorTeacherEmail: nextCounselor,
      counselorTeacherName: row.counselor?.displayName || "",
    };
  }

  report(`寫入班級指派索引（${parsed.length} 班）…`);
  await saveClassAssignmentsMeta(classes);

  // 合併班級索引鍵（不掃全校）
  const { classes: index } = await getClassIndexMeta();
  const indexMap = new Map(index.map((c) => [c.className, c]));
  for (const row of parsed) {
    if (!indexMap.has(row.className)) {
      indexMap.set(row.className, { className: row.className, studentCount: 0 });
    }
  }
  await saveClassIndexMeta([...indexMap.values()]);

  // 只更新受影響教師的班級清單
  report(`更新受影響教師清單（${touchedTeachers.size} 人）…`);
  for (const email of touchedTeachers) {
    const t = await getRosterEntry(email);
    let homeroomClasses = normalizeClassList(t?.homeroomClasses);
    let counselorClasses = normalizeClassList(t?.counselorClasses);
    for (const row of parsed) {
      const cn = row.className;
      homeroomClasses = homeroomClasses.filter((c) => c !== cn);
      counselorClasses = counselorClasses.filter((c) => c !== cn);
      if (classes[cn]?.homeroomTeacherEmail === email) {
        homeroomClasses = normalizeClassList([...homeroomClasses, cn]);
      }
      if (classes[cn]?.counselorTeacherEmail === email) {
        counselorClasses = normalizeClassList([...counselorClasses, cn]);
      }
    }
    await patchTeacherClassLists(email, { homeroomClasses, counselorClasses });
  }

  const verification = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const row = parsed[i];
    const saved = classes[row.className];
    report(`核對 ${row.className}（${i + 1}/${parsed.length}）…`);
    let students = [];
    let synced = 0;
    if (syncStudents) {
      students = await listStudentsByClass(row.className);
      for (const s of students) {
        await patchStudentClassDefaults(s.email, {
          homeroomTeacherEmail: saved.homeroomTeacherEmail,
          homeroomTeacherName: saved.homeroomTeacherName,
          classCounselorTeacherEmail: saved.counselorTeacherEmail,
          classCounselorTeacherName: saved.counselorTeacherName,
        });
        synced += 1;
      }
      const hit = indexMap.get(row.className);
      if (hit) hit.studentCount = students.length;
    }
    verification.push({
      className: row.className,
      inputHomeroom: row.homeroomToken,
      inputCounselor: row.counselorToken,
      homeroomTeacherEmail: saved.homeroomTeacherEmail,
      homeroomTeacherName: saved.homeroomTeacherName,
      counselorTeacherEmail: saved.counselorTeacherEmail,
      counselorTeacherName: saved.counselorTeacherName,
      studentCount: students.length,
      studentsSynced: synced,
      sampleStudents: students.slice(0, 5).map((s) => ({
        displayName: s.displayName || s.email,
        seatNo: s.seatNo || "",
        email: s.email,
      })),
    });
  }

  if (syncStudents) {
    await saveClassIndexMeta([...indexMap.values()]);
  }

  return {
    applied: parsed.length,
    errors,
    verification,
    classRows: classAssignmentsToRows(classes),
    staff,
  };
}

/**
 * 整班指定：1 次讀 meta + 更新 meta + 只讀寫該班學生與相關教師（不掃全校）。
 */
export async function upsertClassAssignment(entry) {
  const className = String(entry.className || "").trim();
  if (!/^\d{3}$/.test(className)) {
    throw new Error("班級代碼須為三碼數字（例：101）。");
  }

  const { classes } = await getClassAssignmentsMeta();
  const current = classes[className] || {};

  const nextHomeroom = Object.prototype.hasOwnProperty.call(entry, "homeroomTeacherEmail")
    ? normalizeEmail(entry.homeroomTeacherEmail) || ""
    : normalizeEmail(current.homeroomTeacherEmail) || "";
  const nextHomeroomName = Object.prototype.hasOwnProperty.call(entry, "homeroomTeacherEmail")
    ? nextHomeroom
      ? String(entry.homeroomTeacherName || "").trim()
      : ""
    : String(current.homeroomTeacherName || "").trim();

  const nextCounselor = Object.prototype.hasOwnProperty.call(entry, "counselorTeacherEmail")
    ? normalizeEmail(entry.counselorTeacherEmail) || ""
    : normalizeEmail(current.counselorTeacherEmail) || "";
  const nextCounselorName = Object.prototype.hasOwnProperty.call(entry, "counselorTeacherEmail")
    ? nextCounselor
      ? String(entry.counselorTeacherName || "").trim()
      : ""
    : String(current.counselorTeacherName || "").trim();

  const prevHomeroom = normalizeEmail(current.homeroomTeacherEmail) || "";
  const prevCounselor = normalizeEmail(current.counselorTeacherEmail) || "";

  // 只更新受影響的教師文件（最多約 4 次 get + set），不掃全校教師
  const touchTeacher = async (email, { addHomeroom, removeHomeroom, addCounselor, removeCounselor }) => {
    if (!email) return;
    const t = await getRosterEntry(email);
    let homeroomClasses = normalizeClassList(t?.homeroomClasses);
    let counselorClasses = normalizeClassList(t?.counselorClasses);
    if (removeHomeroom) homeroomClasses = homeroomClasses.filter((c) => c !== className);
    if (removeCounselor) counselorClasses = counselorClasses.filter((c) => c !== className);
    if (addHomeroom) homeroomClasses = normalizeClassList([...homeroomClasses, className]);
    if (addCounselor) counselorClasses = normalizeClassList([...counselorClasses, className]);
    await patchTeacherClassLists(email, { homeroomClasses, counselorClasses });
  };

  if (prevHomeroom && prevHomeroom !== nextHomeroom) {
    await touchTeacher(prevHomeroom, { removeHomeroom: true });
  }
  if (nextHomeroom && prevHomeroom !== nextHomeroom) {
    await touchTeacher(nextHomeroom, { addHomeroom: true });
  }
  if (prevCounselor && prevCounselor !== nextCounselor) {
    await touchTeacher(prevCounselor, { removeCounselor: true });
  }
  if (nextCounselor && prevCounselor !== nextCounselor) {
    await touchTeacher(nextCounselor, { addCounselor: true });
  }

  classes[className] = {
    className,
    homeroomTeacherEmail: nextHomeroom,
    homeroomTeacherName: nextHomeroomName,
    counselorTeacherEmail: nextCounselor,
    counselorTeacherName: nextCounselorName,
  };
  await saveClassAssignmentsMeta(classes);

  const students = await listStudentsByClass(className);
  for (const s of students) {
    await patchStudentClassDefaults(s.email, {
      homeroomTeacherEmail: nextHomeroom,
      homeroomTeacherName: nextHomeroomName,
      classCounselorTeacherEmail: nextCounselor,
      classCounselorTeacherName: nextCounselorName,
    });
  }

  return classes[className];
}

export async function deleteClassAssignment(className) {
  return upsertClassAssignment({
    className,
    homeroomTeacherEmail: "",
    homeroomTeacherName: "",
    counselorTeacherEmail: "",
    counselorTeacherName: "",
  });
}

/** 單一學生指定／清除課程諮詢教師 */
export async function setStudentCounselor(
  studentEmail,
  counselorTeacherEmail,
  counselorTeacherName = ""
) {
  await patchRosterCounselor(
    studentEmail,
    counselorTeacherEmail || "",
    counselorTeacherName || ""
  );
}

/**
 * 將整班學生的個人課諮指定設為同一位教師（只 query 該班）。
 */
export async function assignCounselorToClassStudents(
  className,
  counselorTeacherEmail,
  { overwriteIndividual = true, students = null, counselorTeacherName = "" } = {}
) {
  const targetClass = String(className || "").trim();
  const counselor = normalizeEmail(counselorTeacherEmail) || "";
  const list = students || (await listStudentsByClass(targetClass));
  let updated = 0;
  let skipped = 0;
  for (const s of list) {
    const existing = normalizeEmail(s.counselorTeacherEmail);
    if (!overwriteIndividual && existing) {
      skipped += 1;
      continue;
    }
    if (
      existing === counselor &&
      String(s.counselorTeacherName || "") === String(counselorTeacherName || "")
    ) {
      skipped += 1;
      continue;
    }
    await setStudentCounselor(s.email, counselor, counselorTeacherName);
    updated += 1;
  }
  return { total: list.length, updated, skipped };
}

export function classAssignmentMap(classRows) {
  const map = new Map();
  (classRows || []).forEach((row) => {
    const key = String(row.className || row.id || "").trim();
    if (key) map.set(key, row);
  });
  return map;
}

export function teacherDirectory(staffList) {
  const map = new Map();
  (staffList || []).forEach((r) => {
    const email = normalizeEmail(r.email);
    if (!email) return;
    map.set(email, {
      email,
      displayName: r.displayName || email,
      role: r.role || "teacher",
    });
  });
  return map;
}

/** 解析學生實際導師／課諮：個人指定優先於整班預設 */
export function resolveStudentTeachers(student, classMap) {
  const className = String(student?.className || "").trim();
  const classRow = classMap?.get?.(className) || null;
  const homeroomTeacherEmail =
    normalizeEmail(student?.homeroomTeacherEmail) ||
    normalizeEmail(classRow?.homeroomTeacherEmail);
  const homeroomTeacherName =
    String(student?.homeroomTeacherName || "").trim() ||
    String(classRow?.homeroomTeacherName || "").trim();
  const classCounselor =
    normalizeEmail(student?.classCounselorTeacherEmail) ||
    normalizeEmail(classRow?.counselorTeacherEmail);
  const classCounselorName =
    String(student?.classCounselorTeacherName || "").trim() ||
    String(classRow?.counselorTeacherName || "").trim();
  const personalCounselor = normalizeEmail(student?.counselorTeacherEmail);
  const counselorSource = personalCounselor ? "student" : classCounselor ? "class" : "";
  return {
    className,
    homeroomTeacherEmail,
    homeroomTeacherName,
    counselorTeacherEmail: personalCounselor || classCounselor,
    counselorTeacherName: personalCounselor
      ? String(student?.counselorTeacherName || "").trim()
      : classCounselorName,
    counselorSource,
  };
}

export async function getClassAssignment(className) {
  const id = String(className || "").trim();
  if (!id) return null;
  const { classes } = await getClassAssignmentsMeta();
  if (!classes[id]) return null;
  return classAssignmentsToRows({ [id]: classes[id] })[0];
}

/**
 * 教師責任彙整：只靠 meta + 該教師文件 + 個人覆寫 query（不掃全校）。
 */
export async function loadTeacherCharge(teacherEmail) {
  const email = normalizeEmail(teacherEmail);
  const [{ classes }, teacher, personalStudents] = await Promise.all([
    getClassAssignmentsMeta(),
    getRosterEntry(email),
    listStudentsByCounselor(email),
  ]);
  const rows = classAssignmentsToRows(classes);
  const homeroomClasses = rows
    .filter((c) => normalizeEmail(c.homeroomTeacherEmail) === email)
    .map((c) => c.className);
  const counselorClasses = rows
    .filter((c) => normalizeEmail(c.counselorTeacherEmail) === email)
    .map((c) => c.className);

  const classMap = classAssignmentMap(rows);
  const counselorStudents = [];
  const seen = new Set();

  // 整班預設責任班：逐班 query（班級數通常很少）
  for (const cn of counselorClasses) {
    const students = await listStudentsByClass(cn);
    students.forEach((s) => {
      const resolved = resolveStudentTeachers(s, classMap);
      if (resolved.counselorTeacherEmail !== email) return;
      const key = normalizeEmail(s.email);
      if (seen.has(key)) return;
      seen.add(key);
      counselorStudents.push({
        email: key,
        displayName: s.displayName || s.email,
        className: resolved.className,
        seatNo: s.seatNo || "",
        source: resolved.counselorSource,
      });
    });
  }

  personalStudents.forEach((s) => {
    const key = normalizeEmail(s.email);
    if (seen.has(key)) return;
    seen.add(key);
    counselorStudents.push({
      email: key,
      displayName: s.displayName || s.email,
      className: String(s.className || "").trim(),
      seatNo: s.seatNo || "",
      source: "student",
    });
  });

  counselorStudents.sort((a, b) => {
    const c = String(a.className).localeCompare(String(b.className), "zh-Hant", { numeric: true });
    if (c !== 0) return c;
    return String(a.displayName).localeCompare(String(b.displayName), "zh-Hant");
  });

  return {
    teacher,
    homeroomClasses,
    counselorClasses,
    counselorStudents,
  };
}

/** @deprecated 請改用 loadTeacherCharge */
export function resolveTeacherCharge(teacherEmail, rosterRows, classRows) {
  const email = normalizeEmail(teacherEmail);
  const classMap = classAssignmentMap(classRows);
  const homeroomClasses = [];
  const counselorClasses = [];
  (classRows || []).forEach((c) => {
    const cn = String(c.className || c.id || "").trim();
    if (!cn) return;
    if (normalizeEmail(c.homeroomTeacherEmail) === email) homeroomClasses.push(cn);
    if (normalizeEmail(c.counselorTeacherEmail) === email) counselorClasses.push(cn);
  });
  const counselorStudents = [];
  (rosterRows || [])
    .filter((r) => r.role === "student")
    .forEach((s) => {
      const resolved = resolveStudentTeachers(s, classMap);
      if (resolved.counselorTeacherEmail !== email) return;
      counselorStudents.push({
        email: normalizeEmail(s.email),
        displayName: s.displayName || s.email,
        className: resolved.className,
        seatNo: s.seatNo || "",
        source: resolved.counselorSource,
      });
    });
  return { homeroomClasses, counselorClasses, counselorStudents };
}

export { CHECKPOINTS };
