import {
 COMMAND_PREVIEW_ITEMS,
 SALAH_CITIES,
 SALAH_SCHEDULE,
 SHELF_TTL_OPTIONS,
 TOUCHPAD_EDGES,
 TOUCHPAD_GRID_ACTIONS,
} from './presets.js?v=21';
function formatTtlBadge(minutes) {
 if (minutes === -1)
  return 'On Logout';
 if (!minutes)
  return 'Off';
 if (minutes < 60)
  return `${minutes}m`;
 return `${Math.round(minutes / 60)}h`;
}
function makeButton(className, label, onClick, attrs = {}) {
 const btn = document.createElement('button');
 btn.type = 'button';
 btn.className = className;
 btn.textContent = label;
 for (const [k, v] of Object.entries(attrs))
  btn.setAttribute(k, String(v));
 if (onClick)
  btn.addEventListener('click', onClick);
 return btn;
}
export function renderShelfInteractive(container, state, {onChange, showToast, compact = false} = {}) {
 if (!container)
  return;
 container.textContent = '';
 const root = document.createElement('div');
 root.className = `ext-preview ext-preview-shelf${compact ? ' is-compact' : ''}`;
 const header = document.createElement('div');
 header.className = 'ext-preview-head';
 const titleWrap = document.createElement('div');
 titleWrap.className = 'ext-preview-title-wrap';
 const title = document.createElement('strong');
 title.textContent = 'Nomon Shelf';
 const badge = document.createElement('span');
 badge.className = 'ext-preview-badge';
 badge.textContent = `TTL: ${formatTtlBadge(state.shelfTtlMinutes)}`;
 titleWrap.append(title, badge);
 const ttlGroup = document.createElement('div');
 ttlGroup.className = 'shelf-ttl-group';
 ttlGroup.setAttribute('role', 'group');
 ttlGroup.setAttribute('aria-label', 'Optional auto-expire TTL');
 for (const opt of SHELF_TTL_OPTIONS) {
  const active = state.shelfTtlMinutes === opt.minutes;
  const btn = makeButton(
   `shelf-ttl-btn${active ? ' is-active' : ''}`,
   opt.label,
   event => {
    event.stopPropagation();
    state.shelfTtlMinutes = opt.minutes;
    showToast?.(opt.minutes === 0
     ? 'Shelf auto-expire TTL disabled (default)'
     : (opt.minutes === -1
      ? 'Shelf TTL preview: unpinned items clear on logout'
      : `Shelf TTL preview: unpinned items expire in ${opt.label}`));
    onChange?.();
   },
   {'aria-pressed': active}
  );
  ttlGroup.appendChild(btn);
 }
 header.append(titleWrap, ttlGroup);
 root.appendChild(header);
 const grid = document.createElement('div');
 grid.className = 'shelf-slot-grid';
 grid.setAttribute('role', 'list');
 grid.setAttribute('aria-label', 'Shelf staging slots');
 for (const slot of state.shelfSlots) {
  const selected = state.shelfSelectedId === slot.id;
  const item = document.createElement('button');
  item.type = 'button';
  item.setAttribute('role', 'listitem');
  item.className = `shelf-slot${selected ? ' is-selected' : ''}${slot.kind === 'empty' ? ' is-empty' : ''}${slot.pinned ? ' is-pinned' : ''}`;
  item.setAttribute('aria-pressed', String(selected));
  item.setAttribute('aria-label', `${slot.label}${slot.pinned ? ', pinned' : ''}`);
  const top = document.createElement('span');
  top.className = 'shelf-slot-top';
  const kindTag = document.createElement('span');
  kindTag.className = 'shelf-slot-kind';
  kindTag.textContent = slot.kind === 'empty' ? 'SLOT' : slot.kind.toUpperCase();
  top.appendChild(kindTag);
  if (slot.pinned) {
   const pin = document.createElement('span');
   pin.className = 'shelf-pin-dot';
   pin.textContent = 'Pinned';
   top.appendChild(pin);
  } else if (slot.kind !== 'empty' && state.shelfTtlMinutes !== 0) {
   const ttl = document.createElement('span');
   ttl.className = 'shelf-ttl-pill';
   ttl.textContent = formatTtlBadge(state.shelfTtlMinutes);
   top.appendChild(ttl);
  }
  const name = document.createElement('span');
  name.className = 'shelf-slot-name';
  name.textContent = slot.label;
  const meta = document.createElement('span');
  meta.className = 'shelf-slot-meta';
  meta.textContent = slot.transformed ? 'Compressed copy ready' : slot.detail;
  item.append(top, name, meta);
  item.addEventListener('click', event => {
   event.stopPropagation();
   if (slot.kind === 'empty') {
    slot.kind = 'file';
    slot.label = 'draft.md';
    slot.detail = 'Text · 84 KB';
    slot.pinned = false;
    slot.transformed = false;
    showToast?.('Staged draft.md in slot 5');
   }
   state.shelfSelectedId = slot.id;
   onChange?.();
  });
  grid.appendChild(item);
 }
 root.appendChild(grid);
 const activeSlot = state.shelfSlots.find(s => s.id === state.shelfSelectedId) || state.shelfSlots[0];
 const actions = document.createElement('div');
 actions.className = 'ext-preview-actions';
 const pinBtn = makeButton(
  `ext-action-btn${activeSlot.pinned ? ' is-active' : ''}`,
  activeSlot.pinned ? 'Unpin' : 'Pin item',
  event => {
   event.stopPropagation();
   if (activeSlot.kind === 'empty') {
    showToast?.('Select a staged item to pin');
    return;
   }
   activeSlot.pinned = !activeSlot.pinned;
   showToast?.(activeSlot.pinned
    ? `Pinned ${activeSlot.label} (exempt from TTL)`
    : `Unpinned ${activeSlot.label}`);
   onChange?.();
  },
  {'aria-pressed': activeSlot.pinned}
 );
 const transformBtn = makeButton(
  'ext-action-btn is-primary',
  'Drop & Transform',
  event => {
   event.stopPropagation();
   if (activeSlot.kind === 'empty') {
    showToast?.('Stage an item first to run Drop & Transform');
    return;
   }
   activeSlot.transformed = !activeSlot.transformed;
   showToast?.(activeSlot.transformed
    ? `Shelf ↔ File: ${activeSlot.label} transformed and returned to Shelf`
    : `Reset ${activeSlot.label} preview`);
   onChange?.();
  }
 );
 const note = document.createElement('span');
 note.className = 'ext-preview-note';
 note.textContent = compact ? 'Local staging · TTL Off by default' : 'Drag out to copy or send to Nomon File over local D-Bus';
 actions.append(pinBtn, transformBtn, note);
 root.appendChild(actions);
 container.appendChild(root);
}
export function renderSalahInteractive(container, state, {onChange, showToast, compact = false} = {}) {
 if (!container)
  return;
 container.textContent = '';
 const root = document.createElement('div');
 root.className = `ext-preview ext-preview-salah${compact ? ' is-compact' : ''}`;
 const header = document.createElement('div');
 header.className = 'ext-preview-head';
 const titleWrap = document.createElement('div');
 titleWrap.className = 'ext-preview-title-wrap';
 const title = document.createElement('strong');
 title.textContent = 'Nomon Salah';
 const activeCity = SALAH_CITIES.find(c => c.id === state.salahCityId) || SALAH_CITIES[0];
 const sub = document.createElement('span');
 sub.className = 'ext-preview-note';
 sub.textContent = `${activeCity.name} · 140 offline city presets`;
 titleWrap.append(title, sub);
 const rightStatus = document.createElement('div');
 rightStatus.className = 'salah-status-wrap';
 const countdown = document.createElement('span');
 countdown.className = 'salah-countdown';
 const selectedPrayer = SALAH_SCHEDULE.find(p => p.id === state.salahSelectedId) || SALAH_SCHEDULE[2];
 countdown.textContent = state.salahMuted ? `${selectedPrayer.name} active` : `Next: ${selectedPrayer.name} in 01:14`;
 rightStatus.appendChild(countdown);
 if (state.salahMuted) {
  const mutedBadge = document.createElement('span');
  mutedBadge.className = 'salah-muted-badge';
  mutedBadge.textContent = 'Muted';
  rightStatus.appendChild(mutedBadge);
 }
 header.append(titleWrap, rightStatus);
 root.appendChild(header);
 const cityBar = document.createElement('div');
 cityBar.className = 'salah-city-bar';
 const cityInput = document.createElement('input');
 cityInput.type = 'search';
 cityInput.className = 'salah-city-input';
 cityInput.value = state.salahCityQuery || '';
 cityInput.placeholder = 'Search 140 offline city presets…';
 cityInput.setAttribute('aria-label', 'Search 140 offline city presets');
 const cityList = document.createElement('div');
 cityList.className = 'salah-city-list';
 cityList.setAttribute('role', 'group');
 cityList.setAttribute('aria-label', 'Offline city presets');
 const renderCities = () => {
  cityList.textContent = '';
  const q = (state.salahCityQuery || '').trim().toLowerCase();
  const matches = SALAH_CITIES.filter(c => !q || `${c.name} ${c.region}`.toLowerCase().includes(q));
  if (matches.length === 0) {
   const empty = document.createElement('span');
   empty.className = 'ext-preview-note';
   empty.textContent = 'No matching sample city';
   cityList.appendChild(empty);
   return;
  }
  for (const city of matches) {
   const isCurrentCity = city.id === activeCity.id;
   const btn = makeButton(
    `salah-city-chip${isCurrentCity ? ' is-active' : ''}`,
    city.name,
    event => {
     event.stopPropagation();
     state.salahCityId = city.id;
     showToast?.(`City preset: ${city.name} (offline)`);
     onChange?.();
    },
    {'aria-pressed': isCurrentCity}
   );
   cityList.appendChild(btn);
  }
 };
 cityInput.addEventListener('click', event => event.stopPropagation());
 cityInput.addEventListener('input', event => {
  event.stopPropagation();
  state.salahCityQuery = cityInput.value;
  renderCities();
 });
 renderCities();
 cityBar.append(cityInput, cityList);
 root.appendChild(cityBar);
 const schedule = document.createElement('div');
 schedule.className = 'salah-grid';
 schedule.setAttribute('role', 'list');
 schedule.setAttribute('aria-label', 'Offline prayer schedule');
 SALAH_SCHEDULE.forEach((prayer, idx) => {
  const isCurrent = prayer.id === state.salahSelectedId;
  const pTimeText = activeCity.times?.[idx] || prayer.time;
  const card = document.createElement('button');
  card.type = 'button';
  card.setAttribute('role', 'listitem');
  card.className = `salah-slot${isCurrent ? ' is-current' : ''}`;
  card.setAttribute('aria-pressed', String(isCurrent));
  const pName = document.createElement('span');
  pName.className = 'salah-slot-name';
  pName.textContent = prayer.name;
  const pTime = document.createElement('span');
  pTime.className = 'salah-slot-time';
  pTime.textContent = pTimeText;
  card.append(pName, pTime);
  card.addEventListener('click', event => {
   event.stopPropagation();
   state.salahSelectedId = prayer.id;
   showToast?.(`Selected ${prayer.name} (${pTimeText})`);
   onChange?.();
  });
  schedule.appendChild(card);
 });
 root.appendChild(schedule);
 const actions = document.createElement('div');
 actions.className = 'ext-preview-actions';
 const silentBtn = makeButton(
  `ext-action-btn${state.salahSilentOptIn ? ' is-active' : ''}`,
  `Silent Prayer Mode: ${state.salahSilentOptIn ? 'On' : 'Off'}`,
  event => {
   event.stopPropagation();
   state.salahSilentOptIn = !state.salahSilentOptIn;
   state.salahMuted = state.salahSilentOptIn;
   showToast?.(state.salahSilentOptIn
    ? 'Silent Prayer Mode preview active — output muted'
    : 'Silent Prayer Mode disabled — audio restored');
   onChange?.();
  },
  {'aria-pressed': state.salahSilentOptIn}
 );
 actions.appendChild(silentBtn);
 if (state.salahMuted) {
  const unmuteBtn = makeButton(
   'ext-action-btn is-primary',
   'Unmute Now',
   event => {
    event.stopPropagation();
    state.salahMuted = false;
    showToast?.('Output audio restored immediately');
    onChange?.();
   }
  );
  actions.appendChild(unmuteBtn);
 }
 const note = document.createElement('span');
 note.className = 'ext-preview-note';
 note.textContent = state.salahMuted ? 'Auto-restores after 15 min' : 'Opt-in · zero network calls';
 actions.appendChild(note);
 root.appendChild(actions);
 container.appendChild(root);
}
export function renderTouchpadInteractive(container, state, {onChange, showToast, compact = false} = {}) {
 if (!container)
  return;
 container.textContent = '';
 const root = document.createElement('div');
 root.className = `ext-preview ext-preview-touchpad${compact ? ' is-compact' : ''}`;
 const header = document.createElement('div');
 header.className = 'ext-preview-head';
 const titleWrap = document.createElement('div');
 titleWrap.className = 'ext-preview-title-wrap';
 const title = document.createElement('strong');
 title.textContent = 'Nomon Touchpad';
 const sub = document.createElement('span');
 sub.className = 'ext-preview-note';
 sub.textContent = 'Root-free Gesture mode';
 titleWrap.append(title, sub);
 const layoutSwitch = document.createElement('div');
 layoutSwitch.className = 'shelf-ttl-group';
 layoutSwitch.setAttribute('role', 'group');
 layoutSwitch.setAttribute('aria-label', 'Touchpad center grid layout');
 for (const layout of ['2x2', '2x3', '3x3']) {
  const active = state.touchpadLayout === layout;
  const btn = makeButton(
   `shelf-ttl-btn${active ? ' is-active' : ''}`,
   layout.replace('x', '×'),
   event => {
    event.stopPropagation();
    state.touchpadLayout = layout;
    showToast?.(`Touchpad center grid set to ${layout.replace('x', '×')}`);
    onChange?.();
   },
   {'aria-pressed': active}
  );
  layoutSwitch.appendChild(btn);
 }
 header.append(titleWrap, layoutSwitch);
 root.appendChild(header);
 const surface = document.createElement('div');
 surface.className = 'tp-surface';
 const makeEdge = edge => {
  const active = state.touchpadActiveZone === edge.id;
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `tp-edge tp-edge-${edge.id}${active ? ' is-active' : ''}`;
  el.textContent = edge.action;
  el.setAttribute('aria-pressed', String(active));
  el.setAttribute('aria-label', `${edge.label}: ${edge.action}`);
  const activate = () => {
   if (state.touchpadActiveZone === edge.id)
    return;
   state.touchpadActiveZone = edge.id;
   updateReadout();
   for (const btn of surface.querySelectorAll('[data-zone]')) {
    const match = btn.getAttribute('data-zone') === edge.id;
    btn.classList.toggle('is-active', match);
    btn.setAttribute('aria-pressed', String(match));
   }
  };
  el.setAttribute('data-zone', edge.id);
  el.addEventListener('pointerenter', activate);
  el.addEventListener('click', event => {
   event.stopPropagation();
   activate();
   showToast?.(`${edge.label}: ${edge.action}`);
  });
  return el;
 };
 const gridWrap = document.createElement('div');
 const count = state.touchpadLayout === '2x2' ? 4 : (state.touchpadLayout === '3x3' ? 9 : 6);
 gridWrap.className = `tp-center-grid is-${state.touchpadLayout}`;
 for (const tile of TOUCHPAD_GRID_ACTIONS.slice(0, count)) {
  const active = state.touchpadActiveZone === tile.id;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `tp-tile${active ? ' is-active' : ''}`;
  btn.textContent = tile.label;
  btn.setAttribute('aria-pressed', String(active));
  btn.setAttribute('data-zone', tile.id);
  const activate = () => {
   if (state.touchpadActiveZone === tile.id)
    return;
   state.touchpadActiveZone = tile.id;
   updateReadout();
   for (const node of surface.querySelectorAll('[data-zone]')) {
    const match = node.getAttribute('data-zone') === tile.id;
    node.classList.toggle('is-active', match);
    node.setAttribute('aria-pressed', String(match));
   }
  };
  btn.addEventListener('pointerenter', activate);
  btn.addEventListener('click', event => {
   event.stopPropagation();
   activate();
   showToast?.(`Tile action: ${tile.label}`);
  });
  gridWrap.appendChild(btn);
 }
 surface.append(
  makeEdge(TOUCHPAD_EDGES[2]), // top
  makeEdge(TOUCHPAD_EDGES[0]), // left
  gridWrap,
  makeEdge(TOUCHPAD_EDGES[1]), // right
  makeEdge(TOUCHPAD_EDGES[3])  // bottom
 );
 root.appendChild(surface);
 const readout = document.createElement('div');
 readout.className = 'ext-preview-actions tp-readout';
 const zoneLabel = document.createElement('strong');
 const zoneDesc = document.createElement('span');
 zoneDesc.className = 'ext-preview-note';
 function updateReadout() {
  const edge = TOUCHPAD_EDGES.find(e => e.id === state.touchpadActiveZone);
  if (edge) {
   zoneLabel.textContent = `${edge.label} → ${edge.action}`;
   zoneDesc.textContent = 'Continuous edge slider';
   return;
  }
  const tile = TOUCHPAD_GRID_ACTIONS.find(t => t.id === state.touchpadActiveZone) || TOUCHPAD_GRID_ACTIONS[0];
  zoneLabel.textContent = `Center tile → ${tile.label}`;
  zoneDesc.textContent = 'Optional read-only (0640) surface mode';
 }
 updateReadout();
 readout.append(zoneLabel, zoneDesc);
 root.appendChild(readout);
 container.appendChild(root);
}
export function renderCommandInteractive(container, state, {onChange, showToast, compact = false} = {}) {
 if (!container) return;
 container.textContent = '';
 const root = document.createElement('div');
 root.className = `ext-preview ext-preview-command${compact ? ' is-compact' : ''}`;
 const header = document.createElement('div');
 header.className = 'ext-preview-head';
 const titleWrap = document.createElement('div');
 titleWrap.className = 'ext-preview-title-wrap';
 const title = document.createElement('strong');
 title.textContent = 'Nomon Command';
 const badge = document.createElement('span');
 badge.className = 'ext-preview-badge';
 badge.textContent = 'Super + Space';
 titleWrap.append(title, badge);
 const filters = document.createElement('div');
 filters.className = 'shelf-ttl-group';
 filters.setAttribute('role', 'group');
 filters.setAttribute('aria-label', 'Command categories');
 const list = document.createElement('div');
 list.className = 'cmd-list';
 list.setAttribute('role', 'group');
 list.setAttribute('aria-label', 'Command palette results');
 const renderRows = () => {
  list.textContent = '';
  const q = (state.commandQuery || '').trim().toLowerCase();
  const cat = state.commandFilter || 'All';
  const items = COMMAND_PREVIEW_ITEMS.filter(it => (cat === 'All' || it.kind === cat) && (!q || `${it.title} ${it.meta} ${it.kind} ${it.query}`.toLowerCase().includes(q)));
  if (!items.length) {
   const empty = document.createElement('div');
   empty.className = 'ext-preview-note';
   empty.textContent = 'No matches. Try "24*15", "km", "editor", or "focus".';
   list.appendChild(empty);
   return;
  }
  for (const it of items) {
   const active = state.commandSelectedId === it.id;
   const row = document.createElement('button');
   row.type = 'button';
   row.className = `cmd-row${active ? ' is-selected' : ''}`;
   row.setAttribute('aria-pressed', String(active));
   const tag = document.createElement('span');
   tag.className = 'ext-preview-badge';
   tag.textContent = it.kind;
   const copy = document.createElement('span');
   copy.className = 'cmd-row-copy';
   const main = document.createElement('strong');
   main.textContent = it.title;
   const sub = document.createElement('small');
   sub.textContent = it.meta;
   copy.append(main, sub);
   row.append(tag, copy);
   row.addEventListener('click', e => {
    e.stopPropagation();
    state.commandSelectedId = it.id;
    showToast?.(`Command: ${it.title}`);
    renderRows();
   });
   list.appendChild(row);
  }
 };
 for (const cat of ['All', 'Calc', 'Units', 'App', 'Bridge']) {
  const active = (state.commandFilter || 'All') === cat;
  filters.appendChild(makeButton(`shelf-ttl-btn${active ? ' is-active' : ''}`, cat, e => {
   e.stopPropagation();
   state.commandFilter = cat;
   onChange?.();
  }, {'aria-pressed': active}));
 }
 header.append(titleWrap, filters);
 const input = document.createElement('input');
 input.type = 'search';
 input.className = 'cmd-search';
 input.value = state.commandQuery || '';
 input.placeholder = 'Search apps, windows, 24*15, 12 km to mi…';
 input.setAttribute('aria-label', 'Filter Nomon Command preview');
 input.addEventListener('input', () => {
  state.commandQuery = input.value;
  renderRows();
 });
 const footer = document.createElement('div');
 footer.className = 'ext-preview-actions';
 const note = document.createElement('span');
 note.className = 'ext-preview-note';
 note.textContent = 'Offline palette · apps, windows, math, units & D-Bus bridges';
 footer.appendChild(note);
 root.append(header, input, list, footer);
 renderRows();
 container.appendChild(root);
}
export function createExtensionPreviewsController({state, elements, showToast, render}) {
 const {commandStageHost, shelfStageHost, salahStageHost, touchpadStageHost} = elements;
 function renderStageOverlays() {
  if (state.scene === 'command' && commandStageHost) {
   renderCommandInteractive(commandStageHost, state, {
    onChange: () => renderStageOverlays(),
    showToast,
   });
  }
  if (state.scene === 'shelf' && shelfStageHost) {
   renderShelfInteractive(shelfStageHost, state, {
    onChange: () => renderStageOverlays(),
    showToast,
   });
  }
  if (state.scene === 'salah' && salahStageHost) {
   renderSalahInteractive(salahStageHost, state, {
    onChange: () => renderStageOverlays(),
    showToast,
   });
  }
  if (state.scene === 'touchpad' && touchpadStageHost) {
   renderTouchpadInteractive(touchpadStageHost, state, {
    onChange: () => renderStageOverlays(),
    showToast,
   });
  }
 }
 function bindEvents() {
  void render;
 }
 return {renderStageOverlays, bindEvents};
}
