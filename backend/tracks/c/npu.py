from mblt_vision import MBLT_Engine   # [edit]
from mblt_vision.utils.datasets import get_coco_label   # [edit]

image = "assets/bus.jpg"   # [edit:image]
model = MBLT_Engine("yolo11n")   # [edit:task]
if hasattr(model.postprocessor, "set_threshold"):   # [edit]
    model.set_postprocess_thresholds(conf_thres=0.25)   # [edit]
result = model.postprocess(model(model.preprocess(image)))   # [edit]

result.plot(image, save_path="out/result.jpg")   # [edit]
print(f"{model.post_cfg['task']}: out/result.jpg")   # [edit]
for det in result.box_cls if result.box_cls is not None else []:   # [edit]
    print(f"{get_coco_label(int(det[5])):<12} {float(det[4]):.2f}")   # [edit]
