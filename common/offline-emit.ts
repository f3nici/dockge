/**
 * The answer a request gets when it is made with no connection to Dockge.
 * A translation key, shown by toastRes() like any other answer.
 */
export const OFFLINE_RESPONSE = Object.freeze({
    ok: false,
    msg: "connectionLostTryAgain",
    msgi18n: true,
});

/**
 * Answer a request at once when there is no connection to send it on.
 *
 * socket.io holds emits made while disconnected and sends them all on
 * reconnect, before the browser has signed back in. They then failed with
 * "not logged in" minutes later, or, for a save or deploy the user had
 * already pressed again, ran twice. Before the first connect they are still
 * held, since nothing on the page has been shown to the user yet.
 * @param args The emit's arguments, its callback (if any) last
 * @param connected Whether the socket is connected now
 * @param hasConnected Whether it has ever connected
 * @returns true when the request was answered and must not be sent
 */
export function answerIfOffline(args : unknown[], connected : boolean, hasConnected : boolean) : boolean {
    if (connected || !hasConnected) {
        return false;
    }

    const callback = args[args.length - 1];
    if (typeof callback === "function") {
        callback({ ...OFFLINE_RESPONSE });
    }

    return true;
}
