import { escapeAttribute, escapeText } from 'entities';

export function getButtonUrl(url: string | undefined, base?: string) {
    if (!url || url.startsWith('#')) {
        return;
    }
    const parsed = URL.parse(url, base);
    if (parsed && ['https:', 'http:', 'tg:'].includes(parsed.protocol)) {
        return parsed.href;
    }
}

export function renderButton(text: string, url?: string) {
    const label = escapeText(text);
    return url ? `<a href="${escapeAttribute(url)}">${label}</a>` : label;
}

export function renderButtonRow(buttons: string[]) {
    return buttons.length ? `<p>${buttons.join(' · ')}</p>` : '';
}
