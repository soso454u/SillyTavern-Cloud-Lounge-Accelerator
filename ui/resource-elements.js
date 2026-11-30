const labels = new Intl.NumberFormat('zh-CN');
export const number = value => value == null ? '当前环境不支持' : labels.format(value);
export const date = value => value == null ? '—' : new Date(value).toLocaleString();
export function size(value) {
    if (!Number.isFinite(value)) return '当前环境不支持';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
    return `${labels.format(unit ? Math.round(value * 100) / 100 : value)} ${units[unit]}`;
}

export function element(tag, content, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content != null) node.textContent = content;
    return node;
}
export function button(label, action) {
    const node = element('button', label, 'menu_button');
    node.type = 'button';
    node.addEventListener('click', action);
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
