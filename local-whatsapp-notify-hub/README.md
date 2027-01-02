# WhatsApp Notify Hub — local college-project version

This is a small local dashboard for sending project or school notifications from **your own linked WhatsApp account**. It does not use Vercel, a paid WhatsApp Cloud API, or a hosted database.

## What it includes

- Scan a QR code to link WhatsApp Web on this computer.
- Save registered mobile numbers with their names and recorded opt-in.
- Select opted-in contacts, write one message, and send a notification batch.
- See sent, delivered, read, and failed results in local message history.
- Call `POST /api/send` from your school project backend on the same computer.
- Keep the WhatsApp session, contacts, and message history under the local `data/` folder.

The browser dashboard is designed for local use. The WhatsApp session and contact data are not uploaded by this app.

## Run on Windows

1. Install Node.js 20 or newer.
2. Extract this folder somewhere convenient, for example `C:\Projects\whatsapp-notify-hub`.
3. Double-click `run-local.bat`.
4. Wait for dependencies to install the first time. Keep the terminal window open.
5. Open [http://127.0.0.1:3210](http://127.0.0.1:3210) if the browser did not open automatically.
6. In the dashboard, click **Show QR code** if needed. On your phone, open WhatsApp → **Linked devices** → **Link a device**, then scan the QR code.
7. Add a person’s number with its country code (for India, use `+91`), and tick the consent box only after they agreed to receive your updates.
8. Open **Send notification**, select contacts, write the message, and confirm the send.

For manual setup in PowerShell, run `npm install` and then `npm start` from this folder.

## Use with your existing project

The local service exposes this backend-only endpoint:

```text
POST http://127.0.0.1:3210/api/send
Authorization: Bearer <LOCAL_WHATSAPP_API_KEY>
Content-Type: application/json
```

Example body:

```json
{
  "to": "+919876543210",
  "message": "Your school project update is ready."
}
```

`to` must already exist in Notify Hub and be marked opted-in. On first start the app creates a random API key and saves it in the local `.env`. Copy it from that file into the **backend** environment of your school project. Do not put it in frontend/browser JavaScript. The school project backend and Notify Hub must run on the same computer; `localhost` is not reachable from a public Vercel deployment or a visitor’s phone.

A ready-to-adapt Node example is in [`examples/send-from-school-backend.mjs`](examples/send-from-school-backend.mjs).

## Local files

- `data/auth_info/`: linked WhatsApp session credentials. Treat this as private; anyone with this folder may be able to reuse the linked session.
- `data/contacts.json`: local contact list and consent flags.
- `data/messages.json`: notification history.
- `.env`: local API key and optional host/port settings.

Back up `data/` only to a private location. To unlink, open the dashboard and click **Disconnect**, or use WhatsApp → **Linked devices** on your phone. Removing `data/auth_info/` also signs this app out.

## Important limitations

- This is a **local, unofficial WhatsApp Web integration** using Baileys. It is not the official WhatsApp Business API. WhatsApp can change its web protocol and can restrict an account for automation. Use your own account, send only expected updates to people who opted in, and keep batches modest. No tool can guarantee that an account will never be restricted.
- Your PC, internet connection, and this app must stay on for project-triggered notifications to work.
- “Sent” means the linked device accepted the message; delivery and read receipts can arrive later or be unavailable.
- By default the server binds only to `127.0.0.1`. Keep it local. Do not expose it to the public internet or set `HOST=0.0.0.0` unless you add your own access controls and understand the risk.
- This package does not turn the old Vercel deployment into a working WhatsApp server. The linked WhatsApp session must run on the machine that owns the session.

## Configuration

Defaults: `HOST=127.0.0.1`, `PORT=3210`, local storage in `./data`.

Optional values can go in `.env`; see [`.env.example`](.env.example). The first run generates `API_KEY` and stores it in `.env` automatically. Keep `.env` and `data/auth_info` private.

## API behavior

- `GET /api/health` — basic local server status.
- `GET /api/state` — connection and workspace summary.
- `GET /api/contacts` — contacts stored on this computer.
- `GET /api/history` — recent notification attempts.
- `POST /api/send` — send to one registered, opted-in contact; requires the Bearer API key.

This starter is intentionally small: contact import, scheduled sends, multi-user access, and cloud sync are not included.

