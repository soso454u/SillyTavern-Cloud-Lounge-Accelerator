import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';

export function settingsScope(user) {
    const handle = user?.profile?.handle;
    const root = user?.directories?.root;
    if (handle && root) return createHash('sha256').update(JSON.stringify([root, handle])).digest('hex');
}

export const gear = Array.from({ length: 256 }, (_, i) => createHash('sha256').update(String(i)).digest().readUInt32LE());
const MiB = 1024 * 1024;

// Also serialized into the early client. Resume at the last complete boundary,
// so neither end needs to keep an incomplete chunk between reads.
export function splitBytes(bytes, table, final, visit) {
    let start = 0, roll = 0;
    for (let i = 0; i < bytes.length; i++) {
        roll = (roll << 1) + table[bytes[i]];
        const length = i + 1 - start;
        if ((!final || i + 1 < bytes.length) && length < 262144 && (length < 16384 || (roll & 65535))) continue;
        visit(bytes.subarray(start, i + 1), start);
        start = i + 1;
    }
    return start;
}

export async function inspectSettings(body, res, split) {
    const hash = createHash('sha256');
    const chunks = [];
    for (let offset = 0; offset < body.length;) {
        if (offset) await setImmediate();
        if (res.destroyed) return;
        const bytes = body.subarray(offset, offset + MiB);
        const consumed = split ? splitBytes(bytes, gear, offset + bytes.length === body.length, (chunk, start) => {
            const key = createHash('sha256').update(chunk).digest('hex');
            chunks.push({ key, start: offset + start, length: chunk.length });
        }) : bytes.length;
        hash.update(bytes.subarray(0, consumed));
        offset += consumed;
    }
    return { digest: hash.digest('hex'), chunks };
}

// An untrusted hint can only select a position in the requesting browser's
// own Blob. Never install a client-supplied map in the account index.
function hintPositions(header) {
    if (typeof header !== 'string' || !header.length || header.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(header)) return;
    const bytes = Buffer.from(header, 'base64url');
    if (!bytes.length || bytes.length % 4) return;
    const positions = new Map();
    for (let i = 0; i < bytes.length; i += 4) positions.set(bytes.readUInt32BE(i), -2 - i / 4);
    return positions;
}

export function createDeltaIndex() {
    const plans = new Map();
    return {
        clear: () => plans.clear(),
        known(scope) {
            return Array.from(plans.get(scope)?.keys() ?? [], digest => digest.slice(0, 16));
        },
        encode(scope, base, { digest, chunks }, body, hints) {
            const versions = plans.get(scope) ?? new Map();
            const previous = versions.get(base);
            const last = Array.from(versions.keys()).at(-1);
            plans.delete(scope);
            if (plans.size >= 8) plans.delete(plans.keys().next().value);
            plans.set(scope, versions);
            const current = versions.get(digest) ?? new Map(chunks.map(c => [c.key, c.start]));
            versions.delete(digest);
            versions.set(digest, current);
            if (versions.size > 4) versions.delete(versions.keys().next().value);
            if (base === digest) return { mode: 'same', data: Buffer.from('[]') };
            if (base === 'new') return { miss: 'new' };
            const positions = previous ? null : hintPositions(hints);
            if (!previous && !positions) return { miss: last ? 'index-changed' : 'no-index' };
            const match = positions ? 'recovered' : last === base ? 'latest' : 'history';
            const runs = [], parts = [];
            let changed = 0;
            for (const { key, start, length } of chunks) {
                const offset = (previous ? previous.get(key) : positions.get(parseInt(key.slice(0, 8), 16))) ?? -1;
                if (offset === -1) {
                    changed += length;
                    if (changed > body.length * 0.8) return { miss: 'large-change', match: positions ? 'attempted' : match };
                    parts.push(body.subarray(start, start + length));
                }
                const lastRun = runs.at(-1);
                if (lastRun && (offset === -1 ? lastRun[0] === -1 : lastRun[0] >= 0 && lastRun[0] + lastRun[1] === offset)) lastRun[1] += length;
                else runs.push([offset, length]);
            }
            return { mode: 'delta', match, data: Buffer.concat([Buffer.from(JSON.stringify(runs) + '\n'), ...parts]) };
        },
    };
}
