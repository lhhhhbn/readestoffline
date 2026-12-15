# Readest Local Fork 修改点清单与上游同步指南

> 本文档持续记录本 Fork 相对上游 `upstream/main`（`https://github.com/readest/readest.git`）的全部定制修改、Submodule 补丁与构建优化配置，确保上游更新时可通过 `git rebase` + 补丁重放快速、完整复用。
>
> **维护约定**：每次新增功能、修复 Bug 或调整埋点时，务必按职责独立提交 Commit，并同步更新本文档的「修改点总览」与（如涉及 submodule）`patches/` 目录。

---

## 一、主仓库修改点总览（相对 `upstream/main`）

| 顺序 | Commit | 主题 | 核心改动与涉及文件 | 上游修复后可移除？ |
|---|---|---|---|---|
| 1 | `df8362fa3` | 去除登录、解锁本地完全自定义与第三方集成同步 | - `apps/readest-app/src/utils/access.ts`：关闭所有客户端付费/Premium 门控，解锁自定义字体/翻译/TTS/第三方云同步，移除设备数上限<br>- `apps/readest-app/src/context/AuthContext.tsx`、`utils/nav.ts`、`app/auth/page.tsx`、`app/user/page.tsx`、`services/sync/cloudSyncProvider.ts`：去除 Supabase Auth 与 Readest Cloud 登录依赖<br>- `components/settings/IntegrationsPanel.tsx`、`app/library/components/{SettingsMenu,BookItem,LibraryEmptyState}.tsx`、`useLibraryRefresh.ts`、`ViewMenu.tsx`、`useSync.ts`：清理登录/升级入口，保留全部第三方同步后端<br>- 对应 5 个权限/同步单元测试更新 | 否（长期 Fork 核心定制） |
| 2 | `cfe2e16c2` | 修复 Windows 宿主机交叉编译 Android 时 `turso_ext` 误判目标 OS | - `Cargo.toml`、`Cargo.lock`、`packages/turso_ext/`：通过 `[patch.crates-io]` 将 `turso_ext/build.rs` 中的 `cfg!(target_os = "windows")` 改为 `CARGO_CFG_TARGET_OS`，修复 `ld.lld: unable to find library -ladvapi32` | 是（上游升级 `turso_ext` 后可 drop） |
| 3 | `4e883353a` | 新增可导出诊断日志器与阅读器/翻页/打开耗时埋点 | - `apps/readest-app/src/utils/diagnosticLogger.ts`（3000 条环形缓冲、JSONL 导出、`globalThis.__readestDiagLog` 钩子）及单测 `src/__tests__/utils/diagnosticLogger.test.ts`<br>- `apps/readest-app/src/components/settings/MiscPanel.tsx`：设置 → Custom 顶部新增 Diagnostic Logs 开关/清空/导出<br>- 翻页链路埋点：`iframeEventHandlers.ts`、`usePagination.ts`、`nativePageTurn.ts`、`capturedTurn.ts`<br>- EPUB/书籍打开全链路埋点：`readerStore.ts`、`libs/document.ts`、`FoliateViewer.tsx` | 按需保留 |
| 4 | `af0325491` | 修复 PDF 仿真/翻书点按翻页滞后一整拍 & EPUB 仿真/翻书右下角页码抖动 | - `apps/readest-app/src/app/reader/utils/retainedPageTurn.ts`：`!this.supports(style)` 且无活跃 push 时直接同步调用 `super.beginDrag()`，消除微任务延迟导致同步 `endDrag(true)` 落空的问题（附回归单测 `retained-page-turn.test.ts`）<br>- `apps/readest-app/src/app/reader/hooks/useCapturedTurn.ts`：EPUB 缓冲翻页 `getContentRect()` 排除顶部 `.sectioninfo` 和底部 `.progressinfo`，避免旧页码被截进相邻页纹理造成翻页跳闪/抖动 | 是（上游合入同类修复后可 drop） |
| 5 | `ae7b86da2` | 上游同步文档、Submodule 补丁归档与多核并行编译加速配置 | - `docs/FORK_CUSTOMIZATIONS.md`<br>- `patches/foliate-js-android-pdf-and-diag.patch`<br>- `.cargo/config.toml`<br>- `scripts/build-android-arm64.ps1` | 否（长期维护工具链） |
| 6 | `bcf6ee9ae`..`68b95ff0a` | 全格式翻页页码防抖、分级日志系统、网盘同步全流程埋点/远端清除/全局开关、全局护眼覆盖层 | - `apps/readest-app/src/app/reader/hooks/useCapturedTurn.ts`：`getContentRect()` 统一对全文件类型（含横屏双页 PDF）裁除 `.sectioninfo`/`.progressinfo`<br>- `apps/readest-app/src/utils/diagnosticLogger.ts`、`components/settings/MiscPanel.tsx`、`__tests__/utils/diagnosticLogger.test.ts`：重构 5 级分级日志、精简模式、15000+ 高容量环形缓冲、分级开关与对象模块开关<br>- `apps/readest-app/src/services/sync/file/{syncControls,engine,runLibrarySync}.ts`、`useLibraryFileSync.ts`、`useFileSync.ts`、`FileSyncForm.tsx`、`GlobalSyncControlsForm.tsx`、`IntegrationsPanel.tsx`：全流程同步日志埋点、5 大网盘统一“清除网盘应用文件”按钮（仅删 `<rootPath>/Readest`）、7 类同步触发时机与 7 类同步对象全局开关<br>- `apps/readest-app/src/components/EyeProtectionOverlay.tsx`、`components/settings/theme/EyeProtectionSettings.tsx`、`Providers.tsx`、`ThemePanel.tsx`、`ViewMenu.tsx`、`LibraryHeader.tsx`、`types/settings.ts`：覆盖全软件界面的护眼滤光层（可开关、可调强度、预设+自定义色）及书架/阅读器快捷开关 | 按需保留 |
| 7 | `8d85120a5` | 独立阅读进度时间戳 `progressUpdatedAt`、逐本严格校验、四层防竞争落盘保护与修复 `onLibraryChange` 5 秒死循环 | - `types/book.ts`、`services/sync/file/wire.ts`、`services/sync/file/merge.ts`：新增独立 `progressUpdatedAt` 进度时钟，逐本严格按 `remoteProgTs > localProgTs` 保留时间靠后的阅读进度（`mergeBookConfig` & `mergeBookMetadata`）<br>- `store/bookDataStore.ts`、`useProgressAutoSave.ts`、`services/sync/file/appLocalStore.ts`、`useFileSync.ts`：翻页即刻打独立进度时间戳、按 `bookHash` 串行化磁盘写入、同步拉取/推送/落盘前重读内存与磁盘最新状态并用 `preserveFresherProgress` 兜底，彻底消灭同步与本地保存竞争导致的进度丢失<br>- `useLibraryFileSync.ts`：修复依赖整个 `settings` 对象导致的 5 秒死循环同步<br>- 新增单测 `src/__tests__/utils/progress-timestamp-sync.test.ts` | 按需保留 |
| 8 | `897d3f7db`..`772c69a8a` | 清除官方遥测（PostHog/Sentry）瘦身包体、移除云端下载阻塞、新增 4 个免费翻译提供方与全语言翻译补全 | - `context/PHContext.tsx`、`utils/telemetry.ts`、`app/error.tsx`、`components/Providers.tsx`、`components/settings/ControlPanel.tsx`、`src-tauri/tauri.conf.json`、`src-tauri/gen/android/app/{build.gradle.kts,src/main/AndroidManifest.xml}`：彻底解耦 `posthog-js` 与 Android `io.sentry:sentry-android`，移除遥测弹窗与设置入口，瘦身 JS/原生包体<br>- `hooks/useMakeBookAvailable.ts`：移除点击云端书籍下载时的全屏 `setLoading(true)` 阻塞遮罩，改为后台非阻塞下载<br>- `services/translators/providers/{bingFree,mymemory,lingva,googleAlt,index}.ts`：新增 Bing Free、MyMemory、Lingva（多实例自动回退）、Google Mirror 4 个免 Key 免费翻译提供方<br>- `public/locales/*/translation.json`：补全全部新增功能的中英繁体及全语言翻译词条 | 否（长期 Fork 定制） |
| 9 | `cdba18d52`..`66a5e340d` | 修复 Bing 翻译与报错后服务商切换、移除 DeepL 登录引擎并新增国内免费 API、修复点按控制栏抖动、移除分享书籍、修复固定版式双页页码、合并同步策略与开关到全局控制 | - `services/translators/providers/{bingFree,volcengine,youdao,index}.ts`、`custom/deepl.ts`、`hooks/useTranslator.ts`、`app/reader/components/annotator/TranslatorPopup.tsx`、`services/constants.ts`、`src-tauri/tauri.conf.json`：改写 `bing-free` 直连 `cn.bing.com/ttranslatev3`（替代已下线 `edge.microsoft.com/translate/auth`），新增火山翻译与有道翻译两个国内免 Key 直连提供方，移除需要登录的内置 DeepL，修复 `useTranslator` 异步滞后与 `TranslatorPopup` 竞态导致报错后无法切换服务商的问题并增加重试按钮<br>- `app/reader/hooks/useCapturedTurn.ts`：打开/关闭浮动控制栏（`hoveredBookKey`）及系统状态栏（`systemUIVisible`）不再触发原生截屏层失效/重截/重盖，彻底消除点按屏幕中间打开控制栏时的整屏画面抖动<br>- `ViewMenu.tsx`、`ReaderContent.tsx`、`Bookshelf.tsx`、`BookshelfItem.tsx`、`BookDetailModal.tsx`、`BookDetailView.tsx`、删除 `ShareBookDialog.tsx`：移除全部“分享书籍”入口与弹窗代码<br>- `utils/progress.ts`、`app/reader/components/ProgressBar.tsx`：所有固定版式文件（PDF/CBZ/Fixed-Layout EPUB 等）在非滚动双页模式下，右下角页码统一取当前屏幕上显示的最靠后页码（`resolveFixedLayoutDisplayPage`）<br>- `types/settings.ts`、`services/sync/file/{syncControls,runLibrarySync}.ts`、`app/reader/hooks/useFileSync.ts`、`components/settings/integrations/{GlobalSyncControlsForm,FileSyncForm}.tsx`：将各网盘单独的同步策略、完全同步、上传书籍文件、同步自定义字体全部迁入并合并到全局同步控制<br>- 补全 35 个语言包新词条并新增单测 `src/__tests__/utils/fork-v2-fixes.test.ts` | 否（长期 Fork 定制） |
| 10 | `76e35b57e` | 根治关闭状态栏后翻页抽动与长按选择文字时光标乱动（全格式通用） | - `apps/readest-app/src/app/reader/utils/nativePageTurn.ts`：`prepareCapture` 仅在实际存在未缓存相邻页且需 `previewPage` 翻页截屏时才挂载 `op:cover`/`op:idle`（消除大量无效盖层/撤层闪烁）；`#stopWarm()` 不再清空已缓存的 `#keys`，避免中止预热击穿现有纹理缓存<br>- `apps/readest-app/src/app/reader/hooks/useCapturedTurn.ts`：禁止 `NativePageTurn` 在 `touchstart` 阶段抢跑 `prepareCapture`，防止长按选字、点击控制栏或点按翻页时在手指底下盖层/偷换页面导致光标乱动与翻页抽动 | 是（上游合入同类修复后可 drop） |
| 11 | 本轮提交 | 书架与阅读页菜单内置护眼强度调节滑块与护眼设置快捷跳转按钮 | - 新增 `apps/readest-app/src/components/EyeProtectionMenuControl.tsx` 并接入 `app/library/components/SettingsMenu.tsx` 与 `app/reader/components/ViewMenu.tsx`：菜单内直接开关护眼、拖动滑块调节 5%~70% 强度（拖动时自动启用），并附带 `MdTune` 小按钮一键跳转至 `Theme -> Eye Protection Mode`（`settings.theme.eyeProtection`）详细设置 | 否（长期 Fork 定制） |
| 12 | `70979a59a` | 彻底移除更新与关于 Readest、解耦 Rust Sentry、全面清理全应用死代码/死路由/死资源并关闭 Sentry Sourcemap 打包 | - 删除 `AboutWindow.tsx`、`UpdaterWindow.tsx`、`helpers/updater.ts`、`SupportLinks.tsx`、`LegalLinks.tsx`、`app/updater/`、`src-tauri/src/{nightly_update,sentry_config}.rs`，解耦 `SettingsMenu`、`BookMenu`、`ControlPanel`、`CommandPaletteProvider`、`commandRegistry`、`library/page`、`reader/page`、`Reader`、`nativeAppService`、`bridge`、`src-tauri/{lib.rs,build.rs,Cargo.toml,tauri.conf.json,capabilities/*}` 中的更新、关于及 Sentry 依赖<br>- 全面扫描并删除全应用死路由与死代码（`app/{auth,user,s,link,api}`、`pages/`、`libs/{payment,readestVoice,crosspoint,shareServer,statsArchive,replica*,syncDevices,user}`、`utils/{telemetry,deepl,iap,r2,s3,usage,cors,publicFetch,queue,object,bookFileKey,syncDevices,txt-worker*}`、`workers/txt-converter.worker.ts`、`public/.well-known` 及无引用组件/Hook/测试），将仍被第三方网盘 OAuth 使用的 `nativeAuth.ts` 迁移至 `services/sync/providers/oauth/nativeAuth.ts`<br>- `next.config.mjs` 关闭 `productionBrowserSourceMaps: false`（移除约 135.8 MB 仅用于 Sentry 的 `.js.map` 打包产物），大幅瘦身 APK | 否（长期 Fork 定制） |
| 13 | `a4a623223`..`c7a43274f` | 手机端横竖屏独立布局设置 & 竖屏禁用固定版式双页并旋转自动切单页 + Windows x64 构建脚本 | - `types/settings.ts`、`utils/orientationLayout.ts`、`helpers/settings.ts`、`app/reader/hooks/useOrientationLayoutSync.ts`、`app/reader/components/{ReaderContent,FoliateViewer,ViewMenu}.tsx`、`components/settings/LayoutPanel.tsx`：手机端布局设置顶端新增“横竖屏独立设置”开关，开启后分别记忆横竖屏下的“布局-段落”、“布局-页面”及固定版式四选一布局（单页/双页/上下滚动/左右滚动）并在旋转时自动切换，关闭时将当前设置应用于横竖屏；手机端竖屏下固定版式菜单双页图标自动置灰禁用，横屏双页旋转至竖屏时自动切换为单页模式（Windows 桌面端完全隔离）<br>- `Cargo.toml`、`scripts/build-windows-x64.ps1`：补齐 `tauri-build` 本地补丁并新增 Windows x64 NSIS 一键构建脚本（自动打包 `WebView2Loader.dll`）<br>- 补齐 35 个语言包词条并新增单测 `src/__tests__/utils/orientation-layout.test.ts` | 否（长期 Fork 定制） |
| 14 | `723770503`..`95d787bd4` | 双端独立内置浏览器、跨平台密码保存与自动填充、WebView2 渲染/下载修复与废弃 API 替换 | - `apps/readest-app/src-tauri/src/{web_browser.rs,web_browser_chrome.js,web_browser_autofill.js}`、`src-tauri/plugins/tauri-plugin-native-bridge/android/src/main/java/WebBrowserController.kt`、`services/webBrowser/browserStore.ts`：Windows（WebView2 顶栏 + 内容双 WebView）与 Android 原生独立内置浏览器，支持地址栏同步、书签/历史、下载确认与跨平台账号密码保存/自动填充<br>- 修复桌面 WebView2 下载 UI 线程死锁与 `webview-data-url` 能力缺失，替换 Android 与 Web 已废弃平台 API | 否（长期 Fork 定制） |
| 15 | 本轮提交 | 翻页器双击/长按手势、`.ttc`/`.fon` 字体格式支持、彻底移除护眼模式、Z-Library 登录页自动填充 6 根因修复、Windows 全窗口系统托盘守护与回书架规则 | - `src/utils/hardwareKeys.ts`、`hooks/usePagination.ts`、`components/settings/PageTurnerSettings.tsx`：外接翻页器支持自定义毫秒级双击/长按识别与按键映射<br>- `src/utils/font.ts`、`styles/fonts.ts`、`store/customFontStore.ts`、`components/settings/CustomFonts.tsx`、`hooks/useFileSelector.ts`：新增 `.ttc` 字体集合与 `.fon` 位图字体格式解析与导入支持<br>- 彻底删除护眼模式入口、覆盖层、设置项、Android 原生控制器与国际化词条（删除 `EyeProtectionOverlay.tsx`、`EyeProtectionMenuControl.tsx`、`EyeProtectionSettings.tsx`、`EyeProtectionOverlayController.kt`）<br>- `src-tauri/src/{web_browser.rs,web_browser_autofill.js}`、`WebBrowserController.kt`、`MainActivity.kt`、`__tests__/services/webBrowser/webBrowserAutofill.test.ts`：实地排查并双端修复 Z-Library 二级登录页 6 处密码自动填充/保存拦截（隐藏 iframe 通信、注入时机、`fixed` 模态框可见性、明文切换/XHR 禁用干扰、`onPageFinished` 延迟与子域/Shadow DOM 匹配）<br>- 新增 `src-tauri/src/windows/tray.rs` 并更新 `src-tauri/src/{lib.rs,window_state.rs,windows/mod.rs}`、`src/app/reader/components/ReaderContent.tsx`、`src/utils/window.ts`：Windows 端新增覆盖所有窗口的系统托盘常驻守护；当最后一个被关闭的窗口为独立阅读窗时，点击托盘“显示所有窗口”统一打开并刷新书架页，彻底消除空白阅读窗 | 否（长期 Fork 定制） |

---

## 二、Submodule 修改点（`packages/foliate-js`）

`packages/foliate-js` 是独立 Git Submodule，更新上游子模块后会重置工作区，因此修改以补丁文件归档在主仓库：

- **补丁文件**：`patches/foliate-js-android-pdf-and-diag.patch`
- **目标文件**：`packages/foliate-js/pdf.js`
- **修改内容**：
  1. **修复 Android 大分辨率平板 PDF 换页先模糊后清晰**：保留 iOS WKWebView 的保守限制（`MAX_RENDER_DPR = 2`、`MAX_CANVAS_PIXELS = 2048 * 1536`），对 Android 放宽为 `ANDROID_MAX_RENDER_DPR = 3` 与 `ANDROID_MAX_CANVAS_PIXELS = 4096 * 2560`，平板常规阅读一步到位按原生 `devicePixelRatio` 渲染，避免 150ms 后 `updateDetail` 叠层闪烁及触发 `canvasObserver` 击穿原生翻页缓存；仅在深度放大超限时回落到局部高清层。
  2. **PDF 渲染与清晰层诊断埋点**：通过 `globalThis.__readestDiagLog?.('pdf', ...)` 零依赖记录 `render-start`、`render-canvas-mounted`、`render-complete`、`detail-schedule`、`detail-start`、`detail-done`、`detail-skip`。
- **更新补丁命令**（每次改完 `packages/foliate-js` 后执行）：
  ```powershell
  git -C packages/foliate-js diff --output=../../patches/foliate-js-android-pdf-and-diag.patch -- pdf.js
  ```

---

## 三、上游更新同步流程（SOP）

```powershell
# 1. 拉取上游最新代码
git fetch upstream

# 2. 暂存/清理 foliate-js 工作区（补丁已保存在 patches/）
git -C packages/foliate-js checkout -- .

# 3. 将本 Fork 的原子 commits 变基到 upstream/main
git rebase upstream/main
# 若上游已合入某项修复（如 turso_ext 或 RetainedPageTurn），rebase 冲突时直接 git rebase --skip

# 4. 同步子模块并重放 foliate-js 补丁
git submodule update --init --recursive
git -C packages/foliate-js apply ../../patches/foliate-js-android-pdf-and-diag.patch

# 5. 安装依赖并验证
pnpm install --frozen-lockfile
cd apps/readest-app
pnpm exec tsc --noEmit
pnpm exec dotenv -e .env -- vitest run src/__tests__/utils/diagnosticLogger.test.ts src/__tests__/utils/native-page-turn.test.ts src/__tests__/utils/retained-page-turn.test.ts
```

---

## 四、硬件并行编译加速配置（零运行时性能损失）

针对多核大内存宿主机（如 Ryzen 9 9955HX 16C/32T + 32GB RAM），在不降低 `opt-level = 3` 运行时优化等级的前提下消除串行瓶颈：

1. **Cargo / Rust（`.cargo/config.toml`）**：
   - `build.jobs = 32`：跑满全部逻辑核心。
   - `profile.release.codegen-units = 16` + `lto = "thin"`：覆盖上游 `codegen-units = 1` 的单核串行代码生成，使用多核并行 ThinLTO 保持同等运行时性能与体积，大幅缩短增量/全量编译时间。
   - `[target.aarch64-linux-android] rustflags = ["-C", "link-arg=-Wl,--threads=32"]`：启用 NDK `ld.lld` 32 线程并行链接。
2. **Gradle / Kotlin（本地未跟踪文件 `apps/readest-app/src-tauri/gen/android/gradle.properties`）**：
   ```properties
   org.gradle.jvmargs=-Xmx6144m -XX:+UseParallelGC -Dfile.encoding=UTF-8
   org.gradle.parallel=true
   org.gradle.caching=true
   org.gradle.workers.max=16
   kotlin.incremental=true
   kotlin.daemon.jvmargs=-Xmx4096m
   ```
   *(若重新执行 `pnpm tauri android init`，需重新覆盖此配置)*
3. **一键构建脚本（`scripts/build-android-arm64.ps1`）**：
   ```powershell
   # 完整构建（前端 + Rust + Android APK + 自动签名校验 + 输出耗时）
   .\scripts\build-android-arm64.ps1

   # 仅改 Rust/Android 时跳过 Next.js 前端构建
   .\scripts\build-android-arm64.ps1 -SkipFrontend

   # Windows x64 NSIS 安装包构建（自动打包 x64 WebView2Loader.dll）
   .\scripts\build-windows-x64.ps1
   ```

---

## 五、后续修改登记区

> 之后每次新增修改，按「Commit / 改动摘要 / 涉及文件 / 是否影响 submodule」追加到上方表格并更新对应 patch。
