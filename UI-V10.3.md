# V10.3 UI polish
- Responsive layout, multiline chat composer, draft and selection preservation on redraw, safe-area padding and visualViewport keyboard handling.
- Restored application forms accidentally removed by V10.2 DOM filtering; only known form IDs/classes retained, dangerous attributes still stripped, CSP form-action none retained.
- Admin and legal pages responsive CSS. No AI, payment or storage logic changes.
- 26 Node tests passed; Chromium set_content smoke test at widths 320, 360, 390, 768, 1280 for seven user views and multiline draft. Telegram and network mocked; no real mobile keyboard or production CSP navigation test. Existing V10.2 security limitations remain.
