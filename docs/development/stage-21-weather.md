# 第二十一阶段 · 岛上天气、阵雨氛围与伙伴避雨

本记录说明 Astrisle 在星岛 3D 场景与观星台中引入的天气系统，涵盖天气状态机、天空云层与海面联动、环境雨声与静音控制、空闲伙伴自动避雨与任务即时打断，以及减少动效和 2D 模式适配。

## 1. 天气状态机与模式控制

- **四种模式（`IslandWeatherMode`）**：在 [天气状态模块](../../apps/client/src/island-weather.ts) 与 [实时天气 Hook](../../apps/client/src/use-island-weather.ts) 中定义 `clear`（晴朗）、`auto`（自动天气）、`rain`（阵雨）与 `clearing`（雨后放晴）。
- **平滑过渡与默认确定性**：天气强度、云层覆盖度、降水密度与放晴散雾系数随时间平滑插值。默认值为 `clear`（晴朗），确保既有自动化 UI 测试与首次打开时的画面保持稳定一致；选择 `auto` 时按岛上时间周期自动在晴朗、阵雨与雨后放晴之间切换。
- **双入口控制与本机持久化**：
  - [工作室设置面板](../../apps/client/src/components/SettingsPanel.tsx) 的「岛屿与场景」分区提供「岛上天气」下拉框与「静音环境雨声」复选框，复用 [StudioPrimitives](../../apps/client/src/components/StudioPrimitives.tsx) 的 `WeatherOptions`。
  - [App 主壳](../../apps/client/src/App.tsx) 在观星台标题下的 `.observatory-bar` 中并排放置天色选择器、紧凑型天气选择器（`观星台天气`）与静音切换按钮（`Volume2` / `VolumeX`），在 `390×844` 窄视口下自动换行对齐，避免重叠或横向溢出。[样式表](../../apps/client/src/styles.css)
  - 偏好分别持久化在 `localStorage` 的 `astrisle.weatherMode` 与 `astrisle.weatherMuted`，并实时透传给 [3D 场景入口](../../apps/client/src/Scene.tsx)。

## 2. 观星台天穹、云层、海面与雨声联动

- **天穹云幕与星光遮蔽**：[宇宙与天穹背景](../../apps/client/src/CosmicBackdrop.tsx) 根据当前云量与降水强度压暗高空星群与银河尘带，同时调节云层厚度与雾色；进入 `clearing`（雨后放晴）后云隙打开、星光与天光重新浮现。
- **雨丝、水面波纹与海面响应**：[天气视觉层](../../apps/client/src/IslandWeatherVisuals.tsx) 渲染倾斜雨丝与地面／水面涟漪，并与 [岛屿地形与海面](../../apps/client/src/IslandLandscape.tsx) 联动加深雨天海面色调与浪涌质感。
- **程序化环境雨声与静音**：[雨声音频引擎](../../apps/client/src/island-weather-audio.ts) 按当前降水强度动态调制柔和环境雨声，无外部音频资产依赖；在用户显式开启「静音环境雨声」、切回晴朗天气或离开 3D 场景时立即静音并释放播放增益。

## 3. 伙伴自动避雨与任务即时打断

- **遮蔽点位与设施**：[岛屿设施](../../apps/client/src/island-facilities.ts) 在玻璃花房内与花港建筑屋檐下登记避雨点位，保持单点位单人占用、与其他休闲设施一致的轮换规则。
- **空闲避雨与任务优先**：[岛屿活动调度](../../apps/client/src/island-activities.ts) 在降雨达到阈值且伙伴空闲时，将原本的露天散步或露天休闲切换为前往最近可用避雨点位；雨势减弱或进入 `clearing` / `clear` 后恢复正常散步与休闲。
- **任务与交接即时打断**：一旦当前委托有新任务、复核或交接事件分派给正在避雨的伙伴，调度层立即终止避雨状态，引导伙伴沿可行走路径返回工位执行真实任务，不影响运行时调度与任务时效。

## 4. 减少动效与 2D 模式兼容

- **减少动效（`prefers-reduced-motion` / 「减少角色动作」）**：关闭连续雨滴粒子运动、海面动态波浪与角色自动避雨寻路循环，保持按需渲染与低功耗静帧，同时保留当前天气对应的静态天色与云雾氛围。
- **2D 模式**：2D 工作概览不挂载 WebGL 场景与环境雨声引擎，避免后台渲染或意外音频播放；用户仍可在「工作室设置」中修改天气与静音偏好，切回 3D 场景时即时生效。
