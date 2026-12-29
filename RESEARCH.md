# T-Argus 选型与覆盖范围

## 技术路线

采用 Node.js 24、Pi Agent Core、Pi AI、SQLite 与原生 Web 界面。一个进程负责定时采集、分析队列、通知队列和管理界面。一个 SQLite 文件保存来源、运行历史、快照、版本链、复核、用量和任务。没有额外的向量库、消息队列或浏览器服务。

| 候选 | 借鉴或取舍 |
|---|---|
| [Pi Agent Core](https://github.com/earendil-works/pi/blob/main/packages/agent/README.md) 与 [Pi AI](https://github.com/earendil-works/pi/tree/main/packages/ai) | 采用本地已安装的 1.12.0。复用模型流、消息生命周期、工具执行与 Agent Loop。业务层只定义一个只读快照工具、分析提示和校验。当前只接入 OpenAI 兼容 Chat Completions。 |
| [OpenCode SDK](https://opencode.ai/docs/build/sdk) | 支持进程内托管，适合复用完整开发会话。当前法规任务不需要工作区、开发命令与插件体系，因此未引入。 |
| [OpenAI Agents SDK](https://github.com/openai/openai-agents-js) | 具备工具和多智能体编排。当前只有一个分析角色，沿用工作区中的 Pi 即可。 |
| [LangGraph](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/overview.mdx) | 可表达长流程和共享状态。当前按单文件和单任务提交，失败从任务边界重试。出现跨岗位、多日审批再考虑引入。 |
| [changedetection.io](https://github.com/dgtlmoon/changedetection.io/wiki/JSON-Selector-Filter-help) | 借鉴先选择稳定内容再比较。法规还需要按法律标识、关联类型、版本日期决定比较对象。 |

**检索策略**　固定官方入口、限定下载范围、先查元数据再取正文。Pi 按需阅读前后版本，最多请求 4 轮、读取 8 次。单次读取上限 3000 字符，差异提示只取前 4000 字符，序列化上下文超过 22000 字符停止。每份文件重新开始会话，当前未接入长期对话压缩。对大范围修订的分析可能只覆盖部分章节。

**证据链**　保存原始字节和 SHA-256、采集地址、官方入口、采集时刻及规范化文本。对同一对象只比较紧邻版本。文本相同且文件标识相同会跳过，纯二进制重排不新增版本。模型报告接受前检查结构、引文与行号，不能验证法律解释。档案具备文件校验能力，数据库本身不具备防篡改签章。人工核查仍是必要步骤。

## 官方来源

| 来源 | 第一版监测边界 | 本机验证 |
|---|---|---|
| [欧委会拖拉机法规目录](https://single-market-economy.ec.europa.eu/sectors/automotive-industry/legislation/wheeled-agricultural-or-forestry-tractors_en) 与 [CELLAR 知识图谱](https://op.europa.eu/en/web/cellar/cellar-data/metadata/knowledge-graph) | 以 167/2013、1322/2014、2015/68、2015/208、2015/504、2018/985 为关联查询起点。查询英文修订、提案、勘误、补充、废止与合并文本关系。每个法规首次导入最近两版合并文本，另取最近四份相关文件的正文，剩余旧文件存索引。后续新文件取正文。 | 首轮 33 条，其中 16 份正文。复跑 0 新增。 |
| [欧亚经济委员会](https://eec.eaeunion.org/comission/department/deptexreg/tr/bezopSH.php) | ТР ТС 031/2012 目录正文、HTTPS 链接和基础 PDF。未自动合并历次修订，未覆盖全部征求意见稿。 | 首轮 2 条，复跑 0 新增。 |
| [OECD Tractor Codes](https://www.oecd.org/en/topics/tractors.html) | 优先从目录发现链接，同时维护 11 份官方固定地址。核验英文 Code 2–10、[当年修订说明](https://www.oecd.org/content/dam/oecd/en/topics/policy-sub-issues/tractors/00B-CoverPage-EN.pdf)和通则 PDF 的标识与年份，并对照[理事会决定修订沿革](https://legalinstruments.oecd.org/en/instruments/OECD-LEGAL-0334)。 | 目录请求仍遇到 403，官方 PDF 可直接访问。11 份 2026 年 PDF 和 1 份修订记录已入库，第二轮 0 新增。 |
| [ISO 分类目录](https://committee.iso.org/ics/65.060.10/x/) | 合并 ICS 65.060.10 和 ISO/TC 23 的 [SC 2](https://committee.iso.org/committee/47012/x/catalogue/)、[SC 3](https://committee.iso.org/committee/47022/x/catalogue/)、[SC 4](https://committee.iso.org/committee/47032/x/catalogue/) 目录。按项目 ID 去重，保存 HTML 表格行，含撤销、删除及非拖拉机的相邻农机项目。 | 405 行归并为 261 个项目，第二轮 0 新增。只跟踪编号、标题和阶段，不含标准正文。同一标准的新项目 ID 会单独入库。 |
| [WTO ePing](https://eping.wto.org/en/Search?freeText=tractor) | 使用公开网页检索服务，逐页校验页号、总数、重复 ID 和缺页。保存独立通报行的 JSON、日期和官方链接。联合通报可能一条编号对应不同申报成员。 | 英文 tractor 返回 11 页 1040 条，标题、说明、产品、ICS 二次筛选入库 318 条，第二轮 0 新增。其中 141 条带农林关键词，另 177 条待判断。 |

### 0.1.1 采集边界

- OECD 主题页无法访问时无法发现额外文件或链接更名。若固定链接失效、文件编号不符、年份不一致或早于决定修订年份，巡检报错。年份检查无法排除同年旧版本。修订说明首页有使用限制标记，程序不将这份文档交给模型。
- [ISO Open Data](https://www.iso.org/open-data.html) 全量下载仍遇到 403 或超时，保留为可选模式。该模式基于 [iso_deliverables_metadata](https://www.iso.org/open-data.html#iso_deliverables_metadata)，采用 [ODC-By 1.0](https://opendatacommons.org/licenses/by/1-0/)。该许可说明仅适用于开放数据集。
- WTO 网页检索服务与订阅 API 不同，无需密钥，接口可能变化。关键词可能漏掉仅用编码或部件名描述的通报。初次调研保留了 ePing 原件链接，升级后的附件归档和引用跟踪范围见 [WTO 附件与技术影响](README.md#wto-附件与技术影响)。农林关键词只作分流，通报不等同于生效要求。
- 2026-12-29 本地首轮合计 626 条版本记录。ISO 目录、OECD PDF 没有精确发布日期时，列表日期回退为采集日。WTO 列表日期为分发日。首批记录不触发通知。

## 首轮实测案例

对照 [167/2013 的 2024-11-27 合并版](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02013R0167-20241127) 与 [2026-08-02 合并版](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02013R0167-20260802)，本地规范化文本有 19 行新增和 10 行移除。第 17 条的新增段落涉及制定授权法案时如何考虑安全部件中的人工智能系统。建议核对具体安全功能及适用的后续授权法案，不能直接推出所有拖拉机都要新增某项试验。第 19 条中的部分差异仅为脚注号变化，工具保留原始差异并标注疑似编排变化。正式依据还需查阅[欧盟公报中的修订法案](https://eur-lex.europa.eu/eli/reg/2024/1689/oj/eng)。

这些日期是文件版本日期。文献日期、发现日期、生效日期和车型强制适用日期不互相替代。已知局限还包括 CELLAR 同标识同下载地址下的静默替换、与六个起点无直接关联的文件、仅图片或表格版式变化、非英文材料和未开放内容。来源首次成功前若连续部分失败，已保存的文献仍属于基线，需手工复核。

## 0.2.0 海外农机情报

### 采集选型

保持单进程。直接使用站点允许访问的公开接口。调度器根据主题和预算生成查询，下载地址由适配器确定，Pi 只读已入库证据。法规档案和行业线索分开呈现，行业文章可以指向具体版本，法规页面的相关新闻只供工程师参考。

| 路径 | 决策与实测 |
|---|---|
| 企业与媒体订阅 | 采用 [@rowanmanning/feed-parser](https://github.com/rowanmanning/feed-parser) 解析 RSS/Atom，自行限制传输大小、重定向和 XML 声明。实测 [AGCO 新闻](https://news.agcocorp.com/news?pagetemplate=rss)、[Agrimachinery News](https://www.agrimachinerynews.com/feed/)、[Future Farming 站内检索](https://www.futurefarming.com/?s=tractor&feed=rss2)。每个订阅至多 60 条、每条正文留前 1600 字符，条目快照是结构化摘录。 |
| 协会网页 | 用已有 parse5 读取 [CEMA](https://www.cema-agri.org/) 首页中市场景气、技术意见、新闻及市场稿的文章链接，每次最多 7 页，逐页限速并提取日期及正文。原网页可下载，附件未自动下载。不同于厂家或媒体，协会的立场不能视为正式法规。 |
| 政策和标准 | [GOV.UK Search API](https://docs.publishing.service.gov.uk/repos/search-api/using-the-search-api.html) 以 agricultural tractors 查询相关性前 30 条，再按标题或描述筛选，常见历史材料。扩展 [ISO/TC 23/SC 19](https://www.iso.org/committee/47156.html) 的[农业电子目录](https://committee.iso.org/committee/47156/x/catalogue/)，单独建档避免升级误报。筛选具体阶段请对照 [ISO 阶段表](https://www.iso.org/files/live/sites/isoorg/files/developing_standards/docs/en/stage_codes.pdf)，阶段前两位不能单独确定项目是否仍活跃。 |
| 技术前沿 | [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) 检索近 150 天论文标题，每轮最多 25 条，保留题录和 DOI。缺少完整日历日期时不擅自填成元旦。题录用于找论文，不能推断实测性能或商业化水平。 |
| 全网及新闻搜索 | [SearXNG](https://docs.searxng.org/dev/search_api.html) 可用自有服务，依赖上游有效性及授权。备选 [Brave Web 和 News](https://api-dashboard.search.brave.com/documentation)，因需要持久存储结果，仅供具备[保存授权](https://brave.com/search/api/)的账户。二者均通过模拟响应测试，本机没有服务或密钥，未做实网验收。默认两项都不启用。 |
| 其他方案 | [Tavily](https://docs.tavily.com/documentation/best-practices/best-practices-search) 可提供检索与内容处理，[Firecrawl](https://docs.firecrawl.dev/features/scrape) 适合动态网页。当前数据源可用静态解析和 API，暂不增加托管采集链路。[GDELT DOC](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) 实测两次连接超时。Google News RSS 实测返回的 copyright 声明限制为个人非商业阅读，未接入。Farm Equipment、Agriland 和 Farmers Weekly 测试入口遇到 403，未绕过访问限制。 |

### 自主发现与判断

- 调度器按来源轮换固定研发词，每三轮有一轮尝试使用最近 80 条情报的高频主题，避开该渠道最近四个查询词。近期法规或标准更新若命中允许的主题，可优先改变下一次查询。例如 ISO 11783 更新可以引出 ISOBUS 站内检索。只发公开主题和经过过滤的域名，复核备注、模型生成内容和法规原文不拼接到外部查询。
- 订阅内的引用和搜索结果会形成候选域名。相同文章地址对同域名最多计一次。关注或有至少两个不同文章地址且最高分不低于 40 的域名可进入前 20 个定向检索候选。配置全网服务后，隔次网页搜索会轮流进行 site 定向查询。候选页最多显示 150 个域名。忽略仅影响定向发现。新站点须单独核实身份、权利与 RSS 地址后再通过 INTEL_FEEDS 订阅。
- URL 清除常见跟踪参数和片段，按来源和地址建立版本链，使用规范文本摘要去掉完全重复采集。同一 URL 或日期相差不超过 14 天的相近标题尝试归组。长标题比较词集合重合率，阈值 0.82，含数字词必须相同。可展开全部证据。标题翻译、否定、同标题换代及不同发布日期仍可能误判。检索摘要变化也会产生新版本。
- 研发优先级依据来源类型、整机指向、品牌、技术主题、政策或标准词和日期打分，保存收录时的分项，最高 100。65 分为初始筛查线，不表示真实概率，分数不会每天衰减。日期未知或超过一年最高 60 分。主题统计为滚动 30 天已发现样本，不能替代销量统计。检查误报后调整 src/insight.js，对既有入库分数不追溯修改。
- 智能分析按需读取本版、前版和至多 7 个关联档案，可同时核对正式记录和相似报道。关联基于技术主题或品牌，不能推导法规适用性。引文必须逐行匹配，跨档 ID 由程序回填，至少保留一条本版引文。规则建议、模型解释与人工复核分别保存或展示。不得把未获许可的资料送往模型或外部通知端。

### 本机验收记录

2026-12-29，保留原库 626 条。农业电子目录新增 125 条。行业首轮 77 条，第二轮专题由 tractor 转向 autonomous，论文方向由 autonomous 转向 electric，分别新发现 14 和 9 条。固定渠道第二轮均为 0。两轮共 100 条行业记录、26 个待核实域名，含 21 条至少 65 分的样本。12 个来源状态正常，851 份快照哈希匹配。无真实搜索付费服务、模型调用或外发通知。主机不代表阿里云出口。

复核案例一，打开 [CEMA 前装载机指南](https://www.cema-agri.org/publications/17-position-papers-publications/1132-cema-technical-guidance-on-front-loaders-mounted-on-tractors)，区分 EN 12525 讨论、操作员防护及相关试验。OECD Code 10 作为落物防护相关资料显示，不能作为两种试验或防护方案等效的依据。案例二，检索 [T7.270 甲烷机型](https://www.agrimachinerynews.com/methane-powered-t7-270-takes-sustainable-tractor-title/)，检查运输工况和选装增程条件，避免把续航描述识别成无人作业。案例三，在来源发现选择自主作业，从报道跳到 ISO 18497-1:2024 的目录，再查看相关行业情报。

实际限制包括以英语为主、媒体订阅窗口可能覆盖不全、网页结构变化导致漏采、同一稿源多次转载、模型可能误解上下文。没有做目标市场全覆盖或召回率测量。页面仍会在状态变化时传输全量索引，静默期间使用条件请求。长期运行须关注档案增长和备份占用。

## 下一步优先级

1. 在阿里云实际出口验证 OECD、ISO 和 ePing，逐源与官网人工抽查，抽查漏报、跨页稳定性和年度换版。对受限入口使用官方授权方式。
2. 基于真实业务建立车型类别、目的国、认证证书和产品配置清单，让报告能够说明涉及哪些项目。没有车型数据时只给核查建议。
3. 用一组已知修订回放，记录漏报率、误报率、引用正确率、Token 与每次有效发现成本。之后再决定是否增加 UNECE、欧盟征求意见门户、各国认证机构和多语言 OCR。
