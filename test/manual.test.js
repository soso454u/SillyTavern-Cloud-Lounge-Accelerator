import test from 'node:test';
import assert from 'node:assert/strict';
import { MANUAL } from '../ui/manual.js';
import { DEFAULT_SETTINGS } from '../settings.js';

test('the in-app manual covers every exposed preference and service-only controls', () => {
    const documented = new Set(MANUAL.flatMap(([, , keys]) => keys));
    const exposed = Object.keys(DEFAULT_SETTINGS).filter(key => key !== 'settingsVersion');
    assert.deepEqual(exposed.filter(key => !documented.has(key)), [], 'new controls need a discoverable manual section');
    assert.deepEqual([...documented].filter(key => !exposed.includes(key)), []);
    const text = MANUAL.map(([title, description]) => title + description).join('\n');
    for (const label of ['聊天保存上传压缩', 'HTTP Keep-Alive', '角色卡懒加载', '文件管理', '缓存清理', '内存诊断', '恢复之前状态']) assert.ok(text.includes(label), label);
    assert.doesNotMatch(text, /先这样用就好|名字换成了|宝宝/);
});
