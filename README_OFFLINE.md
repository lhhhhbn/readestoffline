# Readest Offline（双端本地离线定制版）

基于开源跨平台电子书阅读器 [Readest](https://github.com/readest/readest)（v0.12.26）深度定制的 **Windows / Android 完全离线本地版**。

## 核心定制亮点

1. **零账号、完全本地离线**
   - 彻底剥离 Supabase Auth、Readest Cloud、Readest Voice 登录依赖与付费门控，解除设备数与功能限制。
   - 清除 PostHog / Sentry 遥测、自动更新与分享入口，大幅瘦身包体；保留 WebDAV / OneDrive / S3 / KOSync 等全部第三方同步后端，并引入独立进度时间戳 `progressUpdatedAt` 防止多端同步回退。
2. **阅读与排版体验增强**
   - 修复大体积 PDF 翻页滞后、页码抖动、固定版式双页页码显示与 Android 高分平板 PDF 先糊后清问题。
   - 手机端新增**横竖屏独立布局记忆**（竖屏自动切单页并禁用双页，旋转屏幕自动还原）。
   - 外接蓝牙翻页器支持自定义毫秒级**双击与长按**手势识别。
   - 本地字体导入新增 **`.ttc`**（字体集合）与 **`.fon`**（位图字体）支持。
   - 内置多款国内免 Key 免费翻译提供方（Bing / 火山 / 有道 / MyMemory / Lingva）。
3. **双端内置浏览器与密码自动填充**
   - Windows 与 Android 双端内置独立浏览器，支持地址栏、书签、历史、下载与跨平台密码保存/自动填充。
   - 完整修复 Z-Library 等站点二级登录页密码自动填充与保存失效问题。
4. **Windows 全窗口系统托盘守护**
   - 支持最小化/关闭到任务栏托盘，单一守护进程覆盖书架、独立阅读窗与内置浏览器所有窗口。
   - 关闭最后一个独立阅读窗口后，点击托盘“显示所有窗口”自动恢复并刷新书架页。
5. **本地诊断与可维护工程体系**
   - 内置 5 级分级 JSONL 本地诊断日志器，便于真机排错。
   - 完整修改清单与上游同步 SOP 见 [docs/FORK_CUSTOMIZATIONS.md](docs/FORK_CUSTOMIZATIONS.md)，子模块补丁位于 `patches/foliate-js-android-pdf-and-diag.patch`。

## 快速构建

> 环境要求：Node.js 22+、pnpm、Rust toolchain（Windows `x86_64-pc-windows-gnu` / Android `aarch64-linux-android` NDK）。

```powershell
# 1. 初始化子模块并应用 foliate-js 补丁
git submodule update --init --recursive
git -C packages/foliate-js apply ../../patches/foliate-js-android-pdf-and-diag.patch

# 2. 安装依赖
pnpm install --frozen-lockfile

# 3. 构建 Windows x64 NSIS 安装包
.\scripts\build-windows-x64.ps1

# 4. 构建 Android arm64 APK
.\scripts\build-android-arm64.ps1
```

## 云端构建（GitHub Actions）

仓库已内置零官方密钥依赖的云端构建工作流 [`.github/workflows/build-offline.yml`](.github/workflows/build-offline.yml)：

1. 打开 GitHub 仓库的 **Actions** → 选择 **Build Readest Offline** → 点击 **Run workflow**；
2. 按需勾选构建 Windows x64（`.exe`）、Android arm64（`.apk`）以及是否自动发布到 **Releases**；
3. 构建完成后直接在 Actions 页面下载 Artifact（或从 Releases 下载）。

> 可选：如需 Android 使用固定自有签名密钥，可在仓库 **Settings → Secrets and variables → Actions** 中配置 `ANDROID_KEY_BASE64`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`；未配置时会自动使用自签名证书打包可直接安装的 Release APK。

## 详细说明文档

- 全部定制提交清单、Submodule 补丁维护与上游 `rebase` 同步流程：[docs/FORK_CUSTOMIZATIONS.md](docs/FORK_CUSTOMIZATIONS.md)
