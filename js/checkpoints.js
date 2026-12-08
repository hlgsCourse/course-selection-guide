/** 第一版強制關卡（閱讀 + 作業）。後續可改由 Firestore checkpoints 集合覆寫。 */
export const CHECKPOINTS = [
  {
    id: "cp-radar-cohort",
    order: 1,
    chapter: "radar",
    type: "reading",
    title: "卷首：確認自己的入學屆別與當學期重點",
    description: "閱讀選課速查雷達後，勾選已確認自己的屆別（115 高一／114 高二／113 高三）。",
    requiresReview: false,
  },
  {
    id: "cp-credit-calc",
    order: 2,
    chapter: "ch2",
    type: "assignment",
    title: "畢業學分試算並送出",
    description: "使用本頁試算器完成試算，送出快照供課諮／導師檢視。",
    requiresReview: true,
  },
  {
    id: "cp-stream-intent",
    order: 3,
    chapter: "ch3",
    type: "assignment",
    title: "選組與數 A／數 B 意向",
    description: "填寫自然組／社會組與數學版本意向。",
    requiresReview: true,
  },
  {
    id: "cp-portfolio-quiz",
    order: 4,
    chapter: "ch5",
    type: "quiz",
    title: "學習歷程上傳規範小測驗",
    description: "答對關鍵規範後即可過關（系統自動判定）。",
    requiresReview: false,
  },
  {
    id: "cp-consult-note",
    order: 5,
    chapter: "ch6",
    type: "reflection",
    title: "選課期程／課諮反思",
    description: "寫下本學期最想問課諮的一件事（至少 20 字）。",
    requiresReview: false,
  },
];

export function progressDocId(uid, checkpointId) {
  return `${uid}_${checkpointId}`;
}
