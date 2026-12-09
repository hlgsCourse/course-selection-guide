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

export async function upsertRosterEntry(entry) {
  const { db } = getFirebase();
  const id = normalizeEmail(entry.email);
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

export async function listRoster() {
  const { db } = getFirebase();
  const snap = await getDocs(collection(db, "roster"));
  const rows = [];
  snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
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
  await deleteDoc(doc(db, "roster", normalizeEmail(email)));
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

/**
 * 由名冊推導各班導師／課諮（寫在學生與教師 roster 欄位，不依賴 classes 集合）。
 * 可傳入已載入的 rosterRows，避免重複讀取。
 */
export function buildClassAssignmentsFromRoster(rosterRows) {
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

  // 學生身上的整班欄位作為補強（教師陣列缺漏時仍能顯示）
  (rosterRows || [])
    .filter((r) => r.role === "student" && /^\d{3}$/.test(String(r.className || "").trim()))
    .forEach((s) => {
      const cn = String(s.className).trim();
      const row = byClass.get(cn) || { id: cn, className: cn };
      if (!row.homeroomTeacherEmail && s.homeroomTeacherEmail) {
        row.homeroomTeacherEmail = normalizeEmail(s.homeroomTeacherEmail);
        row.homeroomTeacherName = String(s.homeroomTeacherName || "").trim();
      }
      if (!row.counselorTeacherEmail && s.classCounselorTeacherEmail) {
        row.counselorTeacherEmail = normalizeEmail(s.classCounselorTeacherEmail);
        row.counselorTeacherName = String(s.classCounselorTeacherName || "").trim();
      }
      byClass.set(cn, row);
    });

  return [...byClass.values()].sort((a, b) =>
    String(a.className).localeCompare(String(b.className), "zh-Hant", { numeric: true })
  );
}

/** 班級層級指派列表（僅讀 roster，相容現行 Firestore 規則） */
export async function listClassAssignments(rosterRows = null) {
  const rows = rosterRows || (await listRoster());
  return buildClassAssignmentsFromRoster(rows);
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
 * 整班指定導師／課諮：更新教師的班級清單，並同步寫入該班學生的整班預設欄位。
 */
export async function upsertClassAssignment(entry, { rosterRows = null } = {}) {
  const className = String(entry.className || "").trim();
  if (!/^\d{3}$/.test(className)) {
    throw new Error("班級代碼須為三碼數字（例：101）。");
  }

  const rows = rosterRows || (await listRoster());
  const current = buildClassAssignmentsFromRoster(rows).find((r) => r.className === className) || {};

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

  const staff = rows.filter((r) => r.role === "teacher" || r.role === "admin");

  // 重建每位教師的班級清單（同一班只保留一位導師／課諮）
  for (const t of staff) {
    const email = normalizeEmail(t.email);
    let homeroomClasses = normalizeClassList(t.homeroomClasses).filter((c) => c !== className);
    let counselorClasses = normalizeClassList(t.counselorClasses).filter((c) => c !== className);
    if (nextHomeroom && email === nextHomeroom) homeroomClasses.push(className);
    if (nextCounselor && email === nextCounselor) counselorClasses.push(className);

    const beforeH = normalizeClassList(t.homeroomClasses).join(",");
    const beforeC = normalizeClassList(t.counselorClasses).join(",");
    const afterH = normalizeClassList(homeroomClasses).join(",");
    const afterC = normalizeClassList(counselorClasses).join(",");
    if (beforeH !== afterH || beforeC !== afterC) {
      await patchTeacherClassLists(email, {
        homeroomClasses,
        counselorClasses,
      });
    }
  }

  // 若指定的教師尚不在名冊（少見），仍寫入其班級清單
  const staffEmails = new Set(staff.map((t) => normalizeEmail(t.email)));
  if (nextHomeroom && !staffEmails.has(nextHomeroom)) {
    await patchTeacherClassLists(nextHomeroom, {
      homeroomClasses: [className],
      counselorClasses: [],
    });
  }
  if (nextCounselor && !staffEmails.has(nextCounselor) && nextCounselor !== nextHomeroom) {
    await patchTeacherClassLists(nextCounselor, {
      counselorClasses: [className],
    });
  }

  const students = rows.filter(
    (r) => r.role === "student" && String(r.className || "").trim() === className
  );
  for (const s of students) {
    await patchStudentClassDefaults(s.email, {
      homeroomTeacherEmail: nextHomeroom,
      homeroomTeacherName: nextHomeroomName,
      classCounselorTeacherEmail: nextCounselor,
      classCounselorTeacherName: nextCounselorName,
    });
  }

  return {
    className,
    homeroomTeacherEmail: nextHomeroom,
    homeroomTeacherName: nextHomeroomName,
    counselorTeacherEmail: nextCounselor,
    counselorTeacherName: nextCounselorName,
  };
}

export async function deleteClassAssignment(className, options = {}) {
  await upsertClassAssignment(
    {
      className,
      homeroomTeacherEmail: "",
      homeroomTeacherName: "",
      counselorTeacherEmail: "",
      counselorTeacherName: "",
    },
    options
  );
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
 * 將整班學生的個人課諮指定設為同一位教師。
 * overwriteIndividual=false 時，僅填補尚未個人指定的學生。
 */
export async function assignCounselorToClassStudents(
  className,
  counselorTeacherEmail,
  { overwriteIndividual = true, rosterRows = null, counselorTeacherName = "" } = {}
) {
  const rows = rosterRows || (await listRoster());
  const targetClass = String(className || "").trim();
  const counselor = normalizeEmail(counselorTeacherEmail) || "";
  const students = rows.filter(
    (r) => r.role === "student" && String(r.className || "").trim() === targetClass
  );
  let updated = 0;
  let skipped = 0;
  for (const s of students) {
    const existing = normalizeEmail(s.counselorTeacherEmail);
    if (!overwriteIndividual && existing) {
      skipped += 1;
      continue;
    }
    if (existing === counselor && String(s.counselorTeacherName || "") === String(counselorTeacherName || "")) {
      skipped += 1;
      continue;
    }
    await setStudentCounselor(s.email, counselor, counselorTeacherName);
    updated += 1;
  }
  return { total: students.length, updated, skipped };
}

export function classAssignmentMap(classRows) {
  const map = new Map();
  (classRows || []).forEach((row) => {
    const key = String(row.className || row.id || "").trim();
    if (key) map.set(key, row);
  });
  return map;
}

export function teacherDirectory(rosterRows) {
  const map = new Map();
  (rosterRows || [])
    .filter((r) => r.role === "teacher" || r.role === "admin")
    .forEach((r) => {
      const email = normalizeEmail(r.email);
      if (!email) return;
      map.set(email, {
        email,
        displayName: r.displayName || email,
        role: r.role,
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

/** 由名冊推導單一班級指派（不再讀 classes 集合） */
export async function getClassAssignment(className, rosterRows = null) {
  const id = String(className || "").trim();
  if (!id) return null;
  const rows = buildClassAssignmentsFromRoster(rosterRows || (await listRoster()));
  return rows.find((r) => r.className === id) || null;
}

/** 依教師信箱彙整導師班級、責任班級、責任學生 */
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
  homeroomClasses.sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }));
  counselorClasses.sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }));
  counselorStudents.sort((a, b) => {
    const c = String(a.className).localeCompare(String(b.className), "zh-Hant", { numeric: true });
    if (c !== 0) return c;
    return String(a.displayName).localeCompare(String(b.displayName), "zh-Hant");
  });
  return { homeroomClasses, counselorClasses, counselorStudents };
}

export { CHECKPOINTS };
