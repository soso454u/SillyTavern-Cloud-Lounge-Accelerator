// Repair borrows the existing runtime. A failed cache operation must still
// restore independent tools. Disable or a newer repair revokes this lease.
export async function repairAccelerator({ cacheController, stop, resume, isCurrent }) {
    await stop();
    if (!isCurrent()) return;
    try {
        return await cacheController?.repair();
    } finally {
        if (isCurrent()) await resume();
    }
}
