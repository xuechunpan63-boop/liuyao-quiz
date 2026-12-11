# 刘瑶的App · 高校教师资格证 5 科离线刷题 PWA

跨平台（**iOS / iPadOS / Android / Windows / macOS**）纯本地离线桌面刷题应用，预置已扫描清洗去重的 **5 科 1,764 道题库**（`IndexedDB` + `Service Worker` 全量离线缓存，首次打开后断网/飞行模式 100% 可用）。

---

## 一、目录结构

```text
E:\project\bb\liuyao-quiz-pwa\
├── index.html                   # PWA 主入口（含 iOS 全屏与桌面图标 Meta）
├── manifest.webmanifest         # PWA 桌面安装清单（名称：刘瑶的App）
├── sw.js                        # Service Worker 全量离线缓存脚本
├── .nojekyll                    # GitHub Pages 静态直出标记
├── 启动本地预览.bat              # Windows 双击一键本地预览
├── css/app.css                  # 适配 iPhone 刘海/灵动岛安全区样式（隐藏滚动条+全圆角胶囊底栏）
├── js/
│   ├── scanner.js               # 浏览器端 .docx / .txt / .json 增量题库扫描去重器
│   ├── db.js                    # IndexedDB 本地离线数据库引擎
│   └── app.js                   # 刷题/背题/模拟考/全局秒搜/个人笔记/备份恢复控制器
├── data/
│   ├── manifest.json            # 5 科题库元数据清单
│   └── questions_all.json       # 1,764 道去重标准化题库数据
├── icons/
│   ├── apple-touch-icon.png     # iPhone / iPad 桌面专属图标 (180x180)
│   ├── icon-192.png             # PWA 标准图标 (192x192)
│   ├── icon-512.png             # PWA 高清图标 (512x512)
│   └── icon-maskable-512.png    # 自适应遮罩图标
└── .github/workflows/
    └── deploy-pages.yml         # GitHub Pages 自动部署工作流
```

---

## 二、3 分钟免费发布到 GitHub Pages（让 iPhone 随时访问）

1. 登录您的 GitHub，点击右上角 **`+` → `New repository`**：
   - **Repository name**：例如填 `liuyao-quiz`
   - 选择 **Public**（公开仓库可免费开启 GitHub Pages HTTPS 服务），点击 **Create repository**。
2. 在本目录（`E:\project\bb\liuyao-quiz-pwa`）打开终端执行推送：
   ```powershell
   git remote add origin https://github.com/<您的GitHub用户名>/liuyao-quiz.git
   git branch -M main
   git push -u origin main
   ```
   *(或者直接在网页端点击 `uploading an existing file`，把本文件夹内的文件拖进去提交即可。)*
3. 开启 GitHub Pages：
   - 进入仓库顶部 **`Settings`** → 左侧栏点击 **`Pages`**。
   - 在 **Build and deployment -> Source** 选择 **`Deploy from a branch`**，Branch 选择 **`main` / `/(root)`** 并点击 **Save**（或直接选 **`GitHub Actions`**）。
   - 等待约 30~60 秒，页面顶部即会生成专属 HTTPS 地址：
     `https://<您的GitHub用户名>.github.io/liuyao-quiz/`

---

## 三、iPhone / iPad「添加到主屏幕」操作步骤（生成桌面离线 App）

1. 用 iPhone 自带的 **Safari 浏览器** 打开上述 `https://...github.io/liuyao-quiz/` 网址（等待 1~2 秒让 1,764 道题自动写入本地离线库）。
2. 点击 Safari 底部中间的 **「分享」图标（方框向上箭头 `↑`）**。
3. 向上滑动菜单，点击 **「添加到主屏幕」** → 右上角点击 **「添加」**（名称已自动预填为 **`刘瑶的App`**）。
4. 返回 iPhone 桌面，点击 **`刘瑶的App`** 图标即可进入**全屏无地址栏**的沉浸式刷题界面，此后即使开启飞行模式也可随时离线刷题！
