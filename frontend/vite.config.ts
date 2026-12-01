import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

import legacy from '@vitejs/plugin-legacy'
import vue from '@vitejs/plugin-vue'
import type { OutputAsset, OutputChunk } from 'rollup'
import { defineConfig } from 'vitest/config'
import type { Plugin } from 'vite'

const FRONTEND_ROOT = fileURLToPath(new URL('.', import.meta.url))

// 从 package.json 读取版本号并注入到前端（顶部版本标识用）。
const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8'),
) as { version: string }

/**
 * 构建元数据（短提交号 + 构建日期）：只用于报 bug 时定位构建，
 * 不是版本事实源——版本号三处一致性仍由 scripts/verify-version.sh 守门。
 *
 * 优先级：Docker / CI 显式传入的环境变量 > 本地 git > unknown。
 * 之前只读 git，而 Docker 构建上下文排除了 .git，导致容器里产出的前端
 * 一律显示 unknown（CI 明明已经把 BUILD_HASH 传给了 Go 阶段）。
 */
function buildHash(): string {
  const fromEnv = process.env.FAMBEAN_BUILD_HASH?.trim()
  if (fromEnv !== undefined && fromEnv !== '') {
    return fromEnv
  }
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd: FRONTEND_ROOT,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return 'unknown'
  }
}

function buildDate(): string {
  const fromEnv = process.env.FAMBEAN_BUILD_DATE?.trim()
  if (fromEnv !== undefined && fromEnv !== '') {
    // CI 传的是完整 ISO 时间戳，票面按「构建日期」展示到日即可。
    return fromEnv.slice(0, 10)
  }
  return new Date().toISOString().slice(0, 10)
}

/**
 * SW 首屏预缓存清单插件（PWA 冷启白屏根治）。
 *
 * 为什么在构建期生成而不是 sw.js 里硬编码：entry JS/CSS 都带内容 hash，
 * 每次构建都会变；写死清单等于每次发版都失效。generateBundle 能拿到本次
 * 真实产物对象，直接取 isEntry chunk（index + legacy modernPolyfills 的
 * polyfills）与入口 CSS asset 的 fileName，零新依赖、零 hash 猜测。
 *
 * 清单是独立 JSON asset，不进 dist/assets/*.js，因此对全站 JS gzip 门禁零影响。
 * SW install 逐项缓存、单项失败不阻断；清单缺失时降级为只缓存壳（旧行为）。
 */
function precacheManifestPlugin(): Plugin {
  return {
    name: 'fambean-precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const outputs = Object.values(bundle)
      // legacy 的 modernPolyfills 与 index 都是注入 index.html 的 module script，
      // 两者都标记为 isEntry；懒加载 chunk 不算，避免把 echarts 也塞进首屏预缓存。
      const entryChunks = outputs.filter(
        (item): item is OutputChunk => item.type === 'chunk' && item.isEntry,
      )
      const entryNames = new Set(entryChunks.map((chunk) => chunk.name))
      // Vite 把入口 CSS 放在 asset 里，name 与 entry chunk 同名（index.css）。
      const entryCss = outputs.filter((item): item is OutputAsset => {
        if (item.type !== 'asset' || !item.fileName.endsWith('.css')) return false
        const name = item.name ?? ''
        const base = name.replace(/\.css$/, '')
        return entryNames.has(base) || base === 'index'
      })
      const urls = [
        '/',
        './manifest.json',
        './favicon.png',
        './icons/Icon-192.png',
        ...entryChunks.map((chunk) => `./${chunk.fileName}`),
        ...entryCss.map((asset) => `./${asset.fileName}`),
      ]
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: `${JSON.stringify(urls, null, 2)}\n`,
      })
    },
  }
}

// Vite 配置：入口为 frontend/index.html，产物输出到 frontend/dist。
// base 用相对路径，方便反代到任意子路径；legacy 兜底 Safari 14。
export default defineConfig({
  base: './',
  plugins: [
    vue(),
    legacy({
      targets: ['Safari >= 14'],
      // 不生成旧浏览器 chunk（现代构建本身已降到 es2015），只补现代浏览器缺失的 polyfill。
      renderLegacyChunks: false,
      modernPolyfills: true,
    }),
    precacheManifestPlugin(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD_HASH__: JSON.stringify(buildHash()),
    __APP_BUILD_DATE__: JSON.stringify(buildDate()),
  },
  build: {
    // 注意：不能输出到 ../web（那是 Flutter 源目录），统一落在 frontend/dist。
    // Vite 的 root 是 frontend/，此处写 'dist' 即计划里的 frontend/dist；
    // 若照字面写 '../dist' 会落到仓库根目录（与后端二进制目录冲突）。
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2015',
    rollupOptions: {
      output: {
        // echarts 与 zrender 合并成**一个**确定性命名的 chunk：
        // ①不给 Rollup 自由拆成 2~3 片的机会（否则三页各拉一次碎片）；
        // ②账单/统计/资产统计三页共享同一份缓存，第二页不再重复下载；
        // ③命名固定含 "echarts"，供 scripts/check-bundle-size.mjs 定位与门禁。
        // 注意：不能用 legacy- / polyfills- 前缀（scripts/compat.mjs 会跳过该前缀，
        // 等于让兼容扫描对 echarts 形同虚设）。
        // 刻意**不**把 tslib 并进来：目前只有 echarts/zrender 声明它，无害；但将来任何
        // 模块静态 import 'tslib'，就会被迫连带下载整个 echarts chunk（约 174 KB），
        // 而「单块 + 总量」两条门禁恰好都查不出这种搭车。
        manualChunks(id: string) {
          if (/[\\/]node_modules[\\/](echarts|zrender)[\\/]/.test(id)) {
            return 'echarts'
          }
          return undefined
        },
      },
    },
  },
  server: {
    proxy: {
      // 开发期跨域：前端始终请求相对 /api，由 Vite 转发到后端。
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // 把 `[Vue warn]` 从噪音提升为失败（见 setupVueWarn.ts 的三条约束说明）。
    setupFiles: ['./src/test/setupVueWarn.ts'],
    // 部分平台下多 worker 并发写 vite-node 的 SSR 临时缓存会触发 EPERM，
    // 导致部分测试文件加载失败；顺序执行测试文件即可稳定全绿。
    fileParallelism: false,
  },
})
