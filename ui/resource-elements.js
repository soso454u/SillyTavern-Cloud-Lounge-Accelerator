const labels = new Intl.NumberFormat('zh-CN');
export const number = value => value == null ? '当前环境不支持' : labels.format(value);
export const date = value => value == null ? '—' : new Date(value).toLocaleString();
export function size(value) {
    if (!Number.isFinite(value)) return '当前环境不支持';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
    return `${labels.format(unit ? Math.round(value * 100) / 100 : value)} ${units[unit]}`;
}

export function element(tag, content, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content != null) node.textContent = content;
    return node;
}
export function select(label, options = []) {
    const control = element('select', null, 'cla-resource-select');
    control.setAttribute('aria-label', label);
    for (const [value, name] of options) {
        const option = element('option', name);
        option.value = value;
        control.append(option);
    }
    return control;
}
export function selectField(control) {
    const field = element('span', null, 'cla-resource-select-field');
    field.append(control, icon('chevronDown'));
    return field;
}
export function button(label, action) {
    const node = element('button', label, 'cla-resource-button');
    node.type = 'button';
    if (action) node.addEventListener('click', action);
    return node;
}
export function iconButton(label, symbol, action) {
    const node = button('', action);
    node.title = label;
    node.setAttribute('aria-label', label);
    node.classList.add('cla-resource-icon-button');
    node.append(icon(symbol));
    return node;
}

export function pairs(values) {
    const list = element('dl', null, 'cla-resource-values');
    for (const [label, value] of values) list.append(element('dt', label), element('dd', value));
    return list;
}

export function check(label, checked = false) {
    const control = element('input');
    control.type = 'checkbox';
    control.setAttribute('aria-label', label);
    control.checked = checked;
    return control;
}

export function toolbar(...controls) {
    const bar = element('div', null, 'cla-resource-toolbar');
    bar.append(...controls);
    return bar;
}

export function note(text) { return element('p', text, 'cla-resource-note'); }

const ICONS = {
    sidebar: 'M3 4h18v16H3z M9 4v16',
    inspector: 'M3 4h18v16H3z M15 4v16',
    search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0z M14.5 14.5L21 21',
    grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    list: 'M4 5h2m4 0h10M4 12h2m4 0h10M4 19h2m4 0h10',
    select: 'M19 10v9H4V4h10m-6 7 4 4L21 5',
    refresh: 'M20 11a8 8 0 1 0-2 7 M20 4v7h-7',
    expand: 'M14 3h7v7 M21 3l-6 6 M10 21H3v-7 M3 21l6-6',
    back: 'M15 5l-7 7 7 7',
    file: 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6',
    copy: 'M9 9h12v12H9z M15 9V3H3v12h6',
    trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
    edit: 'M15 3l6 6 M4 14L15 3l6 6-11 11-7 1z',
    chevron: 'M9 5l7 7-7 7',
    chevronDown: 'M6 9l6 6 6-6',
    storage: 'M3 7l9-5 9 5-9 5z M3 12l9 5 9-5 M3 17l9 5 9-5',
    folder: 'M3 6h7l2 3h9v12H3z',
    characters: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 22v-4a8 6 0 0 1 16 0v4',
    worlds: 'M12 5C9 2 4 2 2 3v17c4-1 7 0 10 2 3-2 6-3 10-2V3c-4-1-7-1-10 2z M12 5v17',
    presets: 'M3 6h18 M3 12h18 M3 18h18 M8 3v6 M16 9v6 M9 15v6',
    chats: 'M3 3h18v14H9l-6 5z M7 8h10 M7 12h7',
    vectors: 'M3 6l9-5 9 5-9 5z M3 11l9 5 9-5 M3 16l9 5 9-5',
    images: 'M2 3h20v18H2z M2 17l6-6 5 5 4-4 5 5 M15 7h.01',
    backups: 'M3 6c0-6 18-6 18 0s-18 6-18 0v12c0 6 18 6 18 0V6 M3 12c0 6 18 6 18 0',
    cache: 'M8 4h8 M9 4v7l-6 9h18l-6-9V4 M7 15h10',
    memory: 'M1 12h5l3-9 6 18 3-9h5',
    close: 'M6 6l12 12 M6 18L18 6',
    transfer: 'M2 7h18l-5-5 M22 17H4l5 5',
    settings: 'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',
    other: 'M4 2h10l6 6v14H4z M14 2v6h6',
};
export function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'cla-ui-icon' })) svg.setAttribute(key, value);
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', ICONS[name] ?? ICONS.other);
    svg.append(path);
    return svg;
}
