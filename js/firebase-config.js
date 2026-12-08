/**
 * Firebase Web 設定（前端可見；真正保護靠 Auth 網域限制 + Firestore Rules）
 */
export const firebaseConfig = {
  apiKey: "AIzaSyAL2ggvwND_BUyvINThRSdTaOci785HYXQ",
  authDomain: "hlgscourse-60bb4.firebaseapp.com",
  projectId: "hlgscourse-60bb4",
  storageBucket: "hlgscourse-60bb4.firebasestorage.app",
  messagingSenderId: "922752305350",
  appId: "1:922752305350:web:178be44c339b11dd7fafc7",
  measurementId: "G-B7CB5PVL5V",
};

/** 允許登入的 Google 信箱網域（小寫；含學生 stu 網域） */
export const allowedEmailDomains = [
  "gms.hlgs.hlc.edu.tw",
  "stu.hlgs.hlc.edu.tw",
  "hlgs.hlc.edu.tw",
];

/** 尚無名冊時可自動成為 admin 的 email */
export const bootstrapAdminEmails = ["course@gms.hlgs.hlc.edu.tw"];
