// Stations and baud rates come from com-options.js (loaded just before this
// file) - the same list Remote Admin validates against.
const { STATION_GROUPS, BAUD_RATES, DEFAULT_BAUD_RATE } = window.ComOptions;
// Start-up runs as independent sections - see init-sections.js and init().
const { runSection, summarizeInit } = window.InitSections;

const STATIONS = STATION_GROUPS.flatMap((g) => g.stations);
const STATION_LABELS = new Map(STATIONS.map((s) => [s.key, s.label]));

// This bridge's own STATION_GROUPS `.key` values (e.g. 'joint_prehung') are
// internal bookkeeping used for the real COM-connection Station dropdown
// and settings persistence — they are NOT necessarily the literal
// `station_key` value the website's STATIONS sheet/API actually expects.
// Confirmed live (GET /api/stations against the running system) that for
// the Pre-Hung joint station specifically, the sheet's real columns are
// station_key="Pre-Hung" / station_name="joint_prehung" — the reverse of
// what this bridge's internal key/label pairing would suggest. Manual Scan
// talks to the website directly, so it must send the real station_key, not
// this bridge's internal key — this override table is exactly (and only)
// that translation. It intentionally does NOT touch the real
// COM-connection path (stationSelect/conn.stationKey), which still sends
// 'joint_prehung' today; only Pre-Hung is listed here because only Pre-Hung
// has been live-confirmed to differ — no other station is assumed to.
const MANUAL_SCAN_API_STATION_KEY_OVERRIDES = new Map([
  ['joint_prehung', 'Pre-Hung']
]);

// Resolves whatever text an operator typed/picked into the Manual Scan
// station field to the API's real station_key: an exact match against this
// bridge's internal STATIONS `.key` wins, then a case-insensitive match
// against `.label` (so typing "pre-hung" or picking "Pre-Hung" from the
// datalist both resolve the same way), and otherwise the raw text is
// passed through as-is — manual testing is allowed to exercise station
// keys this bridge doesn't know about. Whatever internal key is found is
// then run through MANUAL_SCAN_API_STATION_KEY_OVERRIDES so the value that
// actually gets sent is the website's real station_key (e.g. "Pre-Hung"),
// not this bridge's internal identifier.
function resolveManualStationKey(rawText) {
  const text = (rawText || '').trim();
  if (!text) return '';

  const byKey = STATIONS.find((s) => s.key === text);
  if (byKey) return MANUAL_SCAN_API_STATION_KEY_OVERRIDES.get(byKey.key) || byKey.key;

  const lower = text.toLowerCase();
  const byLabel = STATIONS.find((s) => s.label.toLowerCase() === lower);
  if (byLabel) return MANUAL_SCAN_API_STATION_KEY_OVERRIDES.get(byLabel.key) || byLabel.key;

  return text;
}

const RECENT_SCANS_LIMIT = 50;
const SAVE_DEBOUNCE_MS = 400;

// ---- Static DOM refs ----

const apiUrlInput = document.getElementById('api-url-input');
const apiUrlSavedFlash = document.getElementById('api-url-saved');
const tabBar = document.getElementById('tab-bar');
const addTabBtn = document.getElementById('add-tab-btn');
const tabPanelsContainer = document.getElementById('tab-panels');
const tabTemplate = document.getElementById('tab-panel-template');
const dashboardPanel = document.getElementById('panel-dashboard');
const deliveryPhotosPanel = document.getElementById('panel-delivery-photos');
const remoteAdminPanel = document.getElementById('panel-remote-admin');
const updatesPanel = document.getElementById('panel-updates');
const connectionsBody = document.getElementById('connections-body');
const recentScansBody = document.getElementById('recent-scans-body');
const clearRecentBtn = document.getElementById('clear-recent-btn');
const printJobsBody = document.getElementById('print-jobs-body');
const clearPrintJobsBtn = document.getElementById('clear-print-jobs-btn');

const printerSelect = document.getElementById('printer-select');
const printerRefreshBtn = document.getElementById('printer-refresh-btn');
const printerSaveBtn = document.getElementById('printer-save-btn');
const printerCheckBtn = document.getElementById('printer-check-btn');
const printerSavedFlash = document.getElementById('printer-saved');
const printerStatusBadge = document.getElementById('printer-status-badge');
const printerStatusMessage = document.getElementById('printer-status-message');
const printerListError = document.getElementById('printer-list-error');
const testWidthMmInput = document.getElementById('test-width-mm');
const testHeightMmInput = document.getElementById('test-height-mm');
const printTestPatternBtn = document.getElementById('print-test-pattern-btn');
const reprintJobIdInput = document.getElementById('reprint-job-id-input');
const reprintTestBtn = document.getElementById('reprint-test-btn');
const printerTestResult = document.getElementById('printer-test-result');
const manualScanStationList = document.getElementById('manual-scan-station-list');

// ---- State ----

const tabs = new Map(); // tabId -> tab state
let activeTabId = 'dashboard';
let apiUrl = '';
let saveTimer = null;

// ---- Shared helpers ----

function populateStationSelect(selectEl) {
  selectEl.innerHTML = '';
  for (const { group, stations } of STATION_GROUPS) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group;
    for (const station of stations) {
      const option = document.createElement('option');
      option.value = station.key;
      option.textContent = station.label;
      optgroup.appendChild(option);
    }
    selectEl.appendChild(optgroup);
  }
}

// One shared datalist backs every tab's Manual Scan station field (a
// per-tab-panel-template element would mean duplicate ids once cloned
// across tabs), listing known station labels as suggestions while still
// allowing free text — see resolveManualStationKey.
function populateManualScanStationList() {
  manualScanStationList.innerHTML = '';
  for (const station of STATIONS) {
    const option = document.createElement('option');
    option.value = station.label;
    manualScanStationList.appendChild(option);
  }
}

function populateBaudSelect(selectEl) {
  selectEl.innerHTML = '';
  for (const rate of BAUD_RATES) {
    const option = document.createElement('option');
    option.value = String(rate);
    option.textContent = String(rate);
    selectEl.appendChild(option);
  }
}

function ensureOptionExists(selectEl, value) {
  if (!value) return;
  const exists = Array.from(selectEl.options).some((o) => o.value === value);
  if (!exists) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    selectEl.appendChild(option);
  }
}

function applyPortsToSelect(selectEl, ports, desired) {
  const value = desired || selectEl.value;
  selectEl.innerHTML = '';

  for (const port of ports) {
    const option = document.createElement('option');
    option.value = port.path;
    option.textContent = port.manufacturer
      ? `${port.path} (${port.manufacturer})`
      : port.path;
    selectEl.appendChild(option);
  }

  if (ports.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No ports found';
    option.disabled = true;
    selectEl.appendChild(option);
  }

  if (value) {
    ensureOptionExists(selectEl, value);
    selectEl.value = value;
  }
}

async function refreshAllPorts() {
  const ports = await window.comBridge.listPorts();
  for (const tab of tabs.values()) {
    applyPortsToSelect(tab.els.portSelect, ports, tab.comPort);
  }
}

function tabLabel(tab) {
  return tab.comPort || 'New Tab';
}

function buildLogRow({ id, timestamp, portLabel, value, station }) {
  const row = document.createElement('tr');
  row.dataset.scanId = id;

  const timeCell = document.createElement('td');
  timeCell.textContent = new Date(timestamp).toLocaleString();

  const portCell = document.createElement('td');
  portCell.textContent = portLabel;

  const valueCell = document.createElement('td');
  valueCell.textContent = value;

  const stationCell = document.createElement('td');
  stationCell.textContent = STATION_LABELS.get(station) || station || '';

  const apiStatusCell = document.createElement('td');
  apiStatusCell.className = 'api-status-cell';
  const apiStatusBadge = document.createElement('span');
  apiStatusBadge.className = 'api-status sending';
  apiStatusBadge.textContent = 'Sending…';
  apiStatusCell.appendChild(apiStatusBadge);

  const apiMessageCell = document.createElement('td');
  apiMessageCell.className = 'api-message-cell';

  row.append(timeCell, portCell, valueCell, stationCell, apiStatusCell, apiMessageCell);
  return row;
}

function updateLogRowApiResult(tbody, { id, status, message }) {
  const row = tbody.querySelector(`tr[data-scan-id="${id}"]`);
  if (!row) return;

  const badge = row.querySelector('.api-status-cell .api-status');
  if (badge) {
    badge.className = `api-status ${status}`;
    badge.textContent = status === 'sent' ? 'Sent' : 'Error';
  }

  const messageCell = row.querySelector('.api-message-cell');
  if (messageCell) {
    messageCell.textContent = message || '';
    messageCell.className = `api-message-cell ${status}`;
  }
}

function trimTableRows(tbody, max) {
  while (tbody.rows.length > max) {
    tbody.deleteRow(tbody.rows.length - 1);
  }
}

// One row per job_id, updated in place as it moves through
// QUEUED -> CLAIMED -> PRINTING -> PRINTED/FAILED (or SKIPPED, if this
// bridge instance had already seen the job_id) — mirrors how scan rows
// already update in place via updateLogRowApiResult, just keyed by job_id
// instead of scan id.
function upsertPrintJobRow({ jobId, status, message }) {
  let row = printJobsBody.querySelector(`tr[data-job-id="${CSS.escape(jobId)}"]`);

  if (!row) {
    row = document.createElement('tr');
    row.dataset.jobId = jobId;

    const timeCell = document.createElement('td');
    const jobCell = document.createElement('td');
    jobCell.className = 'job-id-cell';
    jobCell.textContent = jobId;
    const statusCell = document.createElement('td');
    statusCell.className = 'print-status-cell';
    const badge = document.createElement('span');
    badge.className = 'api-status';
    statusCell.appendChild(badge);
    const messageCell = document.createElement('td');
    messageCell.className = 'api-message-cell';

    row.append(timeCell, jobCell, statusCell, messageCell);
    printJobsBody.insertBefore(row, printJobsBody.firstChild);
    trimTableRows(printJobsBody, RECENT_SCANS_LIMIT);
  }

  row.cells[0].textContent = new Date().toLocaleTimeString();
  const badge = row.querySelector('.api-status');
  badge.className = `api-status ${status.toLowerCase()}`;
  badge.textContent = status;
  row.cells[3].textContent = message || '';
}

function flashSaved(el) {
  el.textContent = 'Saved';
  el.classList.add('visible');
  setTimeout(() => el.classList.remove('visible'), 1200);
}

function scheduleSaveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistSettings, SAVE_DEBOUNCE_MS);
}

async function persistSettings() {
  const settings = {
    apiUrl,
    tabs: Array.from(tabs.values()).map((tab) => ({
      id: tab.id,
      comPort: tab.comPort,
      baudRate: tab.baudRate,
      stationKey: tab.stationKey
    }))
  };
  await window.comBridge.saveSettings(settings);
}

// ---- Dashboard ----

function renderConnectionsTable() {
  connectionsBody.innerHTML = '';

  if (tabs.size === 0) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'empty-state';
    cell.textContent = 'No connection tabs yet — click "+" to add one.';
    row.appendChild(cell);
    connectionsBody.appendChild(row);
    return;
  }

  for (const tab of tabs.values()) {
    const row = document.createElement('tr');

    const nameCell = document.createElement('td');
    nameCell.textContent = tabLabel(tab);

    const portCell = document.createElement('td');
    portCell.textContent = tab.comPort || '—';

    const baudCell = document.createElement('td');
    baudCell.textContent = tab.baudRate;

    const stationCell = document.createElement('td');
    stationCell.textContent = STATION_LABELS.get(tab.stationKey) || tab.stationKey;

    const statusCell = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${tab.status}`;
    badge.textContent = tab.status.charAt(0).toUpperCase() + tab.status.slice(1);
    statusCell.appendChild(badge);
    if (tab.statusMessage) {
      const msg = document.createElement('span');
      msg.className = 'connections-status-message';
      msg.textContent = ` ${tab.statusMessage}`;
      statusCell.appendChild(msg);
    }

    row.append(nameCell, portCell, baudCell, stationCell, statusCell);
    connectionsBody.appendChild(row);
  }
}

// ---- Per-tab UI state ----

function setStatus(tab, status, message) {
  tab.status = status;
  tab.statusMessage = message || '';

  tab.els.statusBadge.className = `badge ${status} status-badge`;
  tab.els.statusBadge.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  tab.els.statusMessage.textContent = message || '';
  tab.els.tabButton.classList.toggle('tab-connected', status === 'connected');

  if (status === 'error' || status === 'disconnected') {
    setConnectedUiState(tab, false);
  } else if (status === 'connected') {
    // Also reached when Remote Admin connected this tab, not just this window.
    setConnectedUiState(tab, true);
  }

  renderConnectionsTable();
}

function setConnectedUiState(tab, isConnected) {
  tab.connected = isConnected;
  tab.els.connectBtn.disabled = isConnected;
  tab.els.disconnectBtn.disabled = !isConnected;
  tab.els.portSelect.disabled = isConnected;
  tab.els.baudSelect.disabled = isConnected;
  tab.els.stationSelect.disabled = isConnected;
  tab.els.refreshBtn.disabled = isConnected;
  renderConnectionsTable();
}

// ---- Tab lifecycle ----

// Pinned tabs - always present, never closable - keyed by the id passed to
// setActiveTab(). Populated once each button/panel pair is built, below.
const pinnedTabs = new Map(); // id -> { panel, button }

function setActiveTab(id) {
  activeTabId = id;
  for (const [pinnedId, { panel, button }] of pinnedTabs) {
    panel.classList.toggle('active', pinnedId === id);
    button.classList.toggle('active', pinnedId === id);
  }

  for (const tab of tabs.values()) {
    const isActive = tab.id === id;
    tab.els.panel.classList.toggle('active', isActive);
    tab.els.tabButton.classList.toggle('active', isActive);
  }
}

function buildPinnedTabButton(id, label) {
  const btn = document.createElement('button');
  btn.className = 'tab-btn dashboard-tab';
  btn.textContent = label;
  btn.addEventListener('click', () => setActiveTab(id));
  tabBar.insertBefore(btn, addTabBtn);
  return btn;
}

function buildTabButton(tab) {
  const btn = document.createElement('button');
  btn.className = 'tab-btn';
  btn.dataset.tabId = tab.id;

  const labelSpan = document.createElement('span');
  labelSpan.className = 'tab-btn-label';
  labelSpan.textContent = tabLabel(tab);

  const closeSpan = document.createElement('span');
  closeSpan.className = 'tab-btn-close';
  closeSpan.textContent = '×';
  closeSpan.title = 'Close tab';
  closeSpan.addEventListener('click', (event) => {
    event.stopPropagation();
    closeTab(tab.id);
  });

  btn.append(labelSpan, closeSpan);
  btn.addEventListener('click', () => setActiveTab(tab.id));

  tab.els.tabButton = btn;
  tab.els.tabLabel = labelSpan;
  tabBar.insertBefore(btn, addTabBtn);
}

function buildTabPanel(tab) {
  const fragment = document.importNode(tabTemplate.content, true);
  const panel = fragment.querySelector('.tab-panel');
  panel.dataset.tabId = tab.id;

  const portSelect = panel.querySelector('.port-select');
  const refreshBtn = panel.querySelector('.refresh-btn');
  const baudSelect = panel.querySelector('.baud-select');
  const stationSelect = panel.querySelector('.station-select');
  const connectBtn = panel.querySelector('.connect-btn');
  const disconnectBtn = panel.querySelector('.disconnect-btn');
  const statusBadge = panel.querySelector('.status-badge');
  const statusMessage = panel.querySelector('.status-message');
  const logBody = panel.querySelector('.log-body');
  const clearLogBtn = panel.querySelector('.clear-log-btn');
  const manualScanStationInput = panel.querySelector('.manual-scan-station-input');
  const manualScanInput = panel.querySelector('.manual-scan-input');
  const manualScanBtn = panel.querySelector('.manual-scan-btn');
  const manualScanResult = panel.querySelector('.manual-scan-result');

  populateStationSelect(stationSelect);
  populateBaudSelect(baudSelect);
  stationSelect.value = tab.stationKey;
  baudSelect.value = String(tab.baudRate);

  refreshBtn.addEventListener('click', () => refreshAllPorts());

  portSelect.addEventListener('change', () => {
    tab.comPort = portSelect.value;
    tab.els.tabLabel.textContent = tabLabel(tab);
    renderConnectionsTable();
    scheduleSaveSettings();
  });

  baudSelect.addEventListener('change', () => {
    tab.baudRate = parseInt(baudSelect.value, 10);
    renderConnectionsTable();
    scheduleSaveSettings();
  });

  stationSelect.addEventListener('change', () => {
    tab.stationKey = stationSelect.value;
    renderConnectionsTable();
    scheduleSaveSettings();
  });

  connectBtn.addEventListener('click', () => connectTab(tab.id));
  disconnectBtn.addEventListener('click', () => disconnectTab(tab.id));
  clearLogBtn.addEventListener('click', () => {
    logBody.innerHTML = '';
  });

  // Defaults to this tab's current connection station as a convenience
  // starting point, but is otherwise fully independent from here on — it
  // does not read from or write back to stationSelect, so testing a
  // different station never touches the tab's real connection settings.
  manualScanStationInput.value = STATION_LABELS.get(tab.stationKey) || tab.stationKey || '';

  manualScanBtn.addEventListener('click', () => submitManualScan(tab));
  manualScanInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitManualScan(tab);
    }
  });
  manualScanStationInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitManualScan(tab);
    }
  });

  tab.els.panel = panel;
  tab.els.portSelect = portSelect;
  tab.els.refreshBtn = refreshBtn;
  tab.els.baudSelect = baudSelect;
  tab.els.stationSelect = stationSelect;
  tab.els.connectBtn = connectBtn;
  tab.els.disconnectBtn = disconnectBtn;
  tab.els.statusBadge = statusBadge;
  tab.els.statusMessage = statusMessage;
  tab.els.logBody = logBody;
  tab.els.clearLogBtn = clearLogBtn;
  tab.els.manualScanStationInput = manualScanStationInput;
  tab.els.manualScanInput = manualScanInput;
  tab.els.manualScanBtn = manualScanBtn;
  tab.els.manualScanResult = manualScanResult;

  tabPanelsContainer.appendChild(panel);
}

function createTabState(config) {
  const tab = {
    id: config.id || crypto.randomUUID(),
    comPort: config.comPort || '',
    baudRate: config.baudRate || DEFAULT_BAUD_RATE,
    stationKey: config.stationKey || STATIONS[0].key,
    connected: false,
    status: 'disconnected',
    statusMessage: '',
    manualScanBusy: false,
    els: {}
  };

  buildTabButton(tab);
  buildTabPanel(tab);
  tabs.set(tab.id, tab);
  return tab;
}

function addTab() {
  const tab = createTabState({});
  setActiveTab(tab.id);
  renderConnectionsTable();
  scheduleSaveSettings();
  refreshAllPorts();
  return tab;
}

async function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;

  if (tab.connected) {
    const confirmed = window.confirm(`${tabLabel(tab)} is still connected. Disconnect and close this tab?`);
    if (!confirmed) return;
    await disconnectTab(id);
  }

  removeTabUi(id);
  scheduleSaveSettings();
}

function removeTabUi(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  tab.els.tabButton.remove();
  tab.els.panel.remove();
  tabs.delete(id);

  if (activeTabId === id) {
    const remaining = Array.from(tabs.keys());
    setActiveTab(remaining.length > 0 ? remaining[remaining.length - 1] : 'dashboard');
  }

  renderConnectionsTable();
}

// A connection was added, changed or removed from Remote Admin (already
// saved, and any reconnect already done, by the main process) - bring the
// tabs in line with the saved settings without saving anything back.
function applySavedSettings(settings) {
  const saved = new Map((settings.tabs || []).map((t) => [t.id, t]));
  for (const id of Array.from(tabs.keys())) {
    if (!saved.has(id)) removeTabUi(id);
  }
  for (const config of saved.values()) {
    const tab = tabs.get(config.id);
    if (!tab) {
      createTabState(config);
      continue;
    }
    tab.comPort = config.comPort || '';
    tab.baudRate = config.baudRate || DEFAULT_BAUD_RATE;
    tab.stationKey = config.stationKey || STATIONS[0].key;
    ensureOptionExists(tab.els.portSelect, tab.comPort);
    tab.els.portSelect.value = tab.comPort;
    tab.els.baudSelect.value = String(tab.baudRate);
    tab.els.stationSelect.value = tab.stationKey;
    tab.els.tabLabel.textContent = tabLabel(tab);
  }
  renderConnectionsTable();
  refreshAllPorts();
}

async function connectTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;

  const path = tab.els.portSelect.value;
  const baudRate = parseInt(tab.els.baudSelect.value, 10);
  const stationKey = tab.els.stationSelect.value;

  if (!path) {
    setStatus(tab, 'error', 'No COM port selected');
    return;
  }

  tab.comPort = path;
  tab.baudRate = baudRate;
  tab.stationKey = stationKey;
  tab.els.tabLabel.textContent = tabLabel(tab);

  tab.els.connectBtn.disabled = true;
  const result = await window.comBridge.connect({ tabId: id, path, baudRate, stationKey, apiUrl });

  if (!result.ok) {
    setStatus(tab, 'error', result.error);
    tab.els.connectBtn.disabled = false;
    return;
  }

  setConnectedUiState(tab, true);
  scheduleSaveSettings();
}

async function disconnectTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;

  tab.els.disconnectBtn.disabled = true;
  await window.comBridge.disconnect(id);
  setConnectedUiState(tab, false);
}

// ---- Manual scan (testing) ----
// Simulates a scanner input for a station picked/typed right here in the
// Manual Scan section — deliberately independent of the tab's own
// connect-time Station select (tab.els.stationSelect), so testing e.g.
// Pre-Hung doesn't require this tab to be connected, or even configured,
// for that station. Needs no physical scanner and no open COM connection
// at all. This only handles local input validation (trim/empty) and a
// busy-guard against double submission — the actual submission goes
// through the exact same postScanToApi()/printProcessor path a real
// COM-port scan uses (see main.js's manual-scan IPC handler), so a manual
// "5432-D" against "Pre-Hung" behaves identically to physically scanning
// it: same request to /api/com-scans, same scan-received/scan-api-result
// events feeding this tab's Scan Log and the dashboard's Recently Scanned
// table, and any returned printJob is enqueued into the same
// PrintJobProcessor a real scan would use.
async function submitManualScan(tab) {
  if (tab.manualScanBusy) return;

  const input = tab.els.manualScanInput;
  const code = input.value.trim();
  if (!code) {
    tab.els.manualScanResult.textContent = 'Enter a code to submit.';
    return;
  }

  const stationText = tab.els.manualScanStationInput.value.trim();
  if (!stationText) {
    tab.els.manualScanResult.textContent = 'Enter or choose a station to submit.';
    return;
  }
  const stationKey = resolveManualStationKey(stationText);

  tab.manualScanBusy = true;
  tab.els.manualScanBtn.disabled = true;
  tab.els.manualScanResult.textContent = 'Sending…';

  try {
    const result = await window.comBridge.manualScan({
      tabId: tab.id,
      code,
      stationKey,
      apiUrl
    });

    if (result.ok) {
      input.value = '';
      // The actual send outcome (Sent/Error) appears in the Scan Log row
      // below via the normal scan-received/scan-api-result events, so no
      // need to duplicate it here.
      tab.els.manualScanResult.textContent = '';
    } else {
      tab.els.manualScanResult.textContent = result.error || 'Failed to submit manual scan.';
    }
  } finally {
    tab.manualScanBusy = false;
    tab.els.manualScanBtn.disabled = false;
  }
}

// ---- Printer panel ----
// A diagnostic/setup panel, not a label editor — select which installed
// Windows printer is the Zebra GK420D, confirm the bridge can see it, and
// run two kinds of test print: a bridge-generated calibration pattern (for
// checking physical size/feed) and a reprint of a real, already-rendered
// delivery label (for checking the whole real pipeline) — see
// printer-service.js and print-job-client.js's reprintJob.

function setPrinterStatusBadge(status, message) {
  printerStatusBadge.className = `badge ${status}`;
  printerStatusBadge.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  printerStatusMessage.textContent = message || '';
}

// ONE Windows printer discovery, shared by both printer dropdowns (this
// panel's and Temporary Data Matrix Printing's) - previously each ran its
// own. Never rejects: a failure comes back as
// { supported: true, printers: [], error } - main.js already returns that
// shape and logs why; a rejected IPC call is folded into it here too.
async function fetchPrinters() {
  try {
    const result = await window.comBridge.listPrinters();
    if (!result || !Array.isArray(result.printers)) {
      return { supported: true, printers: [], error: 'Printer discovery returned no list.' };
    }
    return result;
  } catch (err) {
    return { supported: true, printers: [], error: err && err.message ? err.message : String(err) };
  }
}

function showPrinterDiscoveryError(el, error) {
  el.hidden = !error;
  el.textContent = error ? `Could not read the installed printers: ${error}` : '';
}

// Fills this panel's printer dropdown from a fetchPrinters() result. Throws
// after showing the error when discovery failed, so start-up records this
// section as failed - nothing else depends on it.
async function renderPrinterList(result) {
  const desired = printerSelect.value;
  printerSelect.innerHTML = '';
  showPrinterDiscoveryError(printerListError, result.error);

  if (result.error) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Could not list printers (see below)';
    option.disabled = true;
    printerSelect.appendChild(option);
    const configured = await window.comBridge.getPrinterName();
    if (configured) {
      ensureOptionExists(printerSelect, configured);
      printerSelect.value = configured;
    }
    throw new Error(result.error);
  }

  if (!result.supported) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Not available on this platform (Windows only)';
    option.disabled = true;
    printerSelect.appendChild(option);
    return 'not available on this platform';
  }

  if (result.printers.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No printers found';
    option.disabled = true;
    printerSelect.appendChild(option);
    return '0 printers';
  }

  for (const printer of result.printers) {
    const option = document.createElement('option');
    option.value = printer.name;
    option.textContent = printer.isOffline ? `${printer.name} (offline)` : printer.name;
    printerSelect.appendChild(option);
  }

  const configuredName = await window.comBridge.getPrinterName();
  const toSelect = desired || configuredName;
  if (toSelect) {
    ensureOptionExists(printerSelect, toSelect);
    printerSelect.value = toSelect;
  }
  const warning = result.details && result.details !== 'ok' ? ' (offline/default flags unavailable)' : '';
  return `${result.printers.length} printer(s)${warning}`;
}

// Refresh button: one discovery, both dropdowns.
async function refreshPrinters() {
  const result = await fetchPrinters();
  await Promise.all([
    renderPrinterList(result).catch(() => {}),
    Promise.resolve().then(() => renderTempLabelPrinters(result))
  ]);
}

async function checkConfiguredPrinterStatus() {
  const configuredName = await window.comBridge.getPrinterName();
  if (!configuredName) {
    setPrinterStatusBadge('disconnected', 'Not configured');
    return;
  }

  let status;
  try {
    status = await window.comBridge.getPrinterStatus(configuredName);
  } catch (err) {
    setPrinterStatusBadge('error', `${configuredName} — could not check status: ${err && err.message ? err.message : err}`);
    throw err;
  }
  if (!status.supported) {
    setPrinterStatusBadge('error', `${configuredName} — not checkable on this platform (Windows only)`);
    return;
  }
  if (!status.found) {
    setPrinterStatusBadge('error', `${configuredName} — not found`);
    return;
  }
  if (status.offline) {
    setPrinterStatusBadge('error', `${configuredName} — offline`);
    return;
  }
  setPrinterStatusBadge('connected', configuredName);
}

printerRefreshBtn.addEventListener('click', () => refreshPrinters());

printerSaveBtn.addEventListener('click', async () => {
  await window.comBridge.savePrinterName(printerSelect.value);
  flashSaved(printerSavedFlash);
  await checkConfiguredPrinterStatus();
});

printerCheckBtn.addEventListener('click', () => checkConfiguredPrinterStatus());

printTestPatternBtn.addEventListener('click', async () => {
  printerTestResult.textContent = 'Printing test pattern…';
  const widthMm = Number(testWidthMmInput.value);
  const heightMm = Number(testHeightMmInput.value);
  const result = await window.comBridge.printTestPattern({ widthMm, heightMm });
  printerTestResult.textContent = result.ok
    ? `Test pattern (${widthMm}x${heightMm}mm) submitted.`
    : `Failed: ${result.error}`;
});

reprintTestBtn.addEventListener('click', async () => {
  const jobId = reprintJobIdInput.value.trim();
  if (!jobId) {
    printerTestResult.textContent = 'Enter a job id to reprint.';
    return;
  }
  printerTestResult.textContent = `Requesting reprint of ${jobId}…`;
  const result = await window.comBridge.reprintTestJob(jobId);
  printerTestResult.textContent = result.ok
    ? `Reprint of ${jobId} queued — see Print Jobs below.`
    : `Failed: ${result.error}`;
});

// null = the installed printers are not known (not Windows, or discovery
// failed) - the station table then never claims a saved printer is missing.
let installedPrinterNames = null;

// The list above is a snapshot - read when the window opened, on Refresh,
// or when stations are saved. A printer plugged in, re-added or renamed in
// Windows after that is not in it. So a saved printer that is missing from
// the snapshot is checked again, by the same exact-name check a print uses
// (main.js 'check-temp-label-printer', which also logs the comparison),
// before the table calls it "not found on this PC".
// name -> 'checking' | 'found' | 'missing' | 'unknown'; cleared with every
// new snapshot.
const tempPrinterPresence = new Map();

function tempPrinterMissingNote(printerName) {
  if (!installedPrinterNames || !printerName || installedPrinterNames.includes(printerName)) return '';
  const state = tempPrinterPresence.get(printerName);
  if (state === undefined) {
    tempPrinterPresence.set(printerName, 'checking');
    Promise.resolve()
      .then(() => window.tempLabels.checkPrinter(printerName))
      .then((r) => (r && r.known ? (r.found ? 'found' : 'missing') : 'unknown'), () => 'unknown')
      .then((next) => {
        if (tempPrinterPresence.get(printerName) !== 'checking') return; // a newer snapshot replaced it
        tempPrinterPresence.set(printerName, next);
        renderTempLabelTable();
      });
    return ' (checking...)';
  }
  if (state === 'checking') return ' (checking...)';
  return state === 'missing' ? ' (not found on this PC)' : '';
}

// ---- Temporary Data Matrix Printing ----
// Per-STATION rule (enabled + printer), the label layout, the source cache
// status and a one-label test print - see temp-labels/ and main.js's section
// of the same name. Saved and validated in the main process; this is only
// the editor and the status display.

const tl = {
  sourceBadge: document.getElementById('temp-label-source-badge'),
  sourceDetail: document.getElementById('temp-label-source-detail'),
  sourceError: document.getElementById('temp-label-source-error'),
  refreshBtn: document.getElementById('temp-label-refresh-btn'),
  station: document.getElementById('temp-label-station'),
  enabled: document.getElementById('temp-label-enabled'),
  printer: document.getElementById('temp-label-printer'),
  printerError: document.getElementById('temp-label-printer-error'),
  saveBtn: document.getElementById('temp-label-save-btn'),
  removeBtn: document.getElementById('temp-label-remove-btn'),
  saved: document.getElementById('temp-label-saved'),
  error: document.getElementById('temp-label-error'),
  body: document.getElementById('temp-label-body'),
  layoutInputs: {
    widthMm: document.getElementById('temp-layout-width'),
    heightMm: document.getElementById('temp-layout-height'),
    dpi: document.getElementById('temp-layout-dpi'),
    moduleDots: document.getElementById('temp-layout-module'),
    shiftXMm: document.getElementById('temp-layout-shift-x'),
    shiftYMm: document.getElementById('temp-layout-shift-y')
  },
  layoutSaveBtn: document.getElementById('temp-layout-save-btn'),
  layoutDefaultsBtn: document.getElementById('temp-layout-defaults-btn'),
  layoutSaved: document.getElementById('temp-layout-saved'),
  layoutError: document.getElementById('temp-layout-error'),
  testStation: document.getElementById('temp-test-station'),
  testCode: document.getElementById('temp-test-code'),
  testBtn: document.getElementById('temp-test-print-btn'),
  testResult: document.getElementById('temp-test-result')
};

const tk = {
  badge: document.getElementById('temp-key-badge'),
  detail: document.getElementById('temp-key-detail'),
  generateBtn: document.getElementById('temp-key-generate-btn'),
  hashRow: document.getElementById('temp-key-hash-row'),
  hash: document.getElementById('temp-key-hash'),
  copyBtn: document.getElementById('temp-key-copy-btn')
};

// Only the key's SHA-256 ever reaches this page - never the key itself.
function renderTempKeyStatus(status) {
  const set = status && status.set;
  const usable = set && status.usable;
  tk.badge.className = `badge ${usable ? 'connected' : set ? 'error' : 'disconnected'}`;
  tk.badge.textContent = usable ? 'Set' : set ? 'Unreadable' : 'Not set';
  tk.detail.textContent = usable
    ? `Created ${formatRefreshTime(status.createdAt)}`
    : set ? status.problem : 'Label data cannot be refreshed until a key is generated and its SHA-256 is set on the website.';
  tk.generateBtn.textContent = set ? 'Replace Access Key' : 'Generate Access Key';
  tk.hashRow.hidden = !usable;
  tk.hash.value = usable ? status.sha256 : '';
}

tk.generateBtn.addEventListener('click', async () => {
  const current = await window.tempLabels.getKeyStatus();
  if (current && current.set && !window.confirm('Replace the website access key? Label data will not refresh until the website\'s TEMP_LABELS_KEY_SHA256 is updated with the new value. The cached data keeps printing meanwhile.')) return;
  const result = await window.tempLabels.generateKey();
  if (!result.ok) {
    tk.detail.textContent = `Failed: ${result.error}`;
    return;
  }
  renderTempKeyStatus(result.status);
});

tk.copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(tk.hash.value);
    tk.copyBtn.textContent = 'Copied';
  } catch {
    tk.hash.select();
    tk.copyBtn.textContent = 'Press Ctrl+C';
  }
  setTimeout(() => { tk.copyBtn.textContent = 'Copy'; }, 1500);
});

let tempLabelSettings = { stations: [], layout: {} };
let tempLabelDefaults = null;
const tempLabelLastOutcome = new Map(); // stationKey -> latest batch outcome

function tempLabelRule(stationKey) {
  return tempLabelSettings.stations.find((row) => row.stationKey === stationKey) || null;
}

function formatRefreshTime(iso) {
  if (!iso) return 'never';
  const at = new Date(iso);
  const sameDay = at.toDateString() === new Date().toDateString();
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${at.toLocaleDateString()} ${time}`;
}

const TEMP_SOURCE_BADGES = {
  connected: ['connected', 'Connected'],
  cached: ['disconnected', 'Cached'],
  error: ['error', 'Error'],
  empty: ['disconnected', 'Not loaded yet']
};

function renderTempLabelSource(status) {
  if (!status) return;
  const [cls, text] = TEMP_SOURCE_BADGES[status.state] || ['disconnected', status.state];
  tl.sourceBadge.className = `badge ${cls}`;
  tl.sourceBadge.textContent = status.refreshing ? `${text} (refreshing...)` : text;
  const parts = [`Last successful refresh: ${formatRefreshTime(status.lastSuccessAt)}`, `Orders cached: ${status.ordersCached}`];
  if (status.invalidOrders) parts.push(`Invalid rows: ${status.invalidOrders} (see log)`);
  if (status.sheetName) parts.push(`Tab: ${status.sheetName}`);
  tl.sourceDetail.textContent = parts.join(' | ');
  tl.refreshBtn.disabled = Boolean(status.refreshing);
  const messages = [];
  if (status.stale) messages.push('Cached label data is over 24 hours old - check the website connection and access key. Printing still uses it.');
  if (status.lastError && status.state !== 'connected') {
    messages.push(`Last refresh failed at ${formatRefreshTime(status.lastErrorAt)}: ${status.lastError}${status.state === 'cached' ? ' - using the cached data.' : ''}`);
  }
  tl.sourceError.hidden = messages.length === 0;
  tl.sourceError.textContent = messages.join(' ');
}

function describeTempLabelOutcome(outcome) {
  const time = new Date(outcome.at).toLocaleTimeString();
  if (outcome.result === 'submitted') return `${time} ${outcome.order} - ${outcome.quantity} label(s) submitted (${outcome.firstCode}${outcome.quantity > 1 ? ` to ${outcome.lastCode}` : ''})`;
  if (outcome.result === 'suppressed') return `${time} ${outcome.order} - duplicate scan ignored`;
  return `${time} ${outcome.order} - NOT printed: ${outcome.reason}`;
}

function renderTempLabelTable() {
  tl.body.innerHTML = '';
  const rows = [...tempLabelSettings.stations].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  for (const rule of rows) {
    const tr = document.createElement('tr');
    const stationCell = document.createElement('td');
    stationCell.textContent = STATION_LABELS.get(rule.stationKey) || rule.stationKey;
    const statusCell = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${rule.enabled ? 'connected' : 'disconnected'}`;
    badge.textContent = rule.enabled ? 'Enabled' : 'Disabled';
    statusCell.appendChild(badge);
    const printerCell = document.createElement('td');
    const note = tempPrinterMissingNote(rule.printerName);
    printerCell.textContent = rule.printerName ? `${rule.printerName}${note}` : '-';
    if (note === ' (not found on this PC)') printerCell.className = 'failed';
    const lastCell = document.createElement('td');
    const outcome = tempLabelLastOutcome.get(rule.stationKey);
    lastCell.textContent = outcome ? describeTempLabelOutcome(outcome) : '-';
    if (outcome && outcome.result === 'failed') lastCell.className = 'failed';
    tr.append(stationCell, statusCell, printerCell, lastCell);
    tl.body.appendChild(tr);
  }
  const other = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = 4;
  cell.className = 'hint';
  cell.textContent = rows.length > 0 ? 'Every other station: disabled.' : 'No station prints temporary labels yet.';
  other.appendChild(cell);
  tl.body.appendChild(other);
  renderTempTestStations();
}

function renderTempTestStations() {
  const previous = tl.testStation.value;
  tl.testStation.innerHTML = '';
  const withPrinter = tempLabelSettings.stations.filter((row) => row.printerName);
  if (withPrinter.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Save a station with a printer first';
    tl.testStation.appendChild(option);
    tl.testBtn.disabled = true;
    return;
  }
  for (const row of withPrinter) {
    const option = document.createElement('option');
    option.value = row.stationKey;
    option.textContent = `${STATION_LABELS.get(row.stationKey) || row.stationKey} - ${row.printerName}`;
    tl.testStation.appendChild(option);
  }
  if (withPrinter.some((row) => row.stationKey === previous)) tl.testStation.value = previous;
  tl.testBtn.disabled = false;
}

function showTempLabelRuleInEditor() {
  const rule = tempLabelRule(tl.station.value);
  tl.enabled.checked = Boolean(rule && rule.enabled);
  const printerName = rule ? rule.printerName : '';
  if (printerName) ensureOptionExists(tl.printer, printerName);
  tl.printer.value = printerName;
  tl.removeBtn.disabled = !rule;
}

function showTempLayout(layout) {
  for (const [field, input] of Object.entries(tl.layoutInputs)) {
    if (layout && layout[field] != null) input.value = String(layout[field]);
  }
}

function showErrors(el, errors) {
  el.hidden = !errors || errors.length === 0;
  el.textContent = errors && errors.length ? errors.join(' ') : '';
}

// Fills the Temporary Data Matrix printer dropdown from a fetchPrinters()
// result. A discovery failure is shown under the dropdown (the station
// dropdown, layout and everything else are untouched by it), and a station's
// already-saved printer is still shown, so it can be re-saved or removed.
// Returns a short description for the start-up log.
function renderTempLabelPrinters(result) {
  const failed = Boolean(result.error);
  // A list whose main name source failed (complete: false) may be missing
  // printers that exist - it is shown, but never used to call one missing.
  installedPrinterNames = result.supported && !failed && result.complete !== false ? result.printers.map((p) => p.name) : null;
  tempPrinterPresence.clear();
  showPrinterDiscoveryError(tl.printerError, result.error);
  tl.printer.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = failed
    ? 'Could not list printers (see below)'
    : result.supported ? (result.printers.length ? 'Choose a printer' : 'No printers found') : 'Not available on this platform (Windows only)';
  tl.printer.appendChild(placeholder);
  for (const printer of result.printers || []) {
    const option = document.createElement('option');
    option.value = printer.name;
    option.textContent = printer.isOffline ? `${printer.name} (offline)` : printer.name;
    tl.printer.appendChild(option);
  }
  showTempLabelRuleInEditor();
  renderTempLabelTable();
  return failed ? 'printer discovery failed - error shown' : `${(result.printers || []).length} printer(s)`;
}

async function saveTempLabelStations(stations) {
  const result = await window.tempLabels.saveStations(stations);
  if (!result.ok) {
    showErrors(tl.error, result.errors);
    return;
  }
  showErrors(tl.error, null);
  tempLabelSettings = result.settings;
  flashSaved(tl.saved);
  // Saving read the printers again - use that list from now on, so the
  // dropdown and the "not found" marks show what Windows has now.
  if (result.printers && Array.isArray(result.printers.printers)) {
    renderTempLabelPrinters(result.printers);
    return;
  }
  showTempLabelRuleInEditor();
  renderTempLabelTable();
}

tl.station.addEventListener('change', () => {
  showErrors(tl.error, null);
  showTempLabelRuleInEditor();
});

tl.saveBtn.addEventListener('click', () => {
  const stationKey = tl.station.value;
  const row = { stationKey, enabled: tl.enabled.checked, printerName: tl.printer.value };
  const others = tempLabelSettings.stations.filter((r) => r.stationKey !== stationKey);
  saveTempLabelStations([...others, row]);
});

tl.removeBtn.addEventListener('click', () => {
  const stationKey = tl.station.value;
  saveTempLabelStations(tempLabelSettings.stations.filter((r) => r.stationKey !== stationKey));
});

tl.layoutSaveBtn.addEventListener('click', async () => {
  const layout = {};
  for (const [field, input] of Object.entries(tl.layoutInputs)) layout[field] = Number(input.value);
  const result = await window.tempLabels.saveLayout(layout);
  if (!result.ok) {
    showErrors(tl.layoutError, result.errors);
    return;
  }
  showErrors(tl.layoutError, null);
  tempLabelSettings = result.settings;
  showTempLayout(result.settings.layout);
  flashSaved(tl.layoutSaved);
});

tl.layoutDefaultsBtn.addEventListener('click', () => {
  // Fills the fields only - "Save Layout" still has to be pressed.
  showTempLayout(tempLabelDefaults);
  showErrors(tl.layoutError, null);
});

tl.refreshBtn.addEventListener('click', async () => {
  tl.refreshBtn.disabled = true;
  try {
    renderTempLabelSource(await window.tempLabels.refresh());
  } finally {
    tl.refreshBtn.disabled = false;
  }
});

tl.testBtn.addEventListener('click', async () => {
  const stationKey = tl.testStation.value;
  if (!stationKey) return;
  tl.testBtn.disabled = true;
  tl.testResult.textContent = 'Printing one test label...';
  try {
    const result = await window.tempLabels.printTest(stationKey, tl.testCode.value);
    tl.testResult.textContent = result.ok ? `Test label ${result.code} submitted.` : `Failed: ${result.error}`;
  } finally {
    tl.testBtn.disabled = false;
  }
});

window.tempLabels.onSourceStatus((status) => renderTempLabelSource(status));

window.tempLabels.onEvent((outcome) => {
  tempLabelLastOutcome.set(outcome.stationKey, outcome);
  renderTempLabelTable();
});

// Temporary Data Matrix start-up, as independent sections (see init()).

// The station list is bundled with the app (com-options.js) - it needs no
// IPC, no settings file and no printer, so it is filled first, on its own.
function initTempLabelStationList() {
  populateStationSelect(tl.station);
  showTempLabelRuleInEditor();
  return `${tl.station.options.length} stations`;
}

// The saved station rules and label layout.
async function initTempLabelSettings() {
  let loaded;
  try {
    loaded = await window.tempLabels.getSettings();
  } catch (err) {
    showErrors(tl.error, [`Could not load the saved Temporary Data Matrix settings: ${err && err.message ? err.message : err}`]);
    throw err;
  }
  tempLabelSettings = loaded.settings;
  tempLabelDefaults = loaded.defaults;
  showTempLayout(loaded.settings.layout);
  showTempLabelRuleInEditor();
  renderTempLabelTable();
  return `${loaded.settings.stations.length} station rule(s), layout loaded`;
}

// The website source / local cache status - asked for on its own, so it
// shows even if the saved settings could not be read.
async function initTempLabelSource() {
  let status;
  try {
    status = await window.tempLabels.getStatus();
  } catch (err) {
    renderTempLabelSource({ state: 'error', lastError: err && err.message ? err.message : String(err), ordersCached: 0 });
    throw err;
  }
  renderTempLabelSource(status);
  return status ? `${status.state}, ${status.ordersCached} order(s) cached` : 'no status';
}

// The access key's status. Generate/Replace Access Key has its own click
// handler and works whatever happens here.
async function initTempLabelKeyStatus() {
  let status;
  try {
    status = await window.tempLabels.getKeyStatus();
  } catch (err) {
    tk.badge.className = 'badge error';
    tk.badge.textContent = 'Error';
    tk.detail.textContent = `Could not read the access key status: ${err && err.message ? err.message : err}`;
    throw err;
  }
  renderTempKeyStatus(status);
  return status && status.set ? 'key set' : 'no key set';
}

// ---- Pinned tab buttons (Dashboard, Delivery Photos - always present, not closable) ----

pinnedTabs.set('dashboard', { panel: dashboardPanel, button: buildPinnedTabButton('dashboard', 'Dashboard') });
pinnedTabs.set('delivery-photos', { panel: deliveryPhotosPanel, button: buildPinnedTabButton('delivery-photos', 'Delivery Photos') });
pinnedTabs.set('remote-admin', { panel: remoteAdminPanel, button: buildPinnedTabButton('remote-admin', 'Remote Admin') });
pinnedTabs.set('updates', { panel: updatesPanel, button: buildPinnedTabButton('updates', 'Updates') });
setActiveTab('dashboard');

// ---- Static event listeners ----

addTabBtn.addEventListener('click', () => addTab());

apiUrlInput.addEventListener('change', () => {
  apiUrl = apiUrlInput.value.trim();
  flashSaved(apiUrlSavedFlash);
  scheduleSaveSettings();
});

clearRecentBtn.addEventListener('click', () => {
  recentScansBody.innerHTML = '';
});

clearPrintJobsBtn.addEventListener('click', () => {
  printJobsBody.innerHTML = '';
});

// ---- IPC subscriptions (routed by tabId, also feed the dashboard) ----

window.comBridge.onStatus(({ tabId, status, message }) => {
  const tab = tabs.get(tabId);
  if (!tab) return;
  setStatus(tab, status, message);
});

window.comBridge.onScan((scan) => {
  const tab = tabs.get(scan.tabId);
  if (!tab) return;

  const logRow = buildLogRow({
    id: scan.id,
    timestamp: scan.timestamp,
    portLabel: scan.port,
    value: scan.value,
    station: scan.station
  });
  tab.els.logBody.insertBefore(logRow, tab.els.logBody.firstChild);

  const dashRow = buildLogRow({
    id: scan.id,
    timestamp: scan.timestamp,
    portLabel: `${tabLabel(tab)} (${scan.port})`,
    value: scan.value,
    station: scan.station
  });
  recentScansBody.insertBefore(dashRow, recentScansBody.firstChild);
  trimTableRows(recentScansBody, RECENT_SCANS_LIMIT);
});

window.comBridge.onApiResult((result) => {
  const tab = tabs.get(result.tabId);
  if (tab) {
    updateLogRowApiResult(tab.els.logBody, result);
  }
  updateLogRowApiResult(recentScansBody, result);
});

window.comBridge.onPrintJobEvent((event) => {
  upsertPrintJobRow(event);
});

window.comBridge.onSettingsChanged((settings) => applySavedSettings(settings));

// ---- Init ----
// Every part of the page loads as its own section (init-sections.js): one
// failing - Windows printer discovery, a settings file, an IPC call - shows
// its own error and is logged, and never stops the others. Previously each
// part was awaited in turn with no error handling, so a printer discovery
// failure rejected init() before the Temporary Data Matrix station list,
// layout, source status and key status were ever filled in.

// Console + this PC's COM Bridge log (main.js's log-renderer-diagnostic).
// Counts and error messages only - never settings values or keys.
function logDiagnostic(level, message) {
  if (level === 'warn') console.warn(`[COM Bridge] ${message}`);
  else console.info(`[COM Bridge] ${message}`);
  try {
    const sent = window.comBridge.logDiagnostic && window.comBridge.logDiagnostic(level, message);
    if (sent && typeof sent.catch === 'function') sent.catch(() => {});
  } catch {
    // Logging must never break start-up.
  }
}

async function loadSettingsAndTabs() {
  const settings = await window.comBridge.loadSettings();
  apiUrl = settings.apiUrl || '';
  apiUrlInput.value = apiUrl;

  const savedTabs = settings.tabs && settings.tabs.length > 0
    ? settings.tabs
    : [{ comPort: '', baudRate: DEFAULT_BAUD_RATE, stationKey: STATIONS[0].key }];

  for (const tabConfig of savedTabs) {
    createTabState(tabConfig);
  }

  setActiveTab('dashboard');
  renderConnectionsTable();
  return `settings loaded, ${savedTabs.length} tab(s)`;
}

async function init() {
  const started = Date.now();
  const opts = { log: logDiagnostic };

  // Bundled, local-only lists first - no IPC, nothing to wait for.
  const results = [
    await runSection('Temporary label station list', initTempLabelStationList, opts),
    await runSection('Manual scan station list', () => {
      populateManualScanStationList();
      return `${STATIONS.length} stations`;
    }, opts)
  ];

  // Then everything that asks the main process, side by side. Printer
  // discovery (a PowerShell process, the slowest part) runs once and feeds
  // both printer dropdowns; nothing else waits for it.
  const printers = fetchPrinters();
  const settingsThenPorts = (async () => {
    const settingsResult = await runSection('Settings and tabs', loadSettingsAndTabs, opts);
    const portsResult = await runSection('COM ports', async () => {
      await refreshAllPorts();
      return 'listed';
    }, opts);
    return [settingsResult, portsResult];
  })();

  const parallel = await Promise.all([
    settingsThenPorts,
    runSection('Printer list', async () => renderPrinterList(await printers), opts),
    runSection('Configured printer status', async () => {
      await checkConfiguredPrinterStatus();
      return 'checked';
    }, opts),
    runSection('Temporary label settings', initTempLabelSettings, opts),
    runSection('Temporary label source status', initTempLabelSource, opts),
    runSection('Temporary label access key', initTempLabelKeyStatus, opts),
    runSection('Temporary label printers', async () => renderTempLabelPrinters(await printers), opts)
  ]);
  results.push(...parallel.flat());

  const summary = summarizeInit(results, Date.now() - started);
  logDiagnostic(summary.level, summary.message);
  window.comBridgeInitResults = results; // for diagnosing from DevTools / tests
  return results;
}

window.comBridgeInitDone = init();

// ---- Delivery Photos panel ----
// A separate section (window.deliveryPhotos, from preload.js) talking to a
// separate, isolated worker process - see main.js's "Delivery Photos" block.
// Nothing here touches window.comBridge or any of the scanner/printer state
// above.

const dp = {
  serviceBadge: document.getElementById('dp-service-badge'),
  ipadBadge: document.getElementById('dp-ipad-badge'),
  storageBadge: document.getElementById('dp-storage-badge'),
  address: document.getElementById('dp-address'),
  copyAddressBtn: document.getElementById('dp-copy-address-btn'),
  setupAddress: document.getElementById('dp-setup-address'),
  copySetupAddressBtn: document.getElementById('dp-copy-setup-address-btn'),
  photoRoot: document.getElementById('dp-photo-root'),
  pairedCount: document.getElementById('dp-paired-count'),
  ordersFiledToday: document.getElementById('dp-orders-filed-today'),
  lastError: document.getElementById('dp-last-error'),
  trackingPending: document.getElementById('dp-tracking-pending'),
  trackingSync: document.getElementById('dp-tracking-sync'),
  startBtn: document.getElementById('dp-start-btn'),
  stopBtn: document.getElementById('dp-stop-btn'),
  testStorageBtn: document.getElementById('dp-test-storage-btn'),
  openFolderBtn: document.getElementById('dp-open-folder-btn'),
  openLogsBtn: document.getElementById('dp-open-logs-btn'),
  testResult: document.getElementById('dp-test-result'),
  pairBtn: document.getElementById('dp-pair-btn'),
  pairName: document.getElementById('dp-pair-name'),
  devicesBody: document.getElementById('dp-devices-body'),
  revokeBtn: document.getElementById('dp-revoke-btn'),
  pairingResult: document.getElementById('dp-pairing-result'),
  hostnameInput: document.getElementById('dp-hostname-input'),
  portInput: document.getElementById('dp-port-input'),
  rootInput: document.getElementById('dp-root-input'),
  autoStartInput: document.getElementById('dp-autostart-input'),
  saveBtn: document.getElementById('dp-save-btn'),
  savedFlash: document.getElementById('dp-saved-flash'),
  saveError: document.getElementById('dp-save-error')
};

function setBadge(el, status, text) {
  el.className = `badge ${status}`;
  el.textContent = text;
}

// Renders whatever the worker process most recently reported - see
// worker-entry.js's Runtime.report(), relayed here via main.js's
// 'delivery-photos-status' event. `status` is null before anything has
// been heard yet (e.g. the service has never been started this session).
function renderDeliveryPhotosStatus(status) {
  if (!status || status.state === 'not_configured') {
    setBadge(dp.serviceBadge, 'disconnected', 'Not set up');
    setBadge(dp.ipadBadge, 'disconnected', 'Unavailable');
    setBadge(dp.storageBadge, 'disconnected', 'Unknown');
    dp.address.textContent = '-';
    dp.copyAddressBtn.disabled = true;
    dp.setupAddress.textContent = '-';
    dp.copySetupAddressBtn.disabled = true;
    dp.photoRoot.textContent = '-';
    dp.pairedCount.textContent = status && status.pairedDevices ? status.pairedDevices : 0;
    dp.lastError.textContent = (status && status.lastError) || '-';
    renderPairedDevices(status && status.devices);
    return;
  }

  const running = status.state === 'running';
  setBadge(dp.serviceBadge, running ? 'connected' : status.state === 'restarting' ? 'error' : 'disconnected', running ? 'Running' : status.state === 'stopped' ? 'Stopped' : status.state === 'restarting' ? 'Restarting…' : 'Error');
  setBadge(dp.ipadBadge, running ? 'connected' : 'disconnected', running ? 'Available' : 'Unavailable');
  setBadge(dp.storageBadge, running ? 'connected' : 'disconnected', running ? 'Connected' : 'Unknown');

  dp.address.textContent = running && status.hostname ? `https://${status.hostname}:${status.port}/` : '-';
  dp.copyAddressBtn.disabled = !(running && status.hostname);
  // The one-time iPad certificate setup page, on the plain-HTTP bootstrap
  // listener (always the HTTPS port + 1 - see delivery-photos/http-server.js).
  dp.setupAddress.textContent = running && status.hostname ? `http://${status.hostname}:${status.port + 1}/setup` : '-';
  dp.copySetupAddressBtn.disabled = !(running && status.hostname);
  dp.photoRoot.textContent = status.photoRoot || '-';
  dp.pairedCount.textContent = status.pairedDevices || 0;
  dp.lastError.textContent = status.lastError || '-';
  renderPairedDevices(status.devices);
}

const DP_ROLE_LABELS = { delivery: 'Delivery', bench: 'Bench', ironmongery: 'Ironmongery' };
const dpPairedFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// The worker's paired-iPad list (name, role, paired date - never a token),
// with a per-iPad Remove. `devices` is undefined until the worker has
// reported it at least once.
function renderPairedDevices(devices) {
  dp.devicesBody.innerHTML = '';
  if (!Array.isArray(devices) || devices.length === 0) {
    const row = dp.devicesBody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.textContent = Array.isArray(devices) ? 'No iPads paired yet.' : '-';
    return;
  }
  for (const device of devices) {
    const row = dp.devicesBody.insertRow();
    row.insertCell().textContent = device.name || 'Unnamed iPad';
    const roleCell = row.insertCell();
    roleCell.className = 'dp-role-badge';
    roleCell.textContent = DP_ROLE_LABELS[device.role] || device.role;
    row.insertCell().textContent = device.pairedAt ? dpPairedFormat.format(new Date(device.pairedAt)) : 'before roles were added';
    const remove = document.createElement('button');
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      if (!confirm(`Un-pair "${device.name || 'this iPad'}" (${DP_ROLE_LABELS[device.role] || device.role})? It will need a new pairing code before it can upload photos again. Photos already saved on that iPad stay on it.`)) return;
      remove.disabled = true;
      const result = await window.deliveryPhotos.revokeDevice(device.id);
      if (!result.ok) {
        remove.disabled = false;
        alert(result.error);
      }
    });
    row.insertCell().appendChild(remove);
  }
}

dp.startBtn.addEventListener('click', async () => {
  dp.startBtn.disabled = true;
  try {
    await window.deliveryPhotos.start();
  } finally {
    dp.startBtn.disabled = false;
  }
});

dp.stopBtn.addEventListener('click', async () => {
  dp.stopBtn.disabled = true;
  try {
    await window.deliveryPhotos.stop();
  } finally {
    dp.stopBtn.disabled = false;
  }
});

dp.copyAddressBtn.addEventListener('click', () => {
  if (dp.address.textContent && dp.address.textContent !== '-') navigator.clipboard.writeText(dp.address.textContent);
});

dp.copySetupAddressBtn.addEventListener('click', () => {
  if (dp.setupAddress.textContent && dp.setupAddress.textContent !== '-') navigator.clipboard.writeText(dp.setupAddress.textContent);
});

dp.testStorageBtn.addEventListener('click', async () => {
  dp.testStorageBtn.disabled = true;
  dp.testResult.hidden = false;
  dp.testResult.textContent = 'Testing… this can take a little while if the network drive is slow to respond.';
  try {
    const result = await window.deliveryPhotos.testStorage();
    if (result.ok) {
      dp.testResult.textContent = result.steps.map((s) => `${s.ok ? '[PASS]' : '[FAIL]'} ${s.label}${s.detail ? ' - ' + s.detail : ''}`).join('\n');
    } else {
      dp.testResult.textContent = `[FAIL] ${result.error}`;
    }
  } finally {
    dp.testStorageBtn.disabled = false;
  }
});

dp.pairBtn.addEventListener('click', async () => {
  const chosen = document.querySelector('input[name="dp-pair-role"]:checked');
  dp.pairingResult.hidden = false;
  if (!chosen) {
    dp.pairingResult.textContent = 'Choose a role first: Delivery, Bench or Ironmongery.';
    return;
  }
  dp.pairBtn.disabled = true;
  dp.pairingResult.textContent = 'Generating a pairing code…';
  try {
    const result = await window.deliveryPhotos.generatePairingCode({ role: chosen.value, name: dp.pairName.value });
    if (!result.ok) {
      dp.pairingResult.textContent = `[FAIL] ${result.error}`;
      return;
    }
    const minutesLeft = Math.round((result.expiresAt - Date.now()) / 60000);
    const roleLabel = DP_ROLE_LABELS[result.role] || result.role;
    dp.pairingResult.textContent = `Pairing code: ${result.code}\nRole: ${roleLabel.toUpperCase()}  ·  Device: ${result.name}\n\nOn the iPad: open the Photos page, and type this code in where it asks for a pairing code. That iPad will then be a ${roleLabel} iPad until it is removed here. Valid for about ${minutesLeft} minutes, and for one iPad only - generate a new code for each additional iPad.`;
    dp.pairName.value = '';
    for (const radio of document.querySelectorAll('input[name="dp-pair-role"]')) radio.checked = false;
  } finally {
    dp.pairBtn.disabled = false;
  }
});

dp.revokeBtn.addEventListener('click', async () => {
  if (!confirm('Un-pair every iPad? Each one will need to be paired again with a new code before it can upload photos.')) return;
  dp.revokeBtn.disabled = true;
  try {
    const result = await window.deliveryPhotos.revokeDevices();
    dp.pairingResult.hidden = false;
    dp.pairingResult.textContent = result.ok ? 'All devices un-paired. Each iPad will need a new pairing code.' : `[FAIL] ${result.error}`;
  } finally {
    dp.revokeBtn.disabled = false;
  }
});

dp.openFolderBtn.addEventListener('click', async () => {
  const result = await window.deliveryPhotos.openPhotographsFolder();
  if (!result.ok) alert(result.error);
});

dp.openLogsBtn.addEventListener('click', async () => {
  const result = await window.deliveryPhotos.openLogsFolder();
  if (!result.ok) alert(result.error);
});

dp.saveBtn.addEventListener('click', async () => {
  dp.saveError.hidden = true;
  dp.saveBtn.disabled = true;
  try {
    const result = await window.deliveryPhotos.saveConfig({
      hostname: dp.hostnameInput.value.trim(),
      port: dp.portInput.value ? Number(dp.portInput.value) : undefined,
      photoRoot: dp.rootInput.value.trim(),
      autoStart: dp.autoStartInput.checked
    });
    if (result.ok) {
      flashSaved(dp.savedFlash);
      dp.hostnameInput.value = result.config.hostname;
      dp.portInput.value = result.config.port;
      dp.rootInput.value = result.config.photoRoot;
    } else {
      dp.saveError.hidden = false;
      dp.saveError.textContent = result.errors.join(' ');
    }
  } finally {
    dp.saveBtn.disabled = false;
  }
});

window.deliveryPhotos.onStatus((status) => renderDeliveryPhotosStatus(status));

// Google Sheets tracking sync lives entirely in the main process (see
// main.js's syncPendingTrackingEvents()), not the worker's own status
// stream, so it gets its own small poll rather than piggybacking on
// onStatus() above - a few seconds of staleness here is unimportant.
const TRACKING_STATUS_POLL_MS = 15000;

function formatTrackingSync(tracking) {
  const syncedAt = tracking.lastSyncAt ? new Date(tracking.lastSyncAt) : null;
  const erroredAt = tracking.lastSyncErrorAt ? new Date(tracking.lastSyncErrorAt) : null;
  if (!syncedAt && !erroredAt) return 'Nothing synced yet';
  // Whichever happened more recently is the one worth showing - an old
  // success does not need to keep hiding a newer failure, and vice versa.
  if (erroredAt && (!syncedAt || erroredAt > syncedAt)) {
    return `Last attempt FAILED ${erroredAt.toLocaleString()} - ${tracking.lastSyncError}`;
  }
  return `Last synced ${syncedAt.toLocaleString()}`;
}

async function refreshTrackingStatus() {
  const tracking = await window.deliveryPhotos.getTrackingStatus();
  dp.trackingPending.textContent = tracking.pendingCount;
  dp.ordersFiledToday.textContent = tracking.ordersFiledToday === null ? '?' : tracking.ordersFiledToday;
  dp.trackingSync.textContent = formatTrackingSync(tracking);
}

async function initDeliveryPhotos() {
  const result = await window.deliveryPhotos.getConfig();
  if (result.ok) {
    dp.hostnameInput.value = result.config.hostname;
    dp.portInput.value = result.config.port;
    dp.rootInput.value = result.config.photoRoot;
    dp.autoStartInput.checked = result.config.autoStart;
  }
  renderDeliveryPhotosStatus(await window.deliveryPhotos.getStatus());
  refreshTrackingStatus();
  setInterval(refreshTrackingStatus, TRACKING_STATUS_POLL_MS);
  window.deliveryPhotos.onSessionFiled(() => refreshTrackingStatus());
}

initDeliveryPhotos();

// ---- Remote Admin panel ----
// Switches Remote Admin on/off, sets its port and admin password (see
// main.js's "Remote Admin" section). The password is sent once, to be hashed
// in the main process, and never read back or shown again.

const ra = {
  statusBadge: document.getElementById('ra-status-badge'),
  statusMessage: document.getElementById('ra-status-message'),
  urls: document.getElementById('ra-urls'),
  passwordState: document.getElementById('ra-password-state'),
  fingerprint: document.getElementById('ra-fingerprint'),
  revokeBtn: document.getElementById('ra-revoke-btn'),
  passwordInput: document.getElementById('ra-password-input'),
  passwordConfirm: document.getElementById('ra-password-confirm'),
  passwordBtn: document.getElementById('ra-password-btn'),
  passwordFlash: document.getElementById('ra-password-flash'),
  passwordError: document.getElementById('ra-password-error'),
  enabledInput: document.getElementById('ra-enabled-input'),
  portInput: document.getElementById('ra-port-input'),
  saveBtn: document.getElementById('ra-save-btn'),
  savedFlash: document.getElementById('ra-saved-flash'),
  saveError: document.getElementById('ra-save-error')
};

function renderRemoteAdminStatus(status) {
  const state = (status && status.state) || 'off';
  const labels = { running: ['connected', 'Running'], off: ['disconnected', 'Off'], error: ['error', 'Error'], restarting: ['error', 'Restarting…'] };
  const [cls, text] = labels[state] || labels.off;
  setBadge(ra.statusBadge, cls, text);
  ra.statusMessage.textContent = (status && status.lastError) || '';
  if (status && status.caFingerprint) ra.fingerprint.textContent = status.caFingerprint;
  if (status && Array.isArray(status.urls) && status.urls.length > 0) ra.urls.textContent = status.urls.join('\n');
}

async function refreshRemoteAdminSettings() {
  const info = await window.remoteAdmin.getSettings();
  ra.enabledInput.checked = info.config.enabled;
  ra.portInput.value = info.config.port;
  ra.passwordState.textContent = info.passwordSetAt ? `Set (${info.passwordSetAt === 'unknown' ? 'date unknown' : new Date(info.passwordSetAt).toLocaleString()})` : 'Not set';
  ra.urls.textContent = info.urls.join('\n');
  ra.fingerprint.textContent = info.caFingerprint || 'Created the first time Remote Admin starts';
  renderRemoteAdminStatus(info.status);
}

ra.passwordBtn.addEventListener('click', async () => {
  ra.passwordError.hidden = true;
  ra.passwordBtn.disabled = true;
  try {
    const result = await window.remoteAdmin.setPassword(ra.passwordInput.value, ra.passwordConfirm.value);
    if (result.ok) {
      ra.passwordInput.value = '';
      ra.passwordConfirm.value = '';
      flashSaved(ra.passwordFlash);
      await refreshRemoteAdminSettings();
    } else {
      ra.passwordError.hidden = false;
      ra.passwordError.textContent = result.error;
    }
  } finally {
    ra.passwordBtn.disabled = false;
  }
});

ra.saveBtn.addEventListener('click', async () => {
  ra.saveError.hidden = true;
  ra.saveBtn.disabled = true;
  try {
    const result = await window.remoteAdmin.saveSettings({ enabled: ra.enabledInput.checked, port: ra.portInput.value ? Number(ra.portInput.value) : undefined });
    if (result.ok) {
      flashSaved(ra.savedFlash);
      await refreshRemoteAdminSettings();
    } else {
      ra.saveError.hidden = false;
      ra.saveError.textContent = result.errors.join(' ');
    }
  } finally {
    ra.saveBtn.disabled = false;
  }
});

ra.revokeBtn.addEventListener('click', async () => {
  if (!confirm('Sign out every browser currently signed in to Remote Admin?')) return;
  await window.remoteAdmin.revokeSessions();
});

window.remoteAdmin.onStatus((status) => renderRemoteAdminStatus(status));
refreshRemoteAdminSettings();

// ---- Updates panel ----
// Check / download / install a release from GitHub Releases (see main.js's
// "Updates" section). Every step is a button press here; downgrades and the
// final install are confirmed first, and the main process refuses either
// without that confirmation.

const up = {
  current: document.getElementById('up-current'),
  latest: document.getElementById('up-latest'),
  released: document.getElementById('up-released'),
  status: document.getElementById('up-status'),
  progressRow: document.getElementById('up-progress-row'),
  progress: document.getElementById('up-progress'),
  progressText: document.getElementById('up-progress-text'),
  unsupported: document.getElementById('up-unsupported'),
  checkBtn: document.getElementById('up-check-btn'),
  downloadBtn: document.getElementById('up-download-btn'),
  installBtn: document.getElementById('up-install-btn'),
  cancelBtn: document.getElementById('up-cancel-btn'),
  previousBtn: document.getElementById('up-previous-btn'),
  notesBtn: document.getElementById('up-notes-btn'),
  previousSection: document.getElementById('up-previous'),
  previousBody: document.getElementById('up-previous-body')
};

const upDateFormat = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
let upState = null;

function upFormatDate(iso) {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? upDateFormat.format(date) : '-';
}

function renderUpdateState(state) {
  upState = state;
  const busy = state.status === 'checking' || state.status === 'downloading' || state.status === 'installing';
  up.current.textContent = state.currentVersion || '-';
  if (state.latest) {
    up.latest.textContent = state.latest.version;
    up.released.textContent = upFormatDate(state.latest.publishedAt);
  }
  up.status.textContent = state.message || (state.status === 'idle' ? 'Not checked yet' : state.status);
  up.status.className = state.status === 'error' || state.status === 'offline' ? 'dp-save-error' : '';

  up.progressRow.hidden = state.status !== 'downloading';
  if (state.progress) {
    up.progress.value = state.progress.percent || 0;
    const mb = (n) => (n / (1024 * 1024)).toFixed(1);
    up.progressText.textContent = state.progress.total ? `${state.progress.percent}% (${mb(state.progress.transferred || 0)} of ${mb(state.progress.total)} MB)` : `${state.progress.percent || 0}%`;
  }

  const canInstall = state.canInstall !== false;
  up.unsupported.hidden = canInstall;
  up.unsupported.textContent = state.unsupportedReason || '';
  up.checkBtn.disabled = busy;
  up.downloadBtn.disabled = busy || !canInstall || state.status !== 'available';
  up.installBtn.hidden = state.status !== 'downloaded';
  up.installBtn.disabled = !canInstall;
  up.cancelBtn.hidden = state.status !== 'downloaded';
  up.notesBtn.disabled = !(state.latest && state.latest.notesUrl);
}

async function refreshUpdateState() {
  renderUpdateState(await window.appUpdates.getState());
}

// Downloads one chosen version; an older one is confirmed first.
async function downloadUpdateVersion(version, isOlder) {
  let confirmDowngrade = false;
  if (isOlder) {
    if (!confirm(`You are about to downgrade from ${upState.currentVersion} to ${version}.\n\nYour settings will be preserved, but older versions may not understand newer configuration options.\n\nContinue?`)) return;
    confirmDowngrade = true;
  }
  const result = await window.appUpdates.download(version, confirmDowngrade);
  await refreshUpdateState();
  if (!result.ok && result.message) up.status.textContent = result.message;
}

up.checkBtn.addEventListener('click', async () => {
  up.checkBtn.disabled = true;
  try {
    await window.appUpdates.check();
  } finally {
    await refreshUpdateState();
  }
});

up.downloadBtn.addEventListener('click', () => {
  if (upState && upState.latest) downloadUpdateVersion(upState.latest.version, false);
});

up.installBtn.addEventListener('click', async () => {
  const warning = await window.appUpdates.installWarning();
  if (!warning.ok) {
    alert('Download an update first.');
    return;
  }
  if (!confirm(warning.message)) return;
  const result = await window.appUpdates.install(true);
  if (!result.ok) {
    up.status.textContent = result.message;
    await refreshUpdateState();
  }
});

up.cancelBtn.addEventListener('click', async () => {
  await window.appUpdates.cancel();
  await refreshUpdateState();
});

up.notesBtn.addEventListener('click', () => {
  if (upState && upState.latest && upState.latest.notesUrl) window.appUpdates.openNotes(upState.latest.notesUrl);
});

up.previousBtn.addEventListener('click', async () => {
  up.previousSection.hidden = false;
  up.previousBody.innerHTML = '';
  const loading = up.previousBody.insertRow().insertCell();
  loading.colSpan = 4;
  loading.textContent = 'Loading releases from GitHub…';
  const result = await window.appUpdates.listReleases();
  up.previousBody.innerHTML = '';
  if (!result.ok || result.releases.length === 0) {
    const cell = up.previousBody.insertRow().insertCell();
    cell.colSpan = 4;
    cell.textContent = result.ok ? 'No installable releases have been published yet.' : result.message;
    return;
  }
  for (const release of result.releases) {
    const row = up.previousBody.insertRow();
    row.insertCell().textContent = release.version;
    row.insertCell().textContent = upFormatDate(release.publishedAt);
    row.insertCell().textContent = [release.isLatest ? 'Latest' : '', release.isCurrent ? 'Installed' : ''].filter(Boolean).join(', ');
    const actionCell = row.insertCell();
    if (!release.isCurrent) {
      const button = document.createElement('button');
      button.textContent = release.isOlder ? 'Download (downgrade)' : 'Download';
      button.disabled = upState && upState.canInstall === false;
      button.addEventListener('click', () => downloadUpdateVersion(release.version, release.isOlder));
      actionCell.appendChild(button);
    }
  }
});

// Progress and status pushed by the main process; whether this build can
// install at all does not change while it runs, so it is kept from the last full read.
window.appUpdates.onState((state) => renderUpdateState({ ...state, canInstall: upState ? upState.canInstall : true, unsupportedReason: upState ? upState.unsupportedReason : '' }));
refreshUpdateState();
