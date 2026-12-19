# EcoVision

EcoVision is a browser-based, software-only smart AC energy monitoring and wastage simulation platform supporting the SDG 13 climate-action theme.

## Requirements

- Create and manage rooms with type, AC availability, temperature, occupancy, power rating, and daily operating hours.
- Enter or simulate temperature and occupancy readings.
- Control virtual AC state and track usage history.
- Detect wastage when an AC-equipped room remains unoccupied beyond a configurable vacancy threshold.
- Calculate daily energy use, wasted energy, tariff savings, and estimated CO2e avoided.
- Display dashboard, chart, and analytics views with data persisted in browser LocalStorage.
- Export the summary report as CSV.
- Support responsive desktop and mobile layouts.
- Do not use physical sensors, real IoT hardware, or real AC control.

## Run

Open `index.html` directly in a modern browser, or serve the folder with:

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000`.
