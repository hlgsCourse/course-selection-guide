/**
 * 複製本檔為 firebase-config.js，填入 Firebase 專案設定。
 * 在 Firebase Console → 專案設定 → 您的應用程式 → SDK 設定／設定
 *
 * 建議：獨立 Spark 專案，不要和已開 App Hosting／Blaze 的專案混用。
 */
export const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
};

/** 允許登入的 Google 信箱網域（小寫）。空陣列 = 不限制網域（僅開發用）。 */
export const allowedEmailDomains = [
  "gms.hlgs.hlc.edu.tw",
  "stu.hlgs.hlc.edu.tw",
  "hlgs.hlc.edu.tw",
];

/**
 * 首次尚無名冊時，這些 email 可自動成為 admin（小寫）。
 * 上線後請改成實際管理員，並以 roster 為主。
 */
export const bootstrapAdminEmails = ["course@gms.hlgs.hlc.edu.tw"];
