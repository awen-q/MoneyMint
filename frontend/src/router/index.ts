/**
 * Hash 路由与登录守卫（批 1）
 *
 * hash 模式绕开 `static.go` 把无扩展名路径回退到根首页的限制，后端零改动。
 * 守卫负责：Cookie 会话恢复（AC-32）→ 强制改密（428 同源）→ 待邀请 → 首页。
 * 同时把 401 / 428 的全局回调注入 API 客户端，避免 api 层反向依赖路由。
 */
import {
  createRouter,
  createWebHashHistory,
  type RouteRecordRaw,
} from 'vue-router'

import { setApiClientHooks } from '@/api/client'
import { readLedgerId } from '@/core/storage'
import { checkAndReload } from '@/stores/dataFreshness'
import { useSessionStore } from '@/stores/session'
import AccountsView from '@/views/AccountsView.vue'
import AccountDetailView from '@/views/AccountDetailView.vue'
import AssetsView from '@/views/AssetsView.vue'
import AssetStatsView from '@/views/AssetStatsView.vue'
import StatsView from '@/views/StatsView.vue'
import AwaitInviteView from '@/views/AwaitInviteView.vue'
import BillsView from '@/views/BillsView.vue'
import CategoriesView from '@/views/CategoriesView.vue'
import ChangePasswordView from '@/views/ChangePasswordView.vue'
import CommoditiesView from '@/views/CommoditiesView.vue'
import LoginView from '@/views/LoginView.vue'
import SearchView from '@/views/SearchView.vue'
import TrashView from '@/views/TrashView.vue'
import TransactionDetailView from '@/views/TransactionDetailView.vue'

// 批 3 的 7 个管理与设置页（reports / members / ledgers / sessions /
// data-safety / sync / settings）改为路由懒加载以压首屏体积。动态
// import() 是 ES2020 语法，v2.6 起 es-check 门禁已抬到 es2020 放行；
// Safari 14.1 真机支持动态导入，真机冒烟待老板验证。其余核心页保持
// 静态导入（首屏即需渲染，懒加载无意义）。

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: LoginView,
    meta: { standalone: true, public: true },
  },
  {
    path: '/await-invite',
    name: 'await-invite',
    component: AwaitInviteView,
    meta: { standalone: true, requiresAuth: true },
  },
  {
    path: '/change-password',
    name: 'change-password',
    component: ChangePasswordView,
    meta: { standalone: true, requiresAuth: true },
  },
  {
    // `/` = 账单页（v4 首页）。
    path: '/',
    name: 'bills',
    component: BillsView,
    meta: { requiresAuth: true },
  },
  {
    // B5：资产页（design.md 资产页）。与 navItems 的 `ready: true` 必须同提交
    // （规划 §2 例外③：`ready === true ⟺ router.resolve(to)` 能解析出命名路由）。
    path: '/assets',
    name: 'assets',
    component: AssetsView,
    meta: { requiresAuth: true },
  },
  {
    // B6：资产统计（design.md 资产统计，仅按月）。与 navItems 的 `ready: true`
    // 必须同提交（`ready === true ⟺ router.resolve(to)` 得命名路由，双向都会红）。
    path: '/assets/stats',
    name: 'asset-stats',
    component: AssetStatsView,
    meta: { requiresAuth: true },
  },
  {
    // B3：搜索账单（design.md #搜索账单）。与 navItems 的 `ready: true` 必须同提交
    // （规划 §2 例外③：`ready === true ⟺ router.resolve(to)` 能解析出命名路由）。
    path: '/search',
    name: 'search',
    component: SearchView,
    meta: { requiresAuth: true },
  },
  {
    // B4：统计账单（design.md 统计账单）。与 navItems 的 `ready: true` 必须同提交
    // （规划 §2 例外③：`ready === true ⟺ router.resolve(to)` 能解析出命名路由）。
    path: '/stats',
    name: 'stats',
    component: StatsView,
    meta: { requiresAuth: true },
  },
  {
    // 旧流水页已下线（T38），此处保留**同名路由 + 函数式重定向**：
    // 1. `name: 'transactions'` 必须保留 —— AccountDetailView / BillsView /
    //    TransactionDetailView 三处都用 `router.push({ name: 'transactions' })`；
    // 2. **必须用函数式 redirect 透传 query** —— AccountDetailView 带
    //    `?account=<id>` 进来，用 `redirect: '/search'` 或 `{ name: 'search' }`
    //    会把 query 丢掉，用户看到的是一个「没有筛选条件」的搜索页：
    //    页面正常打开、不报错，只是数据变多，很容易被当成数据错。
    path: '/transactions',
    name: 'transactions',
    redirect: (to) => ({ name: 'search', query: to.query }),
  },
  {
    path: '/transactions/detail',
    name: 'transaction-detail',
    component: TransactionDetailView,
    meta: { requiresAuth: true },
  },
  {
    path: '/trash',
    name: 'trash',
    component: TrashView,
    meta: { requiresAuth: true },
  },
  {
    path: '/accounts',
    name: 'accounts',
    component: AccountsView,
    meta: { requiresAuth: true },
  },
  {
    // P1 离线读兜底：按 uuid 定位账户（本地镜像没有服务端数字 id）。
    // 两段路径不与 `:id` 冲突，现有 `?id=123` / `/accounts/123` 链接行为不变。
    path: '/accounts/u/:uuid',
    name: 'account-detail-uuid',
    component: AccountDetailView,
    meta: { requiresAuth: true },
  },
  {
    path: '/accounts/:id',
    name: 'account-detail',
    component: AccountDetailView,
    meta: { requiresAuth: true },
  },
  {
    path: '/categories',
    name: 'categories',
    component: CategoriesView,
    meta: { requiresAuth: true },
  },
  {
    path: '/commodities',
    name: 'commodities',
    component: CommoditiesView,
    meta: { requiresAuth: true },
  },
  // 批 3：管理与设置页（P-11~P-15 / P-17 / P-18；P-16 改密已存在）。
  {
    // 旧报表页已下线（T49），此处保留**同名路由 + 函数式重定向**：
    // 1. `name: 'reports'` 必须保留 —— 删了 `push({ name: 'reports' })` 会直接抛错，
    //    不是 404；
    // 2. **必须用函数式 redirect 透传 query** —— 对象形式（`{ name: 'stats' }`）会静默
    //    丢 query，用户看到的是一个「没有筛选条件」的统计页：页面正常打开、不报错，
    //    只是数据变多（与 /transactions 那次同一个坑）。
    path: '/reports',
    name: 'reports',
    redirect: (to) => ({ name: 'stats', query: to.query }),
  },
  {
    path: '/members',
    name: 'members',
    component: () => import('@/views/MembersView.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/ledgers',
    name: 'ledgers',
    component: () => import('@/views/LedgersView.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/sessions',
    name: 'sessions',
    component: () => import('@/views/SessionsView.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/data-safety',
    name: 'data-safety',
    component: () => import('@/views/DataSafetyView.vue'),
    meta: { requiresAuth: true },
  },
  // M2（批 4）：导入向导（登录即可）/ 恢复向导（全库级，仅系统管理员）。
  {
    path: '/import',
    name: 'import',
    component: () => import('@/views/ImportView.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/restore',
    name: 'restore',
    component: () => import('@/views/RestoreView.vue'),
    meta: { requiresAuth: true, adminOnly: true },
  },
  {
    path: '/sync',
    name: 'sync',
    component: () => import('@/views/SyncStatusView.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/',
  },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

// E-07：401 刷新失败统一登出、428 跳改密页。回调运行时 Pinia 已激活。
setApiClientHooks({
  onUnauthorized: () => {
    const session = useSessionStore()
    session.markGuest()
    if (router.currentRoute.value.name !== 'login') {
      void router.replace({ name: 'login' })
    }
  },
  onPasswordChangeRequired: () => {
    if (router.currentRoute.value.name !== 'change-password') {
      void router.replace({ name: 'change-password' })
    }
  },
})

router.beforeEach(async (to) => {
  const session = useSessionStore()

  if (to.meta.public === true) {
    if (to.name === 'login' && session.isAuthenticated) {
      if (session.mustChangePassword) {
        return { name: 'change-password' }
      }
      if (session.needsInvite) {
        return { name: 'await-invite' }
      }
      return { name: 'bills' }
    }
    return true
  }

  if (to.meta.requiresAuth === true) {
    if (!session.isAuthenticated) {
      // Cookie 会话刷新后仍有效：先尝试 /api/auth/me 恢复（AC-32）。
      // 批 1a（P0-1）：有未过期会话快照时 bootstrap() 会同步 resolve(true)（不 await 网络），
      // 断网冷启也能进 App。此处刻意**不**因 isOffline 拦截——离线态同样放行。
      const ok = await session.bootstrap()
      if (!ok) {
        return { name: 'login', query: { redirect: to.fullPath } }
      }
    }
    // 428 强制改密态优先级最高：目标已是改密页就直接放行，绝不能再往下
    // 走到 needsInvite 判断。强改密态下 GET /api/ledgers 会被后端 428 拦截，
    // 冷启首屏的账本清单因此可能为空（D2 之后非 401 失败保留旧值，同样不可信），
    // needsInvite 会误判为 true；若此处不短路，change-password 会被改道
    // await-invite、await-invite 又被 mustChangePassword 改道回 change-password，
    // 形成无限重定向（导航 abort，页面卡在登录态，看起来就像「根本没实现 428 跳转」）。
    if (session.mustChangePassword) {
      if (to.name === 'change-password') {
        return true
      }
      return { name: 'change-password' }
    }
    if (session.needsInvite && to.name !== 'await-invite') {
      return { name: 'await-invite' }
    }
    // D1：导入 / 恢复向导是纯服务端写操作（恢复还是全库级），离线必然 network_error。
    // 直接挡回数据安全页 —— 那里有「需联网后才能操作」的常驻提示与重试入口。
    // 页面内按钮禁用是第二道防线（双保险），两者都不依赖对方。
    if (session.isOffline && (to.name === 'import' || to.name === 'restore')) {
      return { name: 'data-safety' }
    }
    // M2 恢复向导：全库级操作，非系统管理员一律挡回首页（视图内还有二次断言）。
    if (to.meta.adminOnly === true && session.user?.is_admin !== true) {
      return { name: 'bills' }
    }
  }
  return true
})

// 页面激活补偿之一：路由回到消费快照的页面时只读检查脏标记。
// 对所有路由一视同仁（不做易错的页签名单），已消费即 noop，开销可忽略。
router.afterEach(() => {
  checkAndReload(readLedgerId())
})

export default router
