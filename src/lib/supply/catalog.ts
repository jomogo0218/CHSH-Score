export const SUPPLY_ITEMS = [
  {
    id: "cleaner",
    label: "刷洗廁所清潔劑",
    hint: "學務處領取",
  },
  {
    id: "bin-bag",
    label: "廁所小垃圾桶塑膠袋",
    hint: "學務處領取",
  },
  {
    id: "soap",
    label: "洗手台肥皂",
    hint: "學務處領取",
  },
] as const;

/** 掃具不走數量勾選，改以留言申請 */
export const SWEEP_TOOL_ITEM = {
  id: "sweep-tools",
  label: "掃具",
  hint: "損壞／遺失請留言申請",
} as const;

export type SupplyItemId =
  | (typeof SUPPLY_ITEMS)[number]["id"]
  | typeof SWEEP_TOOL_ITEM.id;

export const SUPPLY_STATUS_LABELS = {
  pending: "待處理",
  ready: "可領取",
  done: "已領取",
  rejected: "未通過",
} as const;

export function supplyItemById(id: string) {
  if (id === SWEEP_TOOL_ITEM.id) return SWEEP_TOOL_ITEM;
  return SUPPLY_ITEMS.find((item) => item.id === id) ?? null;
}
