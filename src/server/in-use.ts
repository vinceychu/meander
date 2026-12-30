/**
 * Is someone using this server right now? Serve mode (electron/serve-mode.cjs)
 * asks before it installs an update, so a restart never lands mid-lesson.
 * In use = a window or phone holds the notification stream, or a turn runs.
 * On globalThis for the same reason as turn-liveness.ts: Next compiles each
 * route as its own entry.
 */
import { anyTurnRunning } from "./turn-liveness.ts";

interface LhGlobal {
	__lhOpenWindows?: Set<object>;
}

function openWindows(): Set<object> {
	const g = globalThis as typeof globalThis & LhGlobal;
	return (g.__lhOpenWindows ??= new Set());
}

/** Count one open window until the returned function is called. */
export function trackOpenWindow(): () => void {
	const token = {};
	openWindows().add(token);
	return () => void openWindows().delete(token);
}

export function serverInUse(): boolean {
	return openWindows().size > 0 || anyTurnRunning();
}
