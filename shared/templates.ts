// 業種テンプレート: 選ぶだけで、場所・設備・点検項目・巡回ルート・予定・QRラベルまで用意する
export interface TemplatePoint {
  label: string;
  zone: string;
}
export interface TemplateEquipment {
  name: string;
  zone: string;
  category: string;
  intervalDays: number;
  checklist: string[];
}
export interface IndustryTemplate {
  code: string;
  name: string;
  description: string;
  zones: { name: string; floor: string }[];
  points: TemplatePoint[];
  equipment: TemplateEquipment[];
  route: { name: string; timeLimitMin: number; enforceOrder: boolean };
  schedule: { name: string; weekdays: number; startMin: number; windowMin: number };
}
const WEEKDAYS = 62; // 月〜金
const EVERYDAY = 127;

export const TEMPLATES: IndustryTemplate[] = [
  {
    code: "building",
    name: "ビル設備管理",
    description: "受変電・給水・消防・昇降機の日常点検と館内巡回",
    zones: [
      { name: "B1F 機械室", floor: "B1" },
      { name: "B1F 電気室", floor: "B1" },
      { name: "1F エントランス", floor: "1" },
      { name: "屋上", floor: "R" }
    ],
    points: [
      { label: "1F エントランス", zone: "1F エントランス" },
      { label: "1F 防災盤前", zone: "1F エントランス" },
      { label: "B1F 機械室 入口", zone: "B1F 機械室" },
      { label: "B1F 電気室 入口", zone: "B1F 電気室" },
      { label: "屋上 出入口", zone: "屋上" }
    ],
    equipment: [
      { name: "受変電設備（キュービクル）", zone: "B1F 電気室", category: "電気", intervalDays: 1, checklist: ["異音・異臭・過熱がない", "表示灯・計器の値が正常", "扉の施錠と周囲の整理"] },
      { name: "給水ポンプ", zone: "B1F 機械室", category: "給排水", intervalDays: 1, checklist: ["運転音・振動が正常", "水漏れがない", "圧力計の値が正常", "制御盤に警報がない"] },
      { name: "高架水槽", zone: "屋上", category: "給排水", intervalDays: 30, checklist: ["マンホールの施錠", "外観の破損・漏水がない", "防虫網に破れがない"] },
      { name: "火災受信機", zone: "1F エントランス", category: "消防", intervalDays: 1, checklist: ["火災・障害の表示がない", "予備電源が正常", "周囲に障害物がない"] }
    ],
    route: { name: "日常巡回", timeLimitMin: 40, enforceOrder: false },
    schedule: { name: "日常巡回（平日 午前）", weekdays: WEEKDAYS, startMin: 9 * 60, windowMin: 180 }
  },
  {
    code: "cleaning",
    name: "清掃",
    description: "トイレ・共用部の清掃完了を時刻と写真で残す",
    zones: [
      { name: "1F 共用部", floor: "1" },
      { name: "2F 共用部", floor: "2" },
      { name: "3F 共用部", floor: "3" }
    ],
    points: [
      { label: "1F エントランス", zone: "1F 共用部" },
      { label: "1F トイレ", zone: "1F 共用部" },
      { label: "2F トイレ", zone: "2F 共用部" },
      { label: "2F 給湯室", zone: "2F 共用部" },
      { label: "3F トイレ", zone: "3F 共用部" },
      { label: "ゴミ置き場", zone: "1F 共用部" }
    ],
    equipment: [
      { name: "1F トイレ 仕上がり確認", zone: "1F 共用部", category: "清掃", intervalDays: 1, checklist: ["便器・床の汚れがない", "洗面台・鏡の拭き上げ", "ペーパー・石けんの補充", "ゴミの回収", "設備の破損・詰まりがない"] },
      { name: "2F トイレ 仕上がり確認", zone: "2F 共用部", category: "清掃", intervalDays: 1, checklist: ["便器・床の汚れがない", "洗面台・鏡の拭き上げ", "ペーパー・石けんの補充", "ゴミの回収", "設備の破損・詰まりがない"] }
    ],
    route: { name: "清掃チェック", timeLimitMin: 90, enforceOrder: false },
    schedule: { name: "清掃チェック（平日 朝）", weekdays: WEEKDAYS, startMin: 6 * 60, windowMin: 180 }
  },
  {
    code: "security",
    name: "警備・夜間巡回",
    description: "決まった順番の夜間巡回と、鍵・火気・不審物の確認",
    zones: [
      { name: "1F", floor: "1" },
      { name: "2F", floor: "2" },
      { name: "屋外", floor: "外" }
    ],
    points: [
      { label: "正面玄関", zone: "1F" },
      { label: "通用口", zone: "1F" },
      { label: "2F 東側 廊下", zone: "2F" },
      { label: "2F 西側 廊下", zone: "2F" },
      { label: "非常階段", zone: "2F" },
      { label: "駐車場", zone: "屋外" },
      { label: "外周 北側", zone: "屋外" }
    ],
    equipment: [{ name: "閉館時 確認", zone: "1F", category: "警備", intervalDays: 1, checklist: ["出入口・窓の施錠", "火気・水回りの確認", "残留者がいない", "不審物がない", "消灯の確認"] }],
    route: { name: "夜間巡回", timeLimitMin: 45, enforceOrder: true },
    schedule: { name: "夜間巡回（毎日 22時〜24時）", weekdays: EVERYDAY, startMin: 22 * 60, windowMin: 120 }
  },
  {
    code: "warehouse",
    name: "倉庫・物流",
    description: "フォークリフトの始業点検と、荷捌き場・通路の安全巡視",
    zones: [
      { name: "荷捌き場", floor: "1" },
      { name: "保管エリア", floor: "1" },
      { name: "充電場", floor: "1" }
    ],
    points: [
      { label: "荷捌き場", zone: "荷捌き場" },
      { label: "保管エリア 東通路", zone: "保管エリア" },
      { label: "保管エリア 西通路", zone: "保管エリア" },
      { label: "非常口", zone: "保管エリア" },
      { label: "フォークリフト充電場", zone: "充電場" }
    ],
    equipment: [
      { name: "フォークリフト 1号機", zone: "充電場", category: "車両", intervalDays: 1, checklist: ["ブレーキ・クラッチの効き", "操縦装置・荷役装置の作動", "油圧装置の漏れがない", "車輪の異常がない", "前照灯・警報装置の作動"] },
      { name: "垂直搬送機", zone: "荷捌き場", category: "搬送", intervalDays: 1, checklist: ["安全扉・インターロックの作動", "非常停止ボタンの作動", "異音・振動がない"] }
    ],
    route: { name: "安全巡視", timeLimitMin: 30, enforceOrder: false },
    schedule: { name: "安全巡視（平日 始業時）", weekdays: WEEKDAYS, startMin: 8 * 60, windowMin: 120 }
  },
  {
    code: "factory",
    name: "工場",
    description: "生産設備の始業点検と、工場内の安全巡視",
    zones: [
      { name: "加工エリア", floor: "1" },
      { name: "組立エリア", floor: "1" },
      { name: "コンプレッサー室", floor: "1" }
    ],
    points: [
      { label: "加工エリア 入口", zone: "加工エリア" },
      { label: "組立エリア 入口", zone: "組立エリア" },
      { label: "消火器・避難経路", zone: "組立エリア" },
      { label: "危険物保管庫", zone: "加工エリア" },
      { label: "コンプレッサー室", zone: "コンプレッサー室" }
    ],
    equipment: [
      { name: "プレス機 1号機", zone: "加工エリア", category: "生産設備", intervalDays: 1, checklist: ["安全装置・非常停止の作動", "クラッチ・ブレーキの状態", "油漏れ・エア漏れがない", "ボルトのゆるみがない", "周囲の整理整頓"] },
      { name: "コンプレッサー", zone: "コンプレッサー室", category: "動力", intervalDays: 1, checklist: ["圧力計の値が正常", "ドレン抜きの実施", "油量の確認", "異音・振動がない"] }
    ],
    route: { name: "安全巡視", timeLimitMin: 30, enforceOrder: false },
    schedule: { name: "安全巡視（平日 午前）", weekdays: WEEKDAYS, startMin: 9 * 60, windowMin: 180 }
  }
];
export const templateTagCount = (t: IndustryTemplate) => t.points.length + t.equipment.length;
