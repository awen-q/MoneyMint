/**
 * 「问一问」中文词典表（数据驱动，纯数据 + 极少量查表函数）
 *
 * 三条口径：
 * 1. 分类别名（alias）映射到**二级前缀**（如 餐饮 → `Expenses:食品饮料`，
 *    覆盖其下所有三级）。别名未命中**不猜、降级**（parser 侧处理）；
 * 2. 词表顺序即匹配优先级：消费方按 `alias` 长度降序扫描，长词优先命中
 *    （「下馆子」不得被「下」截胡——词表本身不含单字别名，此约定兜底）；
 * 3. 全部为简体中文定稿数据；英文问法不在 P0 范围。
 *
 * 词表可随账本真实分类扩充；本文件只有数据与一个查表函数，无任何逻辑分支。
 */

/** 分类别名条目：alias → 二级前缀。 */
export interface CategoryAliasEntry {
  /** 用户可能写的词（按包含匹配）。 */
  alias: string
  /** 二级前缀（Beancount 规范全名前两级）。 */
  prefix: string
  /** 展示名（确认条 / 卡片首句用）。 */
  label: string
}

/**
 * 分类别名表（别名长度降序排列，消费方直接按序扫描即可）。
 *
 * 二级前缀取自 FamBean 三级分类体系的常见二级（`Expenses:食品饮料:食品` 等，
 * 见 docs/prototype/advanced-record-redesign.html 的 ACCOUNTS 清单）。
 * 账本里不存在的二级只会导致该问法查不到分录（空结果可见），不会算错数。
 */
export const CATEGORY_ALIASES: readonly CategoryAliasEntry[] = [
  { alias: '下馆子', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '点外卖', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '食品饮料', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '化妆品', prefix: 'Expenses:日用', label: '日用' },
  { alias: '日用品', prefix: 'Expenses:日用', label: '日用' },
  { alias: '餐饮', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '吃饭', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '买菜', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '零食', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '外卖', prefix: 'Expenses:食品饮料', label: '食品饮料' },
  { alias: '打车', prefix: 'Expenses:交通', label: '交通' },
  { alias: '加油', prefix: 'Expenses:交通', label: '交通' },
  { alias: '交通', prefix: 'Expenses:交通', label: '交通' },
  { alias: '日用', prefix: 'Expenses:日用', label: '日用' },
]

/**
 * 「像分类但词典未收录」的常见词（探测用）。
 *
 * 命中任何一个即视为**未识别片段**：别名表没收录就不猜，整体降级 low
 * （展示推荐问法），绝不拿相近前缀硬凑。与 `genericCategoryNounRe`
 * 一起构成「未命中不猜」的两道探测。
 */
export const UNKNOWN_CATEGORY_WORDS: readonly string[] = [
  '宠物',
  '保险',
  '烟酒',
  '礼金',
  '红包',
  '礼物',
  '医疗',
  '教育',
  '旅行',
  '旅游',
  '娱乐',
  '房租',
  '话费',
  '水电',
  '数码',
  '玩具',
  '健身',
  '美容',
  '书',
]

/** 通用「X 的支出/花费/开销」形态：X 未命中别名表时按未识别片段降级。 */
export const GENERIC_CATEGORY_NOUN_RE = /([\u4e00-\u9fa5]{2,6})的(?:支出|花费|花销|开销|消费)/

/** 推荐问法（low / none 档展示 + 输入面板横滑 chips，共用一份定稿文案）。 */
export const SUGGESTED_QUERIES: readonly string[] = [
  '这个月钱花哪儿了？',
  '上个月花了多少？',
  '最近三个月支出趋势',
  '今年总共花了多少？',
]
