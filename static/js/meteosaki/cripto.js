// static/js/meteosaki/cripto.js
// Formato de los archivos publicados: 12 bytes de IV + contenido AES-GCM.
export async function importAesKey(b64) {
    if (!b64) return null;
    const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    return crypto.subtle.importKey(
        "raw", raw, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
    );
}

export async function descifrar(buffer, key) {
    const iv = new Uint8Array(buffer, 0, 12);
    return crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, new Uint8Array(buffer, 12));
}
