import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';

export function settingsScope(user) {
    const handle = user?.profile?.handle;
    const root = user?.directories?.root;
    if (handle && root) return createHash('sha256').update(JSON.stringify([root, handle])).digest('hex');
}

// Content-defined boundaries resynchronize after inserts, moves and deletions.
// Only hashes and offsets survive a response, never uncompressed account data.
const gear = Uint32Array.from({ length: 256 }, (_, i) => createHash('sha256').update(String(i)).digest().readUInt32LE());
const MiB = 1024 * 1024;

export async function inspectSettings(body, res, split) {
    const hash = createHash('sha256');
    const chunks = [];
    let start = 0, roll = 0;
    for (let offset = 0; offset < body.length; offset += MiB) {
        if (offset) await setImmediate();
        if (res.destroyed) return;
        const end = Math.min(offset + MiB, body.length);
        hash.update(body.subarray(offset, end));
        if (!split) continue;
        for (let i = offset; i < end; i++) {
            roll = (roll << 1) + gear[body[i]];
            const length = i + 1 - start;
            if (i + 1 < body.length && length < 262144 && (length < 16384 || (roll & 65535))) continue;
            const key = createHash('sha256').update(body.subarray(start, i + 1)).digest('hex');
            chunks.push({ key, start, length });
            start = i + 1;
        }
    }
    return { digest: hash.digest('hex'), chunks };
}

export function createDeltaIndex() {
    const plans = new Map();
    return {
        clear: () => plans.clear(),
        encode(scope, base, { digest, chunks }, body) {
            const previous = plans.get(scope);
            plans.delete(scope);
            if (plans.size >= 8) plans.delete(plans.keys().next().value);
            plans.set(scope, { digest, offsets: new Map(chunks.map(c => [c.key, c.start])) });
            if (base === digest) return { mode: 'same', data: Buffer.from('[]') };
            if (base === 'new') return { miss: 'new' };
            if (!previous) return { miss: 'no-index' };
            if (previous.digest !== base) return { miss: 'index-changed' };
            const runs = [], parts = [];
            let changed = 0;
            for (const { key, start, length } of chunks) {
                const offset = previous.offsets.get(key) ?? -1;
                if (offset === -1) {
                    changed += length;
                    if (changed > body.length * 0.8) return { miss: 'large-change' };
                    parts.push(body.subarray(start, start + length));
                }
                const last = runs.at(-1);
                if (last && (offset === -1 ? last[0] === -1 : last[0] >= 0 && last[0] + last[1] === offset)) last[1] += length;
                else runs.push([offset, length]);
            }
            // A small line of copy/insert instructions followed by the literal bytes.
            return { mode: 'delta', data: Buffer.concat([Buffer.from(JSON.stringify(runs) + '\n'), ...parts]) };
        },
    };
}
