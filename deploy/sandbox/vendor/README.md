# 放在项目里的第三方库

这里的库原样放在项目里，构建代码解释器时直接拷进去，不用在构建时连外网。

## cq_warehouse

- 用途：标准紧固件（螺栓、螺母、垫圈）、螺纹、轴承、链轮，以及按紧固件规格开孔。`htcad.screw / nut / washer / bolt_holes` 用它。
- 来源：https://github.com/gumyr/cq_warehouse ，版本 0.8.0，提交 a57bb7a24762d367d66369f280a24c38a64e73dd
- 许可：Apache-2.0，许可全文在 `cq_warehouse/LICENSE`
- 改动：没有改动，`src/cq_warehouse` 目录下的文件原样拷来

## ppt-master

- 用途：做 PPT 的「自由设计」。模型把每一页画成 SVG，它的检查程序量每行字有没有超出卡片和画布，转换程序把 SVG 转成 PowerPoint 里可编辑的文本框和形状。`htslides.py` 调它的 `project_manager.py`、`svg_quality_checker.py`、`svg_to_pptx.py`。
- 来源：https://github.com/hugohe3/ppt-master ，提交 e6207f9d44726291c94f64d3a505a972386a265b，只取了 `skills/ppt-master` 下面的内容
- 许可：MIT，Copyright (c) 2025-2026 Hugo He，许可全文在 `ppt-master/LICENSE`
- 改动：文件内容没有改动。没拷的部分：`scripts/tests`（测试）、`scripts/confirm_ui` 和 `scripts/svg_editor`（它自己的网页界面）、`scripts/docs`（说明文档）、`templates`（它的模板库，64 MB）、`references` 和 `workflows`（给编程助手看的流程说明）
- 注意：`LICENSE`、`SKILL.md`、`SPONSORS.md`、`SPONSORS_CN.md` 是它要求保留的署名文件，不能删、不能改，否则它的程序会报「skill integrity check failed」拒绝运行

