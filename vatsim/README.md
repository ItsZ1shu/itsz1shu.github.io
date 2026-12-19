# 近期航班翻牌显示器

`vatsim/index.html` 的「近期航班」是一块由 VATSIM 真实记录驱动的翻牌显示器：每班航班可以展开航路、关联 Bilibili 视频并生成可分享的飞行记录卡片。牌面下方的「更多记录」进入 `vatsim/archive/`，可以查看 VATSIM 当前还能查到的全部历史航班。页面不依赖第三方框架，也不需要构建步骤。

## 数据从哪里来

- **来源**：[VATSIM Core API](https://vatsim.dev/api/core-api/members-api-history/) 的 `members/{cid}/history` 与 `members/{cid}/flightplans`。
- **成员**：默认是 `1958356`（紫薯的 VATSIM CID）。如需更换，修改 `scripts/update_vatsim.py` 里的 `DEFAULT_MEMBER_ID`。
- **整理规则**：只保留飞行员连线；同一呼号 5 分钟内的断线重连合并为一班；过滤不足 5 分钟的记录；优先用 `connection_id` 关联飞行计划，否则用同呼号、同时间段最近的预提交计划；按开始时间从新到旧取 6 班。
- **展示字段**：呼号、起降机场、机型、北京时间开始时间、连线时长、完整航路、飞行计划信息。

> VATSIM Core API 不返回浏览器跨域（CORS）响应头，所以浏览器不能直接请求它。GitHub Actions 每小时运行脚本，把整理好的同源快照写到 `vatsim/flights.json`；Bilibili 列表也采用同样的静态快照方式（`vatsim/videos.json`），前端只读取这些同源文件。

## 更多记录（完整归档）

- **数据文件**：`vatsim/archive.json`，由 `scripts/update_vatsim_archive.py` 生成。
- **来源**：VATSIM 旧版公开 Ratings API 的 `/api/ratings/{cid}/connections`（全部连线，包含飞行员与 ATC）和 `/api/ratings/{cid}/flight_plans`（全部已提交飞行计划）。v2 Core API 只返回最近 50 份飞行计划，所以归档改用能取到全部计划的 v1 端点。
- **整理规则**：复用 `update_vatsim.py` 的同呼号 5 分钟断线重连合并、5 分钟过滤与飞行计划匹配逻辑。当前快照为 2026-03-29 至 2026-12-19 的 450 次飞行员连线，合并为 230 班；其中 227 班匹配到飞行计划，3 班只有呼号与连线时段，页面上会如实标为「航线未归档」。
- **覆盖范围**：只包含 VATSIM 当前还保留的历史；快照中的 `coverage` 字段记录了起止时间，页面会显示实际范围。早期记录若 VATSIM 没有返回飞行计划，就无法补出机场与航路。
- **接口提醒**：Ratings API 有速率限制（429 时返回 `Retry-After`）。脚本会按提示等待并重试；如果最终失败，会保留上一份 `archive.json` 并正常退出，不阻塞其他更新。

## 自动更新

工作流位于 `.github/workflows/update-vatsim-flights.yml`：

1. 每小时第 17 分钟（UTC）运行，也可以在仓库的 **Actions → Update VATSIM flight board → Run workflow** 手动触发。
2. 调用 VATSIM Core API 更新近期航班，调用 VATSIM Ratings API 重建完整归档，并尝试从 Bilibili 公开投稿列表同步飞行视频；VATSIM 请求失败会重试，Bilibili 或 Ratings API 暂不可用时会保留上一份对应快照。
3. 只有内容变化时才提交 `vatsim/flights.json` / `vatsim/archive.json` / `vatsim/videos.json`，随后通过 GitHub API 请求重建 GitHub Pages，避免 `GITHUB_TOKEN` 推送不触发 Pages 构建的问题。

如果仓库长期没有新提交，GitHub 可能暂停定时工作流；到 Actions 页面手动运行一次即可。
如果工作流在 `git push` 时提示权限不足，请在仓库 **Settings → Actions → General → Workflow permissions** 中允许工作流读写仓库内容。

## 本地预览

在本目录的上一级（仓库根目录）运行：

```powershell
python -m http.server 8765
```

然后打开 <http://127.0.0.1:8765/vatsim/>。不要直接双击 HTML 文件，浏览器在 `file://` 下不会允许读取 `flights.json`。

只重新生成数据快照：

```powershell
python scripts/update_vatsim.py
python scripts/update_vatsim.py --dry-run
python scripts/update_vatsim_archive.py
python scripts/update_vatsim_archive.py --dry-run
python scripts/update_bilibili.py
python scripts/update_bilibili.py --dry-run
```

## 调整显示内容

- 成员 CID 与默认记录数：`scripts/update_vatsim.py` 的 `DEFAULT_MEMBER_ID`、`DEFAULT_MAX_FLIGHTS`。
- 浏览器端最多渲染 6 行：`js/flights-board.js` 的 `MAX_FLIGHTS`。如果改大，请同时调整 `scripts/update_vatsim.py` 的 `DEFAULT_MAX_FLIGHTS`。
- 翻牌板内部样式在 `css/flights-board.css`，全站视觉、字体、圆角与断点在 `css/site.css`；字体为自托管的 Barlow Condensed（许可证见 `fonts/OFL.txt`）。
- 三条手工整理的回放链接在 `vatsim/index.html` 的「视频回放」中；`scripts/update_bilibili.py` 会把最新飞行视频同步到 `vatsim/videos.json`，脚本顶部可以修改 Bilibili UID 和飞行视频关键词。新视频的标题或简介只要包含 VATSIM、X-Plane、MSFS、模拟飞行、机模、Volanta 等飞行关键词，就会进入下一份快照；Minecraft / CS 等会被排除。没有命中关键词的视频不会自动收录。
- 前端会展示最新视频，并按呼号、明确航线、到达机场与日期尝试关联到具体航班。同一个视频只分配给最接近的一次航班，避免重复航线上的旧航班抢到视频。
- Bilibili 的公开投稿列表不是正式开放 API，可能触发风控；脚本失败时会保留上一份快照并正常退出，不会让整个更新工作流失败。匹配不到对应视频的航班不会强行展示视频链接。

## 交互

- 点击任意一行（或用键盘操作 `<summary>`）展开、收起完整航路。
- 点击「复制航路」复制飞行计划航路；HTTPS / localhost 下使用 Clipboard API，旧浏览器有回退方案。
- 点击「分享航班」打开分享卡片：分享图由 Canvas 实时绘制（1080×1350 PNG，不是页面截图），可保存图片、复制链接、复制纯文字或调用系统分享。
- 分享链接 `?flight=<id>&f=<压缩航班数据>` 完全由静态页面解析：即使该航班以后离开牌面，也能凭 URL 里的数据打开同一张卡片；不需要任何后端服务或额外权限。
- 若 Bilibili 视频的标题 / 简介匹配到当前航班，展开详情和分享弹窗会显示「相关视频」链接。
- 近期航班牌面下方点击「更多记录」进入 `/vatsim/archive/`：230 班历史记录按北京时间月份分组，可按呼号、机场、机型、航路搜索，或只筛选「有视频」的航班。展开后显示连线时段、用时、计划信息、航路与相关视频。
- 归档页每条有飞行计划的记录都有「生成分享卡片」链接，它把航班数据放进 URL 并打开近期航班页的分享弹窗；分享卡片与数据仍全部在前端生成，不需要后端。
- 右上角刷新按钮重新读取 `flights.json`；刷新失败会保留上一次成功的数据并显示 `OFFLINE`。
- 已适配 `prefers-reduced-motion`：减少动态效果时直接切换字符，不播放翻牌动画。
