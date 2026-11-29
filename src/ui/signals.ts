/** Anything signals can be connected on (GObjects and the shell's JS objects). */
export interface Disconnectable {
    disconnect(id: number): void;
}

/**
 * Remembers signal connections so they can all be dropped at once. Connect
 * with the object's own (typed) connect() and hand the id over:
 *
 *     signals.add(display, display.connect('window-created', ...));
 */
export class SignalTracker {
    private _connections: Array<readonly [Disconnectable, number]> = [];

    add(obj: Disconnectable, id: number): void {
        this._connections.push([obj, id]);
    }

    disconnectAll(): void {
        for (const [obj, id] of this._connections) obj.disconnect(id);
        this._connections = [];
    }
}
