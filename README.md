# Interactive LED Phone — Wireless Client Demo

## How to Run the Demo

1. **Connect Laptop & Phone to the same Wi-Fi** (a mobile hotspot or dedicated router works best).
2. **Start the server** from this folder (`Project_1`):
   ```powershell
   npm start
   ```
3. **Open the LED Screen Display** on your laptop (connected to a TV/Monitor via HDMI):
   - Open `https://localhost:8443` in Chrome/Edge.
   - Click **Advanced → Proceed to localhost (unsafe)** once to accept the local SSL certificate.
   - Top-right dot: **Red** = Phone Disconnected, **Green** = Phone Connected.
   - Press `F` for fullscreen, `M` to toggle between the **Giant Phone Mockup** and **Raw Fullscreen LED**.
4. **Open the Phone Camera** on your phone:
   - Open the `https://<YOUR-PC-IP>:8443/phone` URL printed in the terminal.
   - Tap **Advanced → Proceed** to accept the local SSL certificate.
   - Tap **Start Camera** and allow camera access.

## Idle Video
- Drop your `idle.mp4` file into `public/idle.mp4` and refresh the LED display page.
- Until `public/idle.mp4` is added, a built-in animated idle screen plays automatically.

## Keyboard Shortcuts (Laptop LED Screen)
- `1` = Force Idle Video
- `2` = Force Live Camera
- `M` = Toggle Giant Phone Mockup / Raw Fullscreen LED
- `F` = Browser Fullscreen
