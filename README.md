# Touchline Football

**在 DeepSeek Harness（DSH）中查看足球比分、比赛事件和 2D 球场，支持本地追踪回放。**

[市场安装](#安装) · [下载 1.5.0](https://github.com/KhalilWong/dsh-plugin-touchline-football/releases/tag/v1.5.0) · [配置说明](plugin/README.md) · [报告问题](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues/new?template=bug_report.yml) · [建议功能](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues/new?template=feature_request.yml) · [更新记录](CHANGELOG.md)

<p align="center">
  <img src="plugin/previews/live.png" width="41%" alt="直播小窗，第 32 分钟大田韩亚市民 1–0 北京国安，下方显示第 25 分钟的进球">
  <img src="plugin/previews/demo.gif" width="56%" alt="合成回放动图，展示球员跑位、足球移动和播放进度">
</p>

**直播小窗**用 ESPN 公开比赛样本重现了 2026 年 11 月 24 日大田韩亚市民对北京国安的第 32 分钟。比分和进球来自比赛记录，球场位置根据阵型和事件推演。公开数据可能延迟或缺失。

**回放动图**截取自 1.0.0 内置合成演示的前 8 秒。点击比分胶囊中的「播放合成演示」即可体验完整的 30 秒。[查看回放静图](plugin/previews/replay.png)

**1.5.0 新增**跨日选场、延时看球、关键事件回看、统计与阵容、本地导入、逐帧和轨迹。顶部显示比赛进度，球场角标显示位置事件的分钟。同一位置事件持续显示 30 秒后，底栏会在刷新时提示。[查看更新](CHANGELOG.md) · [操作说明](plugin/README.md)

## 能做什么

- **比赛小窗**：可拖动、可切换尺寸，配合会话输入区的比分胶囊。
- **比分与事件**：选择直播场次，查看比分和关键事件；默认使用 ESPN 公开接口，无需付费数据源。
- **本地回放**：支持播放/暂停、整场追踪、换人、进度跳转与帧间插值。没有直播时也能进入回放。
- **快捷隐藏**：按 `Ctrl+Shift+X` 同时隐藏或恢复小窗和胶囊。

## 安装

在 Windows / DSH 0.3.0-rc.2 上验证了 1.5.0 候选版。详见[安装与升级验收](docs/acceptance-1.5.0-rc.1.md)和[位置停更与恢复实测](docs/acceptance-1.5.0-rc.2.md)。

1. 在 DSH 打开「插件 → 发现」，选择 **Awesome DSH Plugin 插件精选**，搜索 **`touchline`**。
2. 核对作者 **`KhalilWong`**、版本 **`1.0.0`**，点击「安装」，完成后点击「立即启用」。
3. 返回会话页面，在输入区的比分胶囊中选择直播或回放。若界面未更新，刷新 Web GUI；更新宿主代码后可能需要重载插件或重启 DSH。

普通用户无需克隆仓库或执行构建命令。可用 Release 中的 `SHA256SUMS-1.0.0.txt` 校验下载文件。

**市场还显示旧版时**，可刷新索引，或从 [Release](https://github.com/KhalilWong/dsh-plugin-touchline-football/releases/tag/v1.5.0) 下载 [dsh-plugin-touchline-1.5.0.tgz](https://github.com/KhalilWong/dsh-plugin-touchline-football/releases/download/v1.5.0/dsh-plugin-touchline-1.5.0.tgz)，在「插件 → 添加插件 → 安装第三方插件」输入文件绝对路径。内部包名仍为 `dsh-plugin-touchline`，已有配置可沿用。[npm 1.5.0](https://www.npmjs.com/package/dsh-plugin-touchline/v/1.5.0)

## 没有直播时如何体验

“暂无直播”表示当前数据源没有返回正在进行的比赛，不会自动生成虚构直播。真实赛事回放需要本地数据文件。

1.5.0 内置 30 秒合成演示。点击胶囊的「播放合成演示」即可播放、暂停和拖动，无需配置目录或下载赛事文件。

需要真实追踪回放时，可按[数据源说明](docs/data-sources.md)获取 Metrica 官方开放样本；整场转换命令为：

```sh
npm run data:fetch -- --game 1 --full --fps 10
```

详细配置见[插件说明](plugin/README.md)。

## 数据与已知限制

- 直播比分和事件来自 ESPN 公开接口，可能延迟、缺失或发生结构变化；连续球员位置由引擎推演。
- 5 秒是正常轮询目标，不代表真实直播端到端延迟。断流时保留最后位置，界面显示同步状态。
- 真实 DSH 的安装升级、访问检查、挂载清理和回放已验收。候选版的真实直播观测分别记录来源事件时间、插件收包和界面更新，见[直播采样记录](docs/acceptance-1.5.0-rc.1.md)。没有现场视频的同步时基，不能据此保证端到端低延迟。
- 回放精度取决于导入数据。官方 Metrica 第 1 场整场回放及六次换人已本地验证，样本不随安装包分发。

证据：[宿主与清理验收](docs/acceptance-2026-11-11.md) · [整场回放验收](docs/acceptance-0.7.0.md) · [直播同步验收](docs/acceptance-0.8.2.md)。

## 开发

使用 Node.js 22（与 CI 一致），在仓库根目录运行：

```sh
npm ci
npm run plugin:pack   # 类型检查、单元测试、构建和打包
```

产物为 `dist/dsh-plugin-touchline-<version>.tgz`。开发验收也使用 `.tgz` 安装：本机宿主卸载 `link:` 插件时曾清空源码链接目标，见[记录](docs/acceptance-2026-11-10.md)。

```sh
npm run check:plugin  # 本机 Edge 中的模拟宿主回归
npm run check:live    # 直播同步与运动约束回归
npm run check:review  # 即时回看、统计和比分更正
npm run check:controls # 赛程、导入、快捷键与会话入口
npm run check:motion  # 事件推演对照，需本地追踪和事件样本
npm run check:replay  # 官方样本回放回归，需先获取数据
npm run release:prepare # 生成安装包、源码归档、清单与校验文件
```

独立网页仅用于开发调试，使用方式见[开发指南](docs/development.md)。正式交付物为 DSH 插件。

| 目录 | 用途 |
| --- | --- |
| `plugin/` | 插件宿主接口、客户端、小窗与胶囊 |
| `plugin/host/sources/` | 数据源及归一化 |
| `src/lib/engine.ts`、`src/replay/` | 共用球场引擎与回放 |
| `src/App.tsx`、`src/components/`、`server/` | 本地调试页面与服务 |
| `tests/`、`scripts/` | 测试、打包及数据转换 |

## 贡献与许可

先[查看已有反馈](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues)，也可以直接[报告问题](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues/new?template=bug_report.yml)或[建议功能](https://github.com/KhalilWong/dsh-plugin-touchline-football/issues/new?template=feature_request.yml)。贡献代码请阅读[贡献指南](CONTRIBUTING.md)。

**反馈公开可见。** 直播问题可注明对阵双方和比赛分钟，回放问题可注明播放时间。无需上传日志或回放文件。如需配图，请仅截取插件小窗，遮住账号、聊天内容、本机路径和凭据。

代码采用 [MIT](LICENSE) 许可。第三方赛事数据适用其自身条款，不在 MIT 授权范围内。发布包不含赛事数据、下载样本或队徽文件。发布流程见[发布指南](docs/releasing.md)。

HTTP 路由使用宿主认证并限制为 owner；旧宿主通过 `connection.admit()` 检查。缺少可验证身份时拒绝访问。七条接口的访问控制复验见[验收记录](docs/acceptance-1.5.0-rc.2.md)。
