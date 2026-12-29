// static/js/meteosaki/estaciones.js
import { state, STATIONS_JSON_URL } from './config.js';
import { map } from './mapa.js';

let stationsRaw = null;
let stationsById = new Map();
let stationsTimesMs = [];
let stationsLayerGroup = null;
let isLoading = false;

// ==========================================
// 1. CONFIGURACIÓN DE VARIABLES Y COLORBAR
// ==========================================
export const STATION_VARS = {
    pp: {
        label: 'Precipitación (mm/h)',
        idx: 3,
        unit: 'mm/h',
        min: 0,
        max: 20,
        ticks: ['0', '0.5', '2', '5', '10', '20+'],
        gradient: 'linear-gradient(to right, #94a3b8 0%, #38bdf8 10%, #0284c7 25%, #22c55e 45%, #facc15 65%, #f97316 80%, #dc2626 92%, #9333ea 100%)',
        colorFn: (v) => {
            if (v === null || isNaN(v)) return '#475569';
            if (v <= 0)    return '#64748b'; // Seco (gris sutil para no tapar el satélite)
            if (v < 0.5)   return '#38bdf8'; // Traza / llovizna
            if (v < 2)     return '#0284c7'; // Ligera
            if (v < 5)     return '#22c55e'; // Moderada
            if (v < 10)    return '#facc15'; // Fuerte
            if (v < 20)    return '#f97316'; // Muy fuerte
            return '#e11d48';                // Extrema
        },
        radiusFn: (v) => (v !== null && v > 0 ? Math.min(11, 5.5 + Math.log1p(v) * 1.8) : 3.5),
    },
    t2m: {
        label: 'Temp. 2m (°C)',
        idx: 1,
        unit: '°C',
        min: -5,
        max: 40,
        ticks: ['-5°C', '5°C', '15°C', '25°C', '32°C', '40°C'],
        gradient: 'linear-gradient(to right, #6366f1, #06b6d4, #22c55e, #facc15, #f97316, #dc2626)',
        colorFn: (v) => interpHex(v, [
            [-5, '#6366f1'], [5, '#06b6d4'], [15, '#22c55e'],
            [25, '#facc15'], [32, '#f97316'], [40, '#dc2626'],
        ]),
        radiusFn: () => 5.5,
    },
    rh: {
        label: 'Humedad Relativa (%)',
        idx: 2,
        unit: '%',
        min: 0,
        max: 100,
        ticks: ['0%', '20%', '40%', '60%', '80%', '100%'],
        gradient: 'linear-gradient(to right, #78350f, #d97706, #fde047, #86efac, #06b6d4, #1e3a8a)',
        colorFn: (v) => interpHex(v, [
            [0, '#78350f'], [25, '#d97706'], [50, '#fde047'],
            [70, '#86efac'], [85, '#06b6d4'], [100, '#1e3a8a'],
        ]),
        radiusFn: () => 5.5,
    },
    wind: {
        label: 'Viento (m/s y dir.)',
        idx: 4, // wspd_m/s (y 5 es wdir_deg)
        unit: 'm/s',
        min: 0,
        max: 20,
        ticks: ['0', '3', '6', '10', '15', '20+'],
        gradient: 'linear-gradient(to right, #94a3b8, #38bdf8, #22c55e, #facc15, #f97316, #dc2626, #a855f7)',
        colorFn: (v) => interpHex(v, [
            [0, '#94a3b8'], [3, '#38bdf8'], [6, '#22c55e'],
            [10, '#facc15'], [15, '#f97316'], [20, '#dc2626'], [25, '#a855f7'],
        ]),
        radiusFn: () => 5.5,
    },
};

function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function interpHex(val, stops) {
    if (val === null || isNaN(val)) return '#475569';
    if (val <= stops[0][0]) return stops[0][1];
    if (val >= stops[stops.length - 1][0]) return stops[stops.length - 1][1];
    for (let i = 0; i < stops.length - 1; i++) {
        const [v0, h0] = stops[i];
        const [v1, h1] = stops[i + 1];
        if (val >= v0 && val <= v1) {
            const f = (val - v0) / (v1 - v0);
            const c0 = hexToRgb(h0), c1 = hexToRgb(h1);
            const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
            const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
            const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
            return `rgb(${r},${g},${b})`;
        }
    }
    return stops[0][1];
}

// ==========================================
// 2. CARGA DEL JSON (LAZY)
// ==========================================
export async function loadStationsData() {
    if (stationsRaw) return stationsRaw;
    if (isLoading) return null;
    isLoading = true;
    try {
        const res = await fetch(`${STATIONS_JSON_URL}?t=${Math.floor(Date.now() / 600000)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        stationsRaw = await res.json();

        stationsById = new Map();
        for (const s of stationsRaw.stations || []) {
            // [sid, name, net, lat, lon, elev]
            stationsById.set(s[0], { id: s[0], name: s[1], net: s[2], lat: s[3], lon: s[4], elev: s[5] });
        }

        stationsTimesMs = (stationsRaw.times || []).map((t) => Date.parse(t.endsWith('Z') ? t : `${t}Z`));
        return stationsRaw;
    } catch (err) {
        console.error('Error cargando estaciones_met_3d.json:', err);
        return null;
    } finally {
        isLoading = false;
    }
}

// ==========================================
// 3. SINCRONIZACIÓN DE HORA CON EL SLIDER
// ==========================================
function parseModelBaseUtcMs() {
    const str = String(state.fechaActual || '').replace(/\D/g, '');
    if (str.length < 10) return null;
    const y = parseInt(str.substring(0, 4), 10);
    const m = parseInt(str.substring(4, 6), 10) - 1;
    const d = parseInt(str.substring(6, 8), 10);
    const h = parseInt(str.substring(8, 10), 10);
    return Date.UTC(y, m, d, h, 0, 0);
}

function getTargetUtcMs(sliderVal) {
    if (state.goesVar !== 'none' && state.syncedFrames?.length > 0) {
        const idx = Math.max(0, Math.min(Number(sliderVal), state.syncedFrames.length - 1));
        const tKey = state.syncedFrames[idx]?.tKey;
        if (tKey) {
            const iso = tKey.endsWith('Z') ? tKey : `${tKey}:00Z`.replace(':00:00Z', ':00Z');
            const parsed = Date.parse(tKey.endsWith('Z') ? tKey : `${tKey}Z`);
            if (!isNaN(parsed)) return parsed;
            const parsedIso = Date.parse(iso);
            if (!isNaN(parsedIso)) return parsedIso;
        }
    }
    const baseMs = parseModelBaseUtcMs();
    if (baseMs !== null) return baseMs + Number(sliderVal) * 3 * 3600 * 1000;
    return null;
}

function findClosestStationTime(targetMs) {
    const times = stationsRaw?.times || [];
    if (times.length === 0) return null;
    if (targetMs === null || isNaN(targetMs)) return times[times.length - 1];

    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < stationsTimesMs.length; i++) {
        const diff = Math.abs(stationsTimesMs[i] - targetMs);
        if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
        }
    }
    return times[bestIdx];
}

// ==========================================
// 4. FLECHA SVG PARA VECTORES DE VIENTO
// ==========================================
function createWindArrowIcon(speed, dirDeg) {
    const color = STATION_VARS.wind.colorFn(speed);
    // Convención meteorológica: wdir_deg es de dónde VIENE el viento.
    // Para apuntar hacia dónde VA el viento, sumamos 180°.
    const toDeg = (dirDeg + 180) % 360;
    const size = Math.round(Math.min(34, 18 + (speed || 0) * 0.75));
    const half = size / 2;

    const svg = `
        <svg width="${size}" height="${size}" viewBox="0 0 24 24"
             style="transform: rotate(${toDeg}deg); filter: drop-shadow(0 0 1.5px rgba(0,0,0,0.95)); overflow: visible;">
            <line x1="12" y1="20" x2="12" y2="5" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>
            <polygon points="12,2 7.5,9.5 16.5,9.5" fill="${color}" stroke="#0f172a" stroke-width="0.6"/>
        </svg>`;

    return L.divIcon({
        className: 'station-wind-icon',
        html: svg,
        iconSize: [size, size],
        iconAnchor: [half, half],
    });
}

// ==========================================
// 5. POPUP, COLORBAR Y RENDERIZADO
// ==========================================
function fmt(val, dec = 1, unit = '') {
    return val === null || val === undefined || isNaN(val) ? 'S/D' : `${Number(val).toFixed(dec)}${unit}`;
}

function buildPopupHtml(st, row, timeStr) {
    const [, t2m, rh, pp, wspd, wdir] = row;
    return `
        <div style="font-size:12px; line-height:1.45; min-width:190px;">
            <div style="font-weight:700; color:#f8fafc; margin-bottom:2px;">${st.name}</div>
            <div style="font-size:10px; color:#94a3b8; margin-bottom:6px;">
                Red: <b style="color:#e2e8f0;">${st.net}</b> | Alt: ${fmt(st.elev, 0, ' m')}
            </div>
            <div style="display:grid; grid-template-columns:auto 1fr; gap:2px 10px;">
                <span>🌧️ PP:</span>    <b>${fmt(pp, 1, ' mm/h')}</b>
                <span>🌡️ T2m:</span>   <b>${fmt(t2m, 1, ' °C')}</b>
                <span>💧 HR:</span>    <b>${fmt(rh, 0, ' %')}</b>
                <span>🌬️ Viento:</span><b>${fmt(wspd, 1, ' m/s')} (${fmt(wdir, 0, '°')})</b>
            </div>
            <div style="font-size:10px; color:#94a3b8; margin-top:6px; border-top:1px solid #334155; padding-top:4px;">
                Hora dato: ${timeStr.replace('T', ' ').slice(0, 16)} UTC
            </div>
        </div>
    `;
}

export function drawStationsColorbar(varKey, timeStr = '') {
    const wrap = document.getElementById('stations-colorbar-wrap');
    if (!wrap) return;

    if (!state.showStations || !STATION_VARS[varKey]) {
        wrap.classList.add('hidden');
        return;
    }

    const cfg = STATION_VARS[varKey];
    wrap.classList.remove('hidden');

    const title = document.getElementById('stations-cb-title');
    const grad = document.getElementById('stations-cb-gradient');
    const ticks = document.getElementById('stations-cb-ticks');

    if (title) title.innerText = `Estaciones: ${cfg.label}${timeStr ? ` (${timeStr.slice(11, 16)}Z)` : ''}`;
    if (grad) grad.style.background = cfg.gradient;
    if (ticks) ticks.innerHTML = cfg.ticks.map((t) => `<span>${t}</span>`).join('');
}

export async function setStationsVisible(visible) {
    state.showStations = visible;
    const varWrap = document.getElementById('stations-var-wrap');
    if (varWrap) varWrap.classList.toggle('hidden', !visible);

    if (!visible) {
        if (stationsLayerGroup) stationsLayerGroup.clearLayers();
        drawStationsColorbar(state.stationVar, '');
        return;
    }

    await loadStationsData();
    const sliderVal = Number(document.getElementById('time-slider')?.value ?? 0);
    renderStationsFrame(sliderVal);
}

export function setStationsVariable(varKey) {
    if (!STATION_VARS[varKey]) return;
    state.stationVar = varKey;
    if (state.showStations) {
        const sliderVal = Number(document.getElementById('time-slider')?.value ?? 0);
        renderStationsFrame(sliderVal);
    }
}

export function renderStationsFrame(sliderVal = Number(document.getElementById('time-slider')?.value ?? 0)) {
    if (!state.showStations || !stationsRaw) return;

    if (!stationsLayerGroup) {
        stationsLayerGroup = L.layerGroup().addTo(map);
    }
    stationsLayerGroup.clearLayers();

    const varKey = state.stationVar || 'pp';
    const cfg = STATION_VARS[varKey];
    const targetMs = getTargetUtcMs(sliderVal);
    const timeKey = findClosestStationTime(targetMs);
    const rows = stationsRaw.data?.[timeKey] || [];

    for (const row of rows) {
        const st = stationsById.get(row[0]);
        if (!st) continue;

        let marker = null;

        if (varKey === 'wind') {
            const wspd = row[4];
            const wdir = row[5];
            if (wspd === null || isNaN(wspd) || wdir === null || isNaN(wdir)) continue;

            if (wspd < 0.2) {
                // Calma: punto pequeño neutro
                marker = L.circleMarker([st.lat, st.lon], {
                    pane: 'stationsPane',
                    radius: 3.5,
                    fillColor: '#94a3b8',
                    color: '#0f172a',
                    weight: 1,
                    fillOpacity: 0.9,
                });
            } else {
                marker = L.marker([st.lat, st.lon], {
                    pane: 'stationsPane',
                    icon: createWindArrowIcon(wspd, wdir),
                });
            }
        } else {
            const val = row[cfg.idx];
            if (val === null || isNaN(val)) continue;

            marker = L.circleMarker([st.lat, st.lon], {
                pane: 'stationsPane',
                radius: cfg.radiusFn(val),
                fillColor: cfg.colorFn(val),
                color: '#0f172a',
                weight: val > 0 && varKey === 'pp' ? 1.2 : 0.8,
                fillOpacity: varKey === 'pp' && val === 0 ? 0.55 : 0.95,
            });
        }

        marker.bindPopup(buildPopupHtml(st, row, timeKey), { maxWidth: 260 });
        marker.addTo(stationsLayerGroup);
    }

    drawStationsColorbar(varKey, timeKey);
}