# 灵犀首页胶囊改版 Demo

默认进入新任务首页。制作PPT、网站开发、制作视频进入对应一级入口；创作图片和数据分析保留首页选中，展示内容区与底部输入框。五类能力页底部均显示对应能力胶囊，hover 或键盘聚焦时提供退出入口，点击返回通用首页并保留草稿与附件。图片和数据分析页右上角另有常驻退出按钮。

所有入口共用未发送文字和附件。切换入口不创建历史任务，正式发送后才创建；各入口保留统一的二级任务栏。一级栏以原始线上 Figma 的36px按钮、2px间距为准，展开和收起时各项纵向位置保持一致，不含“助理”入口。靠近一二级分界线，在一级栏内出现12×24px拉手，点击切换图标文字／仅图标。窗口左上角的按钮单独控制二级任务栏。窗口顶栏不展示页面路径。

运行本地预览：`node tests/browser/serve-demo.cjs`，打开终端输出的本机地址。图标、案例图片和 MiSans 字体均为本地资源。图片工具和参数作为展示内容；PPT 展示最近文稿及分类模板，网站展示分类案例和搜索，视频展示类型入口及画面参考。专区案例与模板均为演示数据；继续使用已有问答与固定文件生成流程，未接入真实模板服务或视频生成服务。

首页浏览器验收：`node --test tests/browser/homepage.cjs`（需可用的 Playwright；可用 `CANVAS_BROWSER_PATH` 指定 Chromium）。覆盖共享草稿与附件、入口与退出、侧栏收起、历史任务创建，以及 WPS 原生能力调用和文件交付。

MiSans 来源：<https://github.com/dsrkafuu/misans>；字体版权与使用协议：<https://hyperos.mi.com/font/zh/faq/>。


[在线体验](https://angelopku.github.io/lingxi-canvas-docspace-wps-cli/homepagenew/)

演示灵犀在文件交付过程中调用 WPS CLI，以及对话、文件预览 mini 与文档空间之间的联动。

## 体验方式

进入“新任务”，发送“生成一个请假条吧”“生成PPT”“生成文档”或“生成表格”。

执行步骤依次追加。文件生成后，进入约 8 秒的 WPS CLI 图片导出环节，再进行视觉检查并交付文件卡片。WPS CLI 调用期间显示 WPS 标识和加载动效，点击调用行可在右侧灵犀工作台查看处理文件、能力、状态与输出结果；完成后仍可查看这次调用。

任务顶部持续显示耗时，当前操作标题随步骤更新，过程记录分别展示读取行数、写入字符数、思考与命令状态。WPS 执行时，标题与具体调用行同时展示 WPS Logo。

任务完成后，过程自动收进灵犀任务行，头像右下角附着 WPS 能力角标，正式回复和文件卡片继续展示。点击任务行展开过程，统计以一行文字展示本轮 WPS CLI 调用次数；历史任务中的角标静态显示。

过程追加时自动跟随到底部，手动向上滚动可暂停跟随，回到底部后恢复。文档空间 mini 与完整对话共享执行状态，交付的本地文件自动收录到对应会话文件夹。

文件生成、WPS CLI 调用和视觉检查为固定剧情模拟，不启动真实 WPS 进程。普通问答沿用 Demo 的模型配置，API Key 由体验者在设置中填写。

## 本地运行

直接打开 `index.html`，或在仓库目录启动静态服务：

```sh
python -m http.server 8080
```

浏览器访问 `http://localhost:8080/`。

## 验证

状态与请求测试：

```sh
node --test tests/*.test.cjs
```

页面测试需要 Playwright 和 Chrome / Chromium：

```sh
node --test tests/browser/wps-cli.cjs
```

可通过 `CANVAS_BROWSER_PATH` 指定浏览器可执行文件路径。测试截图写入 `tests/.artifacts/`，不纳入版本管理。

更多交互说明见 [WPS CLI体验说明](WPS%20CLI体验说明.md)。

## 发布

开发分支为 `homepagenew`。此版本发布到 `main` 分支的 `homepagenew/` 目录，GitHub Pages 继续从 `main` 根目录发布；原 WPS CLI Demo 保留在站点根地址。
