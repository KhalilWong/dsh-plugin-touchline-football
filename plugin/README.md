# Touchline Football — DSH 足球悬浮插件

为 DeepSeek Harness 提供可拖动的 2D 比赛小窗、比分胶囊、关键事件记录和本地逐帧回放。

[直播小窗截图](https://github.com/KhalilWong/dsh-plugin-touchline-football/blob/main/plugin/previews/live.png) · [8 秒回放动图](https://github.com/KhalilWong/dsh-plugin-touchline-football/blob/main/plugin/previews/demo.gif) · [回放静图](https://github.com/KhalilWong/dsh-plugin-touchline-football/blob/main/plugin/previews/replay.png)

直播截图使用大田韩亚市民对北京国安的历史比赛样本，位置由阵型和事件推演。动图和回放静图来自内置合成演示，点击比分胶囊里的「播放合成演示」即可体验。

[报告问题](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues/new?template=bug_report.yml) · [建议功能](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues/new?template=feature_request.yml) · [查看已有反馈](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues)

GitHub 反馈公开可见。请勿上传完整日志、会话或回放文件。配图只截插件小窗，先遮住账号、路径和凭据。

## 宿主要求

- Node.js 20+。
- DSH 宿主需支持 `dsh.bundle.patch`、`dsh.client`、`webServer.register`、`ctx.effect` 和 slots API。
- 使用 `shell.overlay` 与 `conversation.composer.dock` 两个插槽。
- React 及 JSX runtime 由宿主提供，不在插件中重复打包。

1.0.0 基于已在 Windows / DSH 0.2.3-alpha.2 完成验收的候选版，覆盖全新安装、从 0.8.3 升级，以及实际比赛直播与本地追踪回放的往返切换。

## 安装

在 DSH「插件 → 发现」搜索 `touchline`，核对作者 `KhalilWong` 和版本 `1.0.0` 后安装。市场索引可能稍晚更新；也可从 [GitHub Release](https://github.com/KhalilWong/dsh-plugin-touchline-football/releases/tag/v1.0.0) 下载 `dsh-plugin-touchline-1.0.0.tgz`，在“添加插件 → 安装第三方插件”中输入文件绝对路径并启用。无需构建源码。

## 从源码构建

开发者从项目根目录执行：

```sh
npm ci
npm run plugin:pack
```

产物为 `dist/dsh-plugin-touchline-<version>.tgz`。通过目标 DSH 版本的本地插件包安装入口导入此包；本项目不假定不同版本的安装命令一致。插件包名为 `dsh-plugin-touchline`，bundle patch 插入的行 ID 为 `web-ui-touchline`。启用后刷新 Web GUI；更新宿主侧代码后需重载插件行或重启宿主。

开发与验收也建议安装 `.tgz`，不要把源码目录以 `link:` 安装到宿主。本机 DSH 0.2.2-rc.1 的实际验收中，卸载链接插件清空了链接目标内容。每次更新先备份源码，构建新版本安装包，通过“插件 → 添加插件 → 安装第三方插件”输入 `.tgz` 的绝对路径，再启用插件；本机已验证直接安装新版本可更新同名包。切换安装来源后重启宿主以清除模块路径缓存。

## 配置

插件行配置支持：

```json
{ "source": "espn", "replayDir": "/absolute/path/to/replays" }
```

`source` 默认 `espn`。暂无直播时可点击比分胶囊的「播放合成演示」，立即体验 30 秒回放。使用自己的回放时，将 `replayDir` 指向本地文件夹，重新打开场次菜单即可刷新列表。

## 操作

- 胶囊点击显示/隐藏小窗，箭头菜单选择直播或回放。
- 拖动标题栏移动小窗；尺寸按钮切换三档尺寸；日志按钮切换关键事件带。
- `Ctrl+Shift+X` 隐藏/恢复小窗和胶囊。
- 没有直播但存在本地回放时，胶囊仍可用于进入回放。
- 回放按连续时钟插值播放；隐藏页面或卸下小窗画布时暂停推进，恢复后继续。
- 缺失追踪坐标的对象会隐藏，球缺失时标题提示“球位置缺失”，不会用事件推演补球路。
- 回放底部可拖动进度，或跳转到上下半场、换人前后与终场；时间为追踪录像累计时间（含补时，不含中场休息）。
- v3 回放支持替补球员，片段里的换人关系依据追踪出入场区间推断，不代表官方换人事件。

## 发布前宿主验收

1. 安装后确认 `/api/touchline/health` 返回成功，小窗和胶囊正常挂载。
2. 验证直播轮询、换场、拖动、尺寸、事件带及老板键。
3. 直播切回放后等待至少两个轮询周期，确认回放球队不被直播响应覆盖，再切回直播。
4. 禁用插件后确认路由、插槽、样式和快捷键清理；重新启用后正常恢复。
5. 验证无直播、无回放及上游断网场景。

## 数据边界

直播正常轮询目标为 5 秒（不含上游自身延迟），失败时退避；底部显示事件推演与同步状态。无新坐标时停留在最后事件位置，球员保持有限的阵型调整。画面不是连续真实追踪；不能用这次同步优化承诺电视直播级实时性。

直播使用 ESPN 公开接口，球员位置由事件和阵型推演，不是实时光学追踪。MIT 许可覆盖本项目代码，不授予第三方赛事数据使用权。上游接口可能变化；发布包不包含赛事数据、下载样本或队徽文件。

HTTP 路由使用宿主认证并限制为 owner；旧宿主通过 `connection.admit()` 检查，缺少可验证身份时拒绝访问。
