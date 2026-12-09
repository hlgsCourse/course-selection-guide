# AGENTS.md

## Repository ownership

- This repository (`hlgsCourse/course-selection-guide`) is owned by the user (家誠).
- Treat the owner as the sole decision-maker for workflow and merge policy.

## Git workflow (mandatory)

- **Commit and push directly on `main`.** Do not create feature branches.
- Do not open pull requests for routine changes.
- Do not use `cursor/...` or any other branch naming template unless the owner explicitly asks for a branch.
- Prefer: edit → `git add` → `git commit` → `git push origin main`.

## Firestore 資料讀寫鐵律（最高優先，不可違反）

本專案使用 **Firebase 免費額度（Spark）**。每一次 `getDoc`／`getDocs`／query 回傳的**每一份文件都計一次讀取**。全校名冊一次載入會在數秒內耗盡當日讀取配額。以下為所有 Agent／開發者的**鐵律**，優先於方便實作與既有寫法。

### 絕對禁止

1. **禁止全校一次讀取**：不得對 `roster`／`profiles`／`progress` 等集合做無篩選的 `getDocs(collection(...))` 來「先載入全部再在前端篩選」。
2. **禁止為了下拉選單／統計／總覽而掃全集合**。
3. **禁止在登入、頁面載入、`watchAuth`、render 熱路徑自動拉取大批資料**；預設必須是**被動載入**（使用者按下「讀取資料」或展開某一班／某一人才讀）。
4. **禁止用 `Promise.all` 把多個全表讀取捆在一起**放大費用。
5. **禁止新增會誘發全表掃描的輔助功能**（例如「匯出全部」「一次核對全校」）除非改為分頁／分批且有明確配額預算。

### 必須採用的節省策略

1. **單文件 meta／索引優先（O(1) 讀取）**  
   將高頻總覽資料寫入 `roster` 底下的 meta 文件（沿用既有規則，無需新集合），例如：
   - `_meta_class_assignments`：各班導師／課諮
   - `_meta_staff_directory`：教師／管理員目錄（email、姓名、身分）
   - `_meta_class_index`：班級代碼與人數等摘要  
   總覽、下拉、統計應 **`getDoc` 這幾份 meta**，而不是掃名冊。

2. **目標查詢，勿掃表**  
   - 單一使用者：`getDoc(roster/{email})` / `getDoc(profiles/{uid})`  
   - 某一班學生：`where("className","==", classId)`（必要時再於客戶端濾 `role`）  
   - 某教師的個人責任學生：`where("counselorTeacherEmail","==", teacherEmail)`  
   查詢務必帶縮小組件的條件；能 `limit` 就 `limit`。

3. **反正規化（denormalize）換取少讀**  
   學生 profile／名冊上同步寫入導師、班級課諮、個人課諮等顯示用欄位，讓學生端**只讀自己的文件**即可顯示，不必再查教師或班級表。

4. **寫入時維護索引，讀取時不重算**  
   名冊新增／修改／批次匯入結束後，更新 meta（記憶體彙總後 **各 meta 只 setDoc 一次**）。禁止「每次顯示前重掃名冊重建索引」。

5. **分頁／分批／按需展開**  
   名冊管理、批改佇列、責任學生列表都必須分頁或「先選班級再載入」。預設每頁 ≤ 50；不得一次拉出全校。

6. **快取與重複讀取**  
   同一頁面同一工作階段內，已讀取的 meta／單班資料應复用記憶體快取；儲存成功後用本地 patch 或**只重讀變更相關的少數文件**，禁止動輒整表 reload。

7. **被動載入與流量提示**  
   管理頁維持「登入 ≠ 讀資料」。按鈕文案與狀態列應讓管理員知道：每一次讀取都在消耗免費額度。

8. **新功能設計檢查清單（實作前必答）**  
   - 最壞情況要讀幾份文件？  
   - 能否改成 1～3 次 `getDoc(meta)`？  
   - 能否改成「先選班／選人」再 query？  
   - 學生／教師登入熱路徑是否仍為 0～2 次讀取？  
   若無法回答或最壞情況 > 約 100 次讀取／操作，必須重新設計。

### 既有 API 約束

- `listRoster()`（全集合）視為**遺留危險 API**：僅可在「明確的管理維護＋使用者主動按下」且短期無法改寫的路徑使用；**新程式碼不得呼叫**。
- 新程式請用：`getRosterEntry`、`listStudentsByClass`、`listStaffFromMeta`、`getClassAssignmentsMeta`、`queryProgressPage` 等精準 API。
- 若必須暫時呼叫危險 API，須在程式旁註解理由、預估讀取量，並開待辦改掉。

### 實作衝突時

當「功能方便」與「節省讀取」衝突時，**一律以節省讀取勝出**。寧可多一步操作（先選班級再載入），不可偷懶一次載入全校。

## Notes

- Keep changes focused and reviewable.
- If a task truly cannot be done safely on `main`, ask the owner before branching.
