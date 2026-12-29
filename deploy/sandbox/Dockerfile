# 助手的代码解释器：Python + 常用计算/作图库 + 化工计算库 + 做文件的库。国内镜像源，离线机器可改 PY_IMAGE / PIP_INDEX。
# 化工计算库都是 MIT 许可（可商用）：CoolProp（物性）、fluids（管道、调节阀、安全阀 API 520）、ht（换热）、chemicals / thermo（化学品数据和物性）
ARG PY_IMAGE=docker.m.daocloud.io/library/python:3.12-slim
FROM ${PY_IMAGE}
ARG PIP_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple

# 中文字体（图里的中文不乱码）
RUN sed -i 's/deb.debian.org/mirrors.aliyun.com/g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true \
 && apt-get update && apt-get install -y --no-install-recommends fonts-wqy-microhei \
 && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir -i ${PIP_INDEX} numpy scipy pandas matplotlib CoolProp sympy \
 && pip install --no-cache-dir -i ${PIP_INDEX} fluids==1.3.1 ht==1.2.0 chemicals==1.5.2 thermo==0.6.1 \
 && python -c "import fluids, ht, chemicals, thermo, CoolProp; print('calc libs ok')"

# cadquery-ocp 的几何内核和自带的 VTK 要系统里有 libGL、libX11（slim 镜像没有，缺了 import cadquery 直接失败）。
# 单独一层放在这里，前面装好的计算库层不用重装
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libx11-6 libexpat1 \
 && rm -rf /var/lib/apt/lists/*

# 化学平衡（cantera，BSD）、设备外形图和三维模型（cadquery，Apache-2.0；ezdxf，MIT）。cadquery 的几何内核 cadquery-ocp 约 300 MB
RUN pip install --no-cache-dir -i ${PIP_INDEX} cantera==3.1.0 ezdxf==1.4.2 cadquery==2.5.2 cadquery-ocp==7.7.2 \
 && python -c "import cantera, ezdxf, cadquery; print('cad + equilibrium libs ok')"

# 做文件：Excel、Word、PPT、PDF（都是开源库：openpyxl MIT、python-docx MIT、python-pptx MIT、pypdf BSD、reportlab BSD）
RUN pip install --no-cache-dir -i ${PIP_INDEX} openpyxl==3.1.5 python-docx==1.2.0 python-pptx==1.0.2 pypdf==5.4.0 reportlab==4.4.1 \
 && python -c "import openpyxl, docx, pptx, pypdf, reportlab; print('file libs ok')"
# Word 修订 / 批注、PDF 水印、外形图、按模板做 PPT 的小工具，装进 site-packages（沙箱用 python -I 跑，不认 PYTHONPATH）
COPY htfiles.py htcad.py htppt.py htdeck.py /tmp/
RUN SP="$(python -c 'import site; print(site.getsitepackages()[0])')" && cp /tmp/htfiles.py /tmp/htcad.py /tmp/htppt.py /tmp/htdeck.py "$SP/" && python -c "import htfiles, htcad, htppt, htdeck"

# 标准紧固件库 cq_warehouse（Apache-2.0）：源码放在 vendor/ 里原样拷进去，构建时不用连 GitHub。只依赖 cadquery。
# 装不上不让整个构建失败（别的功能不受影响，htcad 里用到时会说明）
COPY vendor/cq_warehouse /tmp/cq_warehouse
RUN SP="$(python -c 'import site; print(site.getsitepackages()[0])')" && cp -r /tmp/cq_warehouse "$SP/cq_warehouse" \
 && (python -c "import htcad; htcad.screw('M12', 50); print('fastener lib ok')" || echo "WARNING: cq_warehouse not usable")

# 逐页设计的 PPT（htslides）：模型把每页画成 SVG，PPT Master 的程序检查每行字有没有超出、再转成可编辑的 PPT。
# PPT Master（MIT，Copyright (c) 2025-2026 Hugo He）的源码放在 vendor/ 里原样拷进去，构建时不用连 GitHub；
# 它自带的署名文件（LICENSE、SKILL.md、SPONSORS*.md）不能删，删了它的程序会拒绝运行。
# 依赖：XlsxWriter（BSD）、skia-pathops（BSD）、uharfbuzz（Apache-2.0）、PyYAML（MIT）；python-pptx 上面已经装了
# 装不上不让整个构建失败（做 PPT 时会自动退回自带主题），但要在构建输出里看得到
RUN pip install --no-cache-dir -i ${PIP_INDEX} XlsxWriter==3.3.7 skia-pathops==0.9.2 uharfbuzz==0.57.0 PyYAML==6.0.5 \
 || echo "WARNING: PPT 逐页设计的依赖没装上"
# 放的位置照它仓库的层级（skills/ppt-master）：它把这个目录往上两级当成仓库，直接放 /opt/ppt-master 会把项目建到根目录下的 /projects
COPY vendor/ppt-master /opt/ppt-master/skills/ppt-master
COPY htslides.py /tmp/
# 装完当场做一份样页：做不出来同样只给一行 WARNING
RUN SP="$(python -c 'import site; print(site.getsitepackages()[0])')" && cp /tmp/htslides.py "$SP/" \
 && (python -m compileall -q /opt/ppt-master/skills/ppt-master/scripts >/dev/null 2>&1 || true) \
 && (cd /tmp && python -c "import htslides; htslides.ready(); r = htslides.sample('out/sample.pptx'); r = htslides.sample('out/sample.pptx'); v = htslides.preview({'pages': htslides.SAMPLE[1:2]}, 2, 6); assert v['svg'].startswith('<svg') and not v['fallback']; print('ppt design ok', r['slides'])" && rm -rf /tmp/out \
     || echo "WARNING: htslides (PPT 逐页设计) not usable")

RUN useradd -m -u 10001 runner
COPY server.py /srv/server.py
USER runner
WORKDIR /tmp
EXPOSE 8000
CMD ["python", "/srv/server.py"]
