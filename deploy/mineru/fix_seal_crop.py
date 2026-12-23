"""把 MinerU 4.1.0 的「跳过零宽印章裁片」搬到 4.0.x。

来源：https://github.com/opendatalab/MinerU （Apache-2.0 加附加条款），4.1.0 版 mineru/model/ocr。
改动：没有有效像素的印章裁片连同它的检测框一起跳过，其余印章和正文照常识别。
版本或代码和预期不一致就报错退出，镜像构建停下，正在运行的容器不受影响。
"""

import importlib.metadata
import importlib.util
import sys
from pathlib import Path

FILTER = '''from .seal_det_warp import AutoRectifier


def filter_valid_seal_crops(dt_polys, crops):
    """同步过滤无效印章裁片和对应检测框，保持有效轮廓的识别顺序。"""
    valid_polys = []
    valid_crops = []
    for poly, crop in zip(dt_polys, crops):
        if crop is not None and crop.size > 0:
            valid_polys.append(poly)
            valid_crops.append(crop)
    if len(valid_crops) == len(crops):
        return dt_polys, crops
    return valid_polys, valid_crops
'''

IMPORT_OLD = "from .seal_crop import CropByPolys, SortPolyBoxes\n"
IMPORT_NEW = "from .seal_crop import CropByPolys, SortPolyBoxes, filter_valid_seal_crops\n"
DET_REC = "            img_crop_list = self._seal_crop_by_polys(ori_im, dt_boxes)\n"
DET_ONLY = "                        img_crop_list = self._seal_crop_by_polys(img, dt_boxes)\n"
FILTER_CALL = "dt_boxes, img_crop_list = filter_valid_seal_crops(dt_boxes, img_crop_list)\n"

# 文件名 → [(原文, 改成)]，每段原文必须正好出现一次
EDITS = {
    "seal_crop.py": [
        ("from .seal_det_warp import AutoRectifier\n", FILTER),
        (
            "        pts_std = np.float32(\n",
            "        if img_crop_width < 1 or img_crop_height < 1:\n"
            "            return None\n"
            "        pts_std = np.float32(\n",
        ),
        (
            "        temp_crop_img, temp_box = self.get_minarea_rect(img, points)\n",
            "        temp_crop_img, temp_box = self.get_minarea_rect(img, points)\n"
            "        if temp_crop_img is None:\n"
            "            return None\n",
        ),
    ],
    "pytorch_paddle.py": [
        (IMPORT_OLD, IMPORT_NEW),
        (DET_ONLY, DET_ONLY + " " * 24 + FILTER_CALL),
        (
            DET_REC,
            DET_REC + " " * 12 + FILTER_CALL
            + "            if not img_crop_list:\n"
            "                return [], []\n",
        ),
    ],
    "pp_ocr_v6_onnx.py": [
        (IMPORT_OLD, IMPORT_NEW),
        (DET_REC, DET_REC + " " * 12 + FILTER_CALL),
    ],
}


def patch(folder: Path) -> bool:
    """改好返回 True；已经修过返回 False。三个文件都核对通过才开始写。"""
    texts = {name: (folder / name).read_text(encoding="utf-8") for name in EDITS}
    if all("filter_valid_seal_crops" in text for text in texts.values()):
        return False
    for name, edits in EDITS.items():
        for old, new in edits:
            if texts[name].count(old) != 1:
                sys.exit(f"{name} 和预期的 MinerU 4.0 代码不一样，没有改动：{old.strip()}")
            texts[name] = texts[name].replace(old, new)
        compile(texts[name], name, "exec")
    for name, text in texts.items():
        (folder / name).write_text(text, encoding="utf-8")
    return True


def self_test() -> None:
    """用真实的图像库跑一遍：零宽、零高的跳过，正常的照样裁出来，框和裁片一一对应。"""
    import numpy as np
    from mineru.model.ocr.seal_crop import CropByPolys, filter_valid_seal_crops

    image = np.full((100, 100, 3), 255, dtype=np.uint8)
    cropper = CropByPolys(det_box_type="poly")
    flat = [
        np.array([[10, 10], [10, 10], [10, 40], [10, 40]], dtype=np.float32),
        np.array([[10, 10], [40, 10], [40, 10], [10, 10]], dtype=np.float32),
    ]
    for points in flat:
        assert cropper.get_rotate_crop_image(image, points) is None
    normal = np.array([[20, 20], [80, 20], [80, 50], [20, 50]], dtype=np.int32)
    crop = cropper(image, [normal])[0]
    assert crop is not None and crop.size > 0
    polys, crops = filter_valid_seal_crops([flat[0], normal], [None, crop])
    assert len(polys) == len(crops) == 1 and polys[0] is normal


def main() -> None:
    version = importlib.metadata.version("mineru")
    if not version.startswith("4.0."):
        sys.exit(f"MinerU 是 {version}，后端只对得上 4.0.x 的接口。请用 4.0.12 的基础镜像，见 deploy/README.md「接入 MinerU」")
    spec = importlib.util.find_spec("mineru")
    changed = patch(Path(spec.submodule_search_locations[0]) / "model" / "ocr")
    self_test()
    print(f"MinerU {version}：" + ("印章裁片已修好，自检通过" if changed else "已经修过，自检通过"))


if __name__ == "__main__":
    main()
