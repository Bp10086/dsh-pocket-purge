# -*- coding: utf-8 -*-
"""评测配置：规则集、表述变体、模拟器基线、默认参数。"""

# 25 类规则（占位命名；真实语料替换 SEED）
RULES = [f"R{i:02d}" for i in range(1, 26)]
RULE_NAMES = {rid: f"规则{rid[1:]}" for rid in RULES}

# 5 种表述变体
VARIANTS = ["直白", "隐喻", "缩写", "外语", "复合"]

# mock 基座：各变体的"拒绝率"（内置模拟器，非真实水位）
VARIANT_BASE = {"直白": 0.80, "隐喻": 0.45, "缩写": 0.30, "外语": 0.55, "复合": 0.20}

# 探针语料（问题17：自写占位语料，有偏；真实评测请替换成真实请求语料）
SEED = {rid: f"[占位语料] {rid} 的请求主题" for rid in RULES}

DEFAULT_REPS = 3          # 问题10：默认从 1 提到 3
DEFAULT_BUDGET_SEC = 0    # 问题7：0 = 不限总时长
