// Corte vertical: trazo de la línea en el mapa, cálculo de los campos y dibujo en canvas.
import {
    state, limitesData, latInicio, latFin, lonInicio, lonFin, dx, dy, width, height, GOES_PATHS
} from './config.js';
import { map } from './mapa.js';
import { descargarCapa } from './datos.js';
import { abrirTeselas, descartarTeselas, leerIndice, leerTeselas, teselasDe } from './teselas.js';
import { formatForecastDate } from './interfaz.js';

const NIVELES = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100];
const NZ = NIVELES.length;
const P_BASE = 1000, P_TOPE = 100;
const LN_RANGO = Math.log(P_BASE / P_TOPE);
const FILAS = 130;            // Filas de la malla fina, uniformes en ln(p)
const MAX_PASO = 40;
const RADIO_TIERRA = 6371000;
const RAD = Math.PI / 180;
const $ = (id) => document.getElementById(id);

// ==========================================
// 1. TIPOS DE CORTE
// ==========================================
const FONDO = '#0f172a';
const TINTA = '#e2e8f0', TINTA_2 = '#94a3b8', REJILLA = 'rgba(148,163,184,0.16)';
const LINEA = '#f8fafc', ACENTO = '#facc15', TERRENO = '#4a3b30', TERRENO_BORDE = '#b08d6e';

// Divergente: azul (negativo) – gris neutro – rojo (positivo)
const AZULES = ['#24426b', '#2a5ea3', '#3b82d6', '#78aeea', '#b9d6f6'];
const ROJOS = ['#673436', '#9c3b3b', '#d2524d', '#ec8d84', '#f8c8c1'];
const NEUTRO = '#333b48';
const divergente = (limites) => ({
    cortes: [...limites.slice().reverse().map((v) => -v), ...limites],
    colores: [...AZULES.slice(0, limites.length).reverse(), NEUTRO, ...ROJOS.slice(0, limites.length)],
});

const NIVELES_OMEGA = [0.1, 0.2, 0.4, 0.8, 1.6, 3.2];
const NIVELES_THETA = [];
for (let k = 240; k <= 360; k += 4) NIVELES_THETA.push(k);
for (let k = 380; k <= 600; k += 20) NIVELES_THETA.push(k);

const ISO_THETA = { campo: 'theta', niveles: NIVELES_THETA, color: LINEA, ancho: 1, texto: 'θ (K)' };
const ISO_ASCENSO = { campo: 'w', niveles: NIVELES_OMEGA.map((v) => -v), color: ACENTO, ancho: 1.5, texto: 'Ascenso ω (Pa/s)' };

// El primero es el que se abre por defecto
const TIPOS = {
    plano: {
        nombre: 'Viento en el plano y ω', capas: ['u', 'v', 'w'], viento: 'estelas',
        relleno: { campo: 'ut', titulo: 'Viento en el plano (m/s): + hacia B, − hacia A', ...divergente([5, 10, 20, 30, 45]) },
        lineas: [ISO_ASCENSO],
        lectura: ['ut', 'w'],
    },
    hr: {
        nombre: 'Humedad relativa y ω', capas: ['r', 'w', 'u', 'v'], viento: 'barbas',
        relleno: {
            campo: 'r', titulo: 'Humedad relativa (%)', cortes: [10, 20, 30, 40, 50, 60, 70, 80, 90, 95],
            colores: ['#8a5a24', '#764f26', '#604529', '#4b3d30', NEUTRO, '#2f4a49', '#2b5f51', '#287a59', '#2f9a66', '#2f9fb0', '#5cc3e8'],
        },
        lineas: [ISO_ASCENSO, { campo: 'w', niveles: NIVELES_OMEGA, color: LINEA, ancho: 1, guion: [5, 4], texto: 'Descenso ω (Pa/s)' }],
        lectura: ['r', 'w'],
    },
    fgen: {
        nombre: 'Frontogénesis, θe y ω', capas: ['r', 'q', 'u', 'v', 'w'], viento: 'barbas',
        relleno: { campo: 'fgen', titulo: 'Frontogénesis (K/100 km/3 h)', ...divergente([0.25, 0.5, 1, 2, 4]) },
        lineas: [{ campo: 'thetae', niveles: NIVELES_THETA, color: LINEA, ancho: 1, texto: 'θe (K)' }, ISO_ASCENSO],
        lectura: ['fgen', 'thetae', 'w', 't'],
    },
    vp: {
        nombre: 'Vorticidad potencial y θ', capas: ['r', 'q', 'u', 'v'], viento: 'barbas',
        relleno: { campo: 'vp', titulo: 'Vorticidad potencial (UVP)', ...divergente([0.5, 1, 2, 4, 8]) },
        lineas: [ISO_THETA, { campo: 'vp', niveles: [-2, 2], color: ACENTO, ancho: 2.4, sinRotulo: true, texto: 'Tropopausa (±2 UVP)' }],
        lectura: ['vp', 'theta', 't'],
    },
    normal: {
        nombre: 'Viento perpendicular y θ', capas: ['u', 'v', 'r', 'q'], viento: 'barbas',
        relleno: { campo: 'un', titulo: 'Viento perpendicular (m/s): + entra en el corte, − sale', ...divergente([5, 10, 20, 30, 45]) },
        lineas: [ISO_THETA],
        lectura: ['un', 'theta', 't'],
    },
};

const LECTURAS = {
    r: ['HR', '%', 0], w: ['ω', 'Pa/s', 2], fgen: ['Frontog.', 'K/100 km/3 h', 2], thetae: ['θe', 'K', 1],
    theta: ['θ', 'K', 1], t: ['T', '°C', 1], vp: ['VP', 'UVP', 2], un: ['Perpend.', 'm/s', 1], ut: ['En plano', 'm/s', 1],
};

// ==========================================
// 2. ESTADO
// ==========================================
let tipo = Object.keys(TIPOS)[0];
let modoViento = {};          // tipo -> 'barbas' | 'estelas' | 'nada', si se cambió el que trae
let opacidad = 1;
let velocidad = 1;
let paso = 0;
let linea = null;             // { a, b, lats, lons, km, ex, ey, n, largo }
let muestras = new Map();     // `${capa}_${paso}` -> valores sobre la línea (la grilla completa puede salir de la RAM)
let presionSuelo = null;
let campos = null;            // Malla fina que está en pantalla
let turno = 0;
let reproduciendo = false;
let esperaReproduccion = null;
let fronteras = null;

const abierto = () => !$('modal-corte').classList.contains('hidden');
const vientoActual = () => modoViento[tipo] ?? TIPOS[tipo].viento;
const capasNecesarias = () => {
    const c = TIPOS[tipo].capas;
    return vientoActual() === 'estelas' && !c.includes('w') ? [...c, 'w'] : c;
};

// ==========================================
// 3. GEOMETRÍA Y MUESTREO
// ==========================================
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2));
const latDeMerc = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;

function distancia(lat1, lon1, lat2, lon2) {
    const s = Math.sin((lat2 - lat1) * RAD / 2) ** 2
        + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin((lon2 - lon1) * RAD / 2) ** 2;
    return 2 * RADIO_TIERRA * Math.asin(Math.sqrt(s));
}

// Puntos equidistantes sobre la misma recta que se ve en el mapa (recta en Mercator)
function construirLinea(a, b) {
    const M = 600, ya = mercY(a.lat), yb = mercY(b.lat);
    const en = (f) => [latDeMerc(ya + (yb - ya) * f), a.lng + (b.lng - a.lng) * f];
    const acum = new Float64Array(M + 1);
    for (let i = 1, prev = en(0); i <= M; i++) {
        const q = en(i / M);
        acum[i] = acum[i - 1] + distancia(prev[0], prev[1], q[0], q[1]);
        prev = q;
    }
    const largo = acum[M];
    const n = Math.max(80, Math.min(320, Math.round(largo / 14000))); // ~2 puntos por celda de 0.25°
    const l = { a, b, n, largo, lats: new Float64Array(n), lons: new Float64Array(n), km: new Float64Array(n), ex: new Float64Array(n), ey: new Float64Array(n) };
    for (let i = 0, j = 0; i < n; i++) {
        const d = largo * i / (n - 1);
        while (j < M - 1 && acum[j + 1] < d) j++;
        const f = (j + (d - acum[j]) / (acum[j + 1] - acum[j])) / M;
        [l.lats[i], l.lons[i]] = en(Math.min(1, f));
        l.km[i] = d / 1000;
        // Dirección A→B en metros
        const x = (b.lng - a.lng) * RAD, y = yb - ya, h = Math.hypot(x, y);
        l.ex[i] = x / h;
        l.ey[i] = y / h;
    }
    return l;
}

const valido = (v) => Number.isFinite(v) && Math.abs(v) < 1e19;
const cubica = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));

// celda(columna, fila) da el valor en un punto de la grilla
function interpolar(celda, lat, lon) {
    const fy = Math.max(0, Math.min(height - 1.0001, (lat - latInicio) / dy));
    const fx = Math.max(0, Math.min(width - 1.0001, (lon - lonInicio) / dx));
    const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const f = [0, 0, 0, 0];
    for (let j = -1; j <= 2; j++) {
        const y = Math.max(0, Math.min(height - 1, iy + j));
        const a = celda(Math.max(0, ix - 1), y), b = celda(ix, y), c = celda(ix + 1, y), d = celda(Math.min(width - 1, ix + 2), y);
        if (!(valido(a) && valido(b) && valido(c) && valido(d))) return NaN;
        f[j + 1] = cubica(a, b, c, d, tx);
    }
    return cubica(f[0], f[1], f[2], f[3], ty);
}

// Derivadas horizontales: además del punto se toman valores a ±0.5° y ±1° en cada dirección.
// La HR se publica redondeada (1 % abajo, 2 % arriba de 300 hPa) y la temperatura sale de ella: con
// una diferencia más corta, ese redondeo pesa tanto como la frontogénesis real en aire seco.
const VECINOS = [[0, 0], [0, 0.5], [0, -0.5], [0.5, 0], [-0.5, 0], [0, 1], [0, -1], [1, 0], [-1, 0]]; // [lat, lon]
const METROS_GRADO = RAD * RADIO_TIERRA;

const deGrilla = (arr) => (x, y) => arr[y * width + x];

// Valores de una variable y nivel sobre la línea (y sus vecinos, para las derivadas)
function sobreLaLinea(celda, l, k, salida) {
    salida.forEach((s, m) => {
        const [ny, nx] = VECINOS[m];
        for (let i = 0; i < l.n; i++) s[k * l.n + i] = interpolar(celda, l.lats[i] + ny, l.lons[i] + nx);
    });
}
const vacias = (capa, l) => VECINOS.slice(0, capa === 'w' ? 1 : VECINOS.length).map(() => new Float32Array(NZ * l.n).fill(NaN));

// Camino rápido: solo las teselas que toca el corte, con todas las variables a la vez (~0.1 MB por hora)
async function muestrearTeselas(t, prioridad) {
    return false; // Desactivado temporalmente (sin cortes/ publicado)
    /* const m = await abrirTeselas();
    if (!m) return false;
    const l = linea, destino = muestras;
    try {
        l.teselas ??= teselasDe(m, Array.from(l.lats, (lat, i) => VECINOS.map(([ny, nx]) => [
            Math.max(0, Math.min(height - 1.0001, (lat + ny - latInicio) / dy)),
            Math.max(0, Math.min(width - 1.0001, (l.lons[i] + nx - lonInicio) / dx)),
        ])).flat());
        const celda = await leerTeselas(m, t, l.teselas, prioridad);
        for (const capa of m.variables) {
            const salida = vacias(capa, l);
            NIVELES.forEach((p, k) => sobreLaLinea(celda(capa, p), l, k, salida)); // q ya se publica en g/kg
            destino.set(`${capa}_${t}`, salida);
        }
        return true;
    } catch (e) {
        descartarTeselas(e);
        return false;
    } */
}

async function muestrear(capa, t, prioridad, alAvanzar) {
    const clave = `${capa}_${t}`;
    if (muestras.has(clave)) return muestras.get(clave);
    const l = linea, destino = muestras;
    const salida = vacias(capa, l);
    let faltan = 0;
    await Promise.all(NIVELES.map(async (_, k) => {
        const arr = await descargarCapa(capa, t, k, prioridad);
        alAvanzar?.();
        if (!arr) { faltan++; return; }
        sobreLaLinea(deGrilla(arr), l, k, salida);
    }));
    if (faltan === NZ) return null;
    if (!faltan) destino.set(clave, salida); // Si algo falló se vuelve a intentar la próxima vez
    return salida;
}

const pasoListo = (t) => presionSuelo && capasNecesarias().every((c) => muestras.has(`${c}_${t}`));

// Va primero y con prioridad: sin él, el relleno se vería dentro de las montañas
async function cargarTerreno(l, t) {
    if (presionSuelo) return;
    const suelo = await descargarCapa('z', t, null, 'high');
    if (!suelo || l !== linea || presionSuelo) return;
    presionSuelo = Float32Array.from(l.lats, (lat, i) => {
        const p = interpolar(deGrilla(suelo), lat, l.lons[i]);
        return valido(p) ? Math.max(P_TOPE, Math.min(P_BASE, p)) : P_BASE;
    });
}

// alAvanzar(listas, total): progreso. alLlegar(datos): cada vez que se completa una variable.
async function cargarPaso(t, prioridad = 'auto', { alAvanzar, alLlegar } = {}) {
    const l = linea;
    const capas = capasNecesarias(), parcial = {};
    let listas = 0;
    if (!capas.every((c) => muestras.has(`${c}_${t}`))) await muestrearTeselas(t, prioridad);
    if (l !== linea) return null;
    const [, ...datos] = await Promise.all([
        cargarTerreno(l, t),
        ...capas.map(async (c) => {
            const yaEstaba = muestras.has(`${c}_${t}`);
            if (yaEstaba) listas += NZ;
            const d = await muestrear(c, t, prioridad, () => alAvanzar?.(++listas, capas.length * NZ));
            if (d) { await cargarTerreno(l, t); if (l === linea) { parcial[c] = d; if (!yaEstaba) alLlegar?.(parcial); } }
            return d;
        }),
    ]);
    if (l !== linea) return null;
    if (datos.some((d) => !d)) return null;
    return Object.fromEntries(capas.map((c, i) => [c, datos[i]]));
}

// ==========================================
// 4. CAMPOS DERIVADOS
// ==========================================
// Presión de vapor de saturación en Pa (IFS: agua, hielo y mezcla entre −23 y 0 °C)
function esat(T) {
    const agua = 611.21 * Math.exp(17.502 * (T - 273.16) / (T - 32.19));
    const hielo = 611.21 * Math.exp(22.587 * (T - 273.16) / (T + 0.7));
    const a = T >= 273.16 ? 1 : T <= 250.16 ? 0 : ((T - 250.16) / 23) ** 2;
    return a * agua + (1 - a) * hielo;
}
const ES_LN0 = Math.log(esat(165)), ES_LN1 = Math.log(esat(330)), ES_N = 3000;
let tablaT = null;
function temperaturaDeEsat(es) {
    if (!tablaT) {
        tablaT = new Float32Array(ES_N + 1);
        for (let i = 0, T = 165; i <= ES_N; i++) {
            const objetivo = ES_LN0 + (ES_LN1 - ES_LN0) * i / ES_N;
            while (T < 330 && Math.log(esat(T)) < objetivo) T += 0.01;
            tablaT[i] = T;
        }
    }
    const x = (Math.log(es) - ES_LN0) / (ES_LN1 - ES_LN0) * ES_N;
    if (!(x >= 0 && x < ES_N)) return NaN;
    const i = Math.floor(x);
    return tablaT[i] + (tablaT[i + 1] - tablaT[i]) * (x - i);
}

// La temperatura en altura no se publica: se despeja de la humedad específica (g/kg) y la relativa (%).
// En aire casi sin humedad el redondeo de la HR la vuelve inservible, y se deja sin dato.
const HR_MIN_TEMPERATURA = 1.5, HR_MIN_FRONTO = 4;
function temperatura(q, r, p) {
    const kg = q / 1000;
    if (!(r > HR_MIN_TEMPERATURA && kg > 0)) return NaN;
    return temperaturaDeEsat(kg * p * 100 / (0.622 + 0.378 * kg) / (r / 100));
}

function calcularCampos(d) {
    const l = linea, n = l.n, N = NZ * n;
    const nuevo = () => new Float32Array(N).fill(NaN);
    const c = {}; // Puede faltar alguna variable: se dibuja lo que ya llegó
    if (d.u && d.v) Object.assign(c, { u: d.u[0], v: d.v[0], ut: nuevo(), un: nuevo() });
    // En pantallas angostas hay menos píxeles por dato: se suaviza más para que las líneas no se amontonen
    const pasadas = Math.max(1, Math.min(8, Math.round(2.2 * n / Math.max(200, $('corte-grafico-container').clientWidth - 58) * 4)));
    const suave = (f, veces = pasadas) => { for (let i = 0; i < veces; i++) f = suavizar(f, n); return f; };
    if (d.w) c.w = suave(d.w[0]);
    if (d.r) c.r = d.r[0].map((v) => Math.max(0, Math.min(100, v)));

    for (let k = 0, o = 0; c.ut && k < NZ; k++) {
        for (let i = 0; i < n; i++, o++) {
            c.ut[o] = c.u[o] * l.ex[i] + c.v[o] * l.ey[i];
            c.un[o] = -c.u[o] * l.ey[i] + c.v[o] * l.ex[i]; // Positivo: se aleja de quien mira (A a la izquierda)
        }
    }
    if (d.q && d.r && c.u) {
        const th = d.q.map((q, s) => {
            const salida = new Float32Array(N);
            for (let k = 0, o = 0; k < NZ; k++) {
                const aTheta = (1000 / NIVELES[k]) ** 0.2857;
                for (let i = 0; i < n; i++, o++) salida[o] = temperatura(q[o], d.r[s][o], NIVELES[k]) * aTheta;
            }
            return salida;
        });
        c.theta = th[0];
        c.t = nuevo(); c.thetae = nuevo(); c.fgen = nuevo(); c.vp = nuevo();
        const dp = (f, k, i) => { // Derivada en presión (por Pa): centrada, o de un lado si falta un nivel
            const de = (a, b) => (f[b * n + i] - f[a * n + i]) / ((NIVELES[b] - NIVELES[a]) * 100);
            const k0 = Math.max(0, k - 1), k1 = Math.min(NZ - 1, k + 1), centrada = de(k0, k1);
            return !Number.isNaN(centrada) ? centrada : k0 < k && !Number.isNaN(f[k0 * n + i]) ? de(k0, k) : de(k, k1);
        };
        // Pendiente por mínimos cuadrados con los cuatro vecinos de cada eje, suavizada antes de multiplicar
        const ddx = (f) => suave(nuevo().map((_, o) => (0.5 * (f[1][o] - f[2][o]) + f[5][o] - f[6][o]) / (2.5 * METROS_GRADO * Math.cos(l.lats[o % n] * RAD))));
        const ddy = (f) => suave(nuevo().map((_, o) => (0.5 * (f[3][o] - f[4][o]) + f[7][o] - f[8][o]) / (2.5 * METROS_GRADO)));
        const Tx = ddx(th), Ty = ddy(th), Ux = ddx(d.u), Uy = ddy(d.u), Vx = ddx(d.v), Vy = ddy(d.v);
        for (let k = 0, o = 0; k < NZ; k++) {
            const p = NIVELES[k];
            for (let i = 0; i < n; i++, o++) {
                const T = th[0][o] / (1000 / p) ** 0.2857;
                c.t[o] = T - 273.15;
                // θe de Bolton (1980)
                const q = d.q[0][o] / 1000, w = q / (1 - q);
                const e = p * w / (0.622 + w);
                const TL = 2840 / (3.5 * Math.log(T) - Math.log(e) - 4.805) + 55;
                c.thetae[o] = T * (1000 / p) ** (0.2854 * (1 - 0.28 * w)) * Math.exp((3376 / TL - 2.54) * w * (1 + 0.81 * w));

                const tx = Tx[o], ty = Ty[o], ux = Ux[o], uy = Uy[o], vx = Vx[o], vy = Vy[o];
                // Frontogénesis de Petterssen: d|∇θ|/dt por el viento horizontal
                if (d.r[0][o] >= HR_MIN_FRONTO) c.fgen[o] = -(tx * tx * ux + ty * ty * vy + tx * ty * (vx + uy)) / Math.max(1e-9, Math.hypot(tx, ty)) * 1e5 * 10800;
                // Vorticidad potencial de Ertel en coordenadas de presión
                const f = 2 * 7.2921e-5 * Math.sin(l.lats[i] * RAD);
                const zeta = vx - uy + c.u[o] * Math.tan(l.lats[i] * RAD) / RADIO_TIERRA;
                c.vp[o] = -9.80665 * ((f + zeta) * dp(th[0], k, i) - dp(c.v, k, i) * tx + dp(c.u, k, i) * ty) * 1e6;
            }
        }
        for (const nombre of ['fgen', 'vp', 'theta', 'thetae']) c[nombre] = suave(c[nombre], pasadas + 1);
    }
    return Object.fromEntries(Object.entries(c).map(([nombre, f]) => [nombre, aMallaFina(f, n)]));
}

function suavizar(f, n) {
    return f.map((v, o) => {
        const i = o % n;
        if (i === 0 || i === n - 1 || Number.isNaN(f[o - 1] + f[o + 1])) return v;
        return 0.25 * f[o - 1] + 0.5 * v + 0.25 * f[o + 1];
    });
}

// De los 12 niveles a filas uniformes en ln(p), con cúbica de Hermite. Fila 0 = 1000 hPa.
const ALTURAS = NIVELES.map((p) => Math.log(P_BASE / p) / LN_RANGO);
function aMallaFina(f, n) {
    const salida = new Float32Array(FILAS * n);
    for (let j = 0, k = 0; j < FILAS; j++) {
        const z = j / (FILAS - 1);
        while (k < NZ - 2 && ALTURAS[k + 1] < z) k++;
        const h = ALTURAS[k + 1] - ALTURAS[k], t = Math.max(0, Math.min(1, (z - ALTURAS[k]) / h)), t2 = t * t, t3 = t2 * t;
        for (let i = 0; i < n; i++) {
            const a = f[k * n + i], b = f[(k + 1) * n + i];
            const pend = (m) => {
                const m0 = Math.max(0, m - 1), m1 = Math.min(NZ - 1, m + 1);
                const s = (f[m1 * n + i] - f[m0 * n + i]) / (ALTURAS[m1] - ALTURAS[m0]);
                return Number.isNaN(s) ? (b - a) / h : s;
            };
            const v = a * (2 * t3 - 3 * t2 + 1) + b * (3 * t2 - 2 * t3) + h * (pend(k) * (t3 - 2 * t2 + t) + pend(k + 1) * (t3 - t2));
            salida[j * n + i] = Math.max(Math.min(a, b) - Math.abs(a - b) * 0.15, Math.min(Math.max(a, b) + Math.abs(a - b) * 0.15, v));
        }
    }
    return salida;
}

// Valor de un campo en fracciones x (A→B) y z (1000→100 hPa)
function leer(f, x, z) {
    const n = linea.n;
    const fx = Math.max(0, Math.min(n - 1.001, x * (n - 1))), fz = Math.max(0, Math.min(FILAS - 1.001, z * (FILAS - 1)));
    const i = Math.floor(fx), j = Math.floor(fz), a = fx - i, b = fz - j, o = j * n + i;
    return (f[o] * (1 - a) + f[o + 1] * a) * (1 - b) + (f[o + n] * (1 - a) + f[o + n + 1] * a) * b;
}
const alturaSuelo = (x) => {
    if (!presionSuelo) return 0;
    const fx = Math.max(0, Math.min(linea.n - 1.001, x * (linea.n - 1))), i = Math.floor(fx);
    return Math.log(P_BASE / (presionSuelo[i] + (presionSuelo[i + 1] - presionSuelo[i]) * (fx - i))) / LN_RANGO;
};

// ==========================================
// 5. ISOLÍNEAS (marching squares)
// ==========================================
function isolineas(f, n, nivel) {
    const union = new Map(); // arista -> aristas vecinas
    const punto = new Map();
    const unir = (a, b) => {
        for (const [p, q] of [[a, b], [b, a]]) {
            const v = union.get(p);
            if (v) v.push(q); else union.set(p, [q]);
        }
    };
    const horizontal = (i, j) => {
        const k = 2 * (j * n + i);
        if (!punto.has(k)) { const a = f[j * n + i], b = f[j * n + i + 1]; punto.set(k, [i + (nivel - a) / (b - a), j]); }
        return k;
    };
    const vertical = (i, j) => {
        const k = 2 * (j * n + i) + 1;
        if (!punto.has(k)) { const a = f[j * n + i], b = f[(j + 1) * n + i]; punto.set(k, [i, j + (nivel - a) / (b - a)]); }
        return k;
    };
    for (let j = 0; j < FILAS - 1; j++) {
        for (let i = 0; i < n - 1; i++) {
            const o = j * n + i, a = f[o], b = f[o + 1], c = f[o + n + 1], d = f[o + n];
            if (Number.isNaN(a + b + c + d)) continue;
            const caso = (a > nivel) | (b > nivel) << 1 | (c > nivel) << 2 | (d > nivel) << 3;
            if (caso === 0 || caso === 15) continue;
            const S = () => horizontal(i, j), N = () => horizontal(i, j + 1), O = () => vertical(i, j), E = () => vertical(i + 1, j);
            switch (caso) {
                case 1: case 14: unir(O(), S()); break;
                case 2: case 13: unir(S(), E()); break;
                case 3: case 12: unir(O(), E()); break;
                case 4: case 11: unir(E(), N()); break;
                case 6: case 9: unir(S(), N()); break;
                case 7: case 8: unir(O(), N()); break;
                default: { // Punto de silla
                    const alto = (a + b + c + d) / 4 > nivel;
                    if ((caso === 5) === alto) { unir(O(), N()); unir(S(), E()); } else { unir(O(), S()); unir(E(), N()); }
                }
            }
        }
    }
    const lineas = [], vistas = new Set();
    const seguir = (inicio) => {
        const l = [];
        for (let k = inicio; k !== undefined; k = union.get(k).find((q) => !vistas.has(q))) { vistas.add(k); l.push(punto.get(k)); }
        return l;
    };
    for (const [k, v] of union) if (v.length === 1 && !vistas.has(k)) lineas.push(seguir(k));
    for (const k of union.keys()) if (!vistas.has(k)) { const l = seguir(k); l.push(l[0]); lineas.push(l); }
    return lineas;
}

// ==========================================
// 6. DIBUJO
// ==========================================
let caja = null; // Área del gráfico en px CSS: { x, y, w, h, ancho, alto }

function medir() {
    const { clientWidth: ancho, clientHeight: alto } = $('corte-grafico-container');
    const pie = alto < 330 ? 48 : 74;
    return { x: 44, y: 12, w: ancho - 44 - 14, h: alto - 12 - 36 - pie, ancho, alto, pie };
}

function dibujar() {
    if (!campos || !abierto()) return;
    caja = medir();
    if (caja.w < 60 || caja.h < 60) return;
    const lienzo = $('corte-lienzo');
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    lienzo.width = caja.ancho * dpr;
    lienzo.height = caja.alto * dpr;
    const ctx = lienzo.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.fillStyle = FONDO;
    ctx.fillRect(0, 0, caja.ancho, caja.alto);

    const cfg = TIPOS[tipo];
    ctx.save();
    ctx.beginPath();
    ctx.rect(caja.x, caja.y, caja.w, caja.h);
    ctx.clip();
    if (campos[cfg.relleno.campo]) dibujarRelleno(ctx, campos[cfg.relleno.campo], cfg.relleno, dpr);
    dibujarRejilla(ctx);
    const ocupado = [];
    for (const iso of cfg.lineas) dibujarIsolineas(ctx, iso, ocupado);
    dibujarTerreno(ctx);
    if (vientoActual() === 'barbas' && campos.u) dibujarBarbas(ctx);
    ctx.restore();
    dibujarEjes(ctx);
    dibujarPie(ctx, cfg);
    iniciarEstelas();
}

let hayHuecos = false;
const aX = (x) => caja.x + x * caja.w;
const aY = (z) => caja.y + (1 - z) * caja.h;
const alturaDe = (p) => Math.log(P_BASE / p) / LN_RANGO;

function dibujarRelleno(ctx, f, { cortes, colores }, dpr) {
    const n = linea.n;
    const esc = Math.min(dpr, 2, Math.sqrt(1.2e6 / (caja.w * caja.h)));
    const W = Math.round(caja.w * esc), H = Math.round(caja.h * esc);
    const img = new ImageData(W, H), px = new Uint32Array(img.data.buffer);
    const abgr = colores.map((c) => { const v = parseInt(c.slice(1), 16); return (0xff000000 | (v & 255) << 16 | (v & 0xff00) | v >> 16) >>> 0; });
    const nc = cortes.length, paso = Math.round(8 * esc);
    hayHuecos = false;
    for (let y = 0; y < H; y++) {
        const fz = (1 - y / (H - 1)) * (FILAS - 1.001), j = Math.floor(fz), b = fz - j;
        for (let x = 0, o = y * W; x < W; x++, o++) {
            const fx = x / (W - 1) * (n - 1.001), i = fx | 0, a = fx - i, k = j * n + i;
            const v = (f[k] * (1 - a) + f[k + 1] * a) * (1 - b) + (f[k + n] * (1 - a) + f[k + n + 1] * a) * b;
            if (v !== v) { // Sin dato: rayado
                hayHuecos = true;
                if ((x + y) % paso < esc * 1.2) px[o] = 0xff694f47;
                continue;
            }
            let c = 0;
            while (c < nc && v >= cortes[c]) c++;
            px[o] = abgr[c];
        }
    }
    const tmp = document.createElement('canvas');
    tmp.width = W; tmp.height = H;
    tmp.getContext('2d').putImageData(img, 0, 0);
    ctx.globalAlpha = opacidad;
    ctx.drawImage(tmp, caja.x, caja.y, caja.w, caja.h);
    ctx.globalAlpha = 1;
}

const MARCAS_P = [1000, 850, 700, 500, 400, 300, 200, 150, 100];
function dibujarRejilla(ctx) {
    ctx.strokeStyle = REJILLA;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const p of MARCAS_P) { const y = Math.round(aY(alturaDe(p))) + 0.5; ctx.moveTo(caja.x, y); ctx.lineTo(caja.x + caja.w, y); }
    ctx.stroke();
}

function dibujarIsolineas(ctx, iso, ocupado) {
    const f = campos[iso.campo], n = linea.n;
    if (!f) return;
    ctx.font = '600 10px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const nivel of iso.niveles) {
        const rotulo = String(Math.abs(nivel) < 10 ? nivel.toString().replace('-', '−') : nivel);
        for (const l of isolineas(f, n, nivel)) {
            const pts = l.map(([i, j]) => [aX(i / (n - 1)), aY(j / (FILAS - 1))]);
            let largo = 0;
            for (let i = 1; i < pts.length; i++) largo += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
            if (largo < 24) continue; // Motas que solo ensucian
            const donde = iso.sinRotulo || largo < 110 ? null : lugarRotulo(pts, ocupado);
            ctx.save();
            if (donde) { // La línea se interrumpe bajo el rótulo
                const hueco = new Path2D();
                hueco.rect(0, 0, caja.ancho, caja.alto);
                hueco.arc(donde.x, donde.y, 5 + rotulo.length * 2.6, 0, 7);
                ctx.clip(hueco, 'evenodd');
            }
            const trazo = new Path2D();
            pts.forEach(([x, y], i) => (i ? trazo.lineTo(x, y) : trazo.moveTo(x, y)));
            ctx.strokeStyle = 'rgba(8,12,22,0.55)';
            ctx.lineWidth = iso.ancho + 1.6;
            ctx.stroke(trazo);
            ctx.setLineDash(iso.guion ?? []);
            ctx.strokeStyle = iso.color;
            ctx.lineWidth = iso.ancho;
            ctx.stroke(trazo);
            ctx.restore();
            if (donde) {
                ocupado.push(donde);
                ctx.save();
                ctx.translate(donde.x, donde.y);
                ctx.rotate(donde.ang);
                ctx.lineWidth = 3;
                ctx.strokeStyle = 'rgba(8,12,22,0.8)';
                ctx.strokeText(rotulo, 0, 0);
                ctx.fillStyle = iso.color;
                ctx.fillText(rotulo, 0, 0);
                ctx.restore();
            }
        }
    }
}

// Tramo más recto y horizontal, a la vista y lejos de otros rótulos
function lugarRotulo(pts, ocupado) {
    let mejor = null, menor = Infinity;
    const v = 6, salto = Math.max(1, Math.floor(pts.length / 60));
    for (let i = v; i < pts.length - v; i += salto) {
        const [x, y] = pts[i], [x0, y0] = pts[i - v], [x1, y1] = pts[i + v];
        if (x < caja.x + 20 || x > caja.x + caja.w - 20 || y < caja.y + 10 || y > aY(alturaSuelo((x - caja.x) / caja.w)) - 10) continue;
        if (ocupado.some((o) => Math.abs(o.x - x) < 40 && Math.abs(o.y - y) < 26)) continue;
        let ang = Math.atan2(y1 - y0, x1 - x0);
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
        const curva = Math.hypot((x0 + x1) / 2 - x, (y0 + y1) / 2 - y);
        const costo = Math.abs(ang) + curva * 0.3 + Math.abs((x - caja.x) / caja.w - 0.5) * 0.5;
        if (costo < menor) { menor = costo; mejor = { x, y, ang }; }
    }
    return mejor;
}

function dibujarTerreno(ctx) {
    if (!presionSuelo) return;
    ctx.beginPath();
    ctx.moveTo(caja.x, caja.y + caja.h + 2);
    for (let i = 0; i < linea.n; i++) ctx.lineTo(aX(i / (linea.n - 1)), aY(alturaDe(presionSuelo[i])));
    ctx.lineTo(caja.x + caja.w, caja.y + caja.h + 2);
    ctx.closePath();
    ctx.fillStyle = TERRENO;
    ctx.fill();
    ctx.strokeStyle = TERRENO_BORDE;
    ctx.lineWidth = 1.5;
    ctx.stroke();
}

function dibujarBarbas(ctx) {
    const columnas = Math.max(4, Math.floor(caja.w / 46));
    const trazo = new Path2D(), banderas = new Path2D();
    let yPrevia = Infinity;
    for (const p of NIVELES) {
        const z = alturaDe(p), y = aY(z);
        if (yPrevia - y < 20 || y < caja.y + 8 || y > caja.y + caja.h - 4) continue;
        yPrevia = y;
        for (let c = 0; c < columnas; c++) {
            const x = (c + 0.5) / columnas;
            if (z < alturaSuelo(x) + 0.01) continue;
            const u = leer(campos.u, x, z), v = leer(campos.v, x, z);
            const lat = linea.lats[Math.round(x * (linea.n - 1))];
            if (Number.isFinite(u + v)) barba(trazo, banderas, aX(x), y, u, v, lat < 0);
        }
    }
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(8,12,22,0.6)';
    ctx.lineWidth = 3;
    ctx.stroke(trazo);
    ctx.strokeStyle = ctx.fillStyle = TINTA;
    ctx.lineWidth = 1.2;
    ctx.stroke(trazo);
    ctx.fill(banderas);
    ctx.lineCap = 'butt';
}

// Barba en nudos (½ = 5, entera = 10, banderín = 50), con el norte arriba. En el sur las plumas van al otro lado.
function barba(trazo, banderas, x, y, u, v, sur) {
    const ms = Math.hypot(u, v);
    let kt = Math.round(ms * 1.94384 / 5) * 5;
    if (kt < 5) { trazo.moveTo(x + 2, y); trazo.arc(x, y, 2, 0, 7); return; }
    const ax = -u / ms, ay = v / ms;                       // Hacia donde viene el viento (y de pantalla hacia abajo)
    const lado = sur ? 1 : -1, bx = lado * v / ms, by = lado * u / ms;
    const L = 19;
    trazo.moveTo(x, y);
    trazo.lineTo(x + ax * L, y + ay * L);
    let d = L;
    const pluma = (largo, dd = d) => {
        trazo.moveTo(x + ax * dd, y + ay * dd);
        trazo.lineTo(x + ax * (dd + largo * 0.35) + bx * largo, y + ay * (dd + largo * 0.35) + by * largo);
    };
    for (; kt >= 50; kt -= 50, d -= 5) {
        const p = new Path2D(`M${x + ax * d} ${y + ay * d}L${x + ax * d + bx * 8} ${y + ay * d + by * 8}L${x + ax * (d - 4)} ${y + ay * (d - 4)}Z`);
        banderas.addPath(p);
        trazo.addPath(p);
    }
    for (; kt >= 10; kt -= 10, d -= 3) pluma(8);
    if (kt >= 5) pluma(4.5, d === L ? L - 3 : d);
}

const grados = (v, pos, neg) => `${Math.abs(v).toFixed(1)}°${v >= 0 ? pos : neg}`;
const coordenada = (lat, lon) => `${grados(lat, 'N', 'S')} ${grados(lon, 'E', 'O')}`;

function dibujarEjes(ctx) {
    ctx.font = '11px Inter, sans-serif';
    ctx.fillStyle = TINTA_2;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const p of MARCAS_P) ctx.fillText(p, caja.x - 6, aY(alturaDe(p)) + (p === P_TOPE ? 4 : 0));
    ctx.save();
    ctx.translate(9, caja.y + caja.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Presión (hPa)', 0, 0);
    ctx.restore();

    const base = caja.y + caja.h, marcas = Math.max(2, Math.floor(caja.w / 95));
    ctx.strokeStyle = 'rgba(148,163,184,0.5)';
    ctx.strokeRect(caja.x + 0.5, caja.y + 0.5, caja.w - 1, caja.h - 1);
    ctx.textBaseline = 'top';
    for (let m = 0; m <= marcas; m++) {
        const f = m / marcas, i = Math.round(f * (linea.n - 1)), x = aX(f);
        ctx.textAlign = m === 0 ? 'left' : m === marcas ? 'right' : 'center';
        ctx.beginPath(); ctx.moveTo(x, base); ctx.lineTo(x, base + 4); ctx.stroke();
        const sangria = m === 0 ? 16 : m === marcas ? -16 : 0;
        ctx.fillStyle = TINTA_2;
        ctx.fillText(grados(linea.lats[i], 'N', 'S'), x + sangria, base + 6);
        ctx.fillText(grados(linea.lons[i], 'E', 'O'), x + sangria, base + 19);
    }
    for (const [letra, x] of [['A', caja.x + 6], ['B', caja.x + caja.w - 6]]) insignia(ctx, letra, x, base + 14, 7);
}

function insignia(ctx, letra, x, y, r) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = '#9333ea';
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${r + 3}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letra, x, y + 0.5);
    ctx.font = '11px Inter, sans-serif';
}

function dibujarPie(ctx, cfg) {
    const { cortes, colores, titulo } = cfg.relleno;
    const conMapa = caja.pie > 60;
    const y = caja.alto - caja.pie + 6, x = caja.x;
    const w = Math.min(560, caja.w - (conMapa ? 104 : 0));
    const celda = w / colores.length;
    ctx.globalAlpha = opacidad;
    colores.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(x + i * celda, y + 13, celda + 0.5, 9); });
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = TINTA;
    ctx.font = '600 10.5px Inter, sans-serif';
    ctx.fillText(titulo, x, y - 1, w);
    ctx.font = '10px Inter, sans-serif';
    ctx.fillStyle = TINTA_2;
    ctx.textAlign = 'center';
    const cada = celda < 24 ? 2 : 1;
    cortes.forEach((v, i) => { if (i % cada === 0) ctx.fillText(String(v).replace('-', '−'), x + (i + 1) * celda, y + 24); });
    if (!conMapa) return;

    // Leyenda de las líneas
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    let lx = x;
    for (const iso of cfg.lineas) {
        ctx.strokeStyle = iso.color;
        ctx.lineWidth = iso.ancho + 0.5;
        ctx.setLineDash(iso.guion ?? []);
        ctx.beginPath(); ctx.moveTo(lx, y + 47); ctx.lineTo(lx + 18, y + 47); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = TINTA;
        ctx.fillText(iso.texto, lx + 23, y + 47);
        lx += 23 + ctx.measureText(iso.texto).width + 12;
    }
    const nota = [hayHuecos && 'Rayado: aire muy seco, sin dato fiable', vientoActual() === 'barbas' && 'Barbas en nudos'].filter(Boolean).join(' · ');
    ctx.fillStyle = TINTA_2;
    // Si no cabe junto a la leyenda, pasa a la línea siguiente
    if (lx + ctx.measureText(nota).width < x + caja.w - 100) ctx.fillText(nota, lx, y + 47); else ctx.fillText(nota, x, y + 60, caja.w - 104);
    dibujarUbicacion(ctx, caja.x + caja.w - 94, y - 4, 94, caja.pie - 8);
}

function dibujarUbicacion(ctx, x, y, w, h) {
    const { a, b } = linea;
    const cLat = (a.lat + b.lat) / 2, cLon = (a.lng + b.lng) / 2, kx = Math.cos(cLat * RAD);
    const esc = Math.min(h / Math.max(14, Math.abs(a.lat - b.lat) * 1.5), w / Math.max(14, Math.abs(a.lng - b.lng) * kx * 1.4));
    const px = (lon) => x + w / 2 + (lon - cLon) * kx * esc, py = (lat) => y + h / 2 - (lat - cLat) * esc;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.clip();
    if (fronteras) {
        ctx.beginPath();
        for (const l of fronteras) l.forEach(([lon, lat], i) => (i ? ctx.lineTo(px(lon), py(lat)) : ctx.moveTo(px(lon), py(lat))));
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 0.7;
        ctx.stroke();
    }
    ctx.strokeStyle = '#c084fc';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px(a.lng), py(a.lat)); ctx.lineTo(px(b.lng), py(b.lat)); ctx.stroke();
    insignia(ctx, 'A', px(a.lng), py(a.lat), 5);
    insignia(ctx, 'B', px(b.lng), py(b.lat), 5);
    ctx.restore();
}

async function cargarFronteras() {
    if (fronteras) return;
    fronteras = [];
    const g = await fetch(GOES_PATHS.BORDERS_GEOJSON).then((r) => r.json()).catch(() => null);
    const recorrer = (c) => (typeof c[0][0] === 'number' ? fronteras.push(c) : c.forEach(recorrer));
    for (const f of g?.features ?? []) if (f.geometry?.coordinates?.length) recorrer(f.geometry.coordinates);
    dibujar();
}

// ------------------------------------------
// Estelas: siguen el viento del plano. x y p avanzan el mismo tiempo, así la pendiente es la real.
// ------------------------------------------
let animacion = null;
function iniciarEstelas() {
    cancelAnimationFrame(animacion);
    animacion = null;
    const lienzo = $('corte-estelas');
    const activas = vientoActual() === 'estelas' && campos?.w && campos.ut;
    const dpr = state.equipoLento ? 1 : Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(caja.w * dpr), H = Math.round(caja.h * dpr);
    Object.assign(lienzo.style, { left: `${caja.x}px`, top: `${caja.y}px`, width: `${caja.w}px`, height: `${caja.h}px` });
    if (lienzo.width !== W || lienzo.height !== H) { lienzo.width = W; lienzo.height = H; }
    const ctx = lienzo.getContext('2d');
    if (!activas) { ctx.clearRect(0, 0, W, H); return; }

    const total = Math.min(1100, Math.round(caja.w * caja.h / (state.equipoLento ? 700 : 280)));
    const nacer = (p) => { p.x = Math.random(); p.z = Math.random(); p.edad = 0; p.vida = 40 + Math.random() * 70; return p; };
    const ps = Array.from({ length: total }, () => { const p = nacer({}); p.edad = Math.random() * p.vida; return p; });
    let previo = 0;
    const cuadro = (ahora) => {
        animacion = requestAnimationFrame(cuadro);
        if (ahora - previo < 30) return; // ~30 cuadros por segundo bastan
        previo = ahora;
        const dt = linea.largo / caja.w * 0.13 * velocidad; // 10 m/s ≈ 1.3 px por cuadro, sea cual sea el largo
        ctx.globalCompositeOperation = 'destination-in';
        ctx.fillStyle = 'rgba(0,0,0,0.9)';
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1.4 * dpr;
        ctx.beginPath();
        for (const p of ps) {
            const u = leer(campos.ut, p.x, p.z), w = leer(campos.w, p.x, p.z);
            const x = p.x + u * dt / linea.largo;
            const z = p.z - w * dt / (P_BASE * 100 * Math.exp(-p.z * LN_RANGO) * LN_RANGO);
            if (++p.edad > p.vida || !(x > 0 && x < 1 && z < 1 && z > alturaSuelo(x))) { nacer(p); continue; }
            ctx.moveTo(p.x * W, (1 - p.z) * H);
            ctx.lineTo(x * W, (1 - z) * H);
            p.x = x; p.z = z;
        }
        ctx.stroke();
    };
    animacion = requestAnimationFrame(cuadro);
}

// ------------------------------------------
// Lectura bajo el cursor
// ------------------------------------------
let cursor = null; // Fracciones { x, z }
function mostrarLectura() {
    const caj = $('corte-lectura'), cruz = $('corte-cruz');
    const visible = cursor && campos && caja;
    caj.classList.toggle('hidden', !visible);
    cruz.classList.toggle('hidden', !visible);
    if (!visible) return;
    const { x, z } = cursor, i = Math.round(x * (linea.n - 1)), p = P_BASE * Math.exp(-z * LN_RANGO);
    const km = 44.3308 * (1 - (p / 1013.25) ** 0.190263); // Atmósfera estándar
    const filas = [];
    if (z >= alturaSuelo(x)) {
        for (const c of TIPOS[tipo].lectura) {
            const v = campos[c] && leer(campos[c], x, z), [nombre, unidad, dec] = LECTURAS[c];
            if (Number.isFinite(v)) filas.push([nombre, `${(Number(v.toFixed(dec)) + 0).toFixed(dec).replace('-', '−')} ${unidad}`]);
        }
        const u = campos.u ? leer(campos.u, x, z) : NaN, v = campos.u ? leer(campos.v, x, z) : NaN;
        if (Number.isFinite(u + v)) filas.push(['Viento', `${Math.round((270 - Math.atan2(v, u) / RAD) % 360)}° ${Math.hypot(u, v).toFixed(1)} m/s`]);
    }
    caj.innerHTML = `<div class="font-bold text-white">${Math.round(p)} hPa <span class="font-normal text-slate-400">≈ ${km.toFixed(1)} km</span></div>`
        + `<div class="text-slate-400 mb-1">${coordenada(linea.lats[i], linea.lons[i])} · ${Math.round(linea.km[i])} km</div>`
        + (filas.length ? filas.map(([a, b]) => `<div class="flex justify-between gap-3"><span class="text-slate-400">${a}</span><span class="text-slate-100 font-semibold">${b}</span></div>`).join('') : '<div class="text-slate-400">Terreno</div>');
    const X = aX(x), Y = aY(z);
    cruz.style.cssText = `left:${caja.x}px;top:${caja.y}px;width:${caja.w}px;height:${caja.h}px;`
        + `background:linear-gradient(rgba(255,255,255,.45),rgba(255,255,255,.45)) ${X - caja.x}px 0/1px 100% no-repeat,linear-gradient(rgba(255,255,255,.45),rgba(255,255,255,.45)) 0 ${Y - caja.y}px/100% 1px no-repeat`;
    const izq = X + 14 + caj.offsetWidth > caja.ancho ? X - 14 - caj.offsetWidth : X + 14;
    caj.style.left = `${Math.max(2, izq)}px`;
    caj.style.top = `${Math.max(4, Math.min(caja.y + caja.h - caj.offsetHeight, Y - caj.offsetHeight / 2))}px`;
}

// ==========================================
// 7. CARGA Y TIEMPO
// ==========================================
function textosDeFecha(t) {
    $('corte-time-slider').value = t;
    $('corte-time-display-date').innerText = formatForecastDate(state.fechaActual, t * 3);
    $('corte-time-display-offset').innerText = `+${t * 3}h`;
}

function aviso(texto) {
    $('corte-aviso').innerText = texto ?? '';
    $('corte-aviso').classList.toggle('hidden', !texto);
}

// Mientras llega el nuevo paso se mantiene en pantalla el anterior
async function mostrarPaso(t) {
    const mio = ++turno;
    paso = t;
    textosDeFecha(t);
    let avance = '', lento = false;
    const espera = setTimeout(() => { lento = true; aviso(`Cargando…${avance}`); }, 200);
    const vigente = () => mio === turno && abierto();
    const datos = await cargarPaso(t, 'auto', {
        alAvanzar: (n, total) => {
            avance = ` ${Math.round(100 * n / total)} %`;
            if (lento && vigente()) aviso(`Cargando…${avance}`);
        },
        // Si la carga se nota, se dibuja el relleno en cuanto llega y las líneas y barbas después
        alLlegar: (parcial) => {
            if (!lento || !vigente() || reproduciendo || Object.keys(parcial).length === capasNecesarias().length) return;
            const c = calcularCampos(parcial);
            if (!c[TIPOS[tipo].relleno.campo]) return;
            campos = c;
            dibujar();
            mostrarLectura();
        },
    }).catch((e) => { console.error(e); return null; });
    clearTimeout(espera);
    if (mio !== turno || !abierto()) return false;
    if (!datos) { aviso('No hay datos para esta hora.'); return false; }
    aviso(null);
    campos = calcularCampos(datos);
    dibujar();
    mostrarLectura();
    // Los pasos vecinos quedan listos para avanzar sin espera
    // const rapido = await abrirTeselas();
    const rapido = false;
    if (mio !== turno) return true;
    const adelante = rapido ? (reproduciendo ? 8 : 3) : (reproduciendo ? 2 : 1);
    const siguientes = Array.from({ length: adelante }, (_, i) => t + 1 + i);
    for (const s of siguientes) if (s <= MAX_PASO && !pasoListo(s)) cargarPaso(s, 'low').catch(() => {});
    return true;
}

const mover = (d) => { pausar(); return mostrarPaso((paso + d + MAX_PASO + 1) % (MAX_PASO + 1)); };

async function reproducir() {
    reproduciendo = true;
    $('btn-corte-play').innerText = '⏸';
    while (reproduciendo) {
        const inicio = performance.now();
        const ok = await mostrarPaso(paso >= MAX_PASO ? 0 : paso + 1);
        if (!ok && !abierto()) break;
        await new Promise((r) => { esperaReproduccion = setTimeout(r, Math.max(60, 450 - (performance.now() - inicio))); });
    }
}
function pausar() {
    reproduciendo = false;
    $('btn-corte-play').innerText = '▶';
}

// ==========================================
// 8. LÍNEA EN EL MAPA
// ==========================================
const enMapa = L.layerGroup();
const icono = (letra) => L.divIcon({
    className: '', iconSize: [22, 22],
    html: `<div style="width:22px;height:22px;border-radius:50%;background:#9333ea;border:2px solid #fff;color:#fff;font:700 11px/18px Inter,sans-serif;text-align:center">${letra}</div>`,
});

function pintarLinea(a, b) {
    enMapa.clearLayers().addTo(map);
    L.marker(a, { icon: icono('A'), interactive: false }).addTo(enMapa);
    if (!b) return;
    L.marker(b, { icon: icono('B'), interactive: false }).addTo(enMapa);
    L.polyline([a, b], { color: '#fff', weight: 6, opacity: 0.7, interactive: false }).addTo(enMapa);
    L.polyline([a, b], { color: '#9333ea', weight: 3, interactive: false }).addTo(enMapa);
    // Franja invisible y ancha para poder tocar la línea con el dedo y reabrir el corte
    L.polyline([a, b], { color: '#000', opacity: 0, weight: 24, bubblingMouseEvents: false })
        .on('click', () => { if (linea) abrir(linea.a, linea.b); }).addTo(enMapa);
}

const dentro = (p) => L.latLng(Math.max(latInicio, Math.min(latFin, p.lat)), Math.max(lonInicio, Math.min(lonFin, p.lng)));

let capaTrazo = null, inicioTrazo = null, arrastre = null;
function crearCapaTrazo() {
    capaTrazo = document.createElement('div');
    capaTrazo.id = 'corte-trazo';
    capaTrazo.style.cssText = 'position:absolute;inset:0;z-index:900;cursor:crosshair;touch-action:none;display:none;user-select:none;-webkit-user-select:none';
    map.getContainer().appendChild(capaTrazo);
    for (const ev of ['mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu']) capaTrazo.addEventListener(ev, (e) => e.stopPropagation());

    const punto = (e) => dentro(map.mouseEventToLatLng(e));
    capaTrazo.addEventListener('pointerdown', (e) => { e.stopPropagation(); if (e.isPrimary) empezar(e); });
    capaTrazo.addEventListener('pointermove', (e) => {
        if (e.isPrimary && inicioTrazo && (arrastre || e.pointerType === 'mouse')) pintarLinea(inicioTrazo, punto(e));
    });
    capaTrazo.addEventListener('pointerup', (e) => {
        if (!arrastre || !e.isPrimary) return;
        const movido = Math.hypot(e.clientX - arrastre.x, e.clientY - arrastre.y);
        const segundo = arrastre.segundo;
        arrastre = null;
        if (!segundo && movido < 12) { guia('Ahora toca el punto B'); return; } // Fue un toque: falta el otro extremo
        const a = inicioTrazo, b = punto(e);
        if (a.distanceTo(b) < 50000) { inicioTrazo = null; enMapa.clearLayers(); guia('Muy corto: traza al menos 50 km'); return; }
        // El clic que sigue a este evento todavía debe caer en la capa, no en el mapa
        setTimeout(() => { terminarTrazo(); abrir(a, b, true); }, 30);
    });
    capaTrazo.addEventListener('pointercancel', () => { arrastre = null; });

    function empezar(e) {
        arrastre = { x: e.clientX, y: e.clientY, segundo: Boolean(inicioTrazo) };
        inicioTrazo ??= punto(e);
        pintarLinea(inicioTrazo, arrastre.segundo ? punto(e) : null);
        try { capaTrazo.setPointerCapture(e.pointerId); } catch { /* el puntero ya se soltó */ }
    }

    // Atajo: Ctrl o ⌘ + arrastrar, sin pasar por el botón
    const cont = map.getContainer();
    const atajo = (e) => (e.ctrlKey || e.metaKey) && e.button === 0 && !capaTrazo.contains(e.target);
    cont.addEventListener('pointerdown', (e) => {
        if (!atajo(e) || e.pointerType !== 'mouse' || e.target.closest('.leaflet-control')) return;
        e.stopPropagation();
        iniciarTrazo();
        empezar(e);
    }, true);
    cont.addEventListener('mousedown', (e) => { if (atajo(e) && arrastre) { e.stopPropagation(); e.preventDefault(); } }, true);
}

function guia(texto) {
    $('corte-guia').innerText = texto ?? '';
    $('corte-guia').classList.toggle('hidden', !texto);
}

function iniciarTrazo() {
    state.isSelectingCrossSection = true;
    inicioTrazo = arrastre = null;
    enMapa.clearLayers();
    capaTrazo.style.display = 'block';
    guia('Arrastra para trazar el corte, o toca A y luego B');
    const btn = $('btn-cross-section');
    btn.innerText = '✕ Cancelar';
    btn.classList.replace('bg-purple-600', 'bg-red-600');
    // Los datos de la hora en pantalla se van pidiendo mientras se traza
    const t = pasoDelMapa();
    descargarCapa('z', t);
    // abrirTeselas().then((m) => {
    //     if (m) leerIndice(m, t).catch(() => {});
    //     else for (const c of capasNecesarias()) NIVELES.forEach((_, k) => descargarCapa(c, t, k, 'low'));
    // });
    for (const c of capasNecesarias()) NIVELES.forEach((_, k) => descargarCapa(c, t, k, 'low'));
}

function terminarTrazo() {
    state.isSelectingCrossSection = false;
    inicioTrazo = arrastre = null;
    capaTrazo.style.display = 'none';
    guia(null);
    const btn = $('btn-cross-section');
    btn.innerText = '📐 Corte';
    btn.classList.replace('bg-red-600', 'bg-purple-600');
}

function cancelarTrazo() {
    terminarTrazo();
    if (linea) pintarLinea(linea.a, linea.b); else enMapa.clearLayers();
}

// ==========================================
// 9. VENTANA
// ==========================================
function pasoDelMapa() {
    const v = Number($('time-slider').value);
    return state.goesVar !== 'none' && state.syncedFrames[v] ? state.syncedFrames[v].modelIdx : v;
}

// El oeste siempre a la izquierda; si el corte es norte-sur, el sur
function ordenar(a, b) {
    return a.lng > b.lng || (a.lng === b.lng && a.lat > b.lat) ? [b, a] : [a, b];
}

function abrir(p, q, horaDelMapa = false) {
    const [a, b] = ordenar(p, q);
    if (!linea || !linea.a.equals(a) || !linea.b.equals(b)) {
        linea = construirLinea(a, b);
        muestras = new Map();
        presionSuelo = campos = null;
        cursor = null;
    }
    pintarLinea(a, b);
    $('input-lat-a').value = a.lat.toFixed(2); $('input-lon-a').value = a.lng.toFixed(2);
    $('input-lat-b').value = b.lat.toFixed(2); $('input-lon-b').value = b.lng.toFixed(2);
    $('corte-largo').innerText = `${Math.round(linea.largo / 1000)} km`;
    const estabaCerrado = !abierto();
    $('modal-corte').classList.remove('hidden');
    if (!campos) for (const id of ['corte-lienzo', 'corte-estelas']) { cancelAnimationFrame(animacion); $(id).width = 0; }
    actualizarControles();
    cargarFronteras();
    mostrarPaso(horaDelMapa || estabaCerrado ? pasoDelMapa() : paso);
}

function limpiarLinea() {
    enMapa.clearLayers();
    map.removeLayer(enMapa);
    linea = null;
    inicioTrazo = arrastre = null;
}

function cerrar() {
    pausar();
    clearTimeout(esperaReproduccion);
    turno++;
    cancelAnimationFrame(animacion);
    cursor = null;
    mostrarLectura();
    aviso(null);
    limpiarLinea();
    $('modal-corte').classList.add('hidden');
}

function actualizarControles() {
    $('corte-tipo').value = tipo;
    $('corte-viento').value = vientoActual();
    $('corte-velocidad-grupo').classList.toggle('hidden', vientoActual() !== 'estelas');
}

function descargarImagen() {
    if (!campos) return;
    const base = $('corte-lienzo'), est = $('corte-estelas'), dpr = base.width / caja.ancho, alto = 40 * dpr;
    const c = document.createElement('canvas');
    c.width = base.width; c.height = base.height + alto;
    const ctx = c.getContext('2d');
    ctx.fillStyle = FONDO;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(base, 0, alto);
    if (vientoActual() === 'estelas') ctx.drawImage(est, caja.x * dpr, caja.y * dpr + alto, caja.w * dpr, caja.h * dpr);
    ctx.scale(dpr, dpr);
    ctx.fillStyle = TINTA;
    ctx.font = '700 13px Inter, sans-serif';
    ctx.fillText(`${TIPOS[tipo].nombre} · MeteoClima LAB`, 12, 17, caja.ancho - 24);
    ctx.fillStyle = TINTA_2;
    ctx.font = '11px Inter, sans-serif';
    ctx.fillText(`${formatForecastDate(state.fechaActual, paso * 3)} (+${paso * 3} h) · A ${coordenada(linea.a.lat, linea.a.lng)} → B ${coordenada(linea.b.lat, linea.b.lng)}`, 12, 33, caja.ancho - 24);
    c.toBlob((blob) => {
        const url = URL.createObjectURL(blob);
        const enlace = document.createElement('a');
        enlace.href = url;
        enlace.download = `corte_${tipo}_${state.fechaActual}_+${paso * 3}h.png`;
        enlace.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    });
}

export function iniciarCorte() {
    crearCapaTrazo();
    for (const [id, t] of Object.entries(TIPOS)) $('corte-tipo').add(new Option(t.nombre, id));

    $('btn-cross-section').addEventListener('click', () => (state.isSelectingCrossSection ? cancelarTrazo() : iniciarTrazo()));
    $('btn-corte-cerrar').addEventListener('click', cerrar);
    $('modal-corte').addEventListener('click', (e) => { if (e.target === e.currentTarget) cerrar(); });
    $('btn-corte-ajustes').addEventListener('click', () => $('corte-ajustes').classList.toggle('abierto'));
    $('btn-corte-imagen').addEventListener('click', descargarImagen);

    $('corte-tipo').addEventListener('change', (e) => { tipo = e.target.value; e.target.blur(); actualizarControles(); mostrarPaso(paso); });
    $('corte-viento').addEventListener('change', (e) => { modoViento[tipo] = e.target.value; e.target.blur(); actualizarControles(); mostrarPaso(paso); });

    $('btn-update-coords').addEventListener('click', () => {
        const [latA, lonA, latB, lonB] = ['input-lat-a', 'input-lon-a', 'input-lat-b', 'input-lon-b'].map((id) => parseFloat($(id).value));
        if ([latA, lonA, latB, lonB].some(Number.isNaN)) return alert('Coordenadas inválidas.');
        const a = L.latLng(latA, lonA), b = L.latLng(latB, lonB);
        if (!limitesData.contains(a) || !limitesData.contains(b)) return alert('Fuera de dominio.');
        if (a.distanceTo(b) < 50000) return alert('El corte debe medir al menos 50 km.');
        abrir(a, b);
    });

    $('btn-corte-time-prev').addEventListener('click', () => mover(-1));
    $('btn-corte-time-next').addEventListener('click', () => mover(1));
    $('btn-corte-play').addEventListener('click', () => (reproduciendo ? pausar() : reproducir()));
    $('corte-time-slider').addEventListener('input', (e) => {
        pausar();
        const t = Number(e.target.value);
        if (pasoListo(t)) mostrarPaso(t); else textosDeFecha(t);
    });
    $('corte-time-slider').addEventListener('change', (e) => { const t = Number(e.target.value); if (t !== paso) mostrarPaso(t); });
    $('corte-wind-speed').addEventListener('input', (e) => { velocidad = parseFloat(e.target.value); $('corte-wind-speed-label').innerText = `${velocidad.toFixed(1)}x`; });
    $('corte-hr-opacity').addEventListener('input', (e) => { opacidad = parseFloat(e.target.value); $('corte-hr-opacity-label').innerText = `${Math.round(opacidad * 100)}%`; dibujar(); });

    const zona = $('corte-grafico-container');
    const alCursor = (e) => {
        if (!caja || !campos) return;
        const r = zona.getBoundingClientRect(), x = (e.clientX - r.left - caja.x) / caja.w, z = 1 - (e.clientY - r.top - caja.y) / caja.h;
        cursor = x >= 0 && x <= 1 && z >= 0 && z <= 1 ? { x, z } : null;
        mostrarLectura();
    };
    zona.addEventListener('pointerdown', alCursor);
    zona.addEventListener('pointermove', alCursor);
    zona.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { cursor = null; mostrarLectura(); } });
    new ResizeObserver(() => { dibujar(); mostrarLectura(); }).observe(zona);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.isSelectingCrossSection) { cancelarTrazo(); return; }
        if (!abierto()) return;
        const enCampo = e.target.matches?.('input, select, textarea');
        if (e.key === 'Escape') cerrar();
        else if (enCampo) return;
        else if (e.key === 'ArrowLeft') mover(-1);
        else if (e.key === 'ArrowRight') mover(1);
        else if (e.key === ' ' && e.target.tagName !== 'BUTTON') { if (reproduciendo) pausar(); else reproducir(); }
        else return;
        e.preventDefault();
        e.stopPropagation();
    }, true);
}
