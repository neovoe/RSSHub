import { load } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { Api, Rich } from 'teleproto';
import { BinaryReader } from 'teleproto/extensions/BinaryReader.js';
import { LAYER } from 'teleproto/tl';

import { config } from '@/config';
import cache from '@/utils/cache';

import { getButtonUrl } from '../inline-buttons';

export async function getRichContent(message: Api.Message): Promise<Api.RichMessage | undefined> {
    const content = message.richMessage;
    if (!(content instanceof Api.RichMessage) || !content.part) {
        return content instanceof Api.RichMessage ? content : undefined;
    }

    // Cache the wire representation so Telegram IDs and media references survive a round trip through Redis.
    const encoded = await cache.tryGet(
        `telegram:rich:${LAYER}:${message.chatId}:${message.id}:${message.editDate ?? message.date}`,
        async () => {
            await message.fetchRichMessage();
            const full = message.richMessage;
            return full instanceof Api.RichMessage && !full.part ? full.getBytes().toBase64() : undefined;
        },
        config.cache.routeExpire,
        false
    );
    const full = encoded && new BinaryReader(Buffer.from(encoded, 'base64')).tgReadObject();
    return full instanceof Api.RichMessage ? full : content;
}

export function getInlineActionUrl(type: Api.TypeInlineButtonType, postUrl: string) {
    if (type instanceof Api.InlineButtonTypeUrl) {
        return getButtonUrl(type.url) ?? postUrl;
    }
    if (type instanceof Api.InlineButtonTypeUserProfile) {
        return `tg://user?id=${type.userId}`;
    }
    if (!(type instanceof Api.InlineButtonTypeDisabled)) {
        return postUrl;
    }
}

function adaptRichNode(node: unknown, postUrl: string): unknown {
    if (Array.isArray(node)) {
        return node.map((child) => adaptRichNode(child, postUrl));
    }
    if (node instanceof Api.TextButton || node instanceof Api.PageButton) {
        // Login, Mini App and callback buttons need the context of the original post.
        const url = getInlineActionUrl(node.type, postUrl);
        const type = url ? new Api.InlineButtonTypeUrl({ url }) : new Api.InlineButtonTypeDisabled();
        const fields = { type, text: adaptRichNode(node.text, postUrl) as Api.TypeRichText, style: node.style };
        return node instanceof Api.TextButton ? new Api.TextButton(fields) : new Api.PageButton(fields);
    }
    if (node instanceof Api.TextPhone) {
        return Rich.link(node.text, `tel:${node.phone}`);
    }
    if (node instanceof Api.TextDate && node.text instanceof Api.TextEmpty) {
        return Rich.text(Temporal.Instant.fromEpochMilliseconds(node.date * 1000).toString());
    }
    if (node instanceof Api.PageBlockBlockquote && node.collapsed) {
        const quote = new Api.PageBlockBlockquote({
            text: adaptRichNode(node.text, postUrl) as Api.TypeRichText,
            caption: adaptRichNode(node.caption, postUrl) as Api.TypeRichText,
        });
        return new Api.PageBlockDetails({ title: Rich.text('Quotation'), blocks: [quote] });
    }
    if (node instanceof Api.PageBlockMap && node.geo instanceof Api.GeoPoint) {
        const { lat, long } = node.geo;
        const caption = node.caption instanceof Api.PageCaption ? node.caption : undefined;
        const location = Rich.link(`${lat}, ${long}`, `https://www.google.com/maps/search/?api=1&query=${lat}%2C${long}`);
        return new Api.PageBlockParagraph({ text: Rich.text(location, ' ', caption?.text ?? '', ' ', caption?.credit ?? '') });
    }
    if (node instanceof Api.PageBlockAudio && node.caption instanceof Api.PageCaption) {
        return new Api.PageBlockCollage({ items: [node], caption: adaptRichNode(node.caption, postUrl) as Api.PageCaption });
    }
    if (node && typeof node === 'object' && 'classType' in node && node.classType === 'constructor') {
        // Keep generated TL prototypes for the SDK renderer's instanceof checks.
        const fields = Object.entries(node).filter(([key]) => key !== 'originalArgs');
        return Object.assign(Object.create(Object.getPrototypeOf(node)), Object.fromEntries(fields.map(([key, child]) => [key, adaptRichNode(child, postUrl)])));
    }
    return node;
}

const titleBlockTags = new Set(['br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'footer', 'blockquote', 'li', 'tr', 'th', 'td', 'figcaption', 'summary']);
type TitleText = Record<'body' | 'figcaption' | 'summary', string[]>;

function collectTitleText(node: AnyNode, text: TitleText, section: keyof TitleText) {
    if (node.type === 'text') {
        text[section].push(node.data);
        return;
    }
    if (node.type === 'tag') {
        const { name, attribs } = node;
        if (name === 'button' || attribs.class === 'button' || attribs.class === 'buttons') {
            return;
        }
        if (name === 'figcaption' || name === 'summary') {
            section = name;
        }
        if (titleBlockTags.has(name)) {
            text[section].push('\n');
        }
    }
    if ('children' in node) {
        for (const child of node.children) {
            collectTitleText(child, text, section);
        }
    }
}

export function renderRichContent(content: Api.RichMessage, postUrl: string, showButtons: boolean, mediaUrl: (id: string) => string) {
    const blocks = adaptRichNode(content.blocks, postUrl) as Api.TypePageBlock[];
    const $ = load(Rich.toHtml(blocks), {}, false);
    // Read the text before adding media fallback links and download labels.
    const titleText: TitleText = { body: [], figcaption: [], summary: [] };
    collectTitleText($.root().get(0)!, titleText, 'body');
    const title = Object.values(titleText)
        .map((parts) => parts.join(''))
        .join('\n')
        .split('\n')
        .find((line) => line.trim());

    if (showButtons) {
        $('button').each((_, button) => {
            $(button).replaceWith($('<span>').text($(button).text()));
        });
        $('.buttons').each((_, row) => {
            $(row).children().slice(1).before(' · ');
        });
    } else {
        $('.buttons, a.button, button').remove();
    }
    $('div > figcaption').each((_, caption) => {
        const container = $(caption).parent();
        container.replaceWith($('<figure>').append(container.contents()));
    });

    $('a[href]').each((_, link) => {
        const $link = $(link);
        const href = $link.attr('href')!;
        if (!href.startsWith('#') && !getButtonUrl(href) && !['mailto:', 'tel:'].includes(URL.parse(href)?.protocol ?? '')) {
            $link.removeAttr('href');
        }
    });

    const photos = new Set(content.photos.filter((photo) => photo instanceof Api.Photo).map((photo) => photo.id.toString()));
    const documents = new Map(content.documents.filter((document) => document instanceof Api.Document).map((document) => [document.id.toString(), document]));
    $('[data-photo-id], [data-document-id]').each((_, element) => {
        const $element = $(element);
        const photoId = $element.attr('data-photo-id');
        const documentId = $element.attr('data-document-id');
        $element.removeAttr('data-photo-id data-document-id');
        const document = documentId ? documents.get(documentId) : undefined;
        const src = photoId && photos.has(photoId) ? mediaUrl(`photo-${photoId}`) : document ? mediaUrl(`document-${documentId}`) : undefined;
        if (!src) {
            $element.replaceWith($('<a>').attr('href', postUrl).text('View media in Telegram'));
        } else if (element.name === 'a') {
            const filename = document?.attributes.find((attribute) => attribute instanceof Api.DocumentAttributeFilename)?.fileName;
            $element.attr('href', src).text(filename || 'Download file');
        } else {
            $element.attr('src', src);
            if (element.name === 'img') {
                $element.attr('alt', '');
            } else {
                $element.attr({ controls: '', preload: 'metadata' });
                if (element.name === 'video' && document?.thumbs?.length) {
                    const poster = new URL(src);
                    poster.searchParams.set('thumb', '');
                    $element.attr('poster', poster.href);
                }
            }
        }
    });

    const html = $.html();
    return { title, html: content.rtl && html ? `<div dir="rtl">${html}</div>` : html };
}
