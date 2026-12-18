<script setup lang="ts">
/**
 * P-01 登录 / 注册（视觉规格：docs/prototype/login-redesign-mockup.html
 * 「墨绿账本封面 + 暖纸内页」双端改版；移动端 <900px 单列，PC ≥900px 分栏）
 *
 * D-7：登录成功由后端下发 httpOnly Cookie，前端不保存 token；
 * 登录后按「强制改密 / 等待邀请 / 正常」三态分流。
 *
 * 批 3 补齐 §14.5 #4：登录页消费 `GET /api/settings/registration`（公开端点）。
 * 关闭注册时不切到注册态并给出说明；查询失败按「开放」处理，避免服务端抖动
 * 误锁注册入口。首个注册用户自动创建默认账本并成为 owner。
 */
import { onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { authApi, settingsApi } from '@/api/client'
import { ApiError } from '@/api/errors'
import { t } from '@/i18n'
import PasswordInput from '@/components/PasswordInput.vue'
import { useSessionStore } from '@/stores/session'

const session = useSessionStore()
const router = useRouter()
const route = useRoute()

// 项目 base 为 './'，反代到子路径时必须用 BASE_URL 拼图标地址，不能用绝对 /icons。
const baseUrl = import.meta.env.BASE_URL

const username = ref('')
const password = ref('')
const displayName = ref('')
const busy = ref(false)
const error = ref('')
const mode = ref<'login' | 'register'>('login')
/** null = 尚未查询完成，按开放处理。 */
const registrationAllowed = ref<boolean | null>(null)

/** 展示态：submit 校验失败时点亮对应字段的错误边框（只管视觉，不改校验逻辑本身）。 */
const usernameInvalid = ref(false)
const passwordInvalid = ref(false)

// 重新输入即清除字段错误态；模式切换时一并复位（见 switchMode）。
watch(username, () => { usernameInvalid.value = false })
watch(password, () => { passwordInvalid.value = false })

async function loadRegistration(): Promise<void> {
  try {
    const res = await settingsApi.registration()
    registrationAllowed.value = res.enabled === true
  } catch {
    // 公开端点查询失败按开放处理，与旧版 ledger_api.dart 一致。
    registrationAllowed.value = true
  }
}

function switchMode(): void {
  error.value = ''
  usernameInvalid.value = false
  passwordInvalid.value = false
  if (mode.value === 'login') {
    if (registrationAllowed.value === false) {
      error.value = t('login.errRegistrationClosed')
      return
    }
    mode.value = 'register'
  } else {
    mode.value = 'login'
  }
}

async function redirectAfterLogin(): Promise<void> {
  if (session.mustChangePassword) {
    await router.replace({ name: 'change-password' })
    return
  }
  if (session.needsInvite) {
    await router.replace({ name: 'await-invite' })
    return
  }
  const redirect = route.query.redirect
  const target = typeof redirect === 'string' && redirect !== '' ? redirect : '/'
  await router.replace(target)
}

async function submit(): Promise<void> {
  if (busy.value) {
    return
  }
  error.value = ''
  const name = username.value.trim()
  if (name === '' || password.value === '') {
    // 展示态：哪个字段为空就点亮哪个字段的错误边框。
    usernameInvalid.value = name === ''
    passwordInvalid.value = password.value === ''
    error.value = t('login.errRequired')
    return
  }
  if (mode.value === 'register' && password.value.length < 6) {
    passwordInvalid.value = true
    error.value = t('login.errPasswordTooShort')
    return
  }
  busy.value = true
  try {
    if (mode.value === 'register') {
      await authApi.register({
        username: name,
        password: password.value,
        display_name: displayName.value.trim(),
      })
      // 注册接口已下发 Cookie，用 bootstrap 恢复登录态与账本清单。
      await session.bootstrap()
    } else {
      await session.login(name, password.value)
    }
    password.value = ''
    await redirectAfterLogin()
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('login.errGeneric')
  } finally {
    busy.value = false
  }
}

onMounted(() => { void loadRegistration() })
</script>

<template>
  <div class="auth">
    <!-- 移动端封面（<900px）：墨绿账本封面 hero，装饰元素全部 aria-hidden -->
    <header class="auth__hero fb-hero">
      <span class="auth__spine" aria-hidden="true"></span>
      <i class="auth__hole auth__hole--1" aria-hidden="true"></i>
      <i class="auth__hole auth__hole--2" aria-hidden="true"></i>
      <svg class="auth__seal" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <circle cx="32" cy="32" r="28.5" fill="none" stroke="currentColor" stroke-width="1.5" />
        <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="1.5" />
        <text
          x="32"
          y="40.5"
          text-anchor="middle"
          font-family="Georgia,'Times New Roman',serif"
          font-size="24"
          font-weight="700"
          fill="currentColor"
        >F</text>
      </svg>
      <img
        class="auth__logo"
        :src="`${baseUrl}icons/Icon-192.png`"
        alt="FamBean"
        width="64"
        height="64"
        loading="eager"
      />
      <h1 class="auth__title">FamBean</h1>
      <p class="auth__tagline">{{ t('login.heroTagline') }}</p>
    </header>

    <!-- PC 端左栏封面（≥900px）：三层装饰——光影纹理（光斑/光晕/暗角）
         + 中部偏右数据卡片浮层（3 张错位倾斜）+ 右下票据堆叠（3 张叠放仿真小票），
         全部纯装饰零文案零数字、aria-hidden，规格对齐 mockup 02 节 E/F/U 板 -->
    <aside class="auth__cover fb-hero">
      <span class="auth__cover-glow" aria-hidden="true"></span>
      <span class="auth__cover-rules" aria-hidden="true"></span>
      <span class="auth__cover-spine" aria-hidden="true"></span>
      <!-- 第 1 层 · 光影纹理（氛围底）：token 实色 + 元素 opacity 承载低透明度 -->
      <span class="cover-spot cover-spot-g" aria-hidden="true"></span>
      <span class="cover-spot cover-spot-w" aria-hidden="true"></span>
      <span class="cover-halo" aria-hidden="true"></span>
      <span class="cover-vignette" aria-hidden="true"></span>
      <svg class="auth__cover-wm" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <circle cx="32" cy="32" r="28.5" fill="none" stroke="currentColor" stroke-width="1.5" />
        <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="1.5" />
        <text
          x="32"
          y="40.5"
          text-anchor="middle"
          font-family="Georgia,'Times New Roman',serif"
          font-size="24"
          font-weight="700"
          fill="currentColor"
        >F</text>
      </svg>
      <div class="auth__cover-brand">
        <img
          class="auth__cover-logo"
          :src="`${baseUrl}icons/Icon-192.png`"
          alt="FamBean"
          width="44"
          height="44"
          loading="eager"
        />
        <b>FamBean</b>
      </div>
      <!-- keep-all 让文案只在空格处断行，自然落在「·」后分成两行 -->
      <p class="auth__cover-tag">{{ t('login.heroTagline') }}</p>
      <!-- 第 2 层 · 数据卡片浮层（纯装饰：chart 色点 + skeleton 占位条 + paper-line 分隔，零真实文案零数字） -->
      <span class="cover-card cc1" aria-hidden="true">
        <span class="cc-dots"><i class="cd cd4"></i><i class="cd cd6"></i><i class="cd cd9"></i></span>
        <span class="cc-bar b1"></span>
        <span class="cc-rule"></span>
        <span class="cc-bar b2"></span>
      </span>
      <span class="cover-card cc2" aria-hidden="true">
        <span class="cc-dots"><i class="cd cd7"></i><i class="cd cd10"></i></span>
        <span class="cc-bar b1"></span>
        <span class="cc-rule"></span>
        <span class="cc-bar b2"></span>
      </span>
      <span class="cover-card cc3" aria-hidden="true">
        <span class="cc-dots"><i class="cd cd8"></i><i class="cd cd4"></i><i class="cd cd6"></i></span>
        <span class="cc-bar b1"></span>
        <span class="cc-rule"></span>
        <span class="cc-bar b2"></span>
      </span>
      <!-- 第 3 层 · 票据堆叠（底层 / 中层露边角小章，顶层含色带、科目占位行、虚线、
           双周期条码、45°/-45° 渐变锯齿撕口与红章；双环 F 章为最小改动直接复制内联 SVG） -->
      <span class="tk-stack" aria-hidden="true">
        <span class="tk tk-b">
          <svg class="tk-mini-seal" viewBox="0 0 64 64" width="34" height="34" aria-hidden="true" focusable="false">
            <circle cx="32" cy="32" r="28.5" fill="none" stroke="currentColor" stroke-width="1.5" />
            <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="1.5" />
            <text x="32" y="40.5" text-anchor="middle" font-family="Georgia,'Times New Roman',serif" font-size="24" font-weight="700" fill="currentColor">F</text>
          </svg>
        </span>
        <span class="tk tk-m">
          <svg class="tk-mini-seal" viewBox="0 0 64 64" width="34" height="34" aria-hidden="true" focusable="false">
            <circle cx="32" cy="32" r="28.5" fill="none" stroke="currentColor" stroke-width="1.5" />
            <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="1.5" />
            <text x="32" y="40.5" text-anchor="middle" font-family="Georgia,'Times New Roman',serif" font-size="24" font-weight="700" fill="currentColor">F</text>
          </svg>
        </span>
        <span class="tk tk-t">
          <span class="tk-band"></span>
          <span class="tk-row r1"><i class="tk-bar"></i><i class="tk-amt"></i></span>
          <span class="tk-row r2"><i class="tk-bar"></i><i class="tk-amt"></i></span>
          <span class="tk-row r3"><i class="tk-bar"></i><i class="tk-amt"></i></span>
          <span class="tk-dash"></span>
          <span class="tk-code"></span>
          <span class="tk-saw"></span>
          <svg class="tk-seal" viewBox="0 0 64 64" width="40" height="40" aria-hidden="true" focusable="false">
            <circle cx="32" cy="32" r="28.5" fill="none" stroke="currentColor" stroke-width="1.5" />
            <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="1.5" />
            <text x="32" y="40.5" text-anchor="middle" font-family="Georgia,'Times New Roman',serif" font-size="24" font-weight="700" fill="currentColor">F</text>
          </svg>
        </span>
      </span>
    </aside>

    <!-- 移动端即暖纸面板（-32px 上叠 hero）；PC 端为右栏居中容器 -->
    <main class="auth__pane">
      <!-- 超宽屏（≥1680px）右栏低存在感纸纹填充三件套：横格线强化层 → 右上品牌柔光
           → 右下大印章水印；默认隐藏，pointer-events:none 且绘制序低于 .auth__pane-inner，
           绝不遮挡表单交互（窄屏与移动端零影响） -->
      <span class="pane-deco rules" aria-hidden="true"></span>
      <span class="pane-deco glow" aria-hidden="true"></span>
      <svg class="pane-seal-wm" viewBox="0 0 64 64" width="280" height="280" aria-hidden="true" focusable="false">
        <circle cx="32" cy="32" r="28.5" fill="none" stroke="currentColor" stroke-width="1.5" />
        <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="1.5" />
        <text x="32" y="40.5" text-anchor="middle" font-family="Georgia,'Times New Roman',serif" font-size="24" font-weight="700" fill="currentColor">F</text>
      </svg>
      <div class="auth__pane-inner">
        <form class="auth__card" @submit.prevent="submit">
          <p class="auth__mode-title">{{ mode === 'register' ? t('login.register') : t('login.login') }}</p>

          <div class="auth__fld">
            <label class="auth__lbl" for="login-username">{{ t('login.username') }}</label>
            <input
              id="login-username"
              v-model="username"
              class="auth__inp"
              :class="{ 'auth__inp--error': usernameInvalid }"
              type="text"
              autocomplete="username"
              :placeholder="t('login.username')"
              :aria-invalid="usernameInvalid ? 'true' : undefined"
            />
          </div>

          <div v-if="mode === 'register'" class="auth__fld">
            <label class="auth__lbl" for="login-display-name">{{ t('login.displayName') }}</label>
            <input
              id="login-display-name"
              v-model="displayName"
              class="auth__inp"
              type="text"
              :placeholder="t('login.displayNamePlaceholder')"
            />
          </div>

          <div class="auth__fld">
            <label class="auth__lbl" for="login-password">{{ t('login.password') }}</label>
            <PasswordInput
              id="login-password"
              v-model="password"
              class="auth__pwd"
              :class="{ 'auth__pwd--error': passwordInvalid }"
              :autocomplete="mode === 'register' ? 'new-password' : 'current-password'"
              :placeholder="t('login.password')"
            />
          </div>

          <!-- 注册提示条（仅注册态渲染）：开放蓝 / 关闭红，先于错误条 -->
          <div
            v-if="mode === 'register'"
            class="auth__tip"
            :class="{ 'auth__tip--closed': registrationAllowed === false }"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
              <path d="M12 11v5.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              <circle cx="12" cy="7.8" r="1.2" fill="currentColor" />
            </svg>
            <span v-if="registrationAllowed === false">{{ t('login.hintRegistrationClosed') }}</span>
            <span v-else>{{ t('login.hintRegistrationOpen') }}</span>
          </div>

          <!-- 错误条：位于主按钮之前，保留 role="alert" -->
          <div v-if="error" class="auth__error" role="alert">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
              <path d="M12 7.2v5.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              <circle cx="12" cy="16.4" r="1.2" fill="currentColor" />
            </svg>
            <span>{{ error }}</span>
          </div>

          <button class="auth__submit" type="submit" :disabled="busy" :aria-busy="busy ? 'true' : undefined">
            <span v-if="busy" class="auth__spin" aria-hidden="true"></span>
            <span>{{ busy ? t('login.working') : mode === 'register' ? t('login.register') : t('login.login') }}</span>
          </button>

          <button class="auth__switch" type="button" @click="switchMode">
            {{ mode === 'login' ? t('login.switchToRegister') : t('login.switchToLogin') }}
          </button>
        </form>

        <p class="auth__foot">
          <span>{{ t('login.noteResetPassword') }}</span>
          <span>{{ t('login.noteInviteOnly') }}</span>
        </p>
      </div>
    </main>
  </div>
</template>

<style scoped>
/* ============================================================
   移动端（<900px，默认）：墨绿账本封面 + 暖纸内页
   规格来源：docs/prototype/login-redesign-mockup.html
   色值只引用 var(--fb-*)；低透明度装饰用已有 token + 元素 opacity 承载。
   ============================================================ */
.auth {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background-color: var(--fb-bg);
  background-image: repeating-linear-gradient(0deg, var(--fb-paper-edge) 0 1px, transparent 1px 5px);
  /* 超宽屏内容上限（mockup U 板 .login-pc.is-wide）：常驻声明，
     视口 <1680px 时不触上限、完全无感；≥1680px 时整体居中，
     两侧富余宽度由 body 的 --fb-bg 底色自然延伸 */
  max-width: 1680px;
  margin: 0 auto;
}

/* 封面 hero：约 300px 高，底圆角 28px，顶部 padding 含安全区 */
.auth__hero {
  position: relative;
  flex: 0 0 auto;
  height: 300px;
  padding: calc(72px + env(safe-area-inset-top, 0px)) 24px 64px;
  text-align: center;
  border-radius: 0 0 28px 28px;
  overflow: hidden;
}

/* hero 下半账本横格线：--fb-white 低透明度（::before 最先绘制，天然垫底） */
.auth__hero::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 58%;
  pointer-events: none;
  background-image: repeating-linear-gradient(0deg, var(--fb-white) 0 1px, transparent 1px 28px);
  opacity: 0.07;
}

/* 左下书脊暗带 + 两枚装订孔：两套主题都保持深色的 token，夜纸不翻浅 */
.auth__spine {
  position: absolute;
  left: 0;
  bottom: 0;
  width: 14px;
  height: 112px;
  background: var(--fb-sidebar);
  opacity: 0.7;
  border-radius: 0 8px 0 28px;
}

.auth__hole {
  position: absolute;
  left: 22px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: radial-gradient(circle, var(--fb-mask-solid) 0 46%, transparent 52%);
  opacity: 0.85;
}

.auth__hole--1 {
  bottom: 80px;
}

.auth__hole--2 {
  bottom: 32px;
}

/* 右上装饰印章 */
.auth__seal {
  position: absolute;
  top: calc(64px + env(safe-area-inset-top, 0px));
  right: 22px;
  width: 44px;
  height: 44px;
  color: var(--fb-seal);
  transform: rotate(-6deg);
}

/* 豆子图标：64x64 圆角块 + 深色封面浮起阴影（--fb-shadow-deep 语义） */
.auth__logo {
  position: relative;
  z-index: 1;
  display: block;
  width: 64px;
  height: 64px;
  margin: 0 auto;
  border-radius: 16px;
  object-fit: cover;
  box-shadow: 0 2px 10px var(--fb-shadow-deep);
}

.auth__title {
  position: relative;
  z-index: 1;
  margin: 12px 0 0;
  font-size: 24px;
  line-height: 1.3;
  font-weight: 700;
  color: var(--fb-white);
}

.auth__tagline {
  position: relative;
  z-index: 1;
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--fb-on-hero-muted);
}

/* PC 左栏封面：默认隐藏，≥900px 由分栏接管；
   max 880（mockup 02 节）——1280 板 46% = 588.8px 不触上限，构图与旧 max 640 一致，
   超宽屏（内容上限 1680 下 46% ≈ 773px）弹性吃宽 */
.auth__cover {
  display: none;
  position: relative;
  flex: 0 0 46%;
  min-width: 520px;
  max-width: 880px;
  flex-direction: column;
  padding: 56px 64px;
  overflow: hidden;
}

/* 顶部柔光 + 横格线：绝对定位整层 + opacity 承载低透明度，不新增色值 */
.auth__cover-glow {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
  background: radial-gradient(circle at 72% 0%, var(--fb-green), transparent 56%);
  opacity: 0.16;
}

.auth__cover-rules {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
  background-image: repeating-linear-gradient(0deg, var(--fb-white) 0 1px, transparent 1px 28px);
  opacity: 0.06;
}

/* 左侧书脊竖带：底带深色 + 伪元素每 64px 一枚装订孔 */
.auth__cover-spine {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 14px;
  z-index: 1;
  background-color: var(--fb-sidebar);
}

.auth__cover-spine::after {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-image: radial-gradient(circle, var(--fb-white) 0 3px, transparent 3.5px);
  background-size: 14px 64px;
  background-position: center 18px;
  opacity: 0.34;
}

/* 右上印章水印 */
.auth__cover-wm {
  position: absolute;
  top: 44px;
  right: 40px;
  width: 160px;
  height: 160px;
  color: var(--fb-seal);
  opacity: 0.08;
  pointer-events: none;
  z-index: 1;
}

.auth__cover-brand {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 12px;
}

.auth__cover-logo {
  display: block;
  width: 44px;
  height: 44px;
  border-radius: 11px;
  object-fit: cover;
  box-shadow: 0 2px 10px var(--fb-shadow-deep);
}

.auth__cover-brand b {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.3px;
  color: var(--fb-white);
}

/* 衬线标语靠上（margin-top 固定、margin-bottom auto 推下），
   为下方浮卡 / 票据堆叠让出 ≥32px 留白；keep-all 限定只在空格断行（分两行） */
.auth__cover-tag {
  position: relative;
  z-index: 2;
  margin: 40px 0 auto;
  padding-bottom: 20px;
  max-width: 12em;
  font-family: var(--fb-font-ledger);
  font-size: 32px;
  line-height: 1.35;
  font-weight: 800;
  letter-spacing: 0.5px;
  color: var(--fb-white);
  word-break: keep-all;
}

/* ============================================================
   第 1 层 · 光影纹理（氛围底）：既有 token 实色 + 元素 opacity，
   transparent 为关键字非字面色值，本层零新增字面色值。
   ============================================================ */
.cover-spot {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
  z-index: 0;
}

/* 绿光斑（左下）：--fb-green 实色 + opacity */
.cover-spot-g {
  background: radial-gradient(circle at 16% 74%, var(--fb-green), transparent 46%);
  opacity: 0.16;
}

/* 暖金光斑（右中）：--fb-warn 实色 + opacity */
.cover-spot-w {
  background: radial-gradient(circle at 90% 58%, var(--fb-warn), transparent 42%);
  opacity: 0.1;
}

/* 对角「绿→金」渐变光晕：叠在 hero 渐变之上，两端 transparent 收口成一道斜光带 */
.cover-halo {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
  z-index: 0;
  background: linear-gradient(115deg, transparent 26%, var(--fb-green) 46%, var(--fb-warn) 60%, transparent 80%);
  opacity: 0.1;
}

/* 右下轻微暗角：径向透明→深绿（--fb-ink-deep，夜纸自动翻浅） */
.cover-vignette {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
  z-index: 0;
  background: radial-gradient(circle at 100% 100%, var(--fb-ink-deep), transparent 58%);
  opacity: 0.5;
}

/* ============================================================
   第 2 层 · 数据卡片浮层（中部偏右，纯装饰：零真实文案零数字）
   卡面 --fb-card + 1px --fb-line 边 + --fb-radius-card + --fb-shadow-panel；
   三张错位倾斜、z 递增、彼此部分重叠；整体在标语下方偏右，不遮标语。
   ============================================================ */
.cover-card {
  position: absolute;
  display: block;
  padding: 12px;
  pointer-events: none;
  background: var(--fb-card);
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-card);
  box-shadow: var(--fb-shadow-panel);
}

.cc1 {
  top: 300px;
  right: 64px;
  width: 150px;
  height: 72px;
  transform: rotate(-4deg);
  z-index: 3;
}

.cc2 {
  top: 350px;
  right: 120px;
  width: 170px;
  height: 80px;
  transform: rotate(3deg);
  z-index: 4;
}

.cc3 {
  top: 408px;
  right: 56px;
  width: 188px;
  height: 86px;
  transform: rotate(-2deg);
  z-index: 5;
}

/* 分类色点：chart token 实色圆点（夜纸值自动跟随） */
.cc-dots {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}

.cd {
  display: block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.cd4 { background: var(--fb-chart-4); }
.cd6 { background: var(--fb-chart-6); }
.cd7 { background: var(--fb-chart-7); }
.cd8 { background: var(--fb-chart-8); }
.cd9 { background: var(--fb-chart-9); }
.cd10 { background: var(--fb-chart-10); }

/* 金额占位横条：骨架屏 token，宽度错落 */
.cc-bar {
  display: block;
  height: 8px;
  border-radius: 4px;
  background: var(--fb-skeleton-base);
}

.cc-bar.b2 {
  background: var(--fb-skeleton-sheen);
  margin-top: 6px;
}

.cc1 .cc-bar.b1 { width: 80%; }
.cc1 .cc-bar.b2 { width: 55%; }
.cc2 .cc-bar.b1 { width: 90%; }
.cc2 .cc-bar.b2 { width: 62%; }
.cc3 .cc-bar.b1 { width: 74%; }
.cc3 .cc-bar.b2 { width: 88%; }

/* 细分隔线：--fb-paper-line */
.cc-rule {
  display: block;
  height: 1px;
  background: var(--fb-paper-line);
  margin: 8px 0;
}

/* ============================================================
   第 3 层 · 票据堆叠（右下，替换原单张小票，账本感）
   三张错位叠放仿真小票：底层 4° / 中层 -2° / 顶层 -1°；
   纸色 --fb-card + --fb-paper-shadow；顶层含色带 / 科目行 / 虚线 / 条码 / 锯齿撕口 / 红章。
   ============================================================ */
.tk-stack {
  position: absolute;
  right: 44px;
  bottom: 44px;
  width: 220px;
  height: 150px;
  z-index: 3;
  pointer-events: none;
}

.tk {
  position: absolute;
  bottom: 0;
  display: block;
  padding: 14px;
  background-color: var(--fb-card);
  background-image: repeating-linear-gradient(0deg, var(--fb-paper-edge) 0 1px, transparent 1px 5px);
  border-radius: 8px;
  box-shadow: var(--fb-paper-shadow);
}

.tk-b {
  left: 6px;
  width: 200px;
  height: 118px;
  transform: rotate(4deg);
  z-index: 1;
}

.tk-m {
  left: 18px;
  bottom: 6px;
  width: 196px;
  height: 128px;
  transform: rotate(-2deg);
  z-index: 2;
}

.tk-t {
  left: 0;
  bottom: 10px;
  width: 220px;
  height: 140px;
  transform: rotate(-1deg);
  z-index: 3;
}

/* 中 / 底层露边角处的小号双环 F 章（复用印章 SVG，opacity .5） */
.tk-mini-seal {
  position: absolute;
  width: 34px;
  height: 34px;
  color: var(--fb-seal);
  opacity: 0.5;
  transform: none;
}

.tk-b .tk-mini-seal {
  left: 4px;
  bottom: 4px;
}

.tk-m .tk-mini-seal {
  right: 4px;
  top: 4px;
}

/* 顶层：票据头色带（--fb-brand-soft） */
.tk-band {
  display: block;
  height: 8px;
  border-radius: 4px;
  background: var(--fb-brand-soft);
  margin-bottom: 10px;
}

/* 科目行：左长条（科目占位）+ 右短条（金额占位），骨架屏 token */
.tk-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.tk-bar {
  display: block;
  height: 6px;
  border-radius: 3px;
  background: var(--fb-skeleton-base);
  flex: 1 1 auto;
}

.tk-row.r2 .tk-bar { max-width: 70%; }
.tk-row.r3 .tk-bar { max-width: 58%; }

.tk-amt {
  display: block;
  height: 6px;
  width: 34px;
  border-radius: 3px;
  background: var(--fb-skeleton-sheen);
  flex: 0 0 auto;
}

/* 虚线分隔 */
.tk-dash {
  display: block;
  height: 0;
  border-top: 1px dashed var(--fb-paper-line);
  margin: 10px 0;
}

/* 条码：双周期 repeating-linear-gradient 叠加近似粗细不均，色 --fb-paper-ink */
.tk-code {
  display: block;
  height: 20px;
  border-radius: 2px;
  background-image:
    repeating-linear-gradient(90deg, var(--fb-paper-ink) 0 2px, transparent 2px 5px),
    repeating-linear-gradient(90deg, var(--fb-paper-ink) 0 1px, transparent 1px 9px);
}

/* 票据下缘锯齿撕口：两层 45°/-45° linear-gradient 背景叠加（Safari 14.1 兼容，不用 clip-path） */
.tk-saw {
  position: absolute;
  left: 2px;
  right: 2px;
  bottom: -6px;
  height: 6px;
  background-image:
    linear-gradient(45deg, transparent 33.333%, var(--fb-card) 33.333%),
    linear-gradient(-45deg, transparent 33.333%, var(--fb-card) 33.333%);
  background-size: 12px 12px;
  background-repeat: repeat-x;
}

/* 顶层压印红章（--fb-seal，rotate -8°，opacity .75） */
.tk-stack .tk-seal {
  position: absolute;
  top: 46px;
  right: 14px;
  width: 40px;
  height: 40px;
  color: var(--fb-seal);
  opacity: 0.75;
  transform: rotate(-8deg);
}

/* ============================================================
   超宽屏右栏纸纹填充三件套（mockup U 板 .pane-deco / .pane-seal-wm）：
   默认隐藏，≥1680px 媒体查询点亮；装饰一律 pointer-events:none，
   绘制序低于 .auth__pane-inner（其 position:relative 压层），不挡表单交互。
   ============================================================ */
.pane-deco {
  display: none;
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
  overflow: hidden;
}

/* 强化账本横格线：--fb-line 实色 + 层 opacity，28px 间距与封面横格线同律 */
.pane-deco.rules {
  background-image: repeating-linear-gradient(0deg, var(--fb-line) 0 1px, transparent 1px 28px);
  opacity: 0.35;
}

/* 右上品牌柔光渐变淡出：--fb-brand-soft 实色 → transparent 收口 */
.pane-deco.glow {
  background: radial-gradient(circle at 100% 0%, var(--fb-brand-soft), transparent 55%);
  opacity: 0.6;
}

/* 右下大印章水印：--fb-seal 280px，角部溢出由 ≥1680 档 .auth__pane overflow 裁切 */
.pane-seal-wm {
  display: none;
  position: absolute;
  right: -36px;
  bottom: -36px;
  width: 280px;
  height: 280px;
  color: var(--fb-seal);
  opacity: 0.05;
  pointer-events: none;
}

/* 暖纸面板：-32px 上叠 hero，顶圆角 24px，纸纹 + 底部安全区 padding */
.auth__pane {
  position: relative;
  z-index: 2;
  flex: 1 1 auto;
  margin-top: -32px;
  padding: 28px 24px calc(24px + env(safe-area-inset-bottom, 0px));
  border-radius: 24px 24px 0 0;
  background-color: var(--fb-card);
  background-image: repeating-linear-gradient(0deg, var(--fb-paper-edge) 0 1px, transparent 1px 5px);
  box-shadow: var(--fb-shadow-card);
  /* 100vh 兜底（hero 300px - 上叠 32px = 268），不随软键盘变化，Safari 14.1 兼容 */
  min-height: calc(100vh - 268px);
}

/* position:relative 使卡片层永远压过超宽档右栏装饰层（其余档位无定位兄弟，零视觉影响） */
.auth__pane-inner {
  position: relative;
  width: 100%;
}

/* 卡片：移动端面板即纸（无独立卡面），PC 端才加边框卡面 */
.auth__card {
  margin: 0;
}

/* 模式小标题（登 录 / 注 册） */
.auth__mode-title {
  margin: 0 0 16px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--fb-sub);
}

/* 字段组：相邻字段 16px 间距 */
.auth__fld {
  margin: 0;
}

.auth__fld + .auth__fld {
  margin-top: 16px;
}

.auth__lbl {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--fb-ink);
}

/* 输入框：48px 高 / 16px 字号（防 iOS 聚焦自动放大；作用域覆写，不动全局 .fb-input） */
.auth__inp {
  display: block;
  width: 100%;
  height: 48px;
  padding: 12px 14px;
  border: 1.5px solid var(--fb-line);
  border-radius: var(--fb-radius-input);
  background: var(--fb-card);
  color: var(--fb-ink);
  font-family: inherit;
  font-size: 16px;
  line-height: 1.4;
  -webkit-appearance: none;
  appearance: none;
}

.auth__inp::placeholder {
  color: var(--fb-sub);
  opacity: 1;
}

/* 聚焦：主色边框 + 3px 品牌柔色焦点环 */
.auth__inp:focus {
  outline: none;
  border-color: var(--fb-blue);
  box-shadow: 0 0 0 3px var(--fb-brand-soft);
}

/* 提交校验失败的错误字段：危险色边框 + 3px 危险柔色环
   密码框错误态经 :deep 命中 PasswordInput 内部 input（组件文件不动） */
.auth__inp--error,
.auth__pwd--error :deep(.pwd-input__field) {
  border-color: var(--fb-danger);
  box-shadow: 0 0 0 3px var(--fb-danger-soft);
}

/* 密码输入对齐 48px 规格与 16px 字号（PasswordInput 组件文件不动，仅作用域深选） */
.auth__pwd :deep(.pwd-input__field) {
  height: 48px;
  min-height: 48px;
  font-size: 16px;
}

/* 注册提示条：开放态（蓝底 + 品牌虚线边框 + 信息图标），长文完整换行不截断 */
.auth__tip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 12px 0;
  padding: 10px 12px;
  border: 1px dashed var(--fb-brand-line);
  border-radius: var(--fb-radius-input);
  background: var(--fb-blue-soft);
  color: var(--fb-blue);
  font-size: 12px;
  line-height: 1.6;
}

.auth__tip svg {
  flex: 0 0 auto;
  display: block;
  width: 14px;
  height: 14px;
  margin-top: 2px;
}

/* 注册关闭态：切危险色板 */
.auth__tip--closed {
  border-color: var(--fb-danger);
  background: var(--fb-danger-soft);
  color: var(--fb-danger-ink);
}

/* 错误条：全页唯一「左 3px 红竖条 + 圆叹号图标」的位置，role="alert" */
.auth__error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0;
  padding: 10px 12px;
  border-left: 3px solid var(--fb-danger);
  border-radius: var(--fb-radius-input);
  background: var(--fb-danger-soft);
  color: var(--fb-danger-ink);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.45;
}

.auth__error svg {
  flex: 0 0 auto;
  display: block;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  color: var(--fb-danger);
}

/* 主按钮：50px 高，品牌底 + 品牌阴影 */
.auth__submit {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 50px;
  margin-top: 24px;
  padding: 0 16px;
  border: none;
  border-radius: var(--fb-radius-input);
  background: var(--fb-blue);
  color: var(--fb-white);
  font-family: inherit;
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
  box-shadow: var(--fb-shadow-brand);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.auth__submit:hover:not(:disabled) {
  background: var(--fb-green);
}

/* 按压：下沉 1px 并去阴影（压缩档阴影按「不新增色值」约束收敛为去阴影） */
.auth__submit:active:not(:disabled) {
  transform: translateY(1px);
  box-shadow: none;
}

.auth__submit:disabled {
  opacity: 0.55;
  box-shadow: none;
  cursor: not-allowed;
}

/* busy 转圈：16px CSS 圆环，减少动态偏好下停转 */
.auth__spin {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid var(--fb-on-hero-pill);
  border-top-color: var(--fb-white);
  animation: fb-spin 0.8s linear infinite;
}

@keyframes fb-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .auth__spin {
    animation: none;
  }
}

/* 切换入口：44px 触控高、下划线偏移 2px、不用实心填充 */
.auth__switch {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 44px;
  margin-top: 16px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--fb-blue);
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.auth__switch:active {
  opacity: 0.7;
}

/* 页脚两行：上方 1px 虚线分隔 */
.auth__foot {
  margin: 16px 0 0;
  padding: 16px 0 0;
  border-top: 1px dashed var(--fb-line);
  text-align: center;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--fb-sub);
}

.auth__foot span {
  display: block;
}

.auth__foot span + span {
  margin-top: 2px;
}

/* ============================================================
   PC 端（≥900px）：左封面 46%（min 520 / max 880）+ 右暖纸卡片 max 420
   断点必须 900。
   ============================================================ */
@media (min-width: 900px) {
  .auth {
    flex-direction: row;
    min-height: 100vh;
  }

  .auth__hero {
    display: none;
  }

  .auth__cover {
    display: flex;
  }

  /* 右栏：暖纸内页背景，卡片垂直水平居中 */
  .auth__pane {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-top: 0;
    padding: 40px 32px;
    border-radius: 0;
    box-shadow: none;
    background-color: var(--fb-bg);
    min-height: 100vh;
  }

  .auth__pane-inner {
    max-width: 420px;
  }

  /* 卡片：边框 + 卡面圆角 + 纸纹 */
  .auth__card {
    padding: 36px 32px 32px;
    background-color: var(--fb-card);
    background-image: repeating-linear-gradient(0deg, var(--fb-paper-edge) 0 1px, transparent 1px 5px);
    border: 1px solid var(--fb-line);
    border-radius: var(--fb-radius-card);
    box-shadow: var(--fb-shadow-card);
  }
}

/* ============================================================
   窄栏淡出（mockup E 板图注「cover ≤540px 隐藏 cc2、票据降 opacity」）
   换算：cover 实宽 = clamp(520px, 46vw, 880px)。
   cover ≤ 540px ⟺ 46vw ≤ 540 ⟺ vw ≤ 1173.9，取 1173px 为档
   （1173×46% = 539.6px ≤ 540 命中；1174×46% = 540.04px > 540 回到全量构图）。
   900~1130px 段 cover 被 min-width 钳在 520px，同样 ≤540，一并覆盖。
   ============================================================ */
@media (min-width: 900px) and (max-width: 1173px) {
  .cc2 {
    display: none;
  }

  .tk-stack {
    opacity: 0.5;
  }
}

/* ============================================================
   超宽屏响应（mockup U 板 1920×1080，is-wide 静态修饰类改为视口媒体查询）：
   ① 内容上限 1680px 居中已在 .auth 常驻声明；
   ② 封面弹性吃宽已由 max-width 880 承担（1680 栏宽下 46% ≈ 773px）；
   ③ 宽栏装饰呼吸加一档：内衬、标语上距、水印与浮卡 / 票据右让位各放大一档，
      浮卡与小票元素本身尺寸不拉伸（保持既有宽高与倾斜角）；
   ④ 右栏纸纹填充三件套点亮，overflow 收边裁掉印章水印角部溢出。
   ============================================================ */
@media (min-width: 1680px) {
  .auth__cover {
    padding: 64px 88px;
  }

  .auth__cover-tag {
    margin-top: 56px;
  }

  .auth__cover-wm {
    top: 56px;
    right: 56px;
  }

  .cc1 {
    top: 340px;
    right: 88px;
  }

  .cc2 {
    top: 390px;
    right: 156px;
  }

  .cc3 {
    top: 448px;
    right: 76px;
  }

  .tk-stack {
    right: 64px;
    bottom: 64px;
  }

  .auth__pane {
    padding: 48px 64px;
    overflow: hidden;
  }

  .pane-deco,
  .pane-seal-wm {
    display: block;
  }
}
</style>
