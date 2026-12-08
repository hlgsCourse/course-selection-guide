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
  let displayName = user.displayName || "";

  if (roster) {
    role = roster.role || "student";
    className = roster.className || "";
    seatNo = roster.seatNo || "";
    cohort = roster.cohort || "";
    studentNo = roster.studentNo || "";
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
  await setDoc(
    doc(db, "roster", id),
    {
      email: id,
      role: entry.role || "student",
      className: entry.className || "",
      seatNo: entry.seatNo || "",
      cohort: entry.cohort || "",
      studentNo: entry.studentNo || "",
      displayName: entry.displayName || "",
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

export { CHECKPOINTS };
