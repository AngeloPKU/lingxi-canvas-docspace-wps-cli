# 灵犀 WPS CLI 交互 Demo

[在线体验](https://angelopku.github.io/lingxi-canvas-docspace-wps-cli/)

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

GitHub Pages 从 `main` 分支根目录发布静态文件。
