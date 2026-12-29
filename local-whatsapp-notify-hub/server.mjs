import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile, appendFile } from 'node:fs/promises';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.join(ROOT, '.env');

async function loadLocalEnv() {
  try {
    const content = await readFile(ENV_PATH, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || match[1].startsWith('#')) continue;
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!process.env[match[1]]) process.env[match[1]] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

await loadLocalEnv();

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3210);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const AUTH_DIR = path.join(DATA_DIR, 'auth_info');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const API_KEY = process.env.API_KEY || randomBytes(32).toString('hex');

await mkdir(DATA_DIR, { recursive: true });
if (!process.env.API_KEY) {
  const line = `\n# Local integration key. Keep private.\nAPI_KEY=${API_KEY}\n`;
  await appendFile(ENV_PATH, line, { encoding: 'utf8', mode: 0o600 }).catch(async (error) => {
    if (error.code !== 'ENOENT') throw error;
    await writeFile(ENV_PATH, line.trimStart(), { encoding: 'utf8', mode: 0o600 });
  });
  process.env.API_KEY = API_KEY;
  console.log('\nA private local project API key was saved in .env.');
  console.log('Copy it from that file when configuring your school backend; do not expose it in browser code.\n');
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    console.error(`Could not read ${path.basename(file)}; using empty local data.`, error.message);
    return fallback;
  }
}

async function saveJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), 'utf8');
  await rename(temp, file);
}

let contacts = await readJson(CONTACTS_FILE, []);
let messages = await readJson(MESSAGES_FILE, []);
const state = {
  connected: false,
  status: 'Starting WhatsApp session…',
  qr: null,
  phone: null,
  updatedAt: new Date().toISOString(),
};
let socket = null;
let reconnectTimer = null;
let starting = false;
let campaignBusy = false;

function setState(patch) {
  Object.assign(state, patch, { updatedAt: new Date().toISOString() });
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return null;
  return digits;
}

function safeError(error) {
  const text = String(error?.message || error || 'Unknown error').replace(/https?:\/\/\S+/g, '[link]');
  return text.slice(0, 260);
}

function compactMessages() {
  if (messages.length > 500) messages = messages.slice(-500);
}

async function addMessage(record) {
  messages.push(record);
  compactMessages();
  await saveJson(MESSAGES_FILE, messages);
}

async function updateDelivery(messageId, patch) {
  if (!messageId) return;
  const record = messages.find((item) => item.waMessageId === messageId);
  if (!record) return;
  Object.assign(record, patch, { updatedAt: new Date().toISOString() });
  await saveJson(MESSAGES_FILE, messages);
}

function mapReceipt(update) {
  const id = update?.key?.id || update?.id;
  if (!id) return;
  const status = update?.update?.status;
  if (typeof status === 'number') {
    if (status >= 4) void updateDelivery(id, { status: 'read' });
    else if (status >= 3) void updateDelivery(id, { status: 'delivered' });
  }
  const receipt = update?.receipt;
  if (receipt?.readTimestamp || receipt?.playedTimestamp) void updateDelivery(id, { status: 'read' });
  else if (receipt?.receiptTimestamp || receipt?.deliveredTimestamp) void updateDelivery(id, { status: 'delivered' });
}

async function startWhatsApp() {
  if (starting || state.connected || socket) return;
  starting = true;
  try {
    await mkdir(AUTH_DIR, { recursive: true });
    setState({ status: 'Preparing WhatsApp connection…', qr: null });
    const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try {
      ({ version } = await fetchLatestBaileysVersion());
    } catch (error) {
      console.warn('Could not check the current WhatsApp Web version; trying the library default.', safeError(error));
    }

    const wa = makeWASocket({
      ...(version ? { version } : {}),
      auth: authState,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Windows', 'Chrome', 'Local Notify Hub'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    socket = wa;
    wa.ev.on('creds.update', saveCreds);
    wa.ev.on('messages.update', (updates) => updates.forEach(mapReceipt));
    wa.ev.on('message-receipt.update', (updates) => updates.forEach(mapReceipt));
    wa.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 280, errorCorrectionLevel: 'M' });
          setState({ connected: false, status: 'Scan the QR code with WhatsApp on your phone.', qr: qrDataUrl, phone: null });
        } catch (error) {
          setState({ connected: false, status: `Could not render QR code: ${safeError(error)}`, qr: null });
        }
      }
      if (connection === 'open') {
        const rawPhone = wa.user?.id?.split(':')[0]?.split('@')[0] || null;
        setState({ connected: true, status: 'WhatsApp is connected and ready.', qr: null, phone: rawPhone });
        console.log(`WhatsApp connected${rawPhone ? ` as +${rawPhone}` : ''}.`);
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        socket = null;
        setState({ connected: false, status: loggedOut ? 'Logged out. Click Connect again to scan a fresh QR code.' : 'Connection dropped. Reconnecting…', qr: null, phone: null });
        if (!loggedOut && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void startWhatsApp();
          }, 2500);
        }
      }
    });
  } catch (error) {
    setState({ connected: false, status: `WhatsApp could not start: ${safeError(error)}`, qr: null });
    console.error('WhatsApp session start failed:', safeError(error));
  } finally {
    starting = false;
  }
}

async function sendToContact(contact, text) {
  if (!state.connected || !socket) throw new Error('WhatsApp is not connected. Scan the QR code first.');
  if (!contact?.optedIn) throw new Error('This contact has not opted in to WhatsApp messages.');
  if (!String(text || '').trim()) throw new Error('Message text is required.');
  if (String(text).length > 4096) throw new Error('Message is too long (maximum 4096 characters).');
  const record = {
    id: randomUUID(),
    contactId: contact.id,
    name: contact.name,
    to: contact.phone,
    text: String(text).trim(),
    status: 'sending',
    waMessageId: null,
    error: null,
    createdAt: new Date().toISOString(),
  };
  await addMessage(record);
  try {
    const result = await socket.sendMessage(`${contact.phone}@s.whatsapp.net`, { text: record.text });
    record.waMessageId = result?.key?.id || null;
    record.status = 'sent';
    record.updatedAt = new Date().toISOString();
    await saveJson(MESSAGES_FILE, messages);
    return record;
  } catch (error) {
    record.status = 'failed';
    record.error = safeError(error);
    record.updatedAt = new Date().toISOString();
    await saveJson(MESSAGES_FILE, messages);
    return record;
  }
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1_000_000) throw Object.assign(new Error('Request is too large.'), { statusCode: 413 });
  }
  try {
    return data ? JSON.parse(data) : {};
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 });
  }
}

function hasValidApiKey(req) {
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!supplied || supplied.length !== API_KEY.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(API_KEY));
}

function publicState() {
  const recent = [...messages].slice(-8).reverse();
  return {
    connection: { connected: state.connected, status: state.status, qr: state.qr, phone: state.phone, updatedAt: state.updatedAt },
    stats: {
      contacts: contacts.length,
      optedIn: contacts.filter((item) => item.optedIn).length,
      sent: messages.filter((item) => ['sent', 'delivered', 'read'].includes(item.status)).length,
      failed: messages.filter((item) => item.status === 'failed').length,
    },
    recent,
    campaignBusy,
    apiKeyConfigured: Boolean(API_KEY),
  };
}

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
async function serveStatic(urlPath, res) {
  const map = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css']]);
  const name = map.get(urlPath);
  if (!name) return false;
  try {
    const file = path.join(ROOT, 'public', name);
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': mime[path.extname(file)], 'content-length': body.length, 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    json(res, 500, { error: 'Dashboard files are missing.' });
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const route = url.pathname;
  try {
    if (req.method === 'GET' && route === '/api/health') return json(res, 200, { ok: true, connected: state.connected });
    if (req.method === 'GET' && await serveStatic(route, res)) return;
    if (req.method === 'GET' && route === '/api/state') return json(res, 200, publicState());
    if (req.method === 'GET' && route === '/api/contacts') return json(res, 200, contacts);
    if (req.method === 'GET' && route === '/api/history') return json(res, 200, [...messages].slice(-200).reverse());

    if (req.method === 'POST' && route === '/api/contacts') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 100);
      const phone = normalizePhone(body.phone);
      if (!name) return json(res, 400, { error: 'Enter the contact name.' });
      if (!phone) return json(res, 400, { error: 'Enter a valid international number, including country code (8–15 digits).' });
      if (body.optedIn !== true) return json(res, 400, { error: 'Confirm that this person agreed to receive WhatsApp notifications.' });
      if (contacts.some((item) => item.phone === phone)) return json(res, 409, { error: 'That phone number is already in the contact list.' });
      const contact = { id: randomUUID(), name, phone, optedIn: true, createdAt: new Date().toISOString() };
      contacts.push(contact);
      await saveJson(CONTACTS_FILE, contacts);
      return json(res, 201, contact);
    }

    if (req.method === 'PATCH' && route.startsWith('/api/contacts/')) {
      const id = decodeURIComponent(route.slice('/api/contacts/'.length));
      const contact = contacts.find((item) => item.id === id);
      if (!contact) return json(res, 404, { error: 'Contact was not found.' });
      const body = await readBody(req);
      if (typeof body.optedIn === 'boolean') contact.optedIn = body.optedIn;
      if (typeof body.name === 'string' && body.name.trim()) contact.name = body.name.trim().slice(0, 100);
      await saveJson(CONTACTS_FILE, contacts);
      return json(res, 200, contact);
    }

    if (req.method === 'DELETE' && route.startsWith('/api/contacts/')) {
      const id = decodeURIComponent(route.slice('/api/contacts/'.length));
      const index = contacts.findIndex((item) => item.id === id);
      if (index < 0) return json(res, 404, { error: 'Contact was not found.' });
      contacts.splice(index, 1);
      await saveJson(CONTACTS_FILE, contacts);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && route === '/api/campaign') {
      const body = await readBody(req);
      const ids = [...new Set(Array.isArray(body.contactIds) ? body.contactIds : [])];
      const text = String(body.message || '').trim();
      if (campaignBusy) return json(res, 409, { error: 'A notification batch is already running.' });
      if (!state.connected || !socket) return json(res, 503, { error: 'Connect WhatsApp before sending.' });
      if (ids.length < 1 || ids.length > 100) return json(res, 400, { error: 'Select between 1 and 100 contacts.' });
      if (!text || text.length > 4096) return json(res, 400, { error: 'Enter a message (maximum 4096 characters).' });
      const targets = ids.map((id) => contacts.find((item) => item.id === id));
      if (targets.some((item) => !item)) return json(res, 400, { error: 'One or more selected contacts no longer exist. Refresh the list.' });
      if (targets.some((item) => !item.optedIn)) return json(res, 403, { error: 'Only contacts with recorded WhatsApp consent can receive notifications.' });
      campaignBusy = true;
      const results = [];
      try {
        for (let index = 0; index < targets.length; index += 1) {
          if (index > 0) await new Promise((resolve) => setTimeout(resolve, 1200));
          const personalized = text.replace(/\{\{\s*name\s*\}\}/gi, targets[index].name);
          results.push(await sendToContact(targets[index], personalized));
        }
      } finally {
        campaignBusy = false;
      }
      return json(res, 200, { results, sent: results.filter((item) => item.status !== 'failed').length, failed: results.filter((item) => item.status === 'failed').length });
    }

    if (req.method === 'POST' && route === '/api/send') {
      if (!hasValidApiKey(req)) return json(res, 401, { error: 'Invalid local API key.' });
      const body = await readBody(req);
      const phone = normalizePhone(body.to);
      const text = String(body.message || '').trim();
      if (!phone) return json(res, 400, { error: 'Use an international phone number with country code.' });
      const contact = contacts.find((item) => item.phone === phone);
      if (!contact) return json(res, 403, { error: 'This number is not registered in the local contact list.' });
      if (!contact.optedIn) return json(res, 403, { error: 'This contact has not opted in to WhatsApp notifications.' });
      const result = await sendToContact(contact, text);
      return json(res, result.status === 'failed' ? 502 : 200, result);
    }

    if (req.method === 'POST' && route === '/api/wa/connect') {
      await startWhatsApp();
      return json(res, 202, { ok: true, status: state.status });
    }

    if (req.method === 'POST' && route === '/api/wa/logout') {
      try { await socket?.logout(); } catch { /* continue clearing this local session */ }
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      socket = null;
      setState({ connected: false, status: 'WhatsApp disconnected. Starting a fresh QR code…', qr: null, phone: null });
      await rm(AUTH_DIR, { recursive: true, force: true });
      await startWhatsApp();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { allow: 'GET,POST,PATCH,DELETE,OPTIONS' });
      return res.end();
    }
    return json(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error(`${req.method} ${route} failed:`, safeError(error));
    return json(res, error.statusCode || 500, { error: error.statusCode ? safeError(error) : 'The local server hit an unexpected error. Check the terminal output.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`WhatsApp Notify Hub is running at http://${HOST}:${PORT}`);
  console.log(`Local data folder: ${DATA_DIR}`);
  void startWhatsApp();
});

function shutdown() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try { socket?.end(undefined); } catch { /* ignore shutdown errors */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

