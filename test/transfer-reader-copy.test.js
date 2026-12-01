import test from 'node:test';
import assert from 'node:assert/strict';
import { readerCopy } from '../utils/transfer-reader-stats.js';

test('reader copies every matching page in existing order, preserving full source formatting and UID', () => {
    const items = Array.from({ length: 63 }, (_, index) => ({ id: String(100 - index), value: {
        uid: 100 - index, content: `  第 ${index} 项\r\n\n<xml>\t${'长正文'.repeat(100)}</xml>  `,
        constant: index % 3 === 0, disable: index % 5 === 0,
    } }));
    const before = structuredClone(items);
    for (const filter of ['all', 'blue', 'green', 'disabled']) {
        const matches = items.filter(item => filter === 'all' || filter === 'disabled' ? filter === 'all' || item.value.disable
            : !item.value.disable && (filter === 'blue' ? item.value.constant : !item.value.constant));
        const copied = readerCopy(items, 'world', filter);
        assert.equal(copied.count, matches.length);
        assert.equal(copied.text, matches.map(item => item.value.content).join('\n\n'));
    }
    assert.deepEqual(items, before);
});

test('preset copy respects enabled status, empty bodies and runtime markers without invented text', () => {
    const items = [
        { enabled: true, value: { content: 'first\n  body' } },
        { enabled: false, value: { content: 'disabled' } },
        { enabled: true, value: { marker: true } },
        { enabled: true, value: { content: '\nlast\n' } },
    ];
    assert.deepEqual(readerCopy(items, 'prompt', 'enabled'), { count: 3, text: 'first\n  body\n\n\n\n\nlast\n' });
    assert.deepEqual(readerCopy([], 'world'), { count: 0, text: '' });
});
