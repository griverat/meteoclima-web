// static/js/meteosaki/teselas.js
// Lectura parcial de los datos para cortes verticales (los genera scripts/generar_cortes.py).
// Un archivo Zarr v3 por hora: al inicio trae el índice de posiciones y después las teselas de
// 16x16 puntos con todas las variables y niveles. Solo se piden las que toca el corte.
import { state, width, height } from './config.js';
import { descifrar } from './cripto.js';

const RAIZ = 'https://raw.githubusercontent.com/okasakibot/meteoclima-data1/main/current_model1/cortes';
const SIN_DATO = -32768;
const MAX_EN_MEMORIA = 600;   // ~30 KB por tesela
const HUECO_MAX = 2048;       // Teselas casi contiguas se piden en una sola descarga

let meta = null;              // Promesa: descripción del archivo, o null si no está publicado
const indices = new Map();    // hora -> promesa con el índice
const memoria = new Map();    // `${hora}_${tesela}` -> promesa de Int16Array

/** ¿Hay teselas publicadas para esta corrida? */
export function abrirTeselas() {
    meta ??= (async () => {
        const res = await fetch(`${RAIZ}/zarr.json`, { cache: 'no-cache' });
        if (!res.ok) return null;
        const z = await res.json(), a = z.attributes;
        const { chunk_shape: [, nv, nz, alto, ancho], index_location: donde } = z.codecs[0].configuration;
        // Las de otra corrida no sirven: el corte no coincidiría con el mapa
        if (String(a.corrida) !== String(state.fechaActual) || donde !== 'start' || alto !== ancho) return null;
        return {
            variables: a.variables, niveles: a.niveles, escala: a.escala, nv, nz, lado: alto,
            columnas: z.chunk_grid.configuration.chunk_shape[4] / ancho,
            filas: z.chunk_grid.configuration.chunk_shape[3] / alto,
        };
    })().catch(() => null);
    return meta;
}

/** Si algo falla se deja de usar en esta visita y los cortes vuelven a las capas completas. */
export function descartarTeselas(motivo) {
    console.warn('Cortes: se usan las capas completas.', motivo);
    meta = Promise.resolve(null);
    memoria.clear();
}

async function pedirRango(hora, desde, largo, prioridad) {
    const res = await fetch(`${RAIZ}/c/${hora}/0/0/0/0`, { headers: { Range: `bytes=${desde}-${desde + largo - 1}` }, priority: prioridad });
    if (res.status !== 206) {
        res.body?.cancel();
        throw new Error(`Respuesta ${res.status} al pedir una parte del archivo`);
    }
    const b = await res.arrayBuffer();
    if (b.byteLength !== largo) throw new Error('Descarga incompleta');
    return b;
}

/** Posiciones (desde, largo) de cada tesela en el archivo de esa hora. */
export function leerIndice(m, hora, prioridad = 'high') {
    if (!indices.has(hora)) {
        const n = m.filas * m.columnas;
        const p = pedirRango(hora, 0, n * 16 + 4, prioridad).then((b) => {
            const v = new DataView(b), pos = new Float64Array(n * 2);
            for (let i = 0; i < pos.length; i++) pos[i] = v.getUint32(i * 8, true) + v.getUint32(i * 8 + 4, true) * 2 ** 32;
            return pos;
        });
        p.catch(() => indices.delete(hora));
        indices.set(hora, p);
    }
    return indices.get(hora);
}

// Deshace, en orden inverso, los pasos con que se guardó: cifrado, gzip, bytes separados y diferencias
async function decodificar(bytes, m) {
    let b = bytes;
    try { b = await descifrar(bytes, state.cryptoKey); } catch { /* copia local de pruebas, sin cifrar */ }
    const flujo = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    const s = new Uint8Array(await new Response(flujo).arrayBuffer()), n = m.nv * m.nz * m.lado * m.lado;
    if (s.length !== 2 * n) throw new Error('Tesela con tamaño inesperado');
    const salida = new Int16Array(n);
    for (let i = 0, previo = 0; i < n; i++) salida[i] = previo = previo + (s[i] | s[n + i] << 8);
    return salida;
}

async function descargar(m, hora, faltan, prioridad) {
    const pos = await leerIndice(m, hora, prioridad);
    const orden = faltan.map((id) => ({ id, desde: pos[2 * id], largo: pos[2 * id + 1] })).sort((a, b) => a.desde - b.desde);
    const grupos = [];
    for (const t of orden) {
        const g = grupos.at(-1);
        if (g && t.desde - g.fin <= HUECO_MAX) { g.teselas.push(t); g.fin = t.desde + t.largo; }
        else grupos.push({ inicio: t.desde, fin: t.desde + t.largo, teselas: [t] });
    }
    const partes = await Promise.all(grupos.map(async (g) => {
        const b = await pedirRango(hora, g.inicio, g.fin - g.inicio, prioridad);
        return Promise.all(g.teselas.map(async (t) => [t.id, await decodificar(b.slice(t.desde - g.inicio, t.desde - g.inicio + t.largo), m)]));
    }));
    return new Map(partes.flat());
}

/** Teselas necesarias para interpolar en los puntos [[lat fraccional, lon fraccional], ...] de la grilla. */
export function teselasDe(m, puntos) {
    const ids = new Set();
    for (const [fy, fx] of puntos) {
        for (const y of [Math.floor(fy) - 1, Math.floor(fy) + 2]) {
            for (const x of [Math.floor(fx) - 1, Math.floor(fx) + 2]) {
                const j = Math.max(0, Math.min(height - 1, y)), i = Math.max(0, Math.min(width - 1, x));
                ids.add(Math.floor(j / m.lado) * m.columnas + Math.floor(i / m.lado));
            }
        }
    }
    return [...ids];
}

/**
 * Descarga las teselas de una hora y devuelve celda(variable, nivel) -> (columna, fila) -> valor,
 * en las unidades en que se publica cada variable.
 */
export async function leerTeselas(m, hora, ids, prioridad = 'auto') {
    const faltan = ids.filter((id) => !memoria.has(`${hora}_${id}`));
    if (faltan.length) {
        const lote = descargar(m, hora, faltan, prioridad);
        for (const id of faltan) {
            const clave = `${hora}_${id}`, p = lote.then((r) => r.get(id));
            p.catch(() => memoria.delete(clave));
            memoria.set(clave, p);
        }
    }
    const listas = new Map(await Promise.all(ids.map(async (id) => [id, await memoria.get(`${hora}_${id}`)])));
    for (const clave of memoria.keys()) {
        if (memoria.size <= MAX_EN_MEMORIA) break;
        memoria.delete(clave);
    }
    const { lado, columnas, nz } = m;
    return (variable, nivel) => {
        const iv = m.variables.indexOf(variable), k = m.niveles.indexOf(nivel);
        const base = (iv * nz + k) * lado * lado, escala = m.escala[iv][k];
        return (x, y) => {
            const t = listas.get(Math.floor(y / lado) * columnas + Math.floor(x / lado));
            const v = t[base + (y % lado) * lado + x % lado];
            return v === SIN_DATO ? NaN : v * escala;
        };
    };
}
