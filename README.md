# EcoVision

EcoVision is a browser-based, software-only smart AC energy monitoring and wastage simulation platform supporting the SDG 13 climate-action theme.

## Requirements

- Create and manage rooms with type, AC availability, temperature, occupancy, power rating, and daily operating hours.
- Enter or simulate temperature readings; simulate room entry/exit counts continuously.
- Detect and count visible people in real time using an optional browser camera and in-browser COCO-SSD model.
- Display per-room live occupant counts and record entry/exit count changes.
- Control virtual AC state and track usage history.
- Detect wastage when an AC-equipped room remains unoccupied beyond a configurable vacancy threshold.
- Calculate daily energy use, wasted energy, tariff savings, and estimated CO2e avoided.
- Display dashboard, chart, and analytics views with data persisted in browser LocalStorage.
- Export the summary report as CSV.
- Support responsive desktop and mobile layouts.
- Camera access is opt-in and requires browser permission; the video stream stays in the browser and is not recorded or uploaded.
- Detection libraries and model assets are downloaded from their CDNs when camera monitoring starts.
- No physical IoT hardware or real AC control is used. Camera counts may be affected by occlusion, lighting, and camera placement.

## Run

Serve the folder locally (required for camera access; direct file opening may still work for simulation):

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000`.

Camera monitoring requires a modern browser, camera permission, an internet connection to load TensorFlow.js and the detection model, and a secure context (`https://` or `localhost`). Video frames are processed in the browser and are not uploaded or saved. The model counts visible people; camera placement, lighting, and occlusion affect accuracy.
