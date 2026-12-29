const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const model = { state: null, contacts: [], selected: new Set(), view: 'overview' };
const titleByView = { overview: 'Overview', contacts: 'Registered numbers', send: 'Send notification', history: 'Message history' };

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function toast(message, kind = 'success') {
  const item = document.createElement('div');
  item.className = `toast ${kind}`;
  item.textContent = message;
  $('#toastRegion').append(item);
  setTimeout(() => item.remove(), 3600);
}

function dateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() || '').join('') || '?';
}

function setView(view) {
  model.view = view;
  $$('.view').forEach((section) => section.classList.toggle('hidden', section.id !== `view-${view}`));
  $$('.nav-link').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  $('#crumbTitle').textContent = titleByView[view] || 'Overview';
  if (view === 'history') void loadHistory();
}

function renderConnection() {
  const connection = model.state?.connection;
  if (!connection) return;
  const active = connection.connected;
  const dotClass = active ? 'dot live' : connection.qr ? 'dot waiting' : 'dot';
  $('#sideDot').className = dotClass;
  $('#sendDot').className = dotClass;
  $('#sideState').textContent = active ? 'WhatsApp connected' : connection.qr ? 'Waiting for QR scan' : 'WhatsApp not connected';
  $('#sendConnection').textContent = active ? `Connected${connection.phone ? ` · +${connection.phone}` : ''}` : connection.status;
  $('#connectionTitle').textContent = active ? 'Your WhatsApp is connected' : connection.qr ? 'Scan to connect WhatsApp' : 'Connect your WhatsApp';
  $('#connectionText').textContent = active
    ? `${connection.phone ? `Linked number +${connection.phone} is ready.` : 'Your linked device is ready.'} Notifications will be sent from this account.`
    : connection.status;
  $('#connectionChip').textContent = active ? 'Connected' : connection.qr ? 'Scan to connect' : 'Needs connection';
  $('#connectionChip').className = `status-chip ${active ? 'good' : connection.qr ? 'waiting' : 'neutral'}`;
  $('#connectButton').classList.toggle('hidden', active);
  $('#connectButton').textContent = connection.qr ? 'QR code ready' : 'Show QR code';
  $('#connectButton').disabled = Boolean(connection.qr);
  $('#disconnectButton').classList.toggle('hidden', !active);
  $('#qrPanel').classList.toggle('hidden', !connection.qr || active);
  if (connection.qr) $('#qrImage').src = connection.qr;
  $('#sendButton').disabled = !active;
  $('#sendButton').classList.toggle('disabled', !active);
  $('#sendButton').innerHTML = active ? 'Send to selected contacts <span>→</span>' : 'Connect WhatsApp to send';
}

function renderOverview() {
  const stats = model.state?.stats;
  if (!stats) return;
  $('#statContacts').textContent = stats.contacts;
  $('#statOpted').textContent = stats.optedIn;
  $('#statSent').textContent = stats.sent;
  $('#statFailed').textContent = stats.failed;
  const holder = $('#recentList');
  holder.replaceChildren();
  if (!model.state.recent?.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state small';
    empty.textContent = 'No messages yet. Your send history will show here.';
    holder.append(empty);
    return;
  }
  for (const message of model.state.recent) {
    const row = document.createElement('div');
    row.className = 'recent-item';
    const avatar = document.createElement('span');
    avatar.className = 'mini-avatar';
    avatar.textContent = initials(message.name);
    const details = document.createElement('div');
    details.className = 'recent-details';
    const name = document.createElement('strong');
    name.textContent = message.name || `+${message.to}`;
    const text = document.createElement('span');
    text.textContent = message.text;
    details.append(name, text);
    row.append(avatar, details, statusBadge(message.status));
    holder.append(row);
  }
}

function statusBadge(status) {
  const badge = document.createElement('span');
  const label = { sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed', sending: 'Sending' }[status] || status || 'Unknown';
  badge.className = `badge ${status || 'neutral'}`;
  badge.textContent = label;
  return badge;
}

function renderContacts() {
  const query = $('#contactSearch').value.trim().toLowerCase();
  const rows = model.contacts.filter((contact) => `${contact.name} ${contact.phone}`.toLowerCase().includes(query));
  const body = $('#contactsBody');
  body.replaceChildren();
  $('#contactCount').textContent = `${model.contacts.length} contact${model.contacts.length === 1 ? '' : 's'}`;
  $('#contactsEmpty').classList.toggle('hidden', rows.length > 0);
  for (const contact of rows) {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    const person = document.createElement('div');
    person.className = 'person-cell';
    const avatar = document.createElement('span');
    avatar.className = 'person-avatar';
    avatar.textContent = initials(contact.name);
    const name = document.createElement('strong');
    name.textContent = contact.name;
    person.append(avatar, name);
    nameCell.append(person);
    const phone = document.createElement('td');
    phone.className = 'phone-cell';
    phone.textContent = `+${contact.phone}`;
    const consent = document.createElement('td');
    const toggle = document.createElement('button');
    toggle.className = `consent-pill ${contact.optedIn ? 'allowed' : 'paused'}`;
    toggle.textContent = contact.optedIn ? '✓ Opted in' : 'Paused';
    toggle.title = contact.optedIn ? 'Click to pause this contact' : 'Click to mark consent recorded';
    toggle.addEventListener('click', () => void toggleConsent(contact));
    consent.append(toggle);
    const actions = document.createElement('td');
    actions.className = 'actions-cell';
    const remove = document.createElement('button');
    remove.className = 'icon-button';
    remove.textContent = '×';
    remove.title = 'Remove contact';
    remove.setAttribute('aria-label', `Remove ${contact.name}`);
    remove.addEventListener('click', () => void removeContact(contact));
    actions.append(remove);
    tr.append(nameCell, phone, consent, actions);
    body.append(tr);
  }
}

function renderRecipients() {
  const opted = model.contacts.filter((contact) => contact.optedIn);
  for (const id of [...model.selected]) if (!opted.some((contact) => contact.id === id)) model.selected.delete(id);
  $('#recipientAvailable').textContent = `${opted.length} opted-in contact${opted.length === 1 ? '' : 's'}`;
  $('#selectedCount').textContent = model.selected.size;
  const holder = $('#recipientList');
  holder.replaceChildren();
  if (!opted.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Add opted-in contacts first.';
    holder.append(empty);
    return;
  }
  for (const contact of opted) {
    const row = document.createElement('label');
    row.className = 'recipient-row';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = model.selected.has(contact.id);
    input.addEventListener('change', () => {
      if (input.checked) model.selected.add(contact.id);
      else model.selected.delete(contact.id);
      $('#selectedCount').textContent = model.selected.size;
    });
    const avatar = document.createElement('span');
    avatar.className = 'person-avatar';
    avatar.textContent = initials(contact.name);
    const details = document.createElement('span');
    details.className = 'recipient-person';
    const name = document.createElement('strong');
    name.textContent = contact.name;
    const number = document.createElement('small');
    number.textContent = `+${contact.phone}`;
    details.append(name, number);
    const status = document.createElement('span');
    status.className = 'recipient-check';
    status.textContent = '✓ opted in';
    row.append(input, avatar, details, status);
    holder.append(row);
  }
}

async function loadState() {
  try {
    model.state = await api('/api/state');
    renderConnection();
    renderOverview();
  } catch (error) {
    $('#connectionText').textContent = error.message;
  }
}

async function loadContacts() {
  model.contacts = await api('/api/contacts');
  renderContacts();
  renderRecipients();
}

async function loadHistory() {
  try {
    const items = await api('/api/history');
    const body = $('#historyBody');
    body.replaceChildren();
    $('#historyCount').textContent = `${items.length} message${items.length === 1 ? '' : 's'}`;
    $('#historyEmpty').classList.toggle('hidden', items.length > 0);
    for (const message of items) {
      const tr = document.createElement('tr');
      const person = document.createElement('td');
      const personBox = document.createElement('div');
      personBox.className = 'history-person';
      const name = document.createElement('strong');
      name.textContent = message.name || `+${message.to}`;
      const phone = document.createElement('small');
      phone.textContent = `+${message.to}`;
      personBox.append(name, phone);
      person.append(personBox);
      const content = document.createElement('td');
      content.className = 'message-cell';
      content.textContent = message.text;
      content.title = message.text;
      const time = document.createElement('td');
      time.className = 'time-cell';
      time.textContent = dateTime(message.createdAt);
      const stateCell = document.createElement('td');
      stateCell.append(statusBadge(message.status));
      if (message.error) {
        const error = document.createElement('small');
        error.className = 'error-detail';
        error.textContent = message.error;
        stateCell.append(error);
      }
      tr.append(person, content, time, stateCell);
      body.append(tr);
    }
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function toggleConsent(contact) {
  try {
    await api(`/api/contacts/${encodeURIComponent(contact.id)}`, { method: 'PATCH', body: JSON.stringify({ optedIn: !contact.optedIn }) });
    await refresh();
  } catch (error) { toast(error.message, 'error'); }
}

async function removeContact(contact) {
  if (!window.confirm(`Remove ${contact.name} from this local list?`)) return;
  try {
    await api(`/api/contacts/${encodeURIComponent(contact.id)}`, { method: 'DELETE' });
    model.selected.delete(contact.id);
    await refresh();
    toast('Contact removed.');
  } catch (error) { toast(error.message, 'error'); }
}

async function refresh() {
  await Promise.all([loadState(), loadContacts()]);
  if (model.view === 'history') await loadHistory();
}

$$('.nav-link').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
$$('[data-go]').forEach((button) => button.addEventListener('click', () => {
  if (button.dataset.go === 'api-info') {
    $('#apiInfo').classList.remove('hidden');
    $('#apiInfo').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else setView(button.dataset.go);
}));

$('#connectButton').addEventListener('click', async () => {
  try { await api('/api/wa/connect', { method: 'POST', body: '{}' }); await loadState(); }
  catch (error) { toast(error.message, 'error'); }
});
$('#disconnectButton').addEventListener('click', async () => {
  if (!window.confirm('Disconnect WhatsApp and remove the saved linked-device session from this PC?')) return;
  try { await api('/api/wa/logout', { method: 'POST', body: '{}' }); toast('WhatsApp disconnected. Scan the new QR code to link again.'); setTimeout(() => void loadState(), 900); }
  catch (error) { toast(error.message, 'error'); }
});

$('#contactForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const message = $('#contactFormMessage');
  message.textContent = '';
  try {
    await api('/api/contacts', { method: 'POST', body: JSON.stringify({ name: form.get('name'), phone: form.get('phone'), optedIn: form.get('optedIn') === 'on' }) });
    event.currentTarget.reset();
    await refresh();
    message.className = 'form-message success';
    message.textContent = 'Contact added to your local list.';
  } catch (error) {
    message.className = 'form-message error';
    message.textContent = error.message;
  }
});

$('#contactSearch').addEventListener('input', renderContacts);
$('#selectAll').addEventListener('click', () => {
  const opted = model.contacts.filter((contact) => contact.optedIn);
  const allSelected = opted.length > 0 && opted.every((contact) => model.selected.has(contact.id));
  model.selected = allSelected ? new Set() : new Set(opted.map((contact) => contact.id));
  renderRecipients();
});

$('#campaignForm').elements.message.addEventListener('input', (event) => { $('#charCount').textContent = `${event.target.value.length} / 4096`; });
$('#campaignForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const messageEl = $('#campaignMessage');
  if (!model.selected.size) { messageEl.className = 'form-message error'; messageEl.textContent = 'Select at least one opted-in contact.'; return; }
  if (!window.confirm(`Send this WhatsApp notification to ${model.selected.size} contact${model.selected.size === 1 ? '' : 's'}?`)) return;
  const button = $('#sendButton');
  button.disabled = true;
  button.textContent = 'Sending…';
  messageEl.className = 'form-message';
  messageEl.textContent = '';
  const raw = new FormData(event.currentTarget).get('message').trim();
  try {
    const result = await api('/api/campaign', { method: 'POST', body: JSON.stringify({ contactIds: [...model.selected], message: raw }) });
    const successes = result.results.filter((item) => item.status !== 'failed');
    const failures = result.results.length - successes.length;
    messageEl.className = `form-message ${failures ? 'error' : 'success'}`;
    messageEl.textContent = `${successes.length} sent${failures ? ` · ${failures} failed` : ''}. Check history for each result.`;
    model.selected.clear();
    event.currentTarget.reset();
    $('#charCount').textContent = '0 / 4096';
    await refresh();
    toast(failures ? 'Batch finished with some failures.' : 'Notification batch finished.');
  } catch (error) {
    messageEl.className = 'form-message error';
    messageEl.textContent = error.message;
  } finally {
    button.disabled = !model.state?.connection?.connected;
    button.classList.toggle('disabled', button.disabled);
    button.innerHTML = button.disabled ? 'Connect WhatsApp to send' : 'Send to selected contacts <span>→</span>';
  }
});

$('#refreshHistory').addEventListener('click', () => void loadHistory());
$('#closeApiInfo').addEventListener('click', () => $('#apiInfo').classList.add('hidden'));

async function boot() {
  await refresh();
  setInterval(() => void loadState(), 2500);
}
void boot();

