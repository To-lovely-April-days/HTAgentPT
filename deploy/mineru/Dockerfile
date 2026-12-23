# 在现有 MinerU 4.0 镜像上补一处官方已修的错：印章识别框出零宽（或零高）的裁片时，
# 整份 PDF 跟着失败，报 Unsupported warp settings。
# 不直接升级到 4.1：4.1 去掉了 /v1/uploads 和 /v1/parse/jobs，后端对不上，所有 PDF 都会解析不了。
ARG MINERU_BASE_IMAGE=mineru:latest
FROM ${MINERU_BASE_IMAGE}
COPY fix_seal_crop.py /opt/htagent/fix_seal_crop.py
RUN python3 /opt/htagent/fix_seal_crop.py
