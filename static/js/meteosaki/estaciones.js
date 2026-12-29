// static/js/meteosaki/estaciones.js
import { state, STATIONS_JSON_URL } from './config.js';
import { map } from './mapa.js';

let stationsRaw = null;
let stationsById = new Map();
let stationsTimesMs = [];
let stationsLayerGroup = null;
let isLoading = false;

// Estado del popup abierto para persistir al cambiar de variable
let activeStationId = null;
let activeShowFull = false;
let activePopupInstance = null;
let activeMarkerRef = null;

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
            if (v <= 0)    return '#64748b';
            if (v < 0.5)   return '#38bdf8';
            if (v < 2)     return '#0284c7';
            if (v < 5)     return '#22c55e';
            if (v < 10)    return '#facc15';
            if (v < 20)    return '#f97316';
            return '#e11d48';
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
        idx: 4,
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
            const parsed = Date.parse(tKey.endsWith('Z') ? tKey : `${tKey}Z`);
            if (!isNaN(parsed)) return parsed;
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
// 4. FLECHA SVG PARA VECTORES DE VIENTO EN MAPA
// ==========================================
function createWindArrowIcon(speed, dirDeg) {
    const color = STATION_VARS.wind.colorFn(speed);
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
// 5. SERIES DE TIEMPO, VECTORES Y EXPORTACIÓN JPG
// ==========================================
function fmt(val, dec = 1, unit = '') {
    return val === null || val === undefined || isNaN(val) ? 'S/D' : `${Number(val).toFixed(dec)}${unit}`;
}

function getStationSeries(stationId, varKey) {
    const cfg = STATION_VARS[varKey];
    const times = stationsRaw?.times || [];
    const series = [];
    for (let i = 0; i < times.length; i++) {
        const tStr = times[i];
        const tMs = stationsTimesMs[i];
        const rows = stationsRaw.data?.[tStr] || [];
        const row = rows.find((r) => r[0] === stationId);
        const val = row ? row[cfg.idx] : null;
        const wdir = row ? row[5] : null;
        series.push({
            tStr,
            tMs,
            val: (val !== null && val !== undefined && !isNaN(val)) ? Number(val) : null,
            wdir: (wdir !== null && wdir !== undefined && !isNaN(wdir)) ? Number(wdir) : null,
        });
    }
    return series;
}

function getSatelliteWindowMs() {
    if (state.syncedFrames?.length >= 2) {
        return [
            state.syncedFrames[0].tMs,
            state.syncedFrames[state.syncedFrames.length - 1].tMs,
        ];
    }
    if (stationsTimesMs.length > 0) {
        const tMax = stationsTimesMs[stationsTimesMs.length - 1];
        return [tMax - 12 * 3600 * 1000, tMax];
    }
    return [null, null];
}

function buildSeriesSvg(series, varKey, activeTimeStr, { expanded = false } = {}) {
    const cfg = STATION_VARS[varKey];
    const valid = series.filter((p) => p.val !== null);
    if (valid.length === 0) {
        return `<div style="font-size:11px; color:#94a3b8; text-align:center; padding:18px 0;">Sin datos en este rango</div>`;
    }

    const W = expanded ? 760 : 280;
    const H = expanded ? 300 : 108;
    const padL = expanded ? 48 : 30;
    const padR = expanded ? 18 : 10;
    const padT = expanded ? 18 : 10;
    const padB = expanded ? 34 : 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = valid.map((p) => p.val);
    let yMin = (varKey === 'pp' || varKey === 'wind') ? 0 : Math.min(...vals);
    let yMax = Math.max(...vals);
    if (yMax <= yMin) yMax = yMin + (varKey === 'pp' ? 5 : 1);
    else if (varKey !== 'pp' && varKey !== 'wind') {
        const margin = (yMax - yMin) * 0.1;
        yMin -= margin;
        yMax += margin;
    }

    const tMin = series[0].tMs;
    const tMax = series[series.length - 1].tMs;
    const tSpan = Math.max(1, tMax - tMin);

    const xOf = (tMs) => padL + ((tMs - tMin) / tSpan) * plotW;
    const yOf = (v) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    let shape = '';
    if (varKey === 'pp') {
        const barW = Math.max(expanded ? 5 : 2.5, plotW / Math.max(1, series.length) - 1.5);
        shape = valid.map((p) => {
            const x = xOf(p.tMs) - barW / 2;
            const y = yOf(p.val);
            const h = Math.max(p.val > 0 ? 2 : 0, padT + plotH - y);
            return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${cfg.colorFn(p.val)}" opacity="0.92"/>`;
        }).join('');
    } else if (varKey === 'wind') {
        // Línea suave de velocidad (m/s) + flecha orientada hacia donde VA el viento en cada punto
        const pts = valid.map((p) => `${xOf(p.tMs).toFixed(1)},${yOf(p.val).toFixed(1)}`).join(' ');
        const line = `<polyline fill="none" stroke="rgba(167,139,250,0.55)" stroke-width="${expanded ? 2 : 1.2}" points="${pts}"/>`;
        const arrowLen = expanded ? 14 : 8.5;
        const headLen = expanded ? 5.5 : 3.5;

        const arrows = valid.map((p) => {
            const cx = xOf(p.tMs);
            const cy = yOf(p.val); // Si wspd == 0, queda alineado exactamente en y = 0 (base del eje)
            const col = cfg.colorFn(p.val);

            if (p.val < 0.2 || p.wdir === null || isNaN(p.wdir)) {
                return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${expanded ? 3 : 2}" fill="#94a3b8" stroke="#0f172a" stroke-width="0.6"/>`;
            }
            const toRad = (((p.wdir + 180) % 360) * Math.PI) / 180;
            const dx = Math.sin(toRad);
            const dy = -Math.cos(toRad);
            const x1 = cx - dx * (arrowLen * 0.45);
            const y1 = cy - dy * (arrowLen * 0.45);
            const x2 = cx + dx * (arrowLen * 0.55);
            const y2 = cy + dy * (arrowLen * 0.55);

            const lx = x2 - dx * headLen - dy * (headLen * 0.65);
            const ly = y2 - dy * headLen + dx * (headLen * 0.65);
            const rx = x2 - dx * headLen + dy * (headLen * 0.65);
            const ry = y2 - dy * headLen - dx * (headLen * 0.65);

            return `
                <line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="${expanded ? 2.1 : 1.5}" stroke-linecap="round"/>
                <polygon points="${x2.toFixed(1)},${y2.toFixed(1)} ${lx.toFixed(1)},${ly.toFixed(1)} ${rx.toFixed(1)},${ry.toFixed(1)}" fill="${col}"/>
            `;
        }).join('');
        shape = line + arrows;
    } else {
        const strokeColor = varKey === 't2m' ? '#f59e0b' : '#38bdf8';
        const pts = valid.map((p) => `${xOf(p.tMs).toFixed(1)},${yOf(p.val).toFixed(1)}`).join(' ');
        shape = `<polyline fill="none" stroke="${strokeColor}" stroke-width="${expanded ? 2.4 : 1.8}" points="${pts}"/>` +
            valid.map((p) => `<circle cx="${xOf(p.tMs).toFixed(1)}" cy="${yOf(p.val).toFixed(1)}" r="${expanded ? 3.2 : 1.8}" fill="${cfg.colorFn(p.val)}"/>`).join('');
    }

    const activePt = series.find((p) => p.tStr === activeTimeStr);
    const activeLine = activePt
        ? `<line x1="${xOf(activePt.tMs).toFixed(1)}" y1="${padT}" x2="${xOf(activePt.tMs).toFixed(1)}" y2="${padT + plotH}" stroke="#10b981" stroke-width="${expanded ? 1.8 : 1.2}" stroke-dasharray="3,2"/>`
        : '';

    const lblIni = series[0].tStr.slice(5, 16).replace('T', ' ');
    const lblFin = series[series.length - 1].tStr.slice(5, 16).replace('T', ' ');
    const fontAxis = expanded ? 11 : 8;
    const yMid = (yMin + yMax) / 2;

    return `
        <svg class="station-series-svg" width="100%" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"
             style="display:block; background:#020617; border:1px solid #334155; border-radius:4px;">
            <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>
            <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>
            <line x1="${padL}" y1="${(padT + plotH / 2).toFixed(1)}" x2="${padL + plotW}" y2="${(padT + plotH / 2).toFixed(1)}" stroke="#1e293b" stroke-width="0.8" stroke-dasharray="2,3"/>
            <text x="${padL - 4}" y="${padT + fontAxis}" font-size="${fontAxis}" fill="#cbd5e1" text-anchor="end">${yMax.toFixed(varKey === 'rh' ? 0 : 1)}</text>
            <text x="${padL - 4}" y="${(padT + plotH / 2 + fontAxis / 3).toFixed(1)}" font-size="${fontAxis}" fill="#94a3b8" text-anchor="end">${yMid.toFixed(varKey === 'rh' ? 0 : 1)}</text>
            <text x="${padL - 4}" y="${padT + plotH}" font-size="${fontAxis}" fill="#cbd5e1" text-anchor="end">${yMin.toFixed(varKey === 'rh' ? 0 : 1)}</text>
            ${activeLine}
            ${shape}
            <text x="${padL}" y="${H - 5}" font-size="${fontAxis}" fill="#94a3b8" text-anchor="start">${lblIni}Z</text>
            <text x="${padL + plotW}" y="${H - 5}" font-size="${fontAxis}" fill="#94a3b8" text-anchor="end">${lblFin}Z</text>
        </svg>
    `;
}

function downloadSvgAsJpg(svgEl, titleText, filename) {
    if (!svgEl) return;
    const clone = svgEl.cloneNode(true);
    const W = 1200, H = 520;
    clone.setAttribute('width', String(W));
    clone.setAttribute('height', String(H));

    const serializer = new XMLSerializer();
    const svgString = serializer.serializeToString(clone);
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const img = new Image();
    img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 20px monospace';
        ctx.fillText(titleText, 24, 34);
        ctx.drawImage(img, 24, 52, W - 48, H - 76);

        canvas.toBlob((jpgBlob) => {
            if (!jpgBlob) return;
            const dlUrl = URL.createObjectURL(jpgBlob);
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(dlUrl), 2000);
        }, 'image/jpeg', 0.94);

        URL.revokeObjectURL(url);
    };
    img.src = url;
}

function openExpandedChartModal(st, series, varKey, activeTimeStr, rangeLabel) {
    document.getElementById('station-chart-modal')?.remove();
    const cfg = STATION_VARS[varKey];
    const titleText = `${st.name} (${st.net}) — ${cfg.label} | ${rangeLabel}`;

    const modal = document.createElement('div');
    modal.id = 'station-chart-modal';
    modal.style.cssText = 'position:fixed; inset:0; z-index:11000; background:rgba(2,6,23,0.82); backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center; padding:16px; font-family:ui-monospace,monospace;';

    modal.innerHTML = `
        <div style="background:#0f172a; border:1px solid #475569; border-radius:12px; width:100%; max-width:900px; padding:16px; box-shadow:0 25px 50px rgba(0,0,0,0.6); color:#f8fafc;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:12px;">
                <div>
                    <div style="font-size:15px; font-weight:700;">${st.name} <span style="color:#34d399; font-size:12px;">(${st.net})</span></div>
                    <div style="font-size:11px; color:#94a3b8;">${cfg.label} — ${rangeLabel} | Alt: ${fmt(st.elev, 0, ' m')}</div>
                </div>
                <div style="display:flex; gap:8px;">
                    <button type="button" class="btn-dl-jpg" style="background:#059669; color:#fff; border:none; border-radius:6px; padding:6px 12px; font-size:12px; font-weight:700; cursor:pointer;">⬇ JPG</button>
                    <button type="button" class="btn-close-modal" style="background:#334155; color:#fff; border:none; border-radius:6px; padding:6px 10px; font-size:13px; font-weight:700; cursor:pointer;">✕</button>
                </div>
            </div>
            ${buildSeriesSvg(series, varKey, activeTimeStr, { expanded: true })}
        </div>
    `;

    modal.querySelector('.btn-close-modal')?.addEventListener('click', () => modal.remove());
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    modal.querySelector('.btn-dl-jpg')?.addEventListener('click', () => {
        const svgEl = modal.querySelector('.station-series-svg');
        const safeName = `${st.name}_${varKey}`.replace(/[^a-zA-Z0-9_-]/g, '_');
        downloadSvgAsJpg(svgEl, titleText, `${safeName}.jpg`);
    });

    document.body.appendChild(modal);
}

function buildPopupElement(st, row, timeStr, varKey) {
    const [, t2m, rh, pp, wspd, wdir] = row;
    const cfg = STATION_VARS[varKey];
    const fullSeries = getStationSeries(st.id, varKey);
    const [satMin, satMax] = getSatelliteWindowMs();
    const satSeries = fullSeries.filter((p) => (satMin === null || p.tMs >= satMin) && (satMax === null || p.tMs <= satMax));

    const container = document.createElement('div');
    container.style.cssText = 'font-size:12px; line-height:1.4; min-width:280px; background:#0f172a; color:#f1f5f9; padding:8px 10px; border-radius:8px; border:1px solid #334155; font-family:ui-monospace,monospace;';

    const render = () => {
        const activeSeries = activeShowFull ? fullSeries : (satSeries.length >= 2 ? satSeries : fullSeries);
        const rangeLabel = activeShowFull ? 'Últimas 72h (3 días)' : (state.goesVar !== 'none' ? 'Rango Satélite GOES' : 'Últimas 12h');
        const btnRangeText = activeShowFull ? '↩ Satélite' : '⏪ 72h';

        container.innerHTML = `
            <div style="font-weight:700; color:#ffffff; font-size:13px; margin-bottom:2px;">${st.name}</div>
            <div style="font-size:10px; color:#cbd5e1; margin-bottom:6px;">
                Red: <b style="color:#34d399;">${st.net}</b> | Alt: <b>${fmt(st.elev, 0, ' m')}</b>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:3px 10px; font-size:11px; margin-bottom:6px; background:#1e293b; padding:5px 7px; border-radius:5px;">
                <div>🌧️ PP: <b>${fmt(pp, 1, ' mm/h')}</b></div>
                <div>🌡️ T2m: <b>${fmt(t2m, 1, ' °C')}</b></div>
                <div>💧 HR: <b>${fmt(rh, 0, ' %')}</b></div>
                <div>🌬️ V: <b>${fmt(wspd, 1, ' m/s')}</b> (${fmt(wdir, 0, '°')})</div>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; font-size:10px; color:#cbd5e1; margin-bottom:3px;">
                <span><b>${cfg.label}</b> — ${rangeLabel}</span>
                <span style="display:flex; gap:4px;">
                    <button type="button" class="btn-expand-chart" title="Expandir gráfico" style="background:#1e293b; color:#e2e8f0; border:1px solid #64748b; border-radius:4px; padding:1px 5px; cursor:pointer; font-size:10px;">⛶</button>
                    <button type="button" class="btn-jpg-popup" title="Descargar JPG" style="background:#064e3b; color:#6ee7b7; border:1px solid #10b981; border-radius:4px; padding:1px 5px; cursor:pointer; font-size:10px;">JPG</button>
                </span>
            </div>
            ${buildSeriesSvg(activeSeries, varKey, timeStr, { expanded: false })}
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px; padding-top:4px; border-top:1px solid #334155;">
                <span style="font-size:9px; color:#94a3b8;">Dato: ${timeStr.replace('T', ' ').slice(0, 16)} UTC</span>
                <button type="button" class="btn-toggle-72h" style="font-size:10px; background:#1e293b; color:#38bdf8; border:1px solid #38bdf8; border-radius:4px; padding:2px 6px; cursor:pointer; font-weight:700;">
                    ${btnRangeText}
                </button>
            </div>
        `;

        container.querySelector('.btn-toggle-72h')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            activeShowFull = !activeShowFull;
            render();
        });

        container.querySelector('.btn-expand-chart')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openExpandedChartModal(st, activeSeries, varKey, timeStr, rangeLabel);
        });

        container.querySelector('.btn-jpg-popup')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const svgEl = container.querySelector('.station-series-svg');
            const safeName = `${st.name}_${varKey}`.replace(/[^a-zA-Z0-9_-]/g, '_');
            downloadSvgAsJpg(svgEl, `${st.name} (${st.net}) — ${cfg.label}`, `${safeName}.jpg`);
        });
    };

    render();
    return container;
}

// ==========================================
// 6. COLORBAR Y RENDERIZADO DE CAPA
// ==========================================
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
    if (grad) {
        grad.style.background = cfg.gradient;
        grad.style.height = '8px';
        grad.style.width = '100%';
    }
    if (ticks) ticks.innerHTML = cfg.ticks.map((t) => `<span>${t}</span>`).join('');
}

export async function setStationsVisible(visible) {
    state.showStations = visible;
    const varWrap = document.getElementById('stations-var-wrap');
    if (varWrap) varWrap.classList.toggle('hidden', !visible);

    if (!visible) {
        if (stationsLayerGroup) stationsLayerGroup.clearLayers();
        activeStationId = null;
        activePopupInstance = null;
        activeMarkerRef = null;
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

function computeRadius(val, cfg) {
    const zoomFactor = stationStyle.zoomScale
        ? Math.max(0.55, Math.min(1.8, Math.pow(1.12, map.getZoom() - 6)))
        : 1.0;

    if (!stationStyle.proportional) {
        return stationStyle.baseRadius * zoomFactor;
    }
    const min = stationStyle.vmin !== null ? stationStyle.vmin : cfg.min;
    const max = stationStyle.vmax !== null ? stationStyle.vmax : cfg.max;
    const span = Math.max(1e-6, max - min);
    const norm = Math.max(0, Math.min(1, (val - min) / span));
    return (stationStyle.baseRadius * 0.65 + norm * stationStyle.baseRadius * 1.4) * zoomFactor;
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
    const timeKey = findExactHourStationKey(targetMs);
    const rows = timeKey ? (stationsRaw.data?.[timeKey] || []) : [];

    // Si no hay datos de estaciones para esta hora, solo se muestra el satélite
    if (!rows.length) {
        drawStationsColorbar(varKey, '');
        return;
    }

    let reopened = false;

    for (const row of rows) {
        const st = stationsById.get(row[0]);
        if (!st) continue;

        let marker = null;

        if (varKey === 'wind') {
            const wspd = row[4];
            const wdir = row[5];
            if (wspd === null || isNaN(wspd) || wdir === null || isNaN(wdir)) continue;
            if (!stationStyle.showZeros && wspd <= 0) continue;
            if (stationStyle.vmin !== null && wspd < stationStyle.vmin) continue;
            if (stationStyle.vmax !== null && wspd > stationStyle.vmax) continue;

            if (wspd < 0.2) {
                marker = L.circleMarker([st.lat, st.lon], {
                    pane: 'stationsPane',
                    radius: Math.max(2.5, computeRadius(wspd, cfg) * 0.6),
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
            if (varKey === 'pp' && !stationStyle.showZeros && val <= 0) continue;
            if (stationStyle.vmin !== null && val < stationStyle.vmin) continue;
            if (stationStyle.vmax !== null && val > stationStyle.vmax) continue;

            marker = L.circleMarker([st.lat, st.lon], {
                pane: 'stationsPane',
                radius: computeRadius(val, cfg),
                fillColor: cfg.colorFn(val),
                color: '#0f172a',
                weight: val > 0 && varKey === 'pp' ? 1.2 : 0.8,
                fillOpacity: varKey === 'pp' && val === 0 ? 0.55 : 0.95,
            });
        }

        const popupEl = () => buildPopupElement(st, row, timeKey, varKey);
        marker.bindPopup(popupEl, { maxWidth: 325, autoPan: false });

        marker.on('popupopen', (e) => {
            activeStationId = st.id;
            activePopupInstance = e.popup;
            activeMarkerRef = marker;
        });

        marker.addTo(stationsLayerGroup);

        if (activeStationId === st.id && !reopened) {
            reopened = true;
            activeMarkerRef = marker;
            const content = buildPopupElement(st, row, timeKey, varKey);
            if (activePopupInstance && map.hasLayer(activePopupInstance)) {
                activePopupInstance.setLatLng([st.lat, st.lon]).setContent(content);
            } else {
                marker.openPopup();
                activePopupInstance = marker.getPopup();
            }
        }
    }

    drawStationsColorbar(varKey, timeKey);
}

map.on('popupclose', (e) => {
    if (activePopupInstance && e.popup === activePopupInstance) {
        activeStationId = null;
        activePopupInstance = null;
        activeMarkerRef = null;
    }
});

const stationStyle = {
    proportional: false,
    colormap: 'default',
    baseRadius: 6,
    zoomScale: true,
    showZeros: false,
    vmin: null,
    vmax: null,
    maxDelayMs: 90 * 60 * 1000, // Si el JSON va atrasado >90 min, no intersecta; solo se ve GOES
};

export function setStationsStyle(patch = {}) {
    Object.assign(stationStyle, patch);
    if (state.showStations && stationsRaw) {
        const sliderVal = Number(document.getElementById('time-slider')?.value ?? 0);
        renderStationsFrame(sliderVal);
    }
}

map.on('zoomend', () => {
    if (state.showStations && stationsRaw && stationStyle.zoomScale) {
        const sliderVal = Number(document.getElementById('time-slider')?.value ?? 0);
        renderStationsFrame(sliderVal);
    }
});


function toHourKeyUtc(targetMs) {
    if (targetMs === null || isNaN(targetMs)) return null;
    const hourMs = Math.floor(targetMs / 3600000) * 3600000;
    return new Date(hourMs).toISOString().slice(0, 19); // "YYYY-MM-DDTHH:00:00"
}

function findExactHourStationKey(targetMs) {
    const data = stationsRaw?.data;
    if (!data) return null;

    const hourKey = toHourKeyUtc(targetMs);
    if (!hourKey) return null;

    if (Object.prototype.hasOwnProperty.call(data, hourKey)) {
        return hourKey;
    }

    // Fallback por si el JSON trae claves con "Z" o sin ceros distintos
    const prefix = hourKey.slice(0, 13); // "YYYY-MM-DDTHH"
    return Object.keys(data).find((k) => k.startsWith(prefix)) || null;
}
