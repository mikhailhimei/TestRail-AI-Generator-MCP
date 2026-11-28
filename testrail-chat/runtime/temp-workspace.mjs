import { rm } from 'node:fs/promises';

// Windows may keep a CLI workspace locked briefly after the CLI has exited.
// Cleanup must never replace the generated response or the original provider error.
export async function removeTemporaryWorkspace(directory, {
  remove = rm, log = console.error, schedule = setTimeout, attempt = 0
} = {}) {
  try {
    await remove(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return true;
  } catch (error) {
    const delays = [5000, 30000, 120000];
    const transient = ['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(error.code);
    if (transient && attempt < delays.length) {
      const timer = schedule(() => removeTemporaryWorkspace(directory, { remove, log, schedule, attempt: attempt + 1 }), delays[attempt]);
      timer?.unref?.();
    }
    log(`[MCP] Temporary workspace cleanup ${transient && attempt < delays.length ? 'deferred' : 'failed'}: ${error.code || 'unknown'}`);
    return false;
  }
}
