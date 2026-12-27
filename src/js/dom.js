// Small DOM helpers. User text is only ever set through text nodes or .value;
// `html` is reserved for the app's own constant SVG markup.

export const IS_MAC = /Mac/.test(navigator.platform);

/** Write a shortcut the way this platform does: "Ctrl+Z" becomes "⌘Z" on a Mac. */
export function keys(label) {
  return IS_MAC ? label.replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧') : label;
}

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'style') {
        for (const [prop, v] of Object.entries(value)) if (v != null) el.style.setProperty(prop, v);
      } else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
      else if (key === 'html') el.innerHTML = value;
      else if (key === 'value') el.value = value;
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, value);
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

const ICONS = {
  series: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="m7 2 5 5 5-5"/>',
  characters:
    '<circle cx="9" cy="8" r="4"/><path d="M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1"/><path d="M16 3.5a4 4 0 0 1 0 7.5"/><path d="M22 21v-1a6 6 0 0 0-4-5.7"/>',
  episodes:
    '<path d="M4 11h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 11 3.2 7.6a1 1 0 0 1 .7-1.2L17 3a1 1 0 0 1 1.2.7L19 7z"/><path d="m8.4 5.4 2.2 3.4"/><path d="m13.4 4.1 2.2 3.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  insert: '<path d="M4 4v7a4 4 0 0 0 4 4h12"/><path d="m15 10 5 5-5 5"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  notes: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  keyboard:
    '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  scene: '<path d="M3 5h18M3 12h18M3 19h12"/>',
  location: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v1"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  cloud: '<path d="M7 19a5 5 0 0 1-.9-9.92A6.5 6.5 0 0 1 18.6 9.5 4.75 4.75 0 0 1 17.5 19z"/>',
  cube: '<path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10"/>',
};

export function icon(name, size = 16) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return span;
}

export function iconButton(name, title, onclick, extraClass = '') {
  return h(
    'button',
    { class: `icon-btn ${extraClass}`.trim(), title, 'aria-label': title, type: 'button', onclick },
    icon(name, 15),
  );
}

// ------------------------------------------------------------ popup menu --

let openMenu = null;

export function closeMenu() {
  if (!openMenu) return;
  openMenu.el.remove();
  document.removeEventListener('pointerdown', openMenu.onDown, true);
  document.removeEventListener('keydown', openMenu.onKey, true);
  const { returnFocus } = openMenu;
  openMenu = null;
  returnFocus?.focus?.();
}

/** items: [{ label, action, color?, hint?, active? } | '-'] */
export function showMenu(anchor, items, { returnFocus } = {}) {
  closeMenu();
  const el = h(
    'div',
    { class: 'menu', role: 'menu' },
    items.map((item) =>
      item === '-'
        ? h('div', { class: 'menu-sep' })
        : h(
            'button',
            {
              class: `menu-item${item.active ? ' active' : ''}${item.danger ? ' danger' : ''}`,
              role: 'menuitem',
              type: 'button',
              onclick: () => {
                closeMenu();
                item.action();
              },
            },
            item.color ? h('span', { class: 'dot', style: { '--c': item.color } }) : null,
            h('span', { class: 'menu-label' }, item.label),
            item.hint ? h('span', { class: 'menu-hint' }, item.hint) : null,
          ),
    ),
  );
  document.body.append(el);

  const r = anchor.getBoundingClientRect();
  const mw = el.offsetWidth;
  const mh = el.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - mw - 8);
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${top}px`;

  const buttons = [...el.querySelectorAll('.menu-item')];
  (buttons.find((b) => b.classList.contains('active')) || buttons[0])?.focus();

  const onDown = (e) => {
    if (!el.contains(e.target)) closeMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? i + 1 : i - 1;
      buttons[(next + buttons.length) % buttons.length]?.focus();
    }
  };
  // pointerdown, not mousedown: Safari on iPad skips mouse events for taps on plain areas.
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  openMenu = { el, onDown, onKey, returnFocus };
}

// ------------------------------------------------------------------ toast --

let toastTimer = null;

export function dismissToast() {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
}

export function toast(message, action) {
  dismissToast();
  const el = h(
    'div',
    { class: 'toast', role: 'status' },
    h('span', null, message),
    action
      ? h(
          'button',
          {
            type: 'button',
            onclick: () => {
              el.remove();
              action.run();
            },
          },
          action.label,
        )
      : null,
  );
  document.body.append(el);
  toastTimer = setTimeout(() => el.remove(), 5000);
}

// ------------------------------------------------------------------ modal --

/** Returns a function that closes the dialog. onClose runs however it closes. */
export function showModal(title, body, { onClose } = {}) {
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  const overlay = h(
    'div',
    { class: 'overlay', onpointerdown: (e) => e.target === overlay && close() },
    h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', null, title), iconButton('x', 'Close', close)),
      body,
    ),
  );
  document.body.append(overlay);
  document.addEventListener('keydown', onKey, true);
  overlay.querySelector('.icon-btn')?.focus();
  return close;
}

export function isTextField(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') return !['button', 'checkbox', 'color', 'radio', 'submit'].includes(el.type);
  return false;
}
