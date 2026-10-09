# 连续分段算法 v3 / Laya v4

状态：**算法、Laya HTTP 适配与运行接线已实现；真实语料质量待评测**。

核心仍为“统一输入 → 处理 → 保存”。输入阶段完成正文整理；本算法只在 Processor 内组织片段，不删除内容或改写正文。

## 使用

在 `config/.env` 中设置 `CHUNKING_STRATEGY=budget`，重启后普通入库、后台切片升级、重解析脚本均通过同一个工厂选用 BudgetProcessor。省略该项或设为 `legacy` 时继续使用 v2。

使用 `CHUNKING_STRATEGY=budget-laya` 选择 Laya 边界评分，输出独立的 chunkingVersion=4。配置示例：

```dotenv
CHUNKING_STRATEGY=budget-laya
LAYA_BASE_URL=http://<laya-host>:8010
LAYA_MODEL=multilingual
LAYA_API_KEY=
LAYA_TIMEOUT_MS=60000
LAYA_BATCH_SIZE=4
LAYA_MAX_LEN=4096
```

根地址不包含 `/health`；支持反向代理路径前缀。模型显式选择 multilingual，避免英文窗口自动路由到更短的模型上下文。认证可选，通过 Bearer header 传递；请求拒绝 HTTP 重定向。

接入验证已将用户提供的 Laya 地址和推理参数写入本地 `.env`，切片策略保持原值（未设置时为 legacy）；没有启动数据重建。启用 budget 或 budget-laya 后，现有访问时升级机制会将被命中的旧切片提交为相应版本升级任务，生成向量并在完整写入后切换活动版本。相同正文的普通重复摄入仍跳过处理；强制重解析保留原有 force 行为。

回切 legacy/budget 只改变后续处理策略，不会自动降级已发布的更高版本。当前检索兼容 v1/v2/v3/v4；旧应用需先支持新版本的不重叠拼接语义再读取新数据。

## 算法

1. **识别单元**：按段落、标题、列表、Markdown 表格和 fenced code 识别正文结构，记录 UTF-16 原文起止位置。标题尽量跟随后续正文。过长段落按句子、结构块按行拆分；仍超长的单元在 Unicode code point 边界分割。这里是有限的结构识别器，不是完整 CommonMark 解析器。
2. **构造窗口与评分**：为每个相邻单元边界提供左右各最多三个单元，按窗口预算缩短两侧上下文。可注入 BoundaryScorer，按边界 ID 回传 dependency、separation、confidence。默认不调用模型，使用标题变化、同块关系和少量中英文承接词的结构评分。
3. **连续分段**：动态规划比较可行连续区间。目标包含片段结尾切断依赖的代价、片段内部混合主题的代价、长度偏离目标的代价及每片固定成本。原文顺序与完整覆盖是硬约束。
4. **生成片段**：正文是原文的连续不重叠区间，连起来严格等于统一输入。标题、章节路径和超长表格/代码的延续上下文只加到 embeddingText。随后向量化，按所选方案以 chunkingVersion=3 或 4 保存。

设前 j 个单元的最低成本为 dp[j]：

```text
dp[0] = 0
dp[j] = min(dp[i] + cost(units[i..j)))
```

只枚举满足预算和单元数量上限的区间。使用内部边界代价的前缀和，数值求解的候选数量为 O(nK)，K 为每片最大单元数；文本组装、计数及外部模型调用另计。相同成本时选择更早的起点，使结果确定。

## 预算与参数

运行工厂使用以下固定初始参数，可在独立实验中通过 BudgetProcessor 构造参数覆盖：

| 参数 | 默认值 | 含义 |
|---|---:|---|
| maxSize | 1000 | 完整 embeddingText 的硬上限 |
| targetMin / targetMax | 400 / 800 | 长度软目标区间；短文和文末可以更短 |
| windowSize | 2000 | 标准渲染后的评分窗口上限 |
| windowUnits | 3 | 左右各最多观察多少单元 |
| maxUnitsPerChunk | 64 | 连续分段枚举的单元数上限，属于可行解约束 |
| batchSize | 32 | 每次请求评分的边界数量，批次串行处理 |
| minConfidence | 0.6 | 低于该值使用结构评分 |
| cutWeight / keepWeight | 2 / 1 | 切断依赖与保留主题边界的成本权重 |
| lengthWeight / chunkCost | 0.5 / 0.15 | 长度惩罚和每片固定成本 |

**当前默认计数单位为 UTF-16 字符，不是 token。** 由于现有 EmbeddingProvider 没有提供模型 tokenizer，第一版显式沿用字符计数，不用字符数冒充 token 数。TextMeasure 接口接受 `unit` 和 `count(text)`；接入模型专用 tokenizer 后，必须同时重新配置长度及窗口预算，并评测结果。

每个候选都对最终 embeddingText 计数，包含标题、章节和延续上下文；不假设单元 token 数精确可加，也不因一个候选超限就跳过其他候选。超长单元的二分兜底只保证选到的前缀实际可容纳，非单调 tokenizer 不保证前缀长度最大。标题等上下文使单个字符都无法容纳时明确报错。

评分窗口使用独立预算及 `renderWindow`。模型适配器应对相同渲染内容评分，并另外为自己的指令、选项和协议包裹预留上下文预算。若模型与 Embedding 使用不同 tokenizer，应由模型适配器进一步检查其真实输入上限；本版默认窗口是字符约束。

## 评分接口与失败行为

`BoundaryScorer.score(windows)` 返回每个窗口对应的边界 ID 和三个 [0,1] 数值。允许返回顺序变化；缺失、重复 ID、NaN 和越界分数均拒绝。评分服务异常直接使本次处理失败，不静默生成一套不同版本的片段。低置信度才显式回退到结构分数，诊断中的 source 标记实际来源。

结构规则是本地基线，不能保证理解语义。Laya 适配器已实现；领域分数校准、扩大窗口二次判断仍待评测，不将回退后的结构分数称为 Laya 判断。

### Laya 协议与置信度

适配器调用 `POST /v1/systemone/batch`，使用 `states` 和共享 `questions`。每个窗口同时回答 dependency 和 separation 两个 choice 问题；选项 A 表示存在对应关系，B 表示不存在。两者的 `probabilities.A` 分别作为分段代价信号。

接受门槛使用两个答案 `confidence` 的较小值，不用 `answer_confidence`（获胜选项的概率）或 `action.act_probability` 代替。模型显式 abstention/low_confidence 时令置信度为 0。当前 0.6 门槛沿用算法默认，尚未对这个模型和任务做校准。

单次 HTTP 最多处理 LAYA_BATCH_SIZE 个窗口，顺序分批，不自动重试。固定 `head_max_len=512`，正文输入上限由 LAYA_MAX_LEN 指定。强制检查服务的 `usage.truncated`、`state_tokens_dropped`、`truncated_questions`：有截断或缺少这些元数据时拒绝整次处理。因此服务需要提供完整响应，不能启用删除这些字段的 Jev strict 投影。

超时、HTTP 失败、非法分布、结果数量不匹配及截断均转换为 `BOUNDARY_SCORING_FAILED`（HTTP 502），处理失败后不调用 Embedding、不发布新片段；低置信度才走结构回退。错误信息不带远端响应正文或认证信息。

服务协议参考：[laya-serve 实现](https://github.com/NandhaKishorM/laya/blob/main/laya/serve.py)。

`BudgetProcessor.inspect(input)` 返回片段、源区间、预算单位、全部边界决策及总成本，不生成向量；`preview(input)` 返回相同算法生成的片段。注入外部评分器时，这两个方法仍会调用评分器。默认本地结构模式可完全离线预览。

Processor 对外保持原有 ProcessedDocument 契约。源位置和评分诊断目前属于 inspect/preview 输出，尚不持久化到 PG/ES；保存的正文仍可按顺序无损拼回。`splitBlock` 表示片段结束于某个超长原始块内部，不表示已经证明事实完整。

以后部署新的模型 checkpoint、问题模板、预算或策略时，应分配新的切片版本，并明确沿用不重叠正文的拼接语义，不能用相同版本混装不同算法。v3 对应结构评分，v4 对应本次固定问题模板与 Laya 多语言模型方案；自定义构造选项用于离线实验。服务别名可随部署变化，升级服务前需核对 `/health` 中的 checkpoint revision，并评估是否需要新的切片版本。

## 与旧数据协作

v1/v2 片段有重叠，现有检索与正文恢复会消除匹配的首尾文本。v3/v4 正文没有重叠，因此其相邻片段按原样拼接。重复数字、重复句子和边界空白都是源内容，不能再去重。

新版没有沿用旧切块器的数字片段过滤。正文整理属于输入阶段；本算法保证收到的内容全部有归属。表头/代码开头可在向量化上下文中重复，正文中只保存一次。单个分割后的表格行或代码片段不保证能独立渲染为完整 Markdown，应通过全文或邻接上下文阅读。

## 验证与后续评测

自动测试覆盖：提前切分保护结论与条件、动态规划与小规模全枚举最优解一致、完整覆盖及原文偏移、标题/表格/fenced code、中文与非 BMP 字符、完整渲染预算、窗口限制与批处理、低置信度及异常评分、Embedding 失败，以及 v3 检索和正文恢复不误删重复内容。

运行 `npm run laya:check` 可对中英文合成样例执行真实边界评分，输出原始分数、实际采用的评分来源、切片范围与耗时。该命令不连接 PG/ES、不调用 Embedding，也不重建历史数据。

2026-10-10（Asia/Shanghai）实测服务健康，multilingual 在 CPU 上运行，checkpoint revision 为 `7b928d828b7b0e022f929d9bd2e44165aa270148`。两个样例各有两个边界：

| 样例 | 请求及分段耗时 | 两个边界的 confidence | 采用 Laya 分数 | 原文覆盖 |
|---|---:|---|---:|---|
| 英文结论/条件/备份主题 | 1125 ms | 0.0805、0.2467 | 0 / 2 | 完全一致 |
| 中文结论/条件/备份主题 | 1857 ms | 0.0924、0.2440 | 0 / 2 | 完全一致 |

这证明了请求、校验、低置信度回退和无损切片链路可用，**未证明 Laya 改善切点**。四个边界均低于 0.6，实际使用结构评分；不能靠调低门槛或把较大的选项概率当作 confidence 来宣称质量提升。

真实质量下一步比较同一批文章的 v2/v3/v4 切点与实际查询证据：结论/条件分离、孤立引言、主题混杂、片段数量、长度和耗时，同时记录模型评分采纳率。当前未执行真实 PG/ES 升级。
