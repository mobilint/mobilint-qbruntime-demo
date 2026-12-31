from ultralytics import YOLO

image = "assets/bus.jpg"
model = YOLO("yolo11n.pt")
results = model(image, device="cuda", conf=0.25)

results[0].save("out/result.jpg")
print(f"{model.task}: out/result.jpg")
for box in results[0].boxes:
    print(f"{results[0].names[int(box.cls)]:<12} {float(box.conf):.2f}")
