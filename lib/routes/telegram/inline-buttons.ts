import { escapeAttribute, escapeText } from 'entities';

function getTelegramActionUrl(url: URL) {
    const isResolve = url.host ? url.host === 'resolve' && !url.pathname : url.pathname === 'resolve';
    const username = url.searchParams.get('domain');
    if (!isResolve || url.username || url.password || !username || !/^\w{1,32}$/.test(username) || url.searchParams.size !== 2) {
        return;
    }

    // Keep the original query encoding when translating to the equivalent HTTPS link.
    const action = url.search
        .slice(1)
        .split('&')
        .find((parameter) => /^(?:start|text)(?:=|$)/.test(parameter));
    if (action) {
        return `https://t.me/${username}?${action}`;
    }
}

export function getButtonUrl(url: string | undefined, base?: string) {
    const destination = url?.trim();
    if (!destination || destination.startsWith('#')) {
        return;
    }
    const parsed = URL.parse(destination, base);
    if (parsed?.protocol === 'tg:') {
        return getTelegramActionUrl(parsed) ?? parsed.href;
    }
    if (parsed && ['https:', 'http:'].includes(parsed.protocol)) {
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
