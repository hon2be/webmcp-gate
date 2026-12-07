type Handlers = {
    onopen: (() => void) | null;
    onmessage: ((event: { data: string }) => void) | null;
    onclose: ((event: { code: number }) => void) | null;
};

export function openPinnedTransport(port: number, pin: string) {
    if (!globalThis.WebTransport) throw new Error("This browser does not support WebTransport.");
    const hash = Uint8Array.from(pin.match(/../g)!, (byte) => parseInt(byte, 16));
    const session = new WebTransport(`https://127.0.0.1:${port}/bridge`, {
        serverCertificateHashes: [{ algorithm: "sha-256", value: hash }],
    });
    let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
    const handlers: Handlers = { onopen: null, onmessage: null, onclose: null };
    const socket = { ...handlers, readyState: 0,
        send(text: string) {
            void writer?.write(new TextEncoder().encode(text + "\n")).catch(() => socket.close());
        },
        close(code = 1000) {
            if (socket.readyState >= 2) return;
            socket.readyState = 2;
            session.close({ closeCode: code });
        },
    };
    const finish = (code: number) => {
        if (socket.readyState === 3) return;
        socket.readyState = 3;
        socket.onclose?.({ code });
    };
    void session.closed.then((result) => finish(result.closeCode ?? 1000), () => finish(1006));
    async function receive() {
        await session.ready;
        const stream = await session.createBidirectionalStream();
        writer = stream.writable.getWriter();
        if (socket.readyState !== 0) return;
        socket.readyState = 1;
        socket.onopen?.();
        const reader = stream.readable.getReader();
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let pending = "";
        while (socket.readyState === 1) {
            const { done, value } = await reader.read();
            if (done) break;
            pending += decoder.decode(value, { stream: true });
            let newline;
            while ((newline = pending.indexOf("\n")) >= 0) {
                if (newline > 20 * 1024 * 1024) throw new Error("Frame too large.");
                socket.onmessage?.({ data: pending.slice(0, newline) });
                pending = pending.slice(newline + 1);
            }
            if (pending.length > 20 * 1024 * 1024) throw new Error("Frame too large.");
        }
    }
    void receive().catch(() => { socket.close(); finish(1006); });
    return socket;
}
