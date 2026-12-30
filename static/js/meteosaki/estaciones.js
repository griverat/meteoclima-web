// static/js/meteosaki/estaciones.js
// Estaciones en vivo: últimas 72 h, sincronizadas con la hora del mapa.
import { state, STATIONS_JSON_URL } from './config.js';
import { map } from './mapa.js';

// ==========================================
// 1. VARIABLES Y COLORES
// ==========================================
// `paradas` (valor -> color) define a la vez el color en el mapa y la leyenda: así no pueden contradecirse.
// Con `clases` el color cambia por tramos: cada parada es el inicio de uno.
export const STATION_VARS = {
    pp: {
        label: 'Precipitación (mm/h)', unit: 'mm/h', columna: 'pp_mm/h', dec: 1, clases: true, desdeCero: true,
        paradas: [[0.1, '#38bdf8'], [0.5, '#0284c7'], [2, '#22c55e'], [5, '#facc15'], [10, '#f97316'], [20, '#e11d48']],
    },
    t2m: {
        label: 'Temp. 2m (°C)', unit: '°C', columna: 't2m_C', dec: 0, linea: '#f59e0b',
        paradas: [[-5, '#6366f1'], [5, '#06b6d4'], [15, '#22c55e'], [25, '#facc15'], [32, '#f97316'], [40, '#dc2626']],
    },
    rh: {
        label: 'Humedad Relativa (%)', unit: '%', columna: 'rh_%', dec: 0, linea: '#38bdf8',
        paradas: [[0, '#78350f'], [25, '#d97706'], [50, '#fde047'], [70, '#86efac'], [85, '#06b6d4'], [100, '#1e3a8a']],
    },
    wind: {
        label: 'Viento (m/s y dir.)', unit: 'm/s', columna: 'wspd_m/s', dec: 0, desdeCero: true,
        paradas: [[0, '#94a3b8'], [3, '#38bdf8'], [6, '#22c55e'], [10, '#facc15'], [15, '#f97316'], [20, '#dc2626'], [25, '#a855f7']],
    },
};
const PALETAS = {
    viridis: ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725'],
    plasma: ['#0d0887', '#6a00a8', '#b12a90', '#e16462', '#fca636', '#f0f921'],
    turbo: ['#30123b', '#4777ef', '#1bd0d5', '#62fc6b', '#d2e935', '#fe9b2d', '#db3a07', '#7a0403'],
};
const REDES = {
    senamhi_metauto: 'SENAMHI meteorológica', senamhi_hidroauto: 'SENAMHI hidrológica', corpac: 'CORPAC', dhn: 'DHN',
    udep: 'UDEP', davis: 'Davis', weathercloud: 'Weathercloud', qaira: 'qAIRa', oefa: 'OEFA',
};
// Quién gana el lugar cuando dos números no caben juntos
const PRIORIDAD_RED = { corpac: 0, dhn: 0, senamhi_metauto: 1, senamhi_hidroauto: 2, udep: 2 };

const estilo = {
    valores: true, proportional: false, colormap: 'default', baseRadius: 6, zoomScale: true, showZeros: false, vmin: null, vmax: null,
};

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mezclar = (a, b, f) => { const x = rgb(a), y = rgb(b); return `rgb(${x.map((c, i) => Math.round(c + (y[i] - c) * f)).join(',')})`; };
function enRampa(colores, f) {
    const p = Math.max(0, Math.min(1, f)) * (colores.length - 1), i = Math.min(colores.length - 2, Math.floor(p));
    return mezclar(colores[i], colores[i + 1], p - i);
}

// Posición (0 a 1) de un valor dentro de la leyenda
function posicion(v, cfg) {
    const p = cfg.paradas, n = p.length;
    if (cfg.clases) {
        let i = 0;
        while (i < n - 1 && v >= p[i + 1][0]) i++;
        return i / (n - 1);
    }
    if (v <= p[0][0]) return 0;
    for (let i = 1; i < n; i++) if (v <= p[i][0]) return (i - 1 + (v - p[i - 1][0]) / (p[i][0] - p[i - 1][0])) / (n - 1);
    return 1;
}
function colorDe(v, cfg) {
    if (cfg.clases && v < cfg.paradas[0][0]) return '#64748b';
    return enRampa(PALETAS[estilo.colormap] ?? cfg.paradas.map((p) => p[1]), posicion(v, cfg));
}
const tintas = new Map();     // Texto claro u oscuro según el fondo
function tintaSobre(color) {
    let t = tintas.get(color);
    if (!t) {
        const [r, g, b] = color.startsWith('#') ? rgb(color) : color.match(/\d+/g).map(Number);
        t = 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#020617' : '#ffffff';
        tintas.set(color, t);
    }
    return t;
}

// ==========================================
// 2. DATOS
// ==========================================
let datos = null;             // { sitios, horas, clave -> índice, columnas: { t2m_C: Float32Array(horas × sitios) … } }
let cargando = null;

export function loadStationsData(forzar = false) {
    if (datos && !forzar) return Promise.resolve(datos);
    cargando ??= (async () => {
        try {
            const res = await fetch(STATIONS_JSON_URL, { cache: 'no-cache' });   // Si no cambió, no se vuelve a descargar
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const j = await res.json();
            if (datos?.actualizado === j.updated_at) return datos;
            const sitios = j.stations.map(([id, name, net, lat, lon, elev]) => ({ id, name: String(name), net, latlng: L.latLng(lat, lon), elev }));
            const indice = new Map(sitios.map((s, k) => [s.id, k])), n = sitios.length;
            const claves = Object.keys(j.data).sort(), columnas = {};
            j.vars.forEach((v, c) => { if (c) columnas[v] = new Float32Array(claves.length * n).fill(NaN); });
            claves.forEach((t, h) => {
                for (const fila of j.data[t]) {
                    const k = indice.get(fila[0]);
                    if (k === undefined) continue;
                    for (let c = 1; c < j.vars.length; c++) if (fila[c] !== null) columnas[j.vars[c]][h * n + k] = fila[c];
                }
            });
            const horas = claves.map((t) => Date.parse(t.endsWith('Z') ? t : `${t}Z`));
            datos = { sitios, n, columnas, horas, horaDe: new Map(horas.map((ms, h) => [ms, h])), actualizado: j.updated_at, control: j.control ?? null };
            capa?._project?.();
            return datos;
        } catch (err) {
            console.error('Error cargando las estaciones:', err);
            return datos;
        } finally {
            cargando = null;
        }
    })();
    return cargando;
}

const valor = (cfg, h, k) => datos.columnas[cfg.columna][h * datos.n + k];

// ==========================================
// 3. HORA DEL MAPA
// ==========================================
function horaDelMapa(slider) {
    if (state.goesVar !== 'none' && state.syncedFrames?.length > 0) {
        return state.syncedFrames[Math.max(0, Math.min(Number(slider), state.syncedFrames.length - 1))].tMs;
    }
    const s = String(state.fechaActual || '').replace(/\D/g, '');
    if (s.length < 10) return null;
    return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10)) + Number(slider) * 3 * 3600000;
}
const slider = () => Number(document.getElementById('time-slider')?.value ?? 0);
const horaUtc = (ms) => `${new Date(ms).toISOString().slice(11, 16)}Z`;
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const diaUtc = (ms) => { const d = new Date(ms); return `${d.getUTCDate()} ${MESES[d.getUTCMonth()]}`; };
const horaPeru = (ms) => { const h = new Date(ms - 5 * 3600000).getUTCHours(); return `${h % 12 || 12} ${h < 12 ? 'a. m.' : 'p. m.'}`; };

// ==========================================
// 4. DIBUJO: TODO EN UN SOLO CANVAS
// ==========================================
let capa = null, renderer = null;
let hora = null;              // Índice de la hora dibujada, o null si no hay datos para ella
let enPantalla = '';          // Qué se dibujó por última vez, para no repetirlo
let dibujados = [];           // { i, x, y, caja } de lo que está en pantalla, para saber qué se toca

const CapaEstaciones = L.Path.extend({
    options: { pane: 'stationsPane', interactive: false },
    initialize(opciones) { L.setOptions(this, opciones); },
    _project() {
        this._xy = datos ? datos.sitios.map((s) => map.latLngToLayerPoint(s.latlng)) : [];
        this._pxBounds = L.bounds([-1e7, -1e7], [1e7, 1e7]);
    },
    _update() {},
    _empty: () => false,
    _updatePath() { if (this._renderer._drawing && this._xy.length) dibujar(this._renderer._ctx, this._xy, this._renderer._bounds); },
    redibujar() { if (this._map) this._renderer._requestRedraw(this); },
});

// Reserva un rectángulo si no pisa a otro. La cuadrícula evita comparar con todos.
function crearReserva(celda = 40) {
    const g = new Map();
    return (x0, y0, x1, y1) => {
        const cs = [];
        for (let i = Math.floor(x0 / celda); i <= Math.floor(x1 / celda); i++) {
            for (let j = Math.floor(y0 / celda); j <= Math.floor(y1 / celda); j++) {
                const c = `${i},${j}`, lista = g.get(c);
                if (lista?.some((r) => x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1])) return false;
                cs.push(c);
            }
        }
        const r = [x0, y0, x1, y1];
        for (const c of cs) { const lista = g.get(c); if (lista) lista.push(r); else g.set(c, [r]); }
        return true;
    };
}

// Sellos: cada número y cada punto se dibuja una sola vez y después se estampa. Escribir texto es lo más lento
// de un canvas, y en un mapa de temperatura hay cientos de estaciones pero solo unos 45 valores distintos.
const sellos = new Map();
let escalaSellos = 0;
function sello(clave, w, h, pintar) {
    let c = sellos.get(clave);
    if (!c) {
        const d = L.Browser.retina ? 2 : 1;
        c = document.createElement('canvas');
        c.width = Math.ceil(w * d);
        c.height = Math.ceil(h * d);
        c.ancho = c.width / d;
        c.alto = c.height / d;
        const x = c.getContext('2d');
        x.scale(d, d);
        x.translate(c.ancho / 2, c.alto / 2);
        pintar(x);
        sellos.set(clave, c);
    }
    return c;
}
function estampar(ctx, c, x, y, k = 1) {
    ctx.drawImage(c, x - c.ancho * k / 2, y - c.alto * k / 2, c.ancho * k, c.alto * k);
}
const selloPunto = (color, r) => sello(`p${color}${r.toFixed(1)}`, r * 2 + 4, r * 2 + 4, (x) => {
    x.beginPath();
    x.arc(0, 0, r, 0, 2 * Math.PI);
    x.fillStyle = color;
    x.fill();
    x.lineWidth = 1.2;
    x.strokeStyle = 'rgba(2,6,23,0.9)';
    x.stroke();
});
// Doble borde: separa el número tanto de un satélite claro como de uno oscuro
const selloNumero = (texto, color, w, h, fuente) => sello(`n${texto}${color}`, w + 5, h + 5, (x) => {
    x.beginPath();
    x.roundRect(-w / 2, -h / 2, w, h, h / 2);
    x.strokeStyle = 'rgba(2,6,23,0.95)';
    x.lineWidth = 3.5;
    x.stroke();
    x.fillStyle = color;
    x.fill();
    x.strokeStyle = 'rgba(255,255,255,0.9)';
    x.lineWidth = 0.8;
    x.stroke();
    x.font = fuente;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillStyle = tintaSobre(color);
    x.fillText(texto, 0, 0.5);
});

function flecha(ctx, x, y, hacia, largo, color) {
    const s = Math.sin(hacia), c = -Math.cos(hacia), l = largo / 2, p = largo * 0.36;
    const x1 = x - s * l, y1 = y - c * l, x2 = x + s * l, y2 = y + c * l;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.moveTo(x2 - s * p - c * p * 0.6, y2 - c * p + s * p * 0.6);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2 - s * p + c * p * 0.6, y2 - c * p - s * p * 0.6);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(2,6,23,0.9)';
    ctx.lineWidth = largo * 0.11 + 3;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = largo * 0.11;
    ctx.stroke();
}

function dibujar(ctx, xy, limites) {
    dibujados = [];
    if (hora === null) return;
    const clave = state.stationVar, cfg = STATION_VARS[clave], viento = clave === 'wind', dirs = datos.columnas['wdir_deg'];
    const zoom = map.getZoom(), escala = (estilo.baseRadius / 6) * (estilo.zoomScale ? Math.max(0.85, Math.min(1.3, 1.1 ** (zoom - 6.5))) : 1);
    const { min, max } = limites, ver = [];
    for (let k = 0; k < datos.n; k++) {
        const v = valor(cfg, hora, k), p = xy[k];
        if (Number.isNaN(v) || p.x < min.x - 20 || p.x > max.x + 20 || p.y < min.y - 20 || p.y > max.y + 20) continue;
        const cero = cfg.desdeCero && v < (viento ? 0.2 : 0.1);
        if (cero && !estilo.showZeros) continue;
        if ((estilo.vmin !== null && v < estilo.vmin) || (estilo.vmax !== null && v > estilo.vmax)) continue;
        if (viento && !cero && Number.isNaN(dirs[hora * datos.n + k])) continue;
        // Primero lo intenso (lluvia y viento) y luego la red; el orden no depende de la hora en temperatura y humedad, para que no parpadeen
        const orden = (clave === 'pp' ? -v * 10 : (viento ? -Math.floor(v / 5) * 10 : 0)) + (PRIORIDAD_RED[datos.sitios[k].net] ?? 3);
        ver.push({ i: k, v, x: p.x, y: p.y, cero, orden });
    }
    ver.sort((a, b) => a.orden - b.orden || a.i - b.i);

    if (escala !== escalaSellos || sellos.size > 600) { sellos.clear(); escalaSellos = escala; }
    const alto = 15 * escala, reservar = crearReserva(), conNumero = [], fuente = `700 ${(11 * escala).toFixed(1)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.font = fuente;
    const avance = ctx.measureText('0').width;
    for (const e of ver) {
        if (e.cero || (!estilo.valores && !viento)) continue;
        const k = estilo.proportional ? 0.8 + 0.6 * posicion(e.v, cfg) : 1;
        if (viento) {
            const l = (17 + Math.min(13, e.v)) * escala * k, r = l * 0.42;
            if (reservar(e.x - r, e.y - r, e.x + r, e.y + r)) { e.largo = l; e.caja = [e.x - r, e.y - r, e.x + r, e.y + r]; conNumero.push(e); }
            continue;
        }
        e.texto = e.v.toFixed(cfg.dec && e.v < 10 ? cfg.dec : 0);
        e.k = k;
        e.w = e.texto.length * avance + 8 * escala;
        const w = e.w * k / 2, h = alto * k / 2;
        if (reservar(e.x - w - 1, e.y - h - 1, e.x + w + 1, e.y + h + 1)) { e.caja = [e.x - w, e.y - h, e.x + w, e.y + h]; conNumero.push(e); }
    }

    // Lo que no cabe con número queda como un punto de su color: se ve que hay una estación y, al acercarse, aparece el valor
    const radio = estilo.valores || viento ? 3.4 * escala : 6 * escala;
    for (let i = ver.length - 1; i >= 0; i--) {
        const e = ver[i];
        if (!e.caja) estampar(ctx, e.cero ? selloPunto('#94a3b8', 2.2 * escala) : selloPunto(colorDe(Number(e.v.toFixed(cfg.dec)), cfg), radio), e.x, e.y, estilo.proportional ? 0.7 + 0.9 * posicion(e.v, cfg) : 1);
    }
    for (let i = conNumero.length - 1; i >= 0; i--) {
        const e = conNumero[i];
        if (viento) flecha(ctx, e.x, e.y, (dirs[hora * datos.n + e.i] + 180) * Math.PI / 180, e.largo, colorDe(e.v, cfg));
        else estampar(ctx, selloNumero(e.texto, colorDe(Number(e.texto), cfg), e.w, alto, fuente), e.x, e.y, e.k);
    }
    const s = elegida !== null && xy[elegida];
    if (s) {
        ctx.beginPath();
        ctx.arc(s.x, s.y, 13 * escala, 0, 2 * Math.PI);
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(2,6,23,0.8)';
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
    }
    dibujados = ver;
}

export function renderStationsFrame(valorSlider = slider()) {
    if (!state.showStations || !datos) return;
    const ms = horaDelMapa(valorSlider);
    const h = ms === null ? undefined : datos.horaDe.get(Math.floor(ms / 3600000) * 3600000);
    hora = h ?? null;
    if (!capa) {
        renderer = L.canvas({ pane: 'stationsPane', padding: 0.1 });
        capa = new CapaEstaciones({ renderer });
    }
    if (!map.hasLayer(capa)) { capa.addTo(map); enPantalla = ''; }
    // El satélite avanza cada 10 min y las estaciones cada hora: casi siempre no hay nada que redibujar
    const pedido = [hora, state.stationVar, datos.actualizado, Object.values(estilo)].join();
    if (pedido === enPantalla) return;
    enPantalla = pedido;
    capa.redibujar();
    drawStationsColorbar(state.stationVar);
    if (elegida !== null) pintarFicha();
}

// ==========================================
// 5. LEYENDA
// ==========================================
export function drawStationsColorbar(clave) {
    const caja = document.getElementById('stations-colorbar-wrap');
    if (!caja) return;
    const cfg = STATION_VARS[clave];
    caja.classList.toggle('hidden', !state.showStations || !cfg);
    if (!state.showStations || !cfg) return;

    const titulo = document.getElementById('stations-cb-title'), barra = document.getElementById('stations-cb-gradient'), marcas = document.getElementById('stations-cb-ticks');
    if (!datos) {
        titulo.textContent = '📡 No se pudieron cargar las estaciones. Se vuelve a intentar en 5 minutos.';
        barra.style.background = 'none';
        marcas.replaceChildren();
        return;
    }
    const ultima = datos.horas.at(-1);
    titulo.textContent = hora === null
        ? `📡 Sin datos a esta hora: llegan hasta el ${diaUtc(ultima)}, ${horaUtc(ultima)}`
        : `📡 ${cfg.label} · ${horaUtc(datos.horas[hora])}`;
    titulo.title = `Actualizado ${new Date(datos.actualizado).toLocaleString('es-PE')}`;

    const n = cfg.paradas.length, colores = cfg.paradas.map(([v]) => colorDe(v, cfg));
    barra.style.background = cfg.clases
        ? `linear-gradient(to right, ${colores.map((c, i) => `${c} ${100 * i / n}% ${100 * (i + 1) / n}%`).join(', ')})`
        : `linear-gradient(to right, ${colores.join(', ')})`;
    // Con tramos, cada número va al inicio del suyo; con degradado, en el punto exacto de su color
    marcas.replaceChildren(...cfg.paradas.map(([v], i) => {
        const e = document.createElement('span');
        e.textContent = `${v}${i === n - 1 ? '+' : ''}`;
        if (cfg.clases) e.style.width = `${100 / n}%`;
        return e;
    }));
}

// ==========================================
// 6. FICHA DE UNA ESTACIÓN
// ==========================================
let elegida = null;           // Índice de la estación abierta
let completo = false;         // Gráfico: 72 h o solo el rango del satélite
let globo = null;

const esMovil = () => innerWidth < 768;
// Los nombres de Davis y Weathercloud los escribe el dueño de cada equipo: nunca van como HTML
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (v, dec = 1, unidad = '') => (v === null || v === undefined || Number.isNaN(v) ? 'S/D' : `${Number(v).toFixed(dec)}${unidad}`);
const nombreRed = (s) => REDES[s.net] ?? s.net;

function rango() {
    if (completo) return [datos.horas[0], datos.horas.at(-1), 'Últimas 72 h'];
    if (state.goesVar !== 'none' && state.syncedFrames?.length >= 2) return [state.syncedFrames[0].tMs - 3600000, state.syncedFrames.at(-1).tMs, 'Rango del satélite'];
    const fin = datos.horas[hora ?? datos.horas.length - 1];
    return [fin - 12 * 3600000, fin, 'Últimas 12 h'];
}
function serieDe(k, cfg) {
    const [ini, fin] = rango(), r = [], dirs = datos.columnas['wdir_deg'];
    datos.horas.forEach((ms, h) => { if (ms >= ini && ms <= fin) r.push({ ms, v: valor(cfg, h, k), dir: dirs[h * datos.n + k] }); });
    return r;
}

function graficoSvg(serie, clave, W = 290, H = 122) {
    const cfg = STATION_VARS[clave], con = serie.filter((p) => !Number.isNaN(p.v));
    if (!con.length) return '<div style="font-size:11px;color:#94a3b8;text-align:center;padding:26px 0;">Sin datos en este rango</div>';
    const grande = H > 122, f = grande ? (W < 560 ? 11 : 13) : 10, L0 = Math.round(f * 3.3), R0 = grande ? 14 : 8, T0 = f * 2, B0 = f * 2.1;
    const w = W - L0 - R0, h = H - T0 - B0;
    let y0 = cfg.desdeCero ? 0 : Math.min(...con.map((p) => p.v)), y1 = Math.max(...con.map((p) => p.v));
    if (cfg.desdeCero) y1 = Math.max(y1 * 1.08, clave === 'pp' ? 1 : 2);
    else { const m = Math.max(0.5, (y1 - y0) * 0.12); y0 -= m; y1 += m; }
    if (clave === 'rh') { y0 = Math.max(0, y0); y1 = Math.min(100, y1); }
    const a = serie[0].ms, b = serie.at(-1).ms, paso = w / Math.max(1, serie.length - (clave === 'pp' ? 0 : 1)), borde = clave === 'pp' ? paso / 2 : 0;
    const X = (ms) => L0 + borde + (w - 2 * borde) * (b > a ? (ms - a) / (b - a) : 0.5), Y = (v) => T0 + h - h * (v - y0) / (y1 - y0);
    const n1 = (x) => x.toFixed(1), s = [];

    // Marcas en números redondos
    const marca = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find((c) => (y1 - y0) / c <= Math.max(4, h / 45)) ?? 100;
    for (let k = Math.ceil(y0 / marca - 1e-6); k * marca <= y1 + 1e-6; k++) {
        const y = Y(k * marca);
        s.push(`<line x1="${L0}" x2="${L0 + w}" y1="${n1(y)}" y2="${n1(y)}" stroke="#1e293b"/><text x="${L0 - 4}" y="${n1(y + f * 0.35)}" font-size="${f}" fill="#94a3b8" text-anchor="end">${(k * marca).toFixed(marca < 1 ? 1 : 0)}</text>`);
    }
    // Eje de tiempo: horas en punto y, a las 00Z, la fecha
    const hs = (b - a) / 3600000, cada = [1, 2, 3, 6, 12, 24].find((c) => hs / c <= w / (f * 6)) ?? 24;
    for (const p of serie) {
        const hh = new Date(p.ms).getUTCHours();
        if (hh % cada) continue;
        const x = n1(X(p.ms));
        if (!hh) s.push(`<line x1="${x}" x2="${x}" y1="${T0}" y2="${T0 + h}" stroke="#334155"/>`);
        s.push(`<text x="${x}" y="${H - f * 0.5}" font-size="${f}" fill="${hh ? '#94a3b8' : '#e2e8f0'}" text-anchor="middle">${hh ? `${hh}Z` : diaUtc(p.ms)}</text>`);
    }
    if (hora !== null && datos.horas[hora] >= a && datos.horas[hora] <= b) {
        const x = n1(X(datos.horas[hora]));
        s.push(`<line x1="${x}" x2="${x}" y1="${T0}" y2="${T0 + h}" stroke="#10b981" stroke-width="${grande ? 1.8 : 1.2}" stroke-dasharray="3,2"/>`);
    }
    if (clave === 'pp') {
        const an = Math.max(1.5, paso - Math.min(3, paso * 0.25));
        if (!con.some((p) => p.v > 0)) s.push(`<text x="${L0 + w / 2}" y="${n1(T0 + h / 2)}" font-size="${f + 1.5}" fill="#94a3b8" text-anchor="middle" stroke="#020617" stroke-width="5" paint-order="stroke">No llovió en este rango</text>`);
        for (const p of con) if (p.v > 0) { const y = Math.min(Y(p.v), T0 + h - 1.5); s.push(`<rect x="${n1(X(p.ms) - an / 2)}" y="${n1(y)}" width="${n1(an)}" height="${n1(T0 + h - y)}" rx="1" fill="${colorDe(p.v, cfg)}"/>`); }
    } else {
        // La línea se corta donde faltan datos: unirlos inventaría lo que no se midió
        let d = '', previo = null;
        for (const p of con) { d += `${previo !== null && p.ms - previo <= 3600000 ? 'L' : 'M'}${n1(X(p.ms))} ${n1(Y(p.v))}`; previo = p.ms; }
        s.push(`<path d="${d}" fill="none" stroke="${cfg.linea ?? 'rgba(167,139,250,0.6)'}" stroke-width="${grande ? 2.2 : 1.6}" stroke-linejoin="round"/>`);
        const salto = Math.max(1, Math.ceil((grande ? 15 : 10) / paso));
        con.forEach((p, i) => {
            const x = X(p.ms), y = Y(p.v), c = colorDe(p.v, cfg);
            if (clave !== 'wind') { if (con.length < 40 || grande) s.push(`<circle cx="${n1(x)}" cy="${n1(y)}" r="${n1(Math.min(grande ? 3 : 1.8, Math.max(1.3, paso * 0.45)))}" fill="${c}"/>`); return; }
            if (i % salto || p.v < 0.2 || Number.isNaN(p.dir)) return;
            const g = grande ? 1 : 0.62;
            s.push(`<g transform="translate(${n1(x)} ${n1(y)}) rotate(${(p.dir + 180) % 360}) scale(${g})" stroke="${c}" stroke-width="2" fill="none" stroke-linecap="round"><path d="M0 7V-7M-3.5 -3L0 -7L3.5 -3"/></g>`);
        });
    }
    s.push(`<g class="lectura" visibility="hidden"><line y1="${T0}" y2="${T0 + h}" stroke="#f8fafc" stroke-width="0.8"/><text y="${n1(T0 - f * 0.6)}" font-size="${f + 1}" font-weight="700" fill="#f8fafc"></text></g>`);
    return `<svg class="grafico-estacion" data-geo="${[W, L0, w].join()}" width="100%" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="ui-monospace,monospace" style="display:block;background:#020617;border:1px solid #334155;border-radius:4px;touch-action:pan-y;">${s.join('')}</svg>`;
}

// Al pasar el cursor o el dedo se lee el valor de esa hora
function activarLectura(raiz, serie, clave) {
    const svg = raiz.querySelector('.grafico-estacion');
    if (!svg) return;
    const cfg = STATION_VARS[clave], g = svg.querySelector('.lectura'), linea = g.children[0], texto = g.children[1];
    const [W, L0, w] = svg.dataset.geo.split(',').map(Number), borde = clave === 'pp' ? w / serie.length / 2 : 0;
    const mover = (e) => {
        const c = svg.getBoundingClientRect(), x = (e.clientX - c.left) * W / c.width;
        const i = Math.max(0, Math.min(serie.length - 1, Math.round((x - L0 - borde) / Math.max(1, w - 2 * borde) * (serie.length - 1)))), p = serie[i];
        const px = L0 + borde + (w - 2 * borde) * (serie.length > 1 ? i / (serie.length - 1) : 0.5);
        linea.setAttribute('x1', px);
        linea.setAttribute('x2', px);
        texto.textContent = `${diaUtc(p.ms)} ${horaUtc(p.ms)} · ${fmt(p.v, 1, ` ${cfg.unit}`)}${clave === 'wind' && !Number.isNaN(p.dir) ? ` ${Math.round(p.dir)}°` : ''}`;
        texto.setAttribute('x', Math.max(L0, Math.min(L0 + w, px)));
        texto.setAttribute('text-anchor', px < L0 + w * 0.3 ? 'start' : (px > L0 + w * 0.7 ? 'end' : 'middle'));
        g.setAttribute('visibility', 'visible');
    };
    svg.addEventListener('pointermove', mover);
    svg.addEventListener('pointerdown', mover);
    svg.addEventListener('pointerleave', () => g.setAttribute('visibility', 'hidden'));
}

function descargarJpg(titulo, archivo, serie, clave) {
    const svg = graficoSvg(serie, clave, 760, 300);          // Siempre apaisado, aunque se pida desde un teléfono
    if (!svg.startsWith('<svg')) return;
    const W = 1200, H = 520, w = W - 48, h = Math.round(w * 300 / 760);
    const url = URL.createObjectURL(new Blob([svg.replace('width="100%"', `width="${w}" height="${h}"`)], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    img.onload = () => {
        const c = document.createElement('canvas'), ctx = c.getContext('2d');
        c.width = W;
        c.height = H;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 20px monospace';
        ctx.fillText(titulo, 24, 34);
        ctx.drawImage(img, 24, 52, w, h);
        c.toBlob((b) => {
            if (!b) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(b);
            a.download = archivo;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        }, 'image/jpeg', 0.94);
        URL.revokeObjectURL(url);
    };
    img.src = url;
}

const BOTON = 'border-radius:4px;padding:2px 7px;cursor:pointer;font-size:11px;font-weight:700;white-space:nowrap;flex-shrink:0;';

function ampliar() {
    document.getElementById('station-chart-modal')?.remove();
    const clave = state.stationVar, cfg = STATION_VARS[clave], s = datos.sitios[elegida], serie = serieDe(elegida, cfg), etiqueta = rango()[2];
    const m = document.createElement('div');
    m.id = 'station-chart-modal';
    m.style.cssText = 'position:fixed;inset:0;z-index:11000;background:rgba(2,6,23,0.85);display:flex;align-items:center;justify-content:center;padding:clamp(8px,2.5vw,16px);font-family:ui-monospace,monospace;';
    m.innerHTML = `
        <div style="background:#0f172a;border:1px solid #475569;border-radius:12px;width:100%;max-width:900px;padding:clamp(10px,3vw,16px);color:#f8fafc;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
                <div style="min-width:0;">
                    <div style="font-size:15px;font-weight:700;overflow-wrap:anywhere;">${esc(s.name)} <span style="color:#34d399;font-size:12px;">${esc(nombreRed(s))}</span></div>
                    <div style="font-size:11px;color:#94a3b8;">${cfg.label} · ${etiqueta} · ${fmt(s.elev, 0, ' m')}</div>
                </div>
                <div style="display:flex;gap:8px;">
                    <button type="button" class="b-jpg" style="${BOTON}background:#059669;color:#fff;border:0;padding:6px 12px;">⬇ JPG</button>
                    <button type="button" class="b-cerrar" aria-label="Cerrar" style="${BOTON}background:#334155;color:#fff;border:0;padding:6px 10px;">✕</button>
                </div>
            </div>
            <div class="lienzo"></div>
        </div>`;
    const cerrar = () => { m.remove(); document.removeEventListener('keydown', tecla); window.removeEventListener('resize', dibujar); }, tecla = (e) => { if (e.key === 'Escape') cerrar(); };
    document.addEventListener('keydown', tecla);
    m.addEventListener('click', (e) => { if (e.target === m) cerrar(); });
    m.querySelector('.b-cerrar').addEventListener('click', cerrar);
    m.querySelector('.b-jpg').addEventListener('click', () => descargarJpg(`${s.name} (${nombreRed(s)}) · ${cfg.label} · ${etiqueta}`, `${s.name}_${clave}.jpg`.replace(/[^\w.-]/g, '_'), serie, clave));
    // A la medida de la pantalla: en el teléfono, más alto que ancho y con la letra a tamaño legible
    const lienzo = m.querySelector('.lienzo');
    function dibujar() {
        lienzo.innerHTML = '';
        const ancho = lienzo.clientWidth, libre = innerHeight - m.firstElementChild.offsetHeight - 24;
        lienzo.innerHTML = graficoSvg(serie, clave, ancho, Math.round(Math.max(150, Math.min(libre, ancho * (ancho < 560 ? 1.05 : 0.4)))));
        activarLectura(m, serie, clave);
    }
    document.body.append(m);
    dibujar();
    window.addEventListener('resize', dibujar);
}

function contenidoFicha() {
    const clave = state.stationVar, cfg = STATION_VARS[clave], s = datos.sitios[elegida], serie = serieDe(elegida, cfg), [, , etiqueta] = rango();
    const v = (c) => (hora === null ? NaN : datos.columnas[c][hora * datos.n + elegida]);
    const dato = (icono, nombre, t, activo) => `<div style="${activo ? 'color:#fff;' : 'color:#cbd5e1;'}">${icono} ${nombre}: <b>${t}</b></div>`;
    const c = document.createElement('div');
    c.style.cssText = 'font:12px/1.45 ui-monospace,monospace;color:#f1f5f9;padding:9px 11px;';
    c.innerHTML = `
        <div style="font-weight:700;color:#fff;font-size:13px;padding-right:26px;overflow-wrap:anywhere;">${esc(s.name)}</div>
        <div style="font-size:10.5px;color:#cbd5e1;margin-bottom:6px;"><b style="color:#34d399;">${esc(nombreRed(s))}</b> · ${fmt(s.elev, 0, ' m')}<br>${hora === null ? 'Sin datos a esta hora' : `${diaUtc(datos.horas[hora])}, ${horaUtc(datos.horas[hora])} · ${horaPeru(datos.horas[hora])} en Perú`}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:2px 10px;font-size:11.5px;margin-bottom:7px;background:#1e293b;padding:5px 8px;border-radius:5px;">
            ${dato('🌧️', 'PP', fmt(v('pp_mm/h'), 1, ' mm/h'), clave === 'pp')}${dato('🌡️', 'T2m', fmt(v('t2m_C'), 1, ' °C'), clave === 't2m')}
            ${dato('💧', 'HR', fmt(v('rh_%'), 0, ' %'), clave === 'rh')}${dato('🌬️', 'V', `${fmt(v('wspd_m/s'), 1, ' m/s')}${Number.isNaN(v('wdir_deg')) ? '' : ` ${Math.round(v('wdir_deg'))}°`}`, clave === 'wind')}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:10.5px;color:#cbd5e1;margin-bottom:4px;">
            <span>${etiqueta}</span>
            <span style="display:flex;gap:5px;">
                <button type="button" class="b-rango" style="${BOTON}background:#1e293b;color:#38bdf8;border:1px solid #38bdf8;">${completo ? '↩ Menos' : '72 h'}</button>
                <button type="button" class="b-ampliar" title="Ampliar" aria-label="Ampliar" style="${BOTON}background:#1e293b;color:#e2e8f0;border:1px solid #64748b;">⛶</button>
            </span>
        </div>
        ${graficoSvg(serie, clave)}
        <div style="font-size:9.5px;color:#94a3b8;margin-top:5px;">${datos.control ? 'Datos con control de calidad' : 'Datos sin control de calidad'} · actualizado ${horaUtc(Date.parse(datos.actualizado))}</div>`;
    // Al redibujar la ficha, el botón tocado sale de la página: sin esto el mapa cree que se tocó fuera y la cierra
    c.addEventListener('click', (e) => e.stopPropagation());
    c.querySelector('.b-rango').addEventListener('click', () => { completo = !completo; pintarFicha(); });
    c.querySelector('.b-ampliar').addEventListener('click', ampliar);
    activarLectura(c, serie, clave);
    return c;
}

// En el teléfono la ficha va pegada a la barra de controles; un globo sobre el mapa se saldría de la pantalla
function hoja() {
    let f = document.getElementById('ficha-estacion');
    if (!f) {
        f = document.createElement('div');
        f.id = 'ficha-estacion';
        f.className = 'hidden fixed inset-x-2 z-[1001] bg-slate-900 border border-slate-600 rounded-xl shadow-2xl';
        const cerrar = document.createElement('button');
        cerrar.className = 'absolute top-1.5 right-1.5 w-8 h-8 text-slate-300 text-lg font-bold z-10';
        cerrar.textContent = '✕';
        cerrar.ariaLabel = 'Cerrar';
        cerrar.addEventListener('click', cerrarFicha);
        f.append(cerrar, document.createElement('div'));
        document.body.append(f);
    }
    return f;
}

function pintarFicha() {
    if (!esMovil() && globo) { globo.setContent(contenidoFicha()); return; }
    const f = hoja();
    f.lastElementChild.replaceWith(contenidoFicha());
    f.style.bottom = `${document.getElementById('bottom-bar').offsetHeight + 6}px`;
}

function abrirFicha(k) {
    const { latlng } = datos.sitios[k], barra = document.getElementById('bottom-bar').offsetHeight;
    cerrarFicha();
    elegida = k;
    if (esMovil()) {
        map.closePopup();
        pintarFicha();
        hoja().classList.remove('hidden');
        map.panInside(latlng, { paddingTopLeft: [30, 110], paddingBottomRight: [30, innerHeight - hoja().getBoundingClientRect().top + 24] });
    } else {
        // El margen evita que quede debajo del título, del perfil o de la barra
        const g = globo = L.popup({ className: 'popup-estacion', minWidth: 312, maxWidth: 312, offset: [0, -6], autoPanPaddingTopLeft: [56, 58], autoPanPaddingBottomRight: [16, barra + 16] })
            .setLatLng(latlng).setContent(contenidoFicha()).openOn(map);
        g.options.autoPan = false;                 // Solo se acomoda al abrir: al cambiar la hora el mapa no se mueve
    }
    capa.redibujar();
}

function cerrarFicha() {
    if (elegida === null) return;
    elegida = null;
    document.getElementById('ficha-estacion')?.classList.add('hidden');
    const g = globo;
    globo = null;
    if (g) map.closePopup(g);
    capa?.redibujar();
}

map.on('popupclose', (e) => { if (globo && e.popup === globo) cerrarFicha(); });

// ==========================================
// 7. TOCAR Y PASAR EL CURSOR
// ==========================================
function bajo(latlng, margen) {
    const p = map.latLngToLayerPoint(latlng);
    let mejor = null, dist = margen;
    for (const e of dibujados) {
        // Distancia al borde del número; para los puntos, a su centro
        const d = e.caja ? Math.hypot(Math.max(e.caja[0] - p.x, 0, p.x - e.caja[2]), Math.max(e.caja[1] - p.y, 0, p.y - e.caja[3])) : Math.hypot(e.x - p.x, e.y - p.y) - 3;
        if (d < dist) { dist = d; mejor = e; }
    }
    return mejor;
}
const activa = () => state.showStations && datos && !state.isSelectingCrossSection;

map.on('click', (e) => {
    if (!activa()) return;
    const p = bajo(e.latlng, L.Browser.mobile ? 18 : 6);
    if (p) abrirFicha(p.i);
    else if (esMovil()) cerrarFicha();
});
let rotulo = null;
map.on('mousemove', (e) => {
    if (L.Browser.mobile) return;
    const p = activa() ? bajo(e.latlng, 4) : null;
    if (!p || p.i === elegida) { rotulo?.remove(); return; }
    map.getContainer().style.cursor = 'pointer';
    const cfg = STATION_VARS[state.stationVar], s = datos.sitios[p.i], t = document.createElement('span'), b = document.createElement('b');
    b.textContent = s.name;
    t.append(b, ` ${fmt(p.v, 1)} ${cfg.unit}`);
    rotulo ??= L.tooltip({ direction: 'top', offset: [0, -9] });
    rotulo.setLatLng(s.latlng).setContent(t).addTo(map);
});
addEventListener('resize', () => { if (elegida !== null && esMovil()) pintarFicha(); });

// ==========================================
// 8. ENCENDER, CAMBIAR DE VARIABLE Y ESTILO
// ==========================================
let refresco = null;

export async function setStationsVisible(visible) {
    state.showStations = visible;
    document.getElementById('stations-var-wrap')?.classList.toggle('hidden', !visible);
    clearInterval(refresco);
    if (!visible) {
        cerrarFicha();
        rotulo?.remove();
        capa?.remove();
        dibujados = [];
        drawStationsColorbar(state.stationVar);
        return;
    }
    // El archivo se renueva unas tres veces por hora: con la página abierta se vuelve a consultar sin recargar
    refresco = setInterval(async () => {
        if (document.hidden) return;
        const antes = datos, id = elegida === null ? null : datos.sitios[elegida].id;
        if (await loadStationsData(true) === antes) return;
        if (id !== null) { const k = datos.sitios.findIndex((s) => s.id === id); if (k < 0) cerrarFicha(); else elegida = k; }
        renderStationsFrame();
    }, 5 * 60 * 1000);
    await loadStationsData();
    if (datos) renderStationsFrame(); else drawStationsColorbar(state.stationVar);
}

export function setStationsVariable(clave) {
    if (!STATION_VARS[clave]) return;
    state.stationVar = clave;
    renderStationsFrame();
}

export function setStationsStyle(cambios = {}) {
    Object.assign(estilo, cambios);
    renderStationsFrame();
}
