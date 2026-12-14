# live.foxmed.co.il

Client dashboards. Each client lives in its own folder (`/tomix`).

## tomix
- `tomix/index.html` – the dashboard (asks for a password, then decrypts the data in the browser).
- `tomix/data.enc.json` – encrypted data (AES-GCM, key derived from the password).
- `scripts/build-tomix.mjs` – pulls from Windsor.ai and encrypts.
- `.github/workflows/tomix-data.yml` – runs every morning at 05:17 and on demand (Actions → Run workflow).

Required repo secrets: `WINDSOR_API_KEY`, `TOMIX_PASSWORD`.
Changing the password = change `TOMIX_PASSWORD` and run the workflow manually.
