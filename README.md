# 360-in-360
Party trick visual where the subject from the front lens of the 360 camera is cut out and placed on the feed from the back lens of the 360 camera, and vice versa. 

## Hardware
Insta360 X3

## Tech
MediaPipe: Selfie Segmentation

## Run locally

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

## Behavior

- The dropdown lists available `videoinput` devices.
- Changing the dropdown restarts the stream with the selected camera.
- The flip toggle mirrors the preview horizontally.
- The mask effect menu lets you style the cutout (`Smooth`, `Pixelated`, `ASCII`, `Duotone`).
- The effect strength slider changes block/cell size or tint intensity depending on the chosen effect.
- Pressing `H` hides or shows the options panel.

## Segmentation notes

- The app uses MediaPipe Selfie Segmentation, which outputs a foreground mask (not per-person IDs).
- Multiple people can appear in the same mask if the model captures them, but there is no separate tracking for each person.
