import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/inter';
import './style.css';
import { drawFrame, jpegFrame, prepareBarcodeReader, prepareLabelReader, readBarcode, readLabel, spokenName } from './capture.js';
import { combineScan, firstRecognitionMatch } from './scan-rules.js';
import { appUrl } from './paths.js';
import { setupDeveloperCatalog } from './developer-catalog.js';
import { walmartCartUrl, walmartSearchUrl } from './walmart.js';
import { version } from '../package.json';
import { createSteadyFrameDetector, hasSharpDetail, sampleFrame } from './steady-frame.js';

const icons = import.meta.glob('/node_modules/lucide-static/icons/{barcode,camera,check,chevron-down,external-link,flashlight,grip-vertical,image,keyboard,list-checks,mic,palette,pencil,plus,refresh-cw,scan-line,scan-text,settings-2,shopping-basket,sparkles,store,trash-2,volume-2,volume-x,x}.svg', {
  eager: true, query: '?raw', import: 'default',
});
const icon = name => icons[`/node_modules/lucide-static/icons/${name}.svg`] || '';
document.querySelectorAll('[data-icon]').forEach(element => {
  element.innerHTML = icon(element.dataset.icon);
  element.querySelector('svg')?.setAttribute('aria-hidden', 'true');
});
const $ = id => document.getElementById(id);

const destinations = $('destination');
const settingsDestinations = $('settings-destination');
const video = $('camera');
const flashlightButton = $('flashlight');
const scanner = $('scanner');
const scanTarget = scanner.querySelector('.scan-target');
const canvas = document.createElement('canvas');
const frameSample = document.createElement('canvas');
frameSample.width = frameSample.height = 16;
const detailSample = document.createElement('canvas');
detailSample.width = detailSample.height = 128;
const steadyFrame = createSteadyFrameDetector();
const sources = {
  barcode: { icon: 'barcode', name: 'Barcode' },
  label: { icon: 'scan-text', name: 'Label' },
  photo: { icon: 'image', name: 'Photo' },
  voice: { icon: 'mic', name: 'Voice' },
  manual: { icon: 'keyboard', name: 'Typed' },
  'home-assistant': { icon: 'list-checks', name: 'Home Assistant' },
};

const query = new URLSearchParams(location.search);
const embedded = query.get('embed') === '1';
const homeAssistantIngress = /^\/api\/hassio_ingress\/[^/]+\//.test(new URL(document.baseURI).pathname);
const insideHomeAssistant = homeAssistantIngress && window.parent !== window;
function findHomeAssistantPanel() {
  if (!homeAssistantIngress) return '';
  let parentPage = URL.parse(document.referrer);
  if (insideHomeAssistant) {
    try { parentPage = new URL(window.parent.location.href); } catch { /* Use the same-origin referrer when available. */ }
  }
  let savedPath;
  try { savedPath = localStorage.getItem('pantry.haPanel'); } catch { /* Storage may be unavailable. */ }
  const pattern = /^\/(?:app\/)?(?:[a-z0-9]+_)?last_pickle\/?$/;
  if (parentPage?.origin === location.origin && pattern.test(parentPage.pathname)) {
    try { localStorage.setItem('pantry.haPanel', parentPage.pathname); } catch { /* Storage may be unavailable. */ }
    return parentPage.pathname;
  }
  return pattern.test(savedPath || '') ? savedPath : '';
}
const homeAssistantPanel = findHomeAssistantPanel();

function requestHomeAssistantKiosk() {
  window.parent.postMessage({
    type: 'home-assistant/subscribe-properties',
    kioskMode: true,
    handleSafeArea: true,
  }, location.origin);
}

const preferenceDefaults = {
  ding: true, speak: false, voice: false, awake: true, flashlight: false,
  autoCamera: true, theme: 'system', barcodeOnly: false, autoAddSeconds: 5,
};
const pendingPreferences = {};
const browserPreferences = readSettings();
let settings = { ...preferenceDefaults, ...browserPreferences, ...pendingPreferences };
let preferenceRevision = -1;
let preferenceValues;
let savingPreferences = false;

function readSettings() {
  try {
    const current = localStorage.getItem('pantry.preferences');
    if (current) {
      const { liveItems, autoAddDelay, pending, ...preferences } = JSON.parse(current);
      for (const [key, value] of Object.entries(pending || {})) {
        if (Object.hasOwn(preferenceDefaults, key)) pendingPreferences[key] = value;
      }
      if (typeof liveItems === 'boolean' && !Object.hasOwn(preferences, 'barcodeOnly')) preferences.barcodeOnly = !liveItems;
      if (Number.isFinite(autoAddDelay) && autoAddDelay >= 0 && !Object.hasOwn(preferences, 'autoAddSeconds')) {
        preferences.autoAddSeconds = autoAddDelay;
      }
      return preferences;
    }
    const old = JSON.parse(localStorage.getItem('pantry.settings') || '{}');
    return typeof old.awake === 'boolean' ? { destination: old.destination, awake: old.awake } : { destination: old.destination };
  } catch {
    return {};
  }
}

let selected = settings.destination || 'groceries';
let state = { revision: -1, lists: [], items: [] };
let connection = 'connecting';
let listRenderKey = '';
let destinationOptionsKey = '';
let scanStoreOptionsKey = '';
let haStoresRenderKey = '';
let purchasedExpanded;
let itemDraft;
let autoAddFrame;
let toastTimer;
let feedbackTimer;
let undo;
let audio;
let stream;
const cameraIdleDelay = 120_000;
let cameraIdleDeadline;
let cameraSleepTimer;
let cameraSleeping = false;
let cameraRequest = 0;
let starting = false;
let autoCameraAttempted = false;
let useFrontCamera = false;
try { useFrontCamera = localStorage.getItem('pantry.frontCamera') === 'true'; }
catch { /* Storage may be unavailable. */ }
let flashlightTrack;
let flashlightOn = false;
let changingFlashlight = false;
let working = false;
let recognition;
let wakeLock;
let scanTimer;
let manualScan;
let scanController;
let scanningFrame = false;
let heldCode;
let lastSeen = 0;

function cachePreferences() {
  try {
    localStorage.setItem('pantry.preferences', JSON.stringify({ ...settings, pending: pendingPreferences }));
    localStorage.removeItem('pantry.settings');
  } catch { /* Some browser privacy modes disallow persistent settings. */ }
}

function saveSettings(preference) {
  if (preference) pendingPreferences[preference] = settings[preference];
  cachePreferences();
  if (preference) void syncPreferences();
}

function applyPreferences(snapshot) {
  if (snapshot.revision >= preferenceRevision) {
    preferenceRevision = snapshot.revision;
    preferenceValues = snapshot.values;
  }
  const next = { ...settings, ...preferenceValues, ...pendingPreferences };
  const changed = Object.keys(preferenceDefaults).filter(key => settings[key] !== next[key]);
  settings = next;
  if (!changed.length) return;
  renderPreferences();
  if (changed.includes('voice') && !settings.voice) stopVoice();
  if (changed.includes('autoCamera') && settings.autoCamera) autoCameraAttempted = false;
  if (changed.includes('barcodeOnly')) {
    steadyFrame.reset();
    if (stream && !settings.barcodeOnly) void prepareLabelReader().catch(() => {});
  }
  applyTheme();
  updateScanner();
  void keepAwake();
}

async function syncPreferences() {
  if (savingPreferences || !preferenceValues || connection !== 'online') return;
  const changes = Object.entries(pendingPreferences);
  const values = changes.length ? Object.fromEntries(changes)
    : Object.fromEntries(Object.entries(browserPreferences).filter(([key, value]) =>
      Object.hasOwn(preferenceDefaults, key) && !Object.hasOwn(preferenceValues, key)
      && value !== undefined && value !== preferenceDefaults[key]));
  if (!Object.keys(values).length) return;
  savingPreferences = true;
  try {
    const snapshot = await request('/api/preferences', {
      method: 'PATCH', body: { values, ifMissing: !changes.length },
    });
    for (const [key, value] of changes) {
      if (pendingPreferences[key] === value) delete pendingPreferences[key];
    }
    applyPreferences(snapshot);
    cachePreferences();
  } catch {
    // Keep local changes queued for the next successful state refresh.
    return;
  } finally {
    savingPreferences = false;
  }
  if (Object.keys(pendingPreferences).length || changes.length) void syncPreferences();
}

const preferredTheme = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && preferredTheme.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#161616' : '#f4f6f3';
}

const detailPresets = ['×2', '×3', '×4', '×6', 'Small', 'Medium', 'Large'];

function createDetailPicker(prefix) {
  const picker = $(`${prefix}-detail`);
  const custom = $(`${prefix}-custom-detail`);
  picker.replaceChildren(
    new Option('Details', ''),
    ...detailPresets.map(value => new Option(value, value)),
    new Option('Custom…', 'custom'),
  );
  const update = () => { custom.hidden = custom.disabled = picker.value !== 'custom' || picker.disabled; };
  picker.addEventListener('change', () => {
    update();
    if (!custom.hidden) custom.focus();
  });
  return {
    value: () => picker.value === 'custom' ? custom.value : picker.value,
    reset() {
      picker.value = '';
      custom.value = '';
      update();
    },
    setDisabled(disabled) {
      picker.disabled = disabled;
      update();
    },
  };
}

const quickDetails = createDetailPicker('quick');
let entryDetail = '';
let storeFormContext;

function openEntryPicker(type) {
  $('item-detail-options').hidden = type !== 'detail';
  $('item-detail').setAttribute('aria-expanded', type === 'detail');
}

function chooseEntryDetail(detail) {
  entryDetail = detail;
  $('item-detail-value').textContent = detail === 'custom' ? 'Custom' : detail || 'Optional';
  const custom = $('item-custom-detail');
  custom.hidden = custom.disabled = detail !== 'custom';
  for (const button of $('item-detail-options').children) {
    button.setAttribute('aria-pressed', button.value === detail);
  }
  openEntryPicker();
}

for (const [value, label] of [['', 'None'], ...detailPresets.map(value => [value, value]), ['custom', 'Custom…']]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.value = value;
  button.textContent = label;
  button.addEventListener('click', () => {
    chooseEntryDetail(value);
    (value === 'custom' ? $('item-custom-detail') : $('item-detail')).focus();
  });
  $('item-detail-options').append(button);
}

let activeStorePicker;
const storeTriggers = new Map();
const storeBrands = new Map([
  ['costco', 'costco'], ['costco wholesale', 'costco'],
  ['target', 'target'],
  ['trader joes', 'trader-joes'],
  ['walmart', 'walmart'], ['walmart supercenter', 'walmart'],
  ['whole foods', 'whole-foods'], ['whole foods market', 'whole-foods'],
]);

function storeLogo(name, id) {
  const store = state.lists.find(list => list.id === id);
  if (store?.logo === null) return;
  const brand = storeBrands.get(name.toLowerCase().replace(/['’]/g, '').trim().replace(/\s+/g, ' '));
  if (!store?.logo && !store?.logoFile && !brand) return;
  const logo = document.createElement('img');
  logo.className = 'store-brand-logo';
  logo.alt = '';
  const bundled = brand && appUrl(`store-icons/${brand}.png`);
  logo.addEventListener('error', () => {
    if (bundled && logo.src !== bundled) logo.src = bundled;
    else logo.replaceWith(document.createRange().createContextualFragment(icon('store')));
  });
  logo.src = store?.logo || (store?.logoFile
    ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(store.logoFile)}?width=96`
    : bundled);
  return logo;
}

function renderStoreTrigger(trigger, id, name = 'Choose store') {
  const store = state.lists.find(list => list.id === id);
  const key = JSON.stringify([id, name, store?.logo, store?.logoFile]);
  if (trigger.dataset.storeKey === key) return;
  trigger.dataset.storeKey = key;
  trigger.querySelector('.store-picker-value').textContent = name;
  trigger.title = name;
  const glyph = trigger.querySelector('.store-picker-icon');
  const logo = storeLogo(name, id);
  if (logo) glyph.replaceChildren(logo);
  else glyph.innerHTML = icon('store');
}

function syncStoreTriggers() {
  for (const [control, trigger] of storeTriggers) {
    renderStoreTrigger(trigger, control.value, control.selectedOptions[0]?.label);
  }
}

function openStorePicker(trigger, options, current, choose) {
  activeStorePicker = { trigger, choose };
  $('store-picker-options').replaceChildren(...options.map(({ id, name }) => {
    const row = document.createElement('button');
    row.type = 'button';
    const glyph = document.createElement('span');
    glyph.className = 'store-picker-icon';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.innerHTML = icon('store');
    const label = document.createElement('span');
    label.textContent = name;
    row.append(storeLogo(name, id) || glyph, label);
    row.setAttribute('aria-pressed', id === current);
    row.addEventListener('click', () => {
      choose(id);
      $('store-picker-dialog').close();
    });
    return row;
  }));
  trigger.setAttribute('aria-expanded', 'true');
  $('store-picker-dialog').showModal();
  $('store-picker-options').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
}

function renderEntryStores() {
  if (!itemDraft) return;
  const stores = state.lists.filter(list => !list.deleting);
  const choice = stores.find(store => store.id === itemDraft.destination);
  renderStoreTrigger($('item-destination'), choice?.id, choice?.name);
  return stores;
}

for (const [id, label] of [
  ['destination', 'Shopping list destination'],
  ['settings-destination', 'Store to manage'], ['home-assistant-store', 'Connected store'],
]) {
  const control = $(id);
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'picker-trigger store-trigger';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', 'store-picker-dialog');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-label', label);
  trigger.innerHTML = '<span class="store-picker-icon" aria-hidden="true">' + icon('store') + '</span><span class="store-picker-value">Choose store</span><span aria-hidden="true">' + icon('chevron-down') + '</span>';
  storeTriggers.set(control, trigger);
  control.hidden = true;
  control.after(trigger);
  trigger.addEventListener('click', () => {
    if (control.id === 'home-assistant-store' && $('save-home-assistant').disabled) return;
    openStorePicker(trigger, [...control.options].filter(option => !option.disabled)
      .map(option => ({ id: option.value, name: option.label })), control.value, id => {
      if (![...control.options].some(option => option.value === id)) control.add(new Option(state.lists.find(list => list.id === id).name, id));
      control.value = id;
      control.dispatchEvent(new Event('change'));
      syncStoreTriggers();
    });
  });
}

$('store-picker-dialog').addEventListener('close', () => {
  activeStorePicker?.trigger.setAttribute('aria-expanded', 'false');
  activeStorePicker = undefined;
});
$('picker-new-store').addEventListener('click', () => openStoreForm({ picker: activeStorePicker }));
$('scan-add-store').addEventListener('click', () => openStoreForm());

let swipeTipTimer;
let swipeTipShown = false;
function updateSwipeTip() {
  const tip = $('scan-store-hint');
  if (document.body.dataset.page !== 'station' || scanStoreStrip.children.length < 2) {
    clearTimeout(swipeTipTimer);
    tip.hidden = true;
    return;
  }
  if (swipeTipShown) return;
  swipeTipShown = true;
  tip.hidden = false;
  swipeTipTimer = setTimeout(() => { tip.hidden = true; }, 3500);
}

const scanStoreStrip = $('scan-stores');
let scanStoreScrollTimer;
let browsingScanStores = false;

function revealScanStore(button, animate = true) {
  if (!button?.offsetWidth) return;
  browsingScanStores = false;
  clearTimeout(scanStoreScrollTimer);
  const strip = scanStoreStrip;
  const store = button.getBoundingClientRect();
  const row = strip.getBoundingClientRect();
  const delta = store.left + store.width / 2 - row.left - row.width / 2;
  if (Math.abs(delta) <= 1) return;
  const smooth = animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  strip.scrollTo({ left: strip.scrollLeft + delta, behavior: smooth ? 'smooth' : 'instant' });
}

function renderScanStores() {
  const strip = scanStoreStrip;
  const stores = state.lists.filter(store => !store.deleting);
  const key = JSON.stringify(stores.map(({ id, name, logo, logoFile }) => [id, name, logo, logoFile]));
  const current = strip.querySelector('[aria-pressed="true"]');
  if (key === scanStoreOptionsKey && current?.value === selected) return;
  if (key !== scanStoreOptionsKey) {
    scanStoreOptionsKey = key;
    strip.replaceChildren(...stores.map(({ id, name }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = id;
      button.title = name;
      const logo = storeLogo(name, id);
      const label = document.createElement('span');
      label.textContent = name;
      if (logo) button.append(logo);
      button.append(label);
      button.addEventListener('click', () => {
        selectList(id);
        revealScanStore(button);
      });
      return button;
    }));
  }
  for (const button of strip.children) button.setAttribute('aria-pressed', button.value === selected);
  updateSwipeTip();
  revealScanStore(strip.querySelector('[aria-pressed="true"]'), Boolean(current));
}

for (const event of ['pointerdown', 'wheel']) {
  scanStoreStrip.addEventListener(event, () => { browsingScanStores = true; }, { passive: true });
}
function settleScanStoreScroll() {
  if (!browsingScanStores) return;
  browsingScanStores = false;
  const row = scanStoreStrip.getBoundingClientRect();
  const center = row.left + row.width / 2;
  let nearest;
  let distance = Infinity;
  for (const button of scanStoreStrip.children) {
    const box = button.getBoundingClientRect();
    const gap = Math.abs(box.left + box.width / 2 - center);
    if (gap < distance) {
      nearest = button;
      distance = gap;
    }
  }
  if (nearest) selectList(nearest.value);
}
if ('onscrollend' in scanStoreStrip) {
  scanStoreStrip.addEventListener('scrollend', settleScanStoreScroll);
} else {
  scanStoreStrip.addEventListener('scroll', () => {
    if (!browsingScanStores) return;
    clearTimeout(scanStoreScrollTimer);
    scanStoreScrollTimer = setTimeout(settleScanStoreScroll, 180);
  }, { passive: true });
}
new ResizeObserver(() => revealScanStore(scanStoreStrip.querySelector('[aria-pressed="true"]'), false)).observe(scanStoreStrip);

function prepareChime() {
  if (!settings.ding) return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  try {
    audio ??= new Context();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  } catch { /* Sound is optional and browser-controlled. */ }
}

function ding() {
  if (!settings.ding || !audio || audio.state !== 'running') return;
  const now = audio.currentTime;
  for (const [frequency, offset] of [[740, 0], [988, 0.055]]) {
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    const start = now + offset;
    tone.type = 'sine';
    tone.frequency.value = frequency;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(0.065, start + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
    tone.connect(envelope).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.23);
  }
}

function showToast(message, { action, error = false } = {}) {
  const toast = $('toast');
  toast.dataset.error = error;
  $('toast-text').textContent = message;
  $('toast-undo').hidden = !action;
  undo = action;
  clearTimeout(toastTimer);
  toast.hidden = false;
  toastTimer = setTimeout(closeToast, action ? 15000 : 5500);
}

function closeToast() {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
}

function hint(message, resetAfter = 0) {
  clearTimeout(feedbackTimer);
  $('scan-hint').textContent = message ?? (stream
    ? settings.barcodeOnly ? 'Barcode only · Aim at a barcode' : 'Aim at a barcode or hold an item steady'
    : cameraSleeping ? 'Camera asleep after 2 minutes of inactivity.' : '');
  if (resetAfter) feedbackTimer = setTimeout(() => hint(), resetAfter);
}

function say(text) {
  if (!settings.speak || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1.05;
  window.speechSynthesis.speak(utterance);
}

function setConnection(value) {
  if (connection === value) return;
  connection = value;
  $('station-status').dataset.state = value;
  $('connection-text').textContent = {
    connecting: 'Connecting', online: 'Station ready', offline: 'Connection lost', locked: 'Locked',
    'ingress-expired': 'Reconnecting to Home Assistant…',
  }[value];
}

let ingressReconnect;

function handleApiUnauthorized(response, payload) {
  if (response.status !== 401) return;
  if (homeAssistantIngress) {
    if (connection !== 'ingress-expired') {
      if (stream || starting) autoCameraAttempted = false;
      stopCamera();
      stopVoice();
    }
    setConnection('ingress-expired');
    retryIngress();
  } else if (payload.code === 'household_key_required' || payload.error === 'Enter your household access key.') {
    openLogin();
  }
}

function retryIngress() {
  if (ingressReconnect || document.hidden) return;
  ingressReconnect = (async () => {
    // The Home Assistant panel renews its session separately when the phone wakes.
    for (const delay of [400, 800, 1600, 2400]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (document.hidden || connection !== 'ingress-expired') return;
      await refresh();
    }
    if (connection === 'ingress-expired' && !document.hidden) recoverHomeAssistantPanel();
  })().finally(() => {
    ingressReconnect = undefined;
  });
}

let lastPanelRecovery = 0;
function recoverHomeAssistantPanel() {
  if (!homeAssistantPanel || document.querySelector('dialog[open]')) return;
  try { lastPanelRecovery = Number(sessionStorage.getItem('pantry.panelRecovery')) || lastPanelRecovery; }
  catch { /* Use the in-memory cooldown. */ }
  if (Date.now() - lastPanelRecovery < 60_000) return;
  lastPanelRecovery = Date.now();
  try { sessionStorage.setItem('pantry.panelRecovery', String(lastPanelRecovery)); }
  catch {
    // Without persisted cooldown, leave automatic renewal to Home Assistant.
    if (insideHomeAssistant) return;
  }
  if (!insideHomeAssistant) location.replace(homeAssistantPanel);
  else {
    try {
      if (window.parent.location.pathname === homeAssistantPanel) window.parent.location.reload();
    } catch { /* Keep retrying the app within the current panel. */ }
  }
}

async function request(path, { method = 'GET', body, timeout = 9000, signal } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const options = { method, signal: signal ? AbortSignal.any([signal, deadline]) : deadline };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(appUrl(path), options);
  } catch (cause) {
    if (!path.startsWith('/api/products/') && connection !== 'ingress-expired') setConnection('offline');
    throw new Error('Could not connect. Check your connection and try again.', { cause });
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (path !== '/api/session') handleApiUnauthorized(response, payload);
    throw Object.assign(new Error(payload.error || `The request failed (HTTP ${response.status}). Try again.`), { status: response.status });
  }
  if (!path.startsWith('/api/products/')) setConnection('online');
  return payload;
}

function openLogin() {
  setConnection('locked');
  stopCamera();
  stopVoice();
  if (!$('login-dialog').open) $('login-dialog').showModal();
}

let openedConnectedLists = false;

function applyState(next) {
  if (next.preferences) {
    applyPreferences(next.preferences);
    cachePreferences();
    void syncPreferences();
  }
  if (next.revision < state.revision) return;
  state = next;
  if (!state.lists.some(list => list.id === selected)) {
    selected = state.lists[0]?.id;
    heldCode = undefined;
    steadyFrame.reset();
    purchasedExpanded = undefined;
  }
  $('sample-note').hidden = !state.demo || embedded;
  renderGeminiSettings();
  renderHomeAssistantSettings();
  renderLists();
  maybeStartCamera();
  const linked = state.homeAssistant?.sharedEntity || Object.keys(state.homeAssistant?.bindings || {}).length;
  if (linked && !openedConnectedLists) {
    openedConnectedLists = true;
    void refreshConnectedLists(true);
  }
}

async function refresh() {
  try {
    applyState(await request('/api/state'));
  } catch {
    if (connection !== 'locked' && connection !== 'ingress-expired') setConnection('offline');
  }
}

function renderLists() {
  const refreshButton = $('refresh-lists');
  refreshButton.disabled = !selected || refreshButton.getAttribute('aria-busy') === 'true';
  const activeList = state.lists.find(list => list.id === selected);
  const error = state.homeAssistant?.errors?.[selected] || (activeList?.deleting ? 'Deleting store from Google Keep…' : '');
  const syncStatus = $('list-sync-error');
  syncStatus.hidden = !error;
  if (syncStatus.textContent !== (error || '')) syncStatus.textContent = error || '';
  const active = state.items.filter(item => item.listId === selected);
  const pending = active.filter(item => !item.checked);
  const purchased = active.filter(item => item.checked);
  const cartButton = $('open-walmart-cart');
  cartButton.hidden = !activeList?.walmart || Boolean(activeList.deleting);
  cartButton.disabled = pending.length === 0;
  const showPurchased = purchasedExpanded ?? Boolean(state.homeAssistant?.sharedEntity || state.homeAssistant?.bindings?.[selected]);
  const key = JSON.stringify([state.lists, selected, active, showPurchased]);
  if (key === listRenderKey) return;
  listRenderKey = key;
  endItemDrag();
  const lastFocus = document.activeElement?.dataset?.focusItem;
  const optionsKey = JSON.stringify([selected, state.lists.map(({ id, name }) => [id, name])]);
  if (optionsKey !== destinationOptionsKey) {
    destinationOptionsKey = optionsKey;
    const managedStore = settingsDestinations.value;
    for (const control of [destinations, settingsDestinations]) {
      const requested = control === settingsDestinations && state.lists.some(list => list.id === managedStore)
        ? managedStore : selected;
      control.replaceChildren(...state.lists.map(list => new Option(list.name, list.id, false, list.id === requested)));
      control.disabled = !state.lists.length;
    }
  }
  renderStoreActions();
  renderScanStores();
  renderEntryStores();
  destinations.disabled = !selected;
  syncStoreTriggers();
  for (const control of [$('quick-name'), $('quick-add')]) control.disabled = !selected || Boolean(activeList?.deleting);
  quickDetails.setDisabled(!selected || Boolean(activeList?.deleting));
  $('item-count').textContent = `${pending.length} ${pending.length === 1 ? 'item' : 'items'}`;
  $('items').replaceChildren(...pending.map(item => itemRow(item, pending.length > 1 && !activeList?.deleting)));
  if (pending.length === 0) {
    const message = document.createElement('p');
    message.className = 'empty-list';
    message.textContent = selected ? 'No items yet.' : 'Connecting to your shopping list…';
    $('items').append(message);
  }
  $('purchased-count').textContent = `Picked up (${purchased.length})`;
  $('purchased-section').hidden = purchased.length === 0;
  $('purchased-toggle').setAttribute('aria-expanded', showPurchased);
  $('purchased').hidden = !showPurchased;
  $('purchased').replaceChildren(...purchased.map(item => itemRow(item, purchased.length > 1 && !activeList?.deleting)));
  if (lastFocus) {
    const replacement = Array.from($('list-panel').querySelectorAll('[data-focus-item]'))
      .find(element => element.dataset.focusItem === lastFocus && !element.closest('[hidden]'));
    (replacement || (purchased.length && !showPurchased ? $('purchased-toggle') : $('quick-name'))).focus({ preventScroll: true });
  }
}

const walmartQuantities = new Map();
let walmartListId;
let walmartReviewKey;

function walmartItems() {
  if (!state.lists.some(list => list.id === walmartListId && list.walmart && !list.deleting)) return [];
  return state.items.filter(item => item.listId === walmartListId && !item.checked);
}

function updateWalmartCart(items) {
  const matched = items.filter(item => item.walmartItemId);
  const url = walmartCartUrl(matched.map(item => ({
    id: item.walmartItemId, quantity: walmartQuantities.get(item.id) || 1,
  })));
  const link = $('walmart-cart-link');
  link.hidden = !url;
  if (url) link.href = url;
  else link.removeAttribute('href');
  const unmatched = items.length - matched.length;
  $('walmart-cart-status').textContent = unmatched
    ? `${unmatched} ${unmatched === 1 ? 'item needs' : 'items need'} a Walmart product link.`
    : items.length ? 'Review availability and quantities in Walmart before checkout.' : 'No items to send.';
}

function renderWalmartCart() {
  const items = walmartItems();
  walmartReviewKey = JSON.stringify(items);
  $('walmart-cart-items').replaceChildren(...items.map(item => {
    const row = document.createElement('div');
    row.className = 'walmart-cart-row';
    const name = document.createElement('strong');
    name.textContent = item.name;
    const quantityLabel = document.createElement('label');
    quantityLabel.textContent = 'Qty';
    const quantity = document.createElement('input');
    quantity.type = 'number';
    quantity.min = '1';
    quantity.max = '99';
    quantity.required = true;
    quantity.setAttribute('aria-label', `Quantity for ${item.name}`);
    const count = /^[×x]\s*(\d{1,2})$/i.exec(item.detail || '')?.[1];
    const initial = walmartQuantities.get(item.id) || Number(count) || 1;
    walmartQuantities.set(item.id, initial);
    quantity.value = initial;
    quantity.addEventListener('change', () => {
      if (quantity.validity.valid) walmartQuantities.set(item.id, quantity.valueAsNumber);
      else quantity.value = walmartQuantities.get(item.id);
      updateWalmartCart(items);
    });
    quantityLabel.append(quantity);

    const search = document.createElement('a');
    search.className = 'text-button';
    search.textContent = 'Find on Walmart';
    search.href = walmartSearchUrl(item);
    search.target = '_blank';
    search.rel = 'noopener noreferrer';

    const edit = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = item.walmartItemId ? 'Edit product link' : 'Link product';
    const form = document.createElement('form');
    const input = document.createElement('input');
    input.type = 'url';
    input.placeholder = 'Paste Walmart product link';
    input.setAttribute('aria-label', `Walmart product link for ${item.name}`);
    input.value = item.walmartItemId ? `https://www.walmart.com/ip/${item.walmartItemId}` : '';
    const save = document.createElement('button');
    save.className = 'secondary-button';
    save.textContent = 'Save';
    save.type = 'submit';
    const status = document.createElement('p');
    status.className = 'field-hint';
    status.setAttribute('role', 'status');
    form.append(input, save, status);
    form.addEventListener('submit', event => {
      event.preventDefault();
      void submitWith(save, async () => {
        try {
          const { state: updated } = await request('/api/walmart/match', { method: 'PUT', body: { itemId: item.id, url: input.value } });
          applyState(updated);
          if ($('walmart-cart-dialog').open) renderWalmartCart();
        } catch (error) {
          status.textContent = error.message;
        }
      });
    });
    edit.append(summary, form);
    row.append(name, quantityLabel, search, edit);
    return row;
  }));
  updateWalmartCart(items);
}

$('open-walmart-cart').addEventListener('click', () => {
  walmartListId = selected;
  walmartQuantities.clear();
  renderWalmartCart();
  $('walmart-cart-dialog').showModal();
});
$('walmart-cart-link').addEventListener('click', event => {
  if (JSON.stringify(walmartItems()) === walmartReviewKey) return;
  event.preventDefault();
  renderWalmartCart();
  if (!$('walmart-cart-link').hidden) $('walmart-cart-status').textContent = 'The list changed. Review it before sending.';
});

function renderStoreActions() {
  const store = state.lists.find(list => list.id === settingsDestinations.value);
  $('edit-list').disabled = !store || Boolean(store.deleting);
  $('remove-list').hidden = !store || state.lists.length < 2;
  $('remove-list').disabled = Boolean(store?.deleting);
}

let itemDrag;

function endItemDrag() {
  if (!itemDrag) return;
  cancelAnimationFrame(itemDrag.frame);
  itemDrag.row.classList.remove('dragging-item');
  itemDrag.marker?.removeAttribute('data-insert');
  itemDrag = undefined;
}

function trackItemDrag() {
  const drag = itemDrag;
  if (!drag) return;
  const edge = 64;
  const distance = Math.max(0, edge - drag.y) - Math.max(0, drag.y - (window.innerHeight - edge));
  if (distance) window.scrollBy(0, -Math.sign(distance) * Math.min(16, Math.abs(distance)));
  markItemDrop(drag);
  drag.frame = requestAnimationFrame(trackItemDrag);
}

function markItemDrop(drag) {
  const rows = Array.from(drag.row.parentElement.children).filter(row => row !== drag.row);
  const next = rows.findIndex(row => {
    const { top, height } = row.getBoundingClientRect();
    return drag.y < top + height / 2;
  });
  const index = next < 0 ? rows.length : next;
  drag.marker?.removeAttribute('data-insert');
  drag.marker = rows[Math.min(index, rows.length - 1)];
  drag.marker.dataset.insert = next < 0 ? 'after' : 'before';
  drag.afterId = rows[index - 1]?.dataset.itemId ?? null;
}

async function moveListItem(id, afterId) {
  try {
    applyState((await request(`/api/items/${id}`, { method: 'PATCH', body: { afterId } })).state);
  } catch (error) {
    showToast(error.message, { error: true });
  }
}

function createItemDragHandle(row, item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'item-grip';
  button.title = 'Drag to reorder, or use the Up and Down arrow keys';
  button.setAttribute('aria-label', `Reorder ${item.name}`);
  button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
  button.dataset.focusItem = `move-${item.id}`;
  button.innerHTML = icon('grip-vertical');
  button.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    endItemDrag();
    button.setPointerCapture(event.pointerId);
    itemDrag = { row, pointer: event.pointerId, start: event.clientY, y: event.clientY };
  });
  button.addEventListener('pointermove', event => {
    if (itemDrag?.pointer !== event.pointerId) return;
    itemDrag.y = event.clientY;
    if (itemDrag.frame !== undefined || Math.abs(itemDrag.y - itemDrag.start) < 5) return;
    row.classList.add('dragging-item');
    trackItemDrag();
  });
  button.addEventListener('pointerup', event => {
    if (itemDrag?.pointer !== event.pointerId) return;
    if (itemDrag.frame !== undefined) {
      itemDrag.y = event.clientY;
      markItemDrop(itemDrag);
    }
    const { afterId } = itemDrag;
    endItemDrag();
    if (afterId !== undefined && afterId !== (row.previousElementSibling?.dataset.itemId ?? null)) {
      void moveListItem(item.id, afterId);
    }
  });
  for (const event of ['pointercancel', 'lostpointercapture']) {
    button.addEventListener(event, e => {
      if (itemDrag?.pointer === e.pointerId) endItemDrag();
    });
  }
  button.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const up = event.key === 'ArrowUp';
    const neighbor = up ? row.previousElementSibling : row.nextElementSibling;
    if (neighbor) void moveListItem(item.id, (up ? neighbor.previousElementSibling : neighbor)?.dataset.itemId ?? null);
  });
  return button;
}

function itemRow(item, canMove) {
  const row = document.createElement('div');
  row.className = 'list-item';
  row.dataset.itemId = item.id;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'item-toggle';
  toggle.dataset.focusItem = item.id;
  toggle.setAttribute('role', 'checkbox');
  toggle.setAttribute('aria-checked', item.checked);
  toggle.setAttribute('aria-label', item.name);
  const box = document.createElement('span');
  box.className = 'item-box';
  box.setAttribute('aria-hidden', 'true');
  if (item.checked) box.innerHTML = icon('check');
  const label = document.createElement('button');
  label.type = 'button';
  label.className = 'item-name';
  const itemName = document.createElement('span');
  itemName.textContent = item.name;
  label.append(itemName);
  if (!item.checked) {
    const editIcon = document.createElement('span');
    editIcon.className = 'item-edit-icon';
    editIcon.setAttribute('aria-hidden', 'true');
    editIcon.innerHTML = icon('pencil');
    label.append(editIcon);
  }
  label.dataset.checked = item.checked;
  label.setAttribute('aria-label', `Edit ${item.name}`);
  label.addEventListener('click', () => openItem({
    name: item.baseName || item.name, listId: item.listId, editing: item,
  }));
  toggle.append(box);
  toggle.addEventListener('click', () => updateItem(item, !item.checked));
  row.append(toggle, label);

  if (!item.checked) {
    const source = sources[item.source] || sources.manual;
    const badge = document.createElement('span');
    badge.className = 'item-source';
    badge.title = source.name;
    badge.setAttribute('aria-label', item.source === 'home-assistant' ? 'From Home Assistant' : `Added by ${source.name.toLowerCase()}`);
    badge.innerHTML = icon(source.icon);
    row.append(badge);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'remove-item';
  button.setAttribute('aria-label', `Remove ${item.name}`);
  button.title = 'Remove from list';
  button.innerHTML = icon('x');
  button.addEventListener('click', () => removeItem(item.id, `Removed ${item.name}.`, item.checked ? null : item));
  if (canMove) row.append(createItemDragHandle(row, item));
  row.append(button);

  return row;
}

async function updateItem(item, checked) {
  try {
    const data = await request(`/api/items/${item.id}`, { method: 'PATCH', body: { checked } });
    applyState(data.state);
    if (checked) showToast(`Picked up ${item.name}.`, { action: () => updateItem(item, false) });
  } catch (error) {
    showToast(error.message, { error: true });
  }
}

async function removeItem(id, message, restore) {
  try {
    const data = await request(`/api/items/${id}`, { method: 'DELETE', body: {} });
    applyState(data.state);
    showToast(message, { action: restore ? () => addItem(restore.baseName || restore.name, restore.source, { ...restore, playChime: false }).catch(error => showToast(error.message, { error: true })) : undefined });
    hint();
  } catch (error) {
    showToast(error.message, { error: true });
  }
}


async function addItem(name, source, { code, brand, detail, listId = selected, playChime = true } = {}) {
  if (!name.trim()) throw new Error('Enter an item name.');
  const data = await request('/api/items', { method: 'POST', body: { name, detail, listId, source, code, brand } });
  noteCameraActivity();
  applyState(data.state);
  const list = state.lists.find(entry => entry.id === data.item.listId);
  if (data.duplicate) {
    const message = `${data.item.name} is already on ${list.name}.`;
    showToast(message);
    hint();
    return;
  }
  const message = `Added ${data.item.name} to ${list.name}.`;
  hint();
  showToast(message, { action: () => removeItem(data.item.id, `Removed ${data.item.name}.`) });
  if (playChime) ding();
  if (source !== 'manual') say(message);
}

function selectList(id) {
  if (id !== selected) {
    manualScan = undefined;
    scanController?.abort();
    heldCode = undefined;
    steadyFrame.reset();
  }
  selected = id;
  settings.destination = id;
  saveSettings();
  purchasedExpanded = undefined;
  renderLists();
}

const scanSwipeArea = $('scan-swipe-area');
let scanSwipe;
scanSwipeArea.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  scanSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  scanSwipeArea.setPointerCapture(event.pointerId);
});
scanSwipeArea.addEventListener('pointerup', event => {
  if (scanSwipe?.id !== event.pointerId) return;
  const x = event.clientX - scanSwipe.x;
  const y = event.clientY - scanSwipe.y;
  scanSwipe = undefined;
  if (cameraSleeping && connection === 'online' && Math.hypot(x, y) < 12) {
    void startCamera();
    return;
  }
  if (Math.abs(x) < 48 || Math.abs(x) <= Math.abs(y) * 1.4) return;
  const strip = $('scan-stores');
  const current = strip.querySelector('[aria-pressed="true"]');
  const next = current
    ? (x < 0 ? current.nextElementSibling : current.previousElementSibling)
    : (x < 0 ? strip.firstElementChild : strip.lastElementChild);
  if (next) selectList(next.value);
});
scanSwipeArea.addEventListener('lostpointercapture', event => {
  if (scanSwipe?.id === event.pointerId) scanSwipe = undefined;
});

function layoutCountdownRing() {
  const ring = $('auto-add-ring');
  const { width: w, height: h } = ring.getBoundingClientRect();
  if (!w || !h) return;
  const p = 1;
  const x0 = p, y0 = p, x1 = w - p, y1 = h - p;
  const r = Math.min(11, (x1 - x0) / 2, (y1 - y0) / 2);
  const d = `M ${w / 2} ${y0} H ${x1 - r} A ${r} ${r} 0 0 1 ${x1} ${y0 + r} V ${y1 - r} A ${r} ${r} 0 0 1 ${x1 - r} ${y1} H ${x0 + r} A ${r} ${r} 0 0 1 ${x0} ${y1 - r} V ${y0 + r} A ${r} ${r} 0 0 1 ${x0 + r} ${y0} Z`;
  for (const path of ring.querySelectorAll('path')) path.setAttribute('d', d);
}

function positionEntryDialogs() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const top = Math.max(0, viewport.offsetTop);
  const bottom = Math.max(0, window.innerHeight - viewport.height - top);
  for (const dialog of document.querySelectorAll('#item-dialog[open], #list-dialog[open]')) {
    dialog.style.setProperty('--entry-top', `${top}px`);
    dialog.style.setProperty('--keyboard-offset', `${bottom}px`);
    dialog.style.setProperty('--entry-height', `${viewport.height}px`);
  }
}

function cancelAutoAdd() {
  cancelAnimationFrame(autoAddFrame);
  autoAddFrame = undefined;
  $('auto-add-countdown').hidden = true;
  $('item-submit').removeAttribute('aria-describedby');
  $('item-submit').removeAttribute('data-counting');
}

function cancelAutoAddForEdit(event) {
  if (autoAddFrame === undefined || event.target.closest('#item-submit, [data-close]')) return;
  cancelAutoAdd();
  const status = $('auto-add-status');
  status.textContent = 'Auto-add paused.';
}

function startAutoAdd() {
  const duration = settings.autoAddSeconds * 1000;
  const end = performance.now() + duration;
  const indicator = $('auto-add-countdown');
  const form = $('item-form');
  const submit = $('item-submit');
  const progress = $('auto-add-ring').querySelector('.ring-progress');
  indicator.hidden = false;
  submit.dataset.counting = '';
  layoutCountdownRing();
  submit.setAttribute('aria-describedby', 'auto-add-help');
  function tick(now) {
    if (!$('item-dialog').open || document.hidden || submit.disabled) {
      cancelAutoAdd();
      return;
    }
    const remaining = Math.max(0, end - now);
    indicator.textContent = Math.ceil(remaining / 1000);
    progress.setAttribute('stroke-dashoffset', 1 - remaining / duration);
    if (remaining > 0) autoAddFrame = requestAnimationFrame(tick);
    else {
      cancelAutoAdd();
      form.requestSubmit(submit);
    }
  }
  tick(performance.now());
}

function openItem({ source = 'manual', name = '', code, brand, description, suggestions = [], listId = selected, jpeg, live = false, editing } = {}) {
  if (!listId) {
    showToast('Wait for your shopping list to load.', { error: true });
    return;
  }
  noteCameraActivity();
  itemDraft = { source, code, brand, editing, destination: listId, playChime: !name && !suggestions.length };
  renderEntryStores();
  $('item-title').textContent = editing ? 'Edit item' : source === 'voice' ? 'Confirm item' : jpeg || code ? 'Add scan' : 'Add item';
  $('item-submit-label').textContent = editing ? 'Save changes' : 'Add item';
  $('item-store-field').hidden = Boolean(editing);
  $('item-description').textContent = description || '';
  $('item-description').hidden = !description;
  $('reject-scan').textContent = jpeg || code ? 'Reject' : 'Cancel';
  const photo = $('item-photo');
  photo.hidden = !jpeg;
  if (jpeg) photo.src = URL.createObjectURL(jpeg);
  const input = $('item-name');
  $('auto-add-status').textContent = '';
  const autoAdd = Boolean((jpeg || source === 'voice') && name && settings.autoAddSeconds > 0);
  const focusSubmit = (live && suggestions.length > 0) || (autoAdd && source !== 'voice');
  const initialFocus = focusSubmit ? $('item-submit') : input;
  input.autofocus = !focusSubmit;
  $('item-submit').autofocus = focusSubmit;
  input.value = name.slice(0, 120);
  $('item-custom-detail').value = '';
  chooseEntryDetail('');
  if (editing?.detail) {
    const preset = detailPresets.includes(editing.detail);
    chooseEntryDetail(preset ? editing.detail : 'custom');
    if (!preset) $('item-custom-detail').value = editing.detail;
  }
  const suggestionList = $('item-suggestions');
  suggestionList.hidden = suggestions.length === 0;
  suggestionList.replaceChildren(...suggestions.map(suggestion => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = suggestion;
    button.setAttribute('aria-pressed', suggestion === name);
    button.addEventListener('click', () => {
      $('item-name').value = suggestion;
      updateSuggestionSelection();
    });
    return button;
  }));
  $('item-dialog').showModal();
  initialFocus.focus({ preventScroll: true });
  positionEntryDialogs();
  if (autoAdd && !document.hidden) startAutoAdd();
}

function updateSuggestionSelection() {
  const name = $('item-name').value.trim().toLowerCase();
  for (const button of $('item-suggestions').children) {
    button.setAttribute('aria-pressed', button.textContent.toLowerCase() === name);
  }
}

function syncPage() {
  const destination = location.hash.slice(1);
  const page = ['lists', 'settings'].includes(destination) ? destination : 'station';
  const previous = document.body.dataset.page;
  document.body.dataset.page = page;
  $('station-panel').hidden = page !== 'station';
  $('settings-page').hidden = page !== 'settings';
  if (page !== previous) {
    if (previous === 'settings') leaveSettings();
    if (page === 'settings') enterSettings();
    scrollPageToTop();
  }
  updateSwipeTip();
  document.querySelectorAll('.top-nav a').forEach(link => {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (page !== 'station') {
    stopCamera();
    stopVoice();
  } else {
    if (previous !== 'station') autoCameraAttempted = false;
    revealScanStore($('scan-stores').querySelector('[aria-pressed="true"]'));
    maybeStartCamera();
  }
}


function updateScanner() {
  scanner.dataset.listening = Boolean(recognition);
  scanner.classList.toggle('has-camera', Boolean(stream));
  flashlightButton.hidden = !flashlightTrack;
  flashlightButton.disabled = starting || changingFlashlight;
  flashlightButton.setAttribute('aria-pressed', flashlightOn);
  const chime = $('toggle-chime');
  chime.setAttribute('aria-pressed', settings.ding);
  chime.title = settings.ding ? 'Mute confirmation chime' : 'Enable confirmation chime';
  const chimeIcon = settings.ding ? 'volume-2' : 'volume-x';
  if (chime.dataset.icon !== chimeIcon) {
    chime.dataset.icon = chimeIcon;
    chime.innerHTML = icon(chimeIcon);
    chime.querySelector('svg')?.setAttribute('aria-hidden', 'true');
  }
  $('voice-mode').hidden = !settings.voice;
  $('voice-mode').setAttribute('aria-pressed', Boolean(recognition));
  $('camera-action').hidden = Boolean(stream) && !starting;
  $('camera-action').disabled = starting;
  $('camera-action-label').textContent = starting ? 'Starting…' : cameraSleeping ? 'Wake camera' : 'Start camera';
  $('manual-scan-actions').hidden = !stream || starting;
}

async function setFlashlight(enabled) {
  const track = flashlightTrack;
  if (!track || changingFlashlight) return;
  changingFlashlight = true;
  updateScanner();
  try {
    const constraints = track.getConstraints?.() ?? {};
    const advanced = (constraints.advanced ?? []).map(({ torch, ...other }) => other);
    await track.applyConstraints({ ...constraints, advanced: [...advanced, { torch: enabled }] });
    if (track !== flashlightTrack) return;
    flashlightOn = track.getSettings?.().torch ?? enabled;
    if (flashlightOn !== enabled) throw new Error('Camera did not change flashlight state.');
  } catch {
    if (track === flashlightTrack) {
      showToast(`Could not turn the flashlight ${enabled ? 'on' : 'off'}.`, { error: true });
    }
  } finally {
    if (track === flashlightTrack) {
      changingFlashlight = false;
      updateScanner();
    }
  }
}

async function keepAwake() {
  const shouldHold = settings.awake && stream && !document.hidden && document.body.dataset.page === 'station';
  if (!shouldHold) {
    const lock = wakeLock;
    wakeLock = undefined;
    await lock?.release().catch(() => {});
    return;
  }
  if (!navigator.wakeLock || (wakeLock && !wakeLock.released)) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!stream || !settings.awake || document.hidden || (wakeLock && !wakeLock.released)) await lock.release();
    else wakeLock = lock;
  } catch { /* Low power mode and some browsers may decline the lock. */ }
}

async function startCamera() {
  if (stream || starting) return;
  cameraSleeping = false;
  autoCameraAttempted = true;
  if (!navigator.mediaDevices?.getUserMedia) {
    hint('Camera access needs a secure browser. You can still type an item.');
    showToast('Open The Last Pickle over HTTPS to use the camera.', { error: true });
    return;
  }
  const requestId = ++cameraRequest;
  const front = useFrontCamera;
  starting = true;
  updateScanner();
  void prepareBarcodeReader().catch(() => {});
  try {
    const media = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: front ? { exact: 'user' } : { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    if (requestId !== cameraRequest) {
      media.getTracks().forEach(track => track.stop());
      return;
    }
    stream = media;
    media.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
      if (stream === media) {
        stopCamera();
        hint('Camera disconnected. Start it again or type an item.');
      }
    }));
    video.srcObject = media;
    video.hidden = false;
    await video.play();
    if (requestId !== cameraRequest) return;
    const track = media.getVideoTracks()[0];
    const torch = track?.getCapabilities?.().torch;
    if (torch === true || (Array.isArray(torch) && torch.includes(true) && torch.includes(false))) {
      flashlightTrack = track;
      flashlightOn = track.getSettings?.().torch === true;
      if (settings.flashlight && !flashlightOn) await setFlashlight(true);
      if (requestId !== cameraRequest) return;
    }
    hint();
    noteCameraActivity();
    if (!settings.barcodeOnly) void prepareLabelReader().catch(() => {});
    void keepAwake();
    scheduleScan();
  } catch (error) {
    if (requestId !== cameraRequest) return;
    stopCamera();
    if (front && ['NotFoundError', 'OverconstrainedError'].includes(error.name)) {
      hint('Front camera unavailable. Switch cameras in Scan settings.');
    } else {
      hint(error.name === 'NotAllowedError'
        ? 'Allow camera access in your browser or type an item.'
        : 'Camera unavailable. You can still type an item.');
    }
  } finally {
    if (requestId === cameraRequest) {
      starting = false;
      updateScanner();
    }
  }
}

function maybeStartCamera() {
  if (!settings.autoCamera || cameraSleeping || autoCameraAttempted || connection !== 'online' || !selected
    || document.hidden || document.body.dataset.page !== 'station' || document.querySelector('dialog[open]')) return;
  void startCamera();
}

function stopCamera() {
  cameraRequest += 1;
  starting = false;
  clearTimeout(scanTimer);
  manualScan = undefined;
  scanController?.abort();
  clearTimeout(cameraSleepTimer);
  cameraIdleDeadline = undefined;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  flashlightTrack = undefined;
  flashlightOn = false;
  changingFlashlight = false;
  video.srcObject = null;
  video.hidden = true;
  heldCode = undefined;
  steadyFrame.reset();
  void keepAwake();
  updateScanner();
}

function noteCameraActivity() {
  if (!stream) return;
  cameraIdleDeadline = performance.now() + cameraIdleDelay;
  scheduleCameraSleep();
}

function scheduleCameraSleep() {
  clearTimeout(cameraSleepTimer);
  if (!stream || cameraIdleDeadline === undefined) return;
  cameraSleepTimer = setTimeout(() => {
    if (working) return;
    cameraSleeping = true;
    stopCamera();
    hint();
  }, Math.max(0, cameraIdleDeadline - performance.now()));
}

function scheduleScan(delay = 125) {
  clearTimeout(scanTimer);
  if (stream && !scanningFrame) scanTimer = setTimeout(scanFrame, delay);
}

async function setFocusMode(track, focusMode) {
  const constraints = track.getConstraints();
  const advanced = (constraints.advanced ?? []).map(({ focusMode, ...other }) => other);
  await track.applyConstraints({ ...constraints, advanced: [...advanced, { focusMode }] }).catch(() => {});
}

async function scanFrame() {
  const activeStream = stream;
  if (!activeStream) return;
  const startedAt = performance.now();
  const listId = selected;
  const active = () => stream === activeStream && selected === listId && !recognition && !document.hidden
    && connection === 'online' && !document.querySelector('dialog[open]');
  scanningFrame = true;
  try {
    if (video.readyState < 2 || working || !listId || state.lists.find(list => list.id === listId)?.deleting || !active()) {
      steadyFrame.pause();
      return;
    }
    const mode = manualScan;
    manualScan = undefined;
    let restoreFocus;
    if (mode) {
      hint('Focusing…');
      const track = activeStream.getVideoTracks()[0];
      const modes = track?.getCapabilities?.().focusMode;
      if (modes?.includes('single-shot')) {
        await setFocusMode(track, 'single-shot');
        await new Promise(resolve => setTimeout(resolve, 140));
        if (modes.includes('continuous') && stream === activeStream) restoreFocus = track;
      }
    }
    try {
      if (!active() || manualScan) return;
      drawFrame(video, scanTarget, canvas, 1080);
    } finally {
      if (restoreFocus) void setFocusMode(restoreFocus, 'continuous');
    }
    const code = mode === 'photo' ? null : await readBarcode(canvas, true);
    if (!active() || manualScan) return;
    const now = performance.now();
    if (code) {
      lastSeen = now;
      if (!mode && code === heldCode) return;
      heldCode = code;
      steadyFrame.hold(sampleFrame(canvas, frameSample));
      await runCapture(scan => scanItem(canvas, listId, { ...scan, code, mode }), active);
      if (active()) lastSeen = performance.now();
    } else {
      if (now - lastSeen > 1400) heldCode = undefined;
      const ready = !mode && !settings.barcodeOnly && steadyFrame.observe(sampleFrame(canvas, frameSample), now,
        () => hasSharpDetail(sampleFrame(canvas, detailSample), detailSample.width));
      if (mode === 'photo' || ready) {
        if (mode) steadyFrame.hold(sampleFrame(canvas, frameSample));
        await runCapture(scan => scanItem(canvas, listId, { ...scan, mode }), active);
      } else if (mode === 'barcode') {
        hint('No barcode found. Aim at the code and try again.', 2400);
      }
    }
  } catch (error) {
    if (stream === activeStream) {
      stopCamera();
      hint('Scanning paused. Restart the camera or type an item.');
      showToast(error.message, { error: true });
    }
  } finally {
    scanningFrame = false;
    scheduleScan(Math.max(32, 125 - (performance.now() - startedAt)));
  }
}

async function findProduct(code, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(2200)]);
  const local = await request(`/api/products/${code}`, { method: 'POST', signal: deadline }).catch(error => {
    if (error.status !== 502) throw error;
    return { lookupInBrowser: true };
  });
  if (!local.lookupInBrowser) return local;
  const response = await fetch(
    `https://world.openfoodfacts.org/api/v2/product/${code}?fields=product_name,product_name_en,brands`,
    { signal: deadline, credentials: 'omit', referrerPolicy: 'no-referrer' },
  );
  if (response.status === 404) return { name: null };
  if (!response.ok) throw new Error('Product lookup is unavailable.');
  const { product } = await response.json();
  return { name: product?.product_name_en?.trim() || product?.product_name?.trim() || null, brand: product?.brands?.trim() || '' };
}


async function imageEvidence(jpeg, signal, useGemini) {
  const response = await fetch(appUrl(useGemini ? 'api/recognize?gemini=1' : 'api/recognize'), {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg,
    signal,
  });
  const result = await response.json().catch(() => ({}));
  handleApiUnauthorized(response, result);
  if (!response.ok) throw new Error(result.error || 'Image recognition is unavailable.');
  return result;
}

async function scanItem(image, listId, { code, active, signal, mode }) {
  const useGemini = ['connected', 'managed'].includes(state.gemini);
  const checking = useGemini ? 'Checking with Gemini…' : 'Checking the label and appearance…';
  hint(code ? 'Looking up the barcode…' : checking);
  const [product, jpeg] = await Promise.all([code ? findProduct(code, signal).catch(() => null) : undefined, jpegFrame(image)]);
  if (!active()) return;
  if (!jpeg) throw new Error('Could not prepare this image.');
  if (product?.name || mode === 'barcode' || (settings.barcodeOnly && !mode)) {
    const result = combineScan({ product });
    const description = product?.name ? '' : 'Barcode not found. Enter the item name.';
    hint();
    if (product?.name) ding();
    openItem({ ...result, source: 'barcode', description, code, listId, jpeg, live: true });
    return;
  }

  hint(checking);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(useGemini ? 12_000 : 4000)]);
  const photo = imageEvidence(jpeg, deadline, useGemini);
  const labelFrame = image.cloneNode();
  labelFrame.getContext('2d').drawImage(image, 0, 0);
  const result = await firstRecognitionMatch(product, readLabel(labelFrame), photo, deadline);
  if (!active()) return;
  const found = result.name || result.suggestions.length;
  const description = found ? '' : code ? 'Barcode not found' : 'No match. Enter the item name.';
  hint();
  if (!code && !found && mode !== 'photo') return;
  if (found) ding();
  openItem({ ...result, description, code, listId, jpeg, live: true });
}

async function runCapture(capture, active) {
  if (working) return;
  working = true;
  updateScanner();
  const controller = new AbortController();
  scanController = controller;
  const { signal } = controller;
  try {
    const canceled = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await Promise.race([capture({ signal, active: () => !signal.aborted && active() }), canceled]);
  } catch (error) {
    if (!signal.aborted) {
      hint('Scan could not finish. Try again or type the item.');
      showToast(error.message, { error: true });
    }
  } finally {
    controller.abort();
    scanController = undefined;
    working = false;
    updateScanner();
    scheduleCameraSleep();
  }
}

function stopVoice() {
  const current = recognition;
  recognition = undefined;
  current?.abort();
  updateScanner();
}

function startVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    openItem({ description: 'Voice entry is unavailable in this browser. You can use your keyboard’s dictation or type an item.' });
    return;
  }
  const session = new SpeechRecognition();
  const listId = selected;
  session.lang = navigator.language || 'en-US';
  session.continuous = false;
  session.interimResults = false;
  recognition = session;
  session.onresult = event => {
    if (recognition !== session) return;
    const name = spokenName(event.results[0][0].transcript);
    if (!name) {
      hint('I did not catch the item name. Try again.');
      return;
    }
    stopVoice();
    hint();
    if (!document.querySelector('dialog[open]')) openItem({ name, source: 'voice', listId });
  };
  session.onerror = event => {
    if (recognition !== session) return;
    hint(event.error === 'not-allowed'
      ? 'Allow microphone access or use keyboard dictation.'
      : 'Voice entry could not complete. Try again or type the item.');
  };
  session.onend = () => {
    if (recognition === session) {
      recognition = undefined;
      if ($('scan-hint').textContent === 'Listening for an item…') hint('I did not catch an item. Try again.');
      updateScanner();
    }
  };
  try {
    session.start();
    hint('Listening for an item…');
    updateScanner();
  } catch {
    stopVoice();
    hint('Voice entry could not start. You can type the item instead.');
  }
}


function toggleVoice() {
  if (recognition) {
    stopVoice();
    hint();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  manualScan = undefined;
  scanController?.abort();
  hint();
  startVoice();
}

async function submitWith(button, action) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    showToast(error.message, { error: true });
  } finally {
    button.disabled = false;
  }
}

$('item-form').addEventListener('submit', event => {
  event.preventDefault();
  cancelAutoAdd();
  const draft = itemDraft;
  void submitWith($('item-submit'), async () => {
    const choice = draft.destination;
    const name = $('item-name').value.trim();
    const detail = entryDetail === 'custom' ? $('item-custom-detail').value : entryDetail;
    if (draft.editing) {
      try {
        const data = await request(`/api/items/${draft.editing.id}`, { method: 'PATCH', body: { name, detail } });
        applyState(data.state);
        $('item-dialog').close();
      } catch (error) {
        $('auto-add-status').textContent = error.message;
      }
      return;
    }
    await addItem(name, draft.source, {
      ...draft,
      detail,
      listId: choice,
    });
    $('item-dialog').close();
  });
});
$('item-destination').addEventListener('click', event => {
  cancelAutoAddForEdit(event);
  const stores = renderEntryStores();
  if (!stores) return;
  openEntryPicker();
  openStorePicker(event.currentTarget, stores, itemDraft.destination, id => {
    itemDraft.destination = id;
    renderEntryStores();
  });
});
$('item-detail').addEventListener('click', event => {
  cancelAutoAddForEdit(event);
  openEntryPicker($('item-detail-options').hidden ? 'detail' : undefined);
});
for (const event of ['pointerdown', 'keydown', 'input', 'change', 'focusin', 'compositionstart']) {
  $('item-form').addEventListener(event, cancelAutoAddForEdit);
}
$('quick-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('quick-name');
  const name = input.value;
  const detail = quickDetails.value();
  void submitWith($('quick-add'), async () => {
    await addItem(name, 'manual', { detail });
    if (input.value === name && quickDetails.value() === detail) {
      input.value = '';
      quickDetails.reset();
    }
  });
});
const storeLogoMode = $('store-logo-mode');
const storeLogoUpload = $('store-logo-upload');
storeLogoMode.addEventListener('change', () => {
  $('store-logo-file').hidden = storeLogoMode.value !== 'custom';
});
async function uploadedStoreLogo(file) {
  if (file.size > 10_000_000) throw new Error('Choose a logo image under 10 MB.');
  let image;
  try {
    image = await createImageBitmap(file);
    const size = Math.min(1, 96 / Math.max(image.width, image.height));
    const thumbnail = document.createElement('canvas');
    thumbnail.width = Math.max(1, Math.round(image.width * size));
    thumbnail.height = Math.max(1, Math.round(image.height * size));
    thumbnail.getContext('2d').drawImage(image, 0, 0, thumbnail.width, thumbnail.height);
    const logo = thumbnail.toDataURL('image/webp', 0.85);
    if (/^data:image\/(webp|png);/.test(logo)) return logo;
  } catch {
    // Report unsupported or unreadable images alongside the store form.
  } finally {
    image?.close();
  }
  throw new Error('Choose a PNG, JPEG, or WebP logo image.');
}
$('list-form').addEventListener('submit', event => {
  event.preventDefault();
  const { picker, store } = storeFormContext;
  const name = $('list-name').value;
  void submitWith($('list-submit'), async () => {
    let data;
    try {
      let logo = storeLogoMode.value === 'default' ? null : store ? 'auto' : undefined;
      if (storeLogoMode.value === 'custom') {
        const file = storeLogoUpload.files[0];
        if (!file && !store?.logo) throw new Error('Choose a logo image.');
        logo = file ? await uploadedStoreLogo(file) : undefined;
      }
      const body = { name, logo };
      if (store) body.listId = store.id;
      data = await request('/api/lists', { method: store ? 'PATCH' : 'POST', body });
    } catch (error) {
      $('list-creation-status').textContent = error.message;
      return;
    }
    applyState(data.state);
    $('list-dialog').close();
    if (store) {
      showToast(data.queued ? 'Store rename queued for Google Keep.' : `Saved ${data.list.name}.`);
    } else if (picker && activeStorePicker === picker) {
      picker.choose(data.list.id);
      $('store-picker-dialog').close();
    } else if (!picker) {
      settingsDestinations.value = data.list.id;
      selectList(data.list.id);
      showToast(`${data.restored ? 'Restored' : 'Created'} ${data.list.name}.`);
    }
  });
});
function openStoreForm({ picker, store } = {}) {
  storeFormContext = { picker, store };
  $('list-dialog-title').textContent = store ? 'Edit store' : 'New store';
  $('list-submit').textContent = store ? 'Save store' : 'Create store';
  $('list-name').value = store?.name || '';
  storeLogoMode.value = store?.logo === null ? 'default' : store?.logo ? 'custom' : 'auto';
  storeLogoUpload.value = '';
  $('store-logo-file').hidden = storeLogoMode.value !== 'custom';
  $('list-creation-status').textContent = '';
  $('list-dialog').showModal();
  positionEntryDialogs();
}
$('new-list').addEventListener('click', () => openStoreForm());
$('edit-list').addEventListener('click', () => {
  const store = state.lists.find(list => list.id === settingsDestinations.value);
  if (store && !store.deleting) openStoreForm({ store });
});
async function refreshConnectedLists(initial = false) {
  const button = $('refresh-lists');
  if (button.getAttribute('aria-busy') === 'true') return;
  const status = $('list-refresh-status');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  status.hidden = false;
  status.textContent = 'Refreshing lists…';
  try {
    const data = await request('/api/lists/refresh', { method: 'POST', body: { initial }, timeout: 55_000 });
    applyState(data);
    const pending = data.homeAssistant?.pending || 0;
    status.textContent = data.refreshError || (pending
      ? `Lists refreshed. ${pending} ${pending === 1 ? 'change still pending' : 'changes still pending'}.`
      : 'Lists refreshed.');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = !selected;
  }
}
$('refresh-lists').addEventListener('click', () => void refreshConnectedLists());
$('remove-list').addEventListener('click', () => {
  const list = state.lists.find(entry => entry.id === settingsDestinations.value);
  if (!list || list.deleting) return;
  $('remove-store-form').dataset.listId = list.id;
  $('remove-store-title').textContent = `Remove ${list.name}?`;
  $('remove-store-description').textContent = list.canDeleteFromKeep
    ? 'Deleting from Keep permanently removes the heading and its indented items.'
    : 'This removes the store from the app. Add the same store name to bring it back.';
  $('remove-store-from-app').hidden = Boolean(list.canDeleteFromKeep);
  $('delete-store-from-keep').hidden = !list.canDeleteFromKeep;
  $('remove-store-dialog').showModal();
});
$('remove-store-form').addEventListener('submit', event => {
  event.preventDefault();
  const list = state.lists.find(entry => entry.id === event.currentTarget.dataset.listId);
  if (!list || !event.submitter) return;
  const deleteFromKeep = event.submitter.value === 'keep';
  void submitWith(event.submitter, async () => {
    const data = await request('/api/lists', { method: 'DELETE', body: { listId: list.id, deleteFromKeep } });
    applyState(data.state);
    $('remove-store-dialog').close();
    showToast(data.queued ? `Deleting ${list.name} from Google Keep…` : `Removed ${list.name} from The Last Pickle.`);
  });
});
$('type-item').addEventListener('click', () => openItem());
$('item-name').addEventListener('input', updateSuggestionSelection);

$('voice-mode').addEventListener('click', toggleVoice);
$('toggle-chime').addEventListener('click', () => setConfirmationChime(!settings.ding));
flashlightButton.addEventListener('click', () => void setFlashlight(!flashlightOn));
$('camera-action').addEventListener('click', () => {
  stopVoice();
  void startCamera();
});
for (const [id, mode] of [['snap-photo', 'photo'], ['scan-barcode', 'barcode']]) {
  $(id).addEventListener('click', () => {
    stopVoice();
    manualScan = mode;
    scanController?.abort();
    scheduleScan(0);
  });
}
$('item-dialog').addEventListener('close', () => {
  cancelAutoAdd();
  itemDraft = undefined;
  $('item-dialog').style.removeProperty('--entry-top');
  $('item-dialog').style.removeProperty('--keyboard-offset');
  $('item-dialog').style.removeProperty('--entry-height');
  const photo = $('item-photo');
  if (photo.hasAttribute('src')) URL.revokeObjectURL(photo.src);
  photo.removeAttribute('src');
});
window.visualViewport?.addEventListener('resize', positionEntryDialogs);
window.visualViewport?.addEventListener('scroll', positionEntryDialogs);
new ResizeObserver(layoutCountdownRing).observe($('auto-add-ring'));
function renderDeveloper(data) {
  const fields = [
    ['Version', data.version], ['Uptime', `${data.uptime}s`], ['Home Assistant', data.homeAssistant],
    ['Gemini', data.gemini], ['Stores', data.stores], ['Items', data.items], ['Saved barcodes', data.barcodes],
    ['Walmart links', data.walmartMatches], ['Pending sync changes', data.pending], ['Sync failures', data.syncFailures],
  ];
  $('developer-diagnostics').replaceChildren(...fields.flatMap(([label, value]) => {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    return [term, detail];
  }));
  developerActivity = data.activity;
  renderDeveloperLogs();
  const jobs = data.queue.map(({ type, attempts, readyAt, failed }) => {
    const entry = document.createElement('li');
    const operation = type.replaceAll('-', ' ');
    const timing = failed ? `retry ${new Date(readyAt).toLocaleTimeString()}` : `ready ${new Date(readyAt).toLocaleTimeString()}`;
    entry.textContent = `${operation} · ${attempts} failed attempts · ${timing}`;
    return entry;
  });
  if (!jobs.length) {
    const entry = document.createElement('li');
    entry.textContent = 'No pending changes.';
    jobs.push(entry);
  }
  $('developer-queue').replaceChildren(...jobs);
  $('developer-status').textContent = '';
}

let developerActivity = [];
function renderDeveloperLogs() {
  const errorsOnly = $('developer-log-level').value === 'error';
  const logs = developerActivity.filter(event => !errorsOnly || event.level === 'error');
  const entries = logs.map(({ at, message, durationMs, level }) => {
    const entry = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = at;
    time.textContent = new Date(at).toLocaleTimeString();
    const duration = durationMs === undefined ? '' : ` · ${durationMs} ms`;
    entry.append(time, ` · ${level === 'error' ? 'Error · ' : ''}${message}${duration}`);
    entry.dataset.level = level;
    return entry;
  });
  if (!entries.length) {
    const entry = document.createElement('li');
    entry.textContent = errorsOnly ? 'No errors in recent activity.' : 'No recent activity.';
    entries.push(entry);
  }
  $('developer-activity').replaceChildren(...entries);
}
$('developer-log-level').addEventListener('change', renderDeveloperLogs);

async function refreshDeveloper() {
  await submitWith($('developer-refresh'), async () => {
    try {
      $('developer-status').textContent = 'Loading…';
      renderDeveloper(await request('/api/developer'));
      await developerCatalog.load();
    } catch (error) {
      $('developer-status').textContent = error.message;
    }
  });
}

const developerCatalog = setupDeveloperCatalog({ request, applyState, refreshDeveloper, submitWith });
$('developer-refresh').addEventListener('click', refreshDeveloper);
$('developer-clear').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  void submitWith(form.querySelector('button'), async () => {
    const status = $('developer-clear-status');
    try {
      const data = await request('/api/developer/clear', { method: 'POST', body: {
        target: $('developer-target').value, confirmation: $('developer-confirm').value,
      } });
      applyState(data.state);
      renderDeveloper(data.diagnostics);
      if ($('developer-target').value === 'barcodes') developerCatalog.reset();
      else await developerCatalog.load();
      form.reset();
      status.textContent = 'Selected data cleared.';
    } catch (error) {
      status.textContent = error.message;
    }
  });
});
$('app-version').addEventListener('click', () => {
  const tab = $('settings-developer-tab');
  tab.hidden = false;
  selectSettingsTab(tab);
  tab.focus();
});

if (document.body.dataset.regularUser === 'true') {
  $('settings-sync-tab').hidden = true;
  $('settings-stores-tab').hidden = true;
  $('app-version').disabled = true;
  $('app-version').removeAttribute('title');
}

const settingsTabs = [...document.querySelectorAll('.settings-tabs [role="tab"]')];
function selectSettingsTab(tab) {
  for (const option of settingsTabs) {
    const active = option === tab;
    option.setAttribute('aria-selected', active);
    option.tabIndex = active ? 0 : -1;
    $(option.getAttribute('aria-controls')).hidden = !active;
  }
  scrollPageToTop();
  if (tab.id === 'settings-developer-tab') void refreshDeveloper();
}

for (const tab of settingsTabs) {
  tab.addEventListener('click', () => selectSettingsTab(tab));
  tab.addEventListener('keydown', event => {
    const visibleTabs = settingsTabs.filter(option => !option.hidden);
    const index = visibleTabs.indexOf(tab);
    const next = {
      ArrowLeft: (index + visibleTabs.length - 1) % visibleTabs.length,
      ArrowRight: (index + 1) % visibleTabs.length,
      Home: 0, End: visibleTabs.length - 1,
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    selectSettingsTab(visibleTabs[next]);
    visibleTabs[next].focus();
  });
}

function scrollPageToTop() {
  document.querySelector('.layout').scrollTop = 0;
  window.scrollTo(0, 0);
}

function enterSettings() {
  $('gemini-message').textContent = '';
  $('gemini-key').value = '';
  $('home-assistant-message').textContent = '';
  $('home-assistant-token').value = '';
  $('home-assistant-mode').value = state.homeAssistant?.sharedEntity || !Object.keys(state.homeAssistant?.bindings || {}).length
    ? 'shared' : 'separate';
  renderGeminiSettings();
  renderHomeAssistantSettings();
  $('home-assistant-store').value = selected || '';
  loadHomeAssistantStore();
}

function leaveSettings() {
  const developerTab = $('settings-developer-tab');
  if (developerTab.getAttribute('aria-selected') === 'true') selectSettingsTab($('settings-scan-tab'));
  developerTab.hidden = true;
  developerCatalog.reset();
  $('developer-clear').reset();
  $('developer-clear').closest('details').open = false;
  $('developer-clear-status').textContent = '';
  $('gemini-key').value = '';
  $('home-assistant-token').value = '';
}
function setConfirmationChime(enabled) {
  settings.ding = enabled;
  $('ding-feedback').checked = enabled;
  if (enabled) prepareChime();
  saveSettings('ding');
  updateScanner();
}

$('ding-feedback').checked = settings.ding;
$('ding-feedback').addEventListener('change', event => setConfirmationChime(event.currentTarget.checked));
const frontCameraControl = $('front-camera');
frontCameraControl.checked = useFrontCamera;
frontCameraControl.addEventListener('change', () => {
  useFrontCamera = frontCameraControl.checked;
  try { localStorage.setItem('pantry.frontCamera', String(useFrontCamera)); }
  catch { /* Keep the choice for this session. */ }
});
const preferenceControls = {
  'voice-input': 'voice', 'spoken-feedback': 'speak', 'keep-awake': 'awake',
  'flashlight-default': 'flashlight', 'camera-auto': 'autoCamera', 'auto-barcode-only': 'barcodeOnly',
};
for (const [id, preference] of Object.entries(preferenceControls)) {
  const control = $(id);
  control.checked = settings[preference];
  control.addEventListener('change', () => {
    settings[preference] = control.checked;
    if (preference === 'voice' && !control.checked) stopVoice();
    if (preference === 'barcodeOnly') {
      steadyFrame.reset();
      if (stream && !settings.barcodeOnly) void prepareLabelReader().catch(() => {});
    }
    if (preference === 'autoCamera' && control.checked) autoCameraAttempted = false;
    saveSettings(preference);
    updateScanner();
    void keepAwake();
  });
}
const themeControl = $('app-theme');
$('app-version').textContent = `Version ${version}`;
const delayControl = $('auto-add-delay');
delayControl.value = String(settings.autoAddSeconds);
delayControl.addEventListener('change', () => {
  const delay = delayControl.valueAsNumber;
  if (!Number.isFinite(delay) || delay < 0) {
    delayControl.value = String(settings.autoAddSeconds);
    return;
  }
  settings.autoAddSeconds = delay;
  saveSettings('autoAddSeconds');
});
themeControl.value = settings.theme;
themeControl.addEventListener('change', () => {
  settings.theme = themeControl.value;
  applyTheme();
  saveSettings('theme');
});
function renderPreferences() {
  $('ding-feedback').checked = settings.ding;
  for (const [id, preference] of Object.entries(preferenceControls)) $(id).checked = settings[preference];
  if (document.activeElement !== delayControl) delayControl.value = String(settings.autoAddSeconds);
  themeControl.value = settings.theme;
}
preferredTheme.addEventListener('change', applyTheme);
applyTheme();
function renderGeminiSettings() {
  const mode = state.gemini || 'off';
  $('gemini-status').textContent = mode === 'managed' ? 'Server managed' : mode === 'connected' ? 'Connected' : 'Off';
  $('gemini-controls').hidden = mode === 'managed' || !state.webSetup;
  $('remove-gemini').hidden = mode !== 'connected';
  $('save-gemini').textContent = mode === 'connected' ? 'Replace key' : 'Connect';
  if (!state.webSetup && mode !== 'managed') {
    $('gemini-message').textContent = 'Set a household access key to enable web setup.';
  }
}

async function changeGemini(method) {
  const button = method === 'DELETE' ? $('remove-gemini') : $('save-gemini');
  if ($('remove-gemini').disabled || $('save-gemini').disabled) return;
  $('remove-gemini').disabled = $('save-gemini').disabled = true;
  const message = $('gemini-message');
  message.textContent = method === 'DELETE' ? 'Disconnecting…' : 'Checking your key…';
  try {
    const body = method === 'DELETE' ? {} : { key: $('gemini-key').value };
    applyState(await request('/api/gemini', { method, body, timeout: 15000 }));
    $('gemini-key').value = '';
    message.textContent = method === 'DELETE' ? 'Gemini disconnected.' : 'Gemini connected.';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
    $('remove-gemini').disabled = $('save-gemini').disabled = false;
  }
}

$('gemini-form').addEventListener('submit', event => {
  event.preventDefault();
  void changeGemini('PUT');
});
$('remove-gemini').addEventListener('click', () => void changeGemini('DELETE'));

function renderHomeAssistantSettings() {
  const integration = state.homeAssistant;
  const bindings = integration?.bindings || {};
  const store = $('home-assistant-store');
  const mode = $('home-assistant-mode');
  if (integration?.sharedEntity) mode.value = 'shared';
  mode.options[1].disabled = Boolean(integration?.sharedEntity);
  const shared = mode.value === 'shared';
  $('home-assistant-store-field').hidden = shared;
  const storeOptions = state.lists.map(({ id, name }) => [id, bindings[id] ? `${name} · Connected` : name]);
  const key = JSON.stringify(storeOptions);
  if (key !== haStoresRenderKey) {
    haStoresRenderKey = key;
    const current = store.value || selected;
    store.replaceChildren(...storeOptions.map(([id, name]) => new Option(name, id, false, id === current)));
  }
  syncStoreTriggers();
  const linked = Boolean(shared ? integration?.sharedEntity : bindings[store.value]);
  const count = Object.keys(bindings).length;
  const error = integration?.errors?.[shared ? selected : store.value];
  const setup = Boolean(integration?.available && state.webSetup);
  $('home-assistant-controls').hidden = !setup;
  $('home-assistant-token-field').hidden = Boolean(integration?.managed);
  $('remove-home-assistant').hidden = !linked;
  $('home-assistant-status').textContent = integration?.sharedEntity ? 'Shared checklist' : count ? `${count} linked` : 'Off';
  $('save-home-assistant').textContent = linked ? 'Save connection' : 'Connect list';
  $('home-assistant-hint').textContent = !integration?.available
    ? 'Set the Home Assistant URL on The Last Pickle server.'
    : !setup ? 'Set a household access key before connecting a list here.'
    : error ? `${error} Retrying automatically.`
    : shared ? 'Google Keep Sync 1.3.0 or later with Auto Sort off. Use top-level checklist items as store headings.'
    : '';
}

function loadHomeAssistantStore() {
  const listId = $('home-assistant-store').value;
  const integration = state.homeAssistant;
  const shared = $('home-assistant-mode').value === 'shared';
  $('home-assistant-entity').value = shared
    ? integration?.sharedEntity || integration?.entity || integration?.suggestedEntity || ''
    : integration?.bindings?.[listId] || (listId === 'groceries' ? integration?.suggestedEntity : '') || '';
  $('home-assistant-message').textContent = '';
  renderHomeAssistantSettings();
}

async function changeHomeAssistant(method) {
  const connect = $('save-home-assistant');
  const disconnect = $('remove-home-assistant');
  const store = $('home-assistant-store');
  const mode = $('home-assistant-mode');
  if (connect.disabled || disconnect.disabled) return;
  mode.disabled = store.disabled = connect.disabled = disconnect.disabled = true;
  const message = $('home-assistant-message');
  message.textContent = method === 'DELETE' ? 'Disconnecting…' : 'Checking the to-do list…';
  try {
    const body = { listId: store.value, shared: mode.value === 'shared' };
    if (method === 'PUT') {
      body.entity = $('home-assistant-entity').value.trim();
      body.token = $('home-assistant-token').value;
    }
    applyState(await request('/api/home-assistant', { method, body, timeout: 40_000 }));
    loadHomeAssistantStore();
    $('home-assistant-token').value = '';
    message.textContent = method === 'DELETE' ? 'List disconnected.' : 'Home Assistant list connected.';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    mode.disabled = store.disabled = connect.disabled = disconnect.disabled = false;
  }
}

$('home-assistant-form').addEventListener('submit', event => {
  event.preventDefault();
  void changeHomeAssistant('PUT');
});
$('remove-home-assistant').addEventListener('click', () => void changeHomeAssistant('DELETE'));
$('home-assistant-store').addEventListener('change', loadHomeAssistantStore);
$('home-assistant-mode').addEventListener('change', loadHomeAssistantStore);

$('login-dialog').addEventListener('cancel', event => event.preventDefault());
$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  if (button.disabled) return;
  button.disabled = true;
  try {
    $('login-error').textContent = '';
    applyState(await request('/api/session', { method: 'POST', body: { key: $('access-key').value } }));
    $('access-key').value = '';
    $('login-dialog').close();
    maybeStartCamera();
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('toast-close').addEventListener('click', closeToast);
$('toast-undo').addEventListener('click', () => {
  const action = undo;
  closeToast();
  void action?.();
});
destinations.addEventListener('change', event => selectList(event.target.value));
settingsDestinations.addEventListener('change', renderStoreActions);
document.querySelector('.top-nav [data-page="station"]').addEventListener('click', () => {
  if (document.body.dataset.page === 'station' && connection === 'online') void startCamera();
});
$('purchased-toggle').addEventListener('click', () => {
  purchasedExpanded = $('purchased-toggle').getAttribute('aria-expanded') !== 'true';
  renderLists();
});
window.addEventListener('hashchange', syncPage);
window.addEventListener('online', refresh);
window.addEventListener('offline', () => setConnection('offline'));
window.addEventListener('pagehide', () => {
  if (stream || starting) autoCameraAttempted = false;
  stopCamera();
  stopVoice();
});
function resumeStation() {
  if (document.hidden || connection === 'locked') return;
  if (settings.autoCamera && cameraSleeping && document.body.dataset.page === 'station') {
    cameraSleeping = false;
    autoCameraAttempted = false;
    updateScanner();
    hint();
  }
  if (connection === 'ingress-expired') {
    retryIngress();
  } else {
    void refresh();
  }
}

window.addEventListener('pageshow', event => {
  if (event.persisted) resumeStation();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelAutoAdd();
    if (stream || starting) {
      stopCamera();
      autoCameraAttempted = false;
    }
  } else {
    resumeStation();
  }
});
setInterval(() => {
  if (!document.hidden && connection !== 'locked' && !ingressReconnect) void refresh();
}, 6500);
if (embedded) {
  document.body.dataset.embedded = 'true';
}
const stationLink = document.querySelector('.embedded-open');
if (insideHomeAssistant) {
  document.documentElement.dataset.homeAssistantPanel = '';
  requestHomeAssistantKiosk();
  window.addEventListener('pageshow', requestHomeAssistantKiosk);
} else if (homeAssistantPanel) {
  location.replace(homeAssistantPanel);
} else if (embedded && !homeAssistantIngress) {
  stationLink.hidden = false;
}
window.addEventListener('pointerdown', prepareChime, { passive: true });
window.addEventListener('keydown', prepareChime);
for (const event of ['pointerdown', 'keydown', 'input', 'click', 'wheel']) {
  document.addEventListener(event, noteCameraActivity, { capture: true, passive: true });
}
syncPage();
hint();
updateScanner();
void refresh();
