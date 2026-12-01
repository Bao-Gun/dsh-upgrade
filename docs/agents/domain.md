# Domain docs

工程技能在探索本仓代码前，怎么消费这里的领域文档。

## 探索前先读

- 仓库根目录的 **`GLOSSARY.md`**，或
- 根目录有 **`GLOSSARY-MAP.md`** 时读它：它指向每个上下文的 `GLOSSARY.md`，把与当前话题相关的都读一遍
- **`docs/adr/`**：读与即将改动的区域相关的 ADR；多上下文仓库还要看 `src/<context>/docs/adr/`

这些文件不存在就**静默跳过**：不要提、不要建议先建。`/domain-modeling` 技能（经 `/grill-with-docs` 和 `/improve-codebase-architecture` 到达）会在术语或决策真正定下来时按需创建。

## 文件布局

本仓是单上下文：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-xxx.md
│   └── 0002-yyy.md
└── src/
```

多上下文（根目录有 `GLOSSARY-MAP.md`）才用每上下文各一份 `GLOSSARY.md` + `docs/adr/` 的布局。

## 用 glossary 的词汇

输出里提到领域概念时（issue 标题、重构提案、假设、测试名），用 `GLOSSARY.md` 定义的词，别飘到它明确避开的同义词。

需要的概念 glossary 里没有，本身就是信号：要么在造项目不用的语言（回头想想），要么真有缺口（记下来交给 `/domain-modeling`）。

## ADR 冲突要明说

输出与现有 ADR 矛盾时，明确指出来，别默默覆盖：

> _与 ADR-0007（事件溯源的订单）冲突，但值得重开，因为……_
