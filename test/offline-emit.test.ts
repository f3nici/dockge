import { describe, it, expect, vi } from "vitest";
import { answerIfOffline, OFFLINE_RESPONSE } from "../common/offline-emit";

describe("answerIfOffline", () => {
    it("lets a request through while connected", () => {
        const callback = vi.fn();
        expect(answerIfOffline([ "web", callback ], true, true)).toBe(false);
        expect(callback).not.toHaveBeenCalled();
    });

    it("lets requests queue before the first connect", () => {
        const callback = vi.fn();
        expect(answerIfOffline([ callback ], false, false)).toBe(false);
        expect(callback).not.toHaveBeenCalled();
    });

    // Held by socket.io, a save pressed while offline was sent on reconnect,
    // possibly after the user had pressed it again
    it("answers at once with a plain message once the connection has dropped", () => {
        const callback = vi.fn();
        expect(answerIfOffline([ "web", "services: {}", "", false, callback ], false, true)).toBe(true);
        expect(callback).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith(OFFLINE_RESPONSE);
    });

    it("drops a request with no callback while offline", () => {
        expect(answerIfOffline([ "web" ], false, true)).toBe(true);
    });
});
