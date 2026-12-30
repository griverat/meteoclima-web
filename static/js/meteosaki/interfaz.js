import {
    state, escalas, latInicio, latFin, lonInicio, lonFin,
    dx, dy, width, height, limitesData
} from './config.js';
import { setStationsVisible, setStationsVariable, setStationsStyle } from './estaciones.js';
import {
    map, cargarMapaBase, applyLayerStyles,
    setBordersVisible, setBordersColor,
    setStatesVisible, setStatesColor,
    setLabelsVisible, setRoadsVisible
} from './mapa.js';
import { actualizarMapa, descargarCapa, renderizarCalor, renderizarViento, pasoEnMemoria, precargarPasos } from './datos.js';
import { initGoesSystem, buildSyncedFrames, setRiversVisible, drawGoesColorbar, animarRayos, cuadroGoesEnMemoria, precargarAnimacionGoes, horaDelModelo, cuadroMasCercano } from './goes_controller.js';
import { initAlertsUI } from './alertas.js';
import { iniciarCorte } from './corte.js';

// ==========================================
// 1. FORMATO DE FECHAS
// ==========================================
function resetearControlesPorDefecto() {
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val;
    };

    // 1. Valores por defecto de los selectores y slider
    setVal('model-select', 'ecmwf');
    setVal('var-select', 'none'); // Ajusta si tu variable inicial es otra (ej. 'tp' o 'r')
    setVal('level-select', 'surface');
    setVal('sat-select', 'none');
    setVal('time-slider', '0');

    // 2. Sincronizar estado lógico en config.js
    state.activeModel = 'ecmwf';
    state.goesVar = 'none';
    state.showGLM = false;
    state.lastModelIdx = null;

    // 3. Asegurar que el selector de niveles y los grupos estén habilitados/visibles
    const levelSelect = document.getElementById('level-select');
    const optgroupLevels = document.getElementById('optgroup-levels');
    const optgroupSfc = document.getElementById('optgroup-sfc');
    if (levelSelect) {
        levelSelect.disabled = false;
        levelSelect.classList.remove('opacity-50', 'cursor-not-allowed');
    }
    if (optgroupLevels) optgroupLevels.style.display = 'block';
    if (optgroupSfc) optgroupSfc.style.display = 'block';

    // 4. Resetear botón de Rayos GLM
    const btnGlm = document.getElementById('btn-glm-toggle');
    if (btnGlm) {
        btnGlm.disabled = true;
        btnGlm.innerText = '⚡ Rayos: OFF';
        btnGlm.className = 'px-2 py-0.5 bg-slate-700 text-slate-300 rounded transition font-bold border border-slate-600 opacity-40 cursor-not-allowed';
    }
}

export function formatForecastDate(baseDateStr, addedHours) {
    if (!baseDateStr) return `Cargando...`;
    let str = String(baseDateStr).replace(/\D/g, '');

    if (str.length >= 10) {
        let year = parseInt(str.substring(0, 4));
        let month = parseInt(str.substring(4, 6)) - 1;
        let day = parseInt(str.substring(6, 8));
        let hour = parseInt(str.substring(8, 10));

        let dateObj = new Date(Date.UTC(year, month, day, hour, 0, 0));
        dateObj.setUTCHours(dateObj.getUTCHours() + parseInt(addedHours));

        let yF = dateObj.getUTCFullYear();
        let mF = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
        let dF = String(dateObj.getUTCDate()).padStart(2, '0');
        let hF = String(dateObj.getUTCHours()).padStart(2, '0');

        return `${yF}-${mF}-${dF} ${hF}:00 UTC`;
    }
    return `Error de fecha`;
}

export function actualizarTextosFecha(sliderVal) {
    const elDate = document.getElementById('top-date-text');
    const elTimeDisplay = document.getElementById('time-display');
    const modelTag = (state.activeModel || 'ecmwf').toUpperCase();

    if (state.goesVar !== 'none' && state.syncedFrames.length > 0) {
        const idx = Math.max(0, Math.min(Number(sliderVal), state.syncedFrames.length - 1));
        const frame = state.syncedFrames[idx];
        if (frame) {
            if (elDate) elDate.innerText = `🛰️ ${frame.tKey.replace('T', ' ')} UTC  |  ${modelTag}: +${frame.modelIdx * 3}h`;
            if (elTimeDisplay) elTimeDisplay.innerText = `${frame.tKey.slice(11, 16)}Z`;
            return;
        }
    }

    const horasAgregadas = Number(sliderVal) * 3;
    if (elDate) elDate.innerText = `${modelTag} | ${formatForecastDate(state.fechaActual, horasAgregadas)}`;
    if (elTimeDisplay) elTimeDisplay.innerText = `+${horasAgregadas}h`;
}

// ==========================================
// 2. INTERACCIÓN CON EL MAPA (HOVER)
// ==========================================
map.on('mousemove', (e) => {
    const hoverText = document.getElementById('hover-text');
    if (!limitesData.contains(e.latlng)) {
        hoverText.innerText = `📍 Fuera de dominio`;
        return;
    }

    let lat = e.latlng.lat; let lon = e.latlng.lng;
    let y = Math.round((lat - latInicio) / dy);
    let x = Math.round((lon - lonInicio) / dx);

    if (y >= 0 && y < height && x >= 0 && x < width) {
        let idx = y * width + x;
        let varName = document.getElementById('var-select').value;
        let val = state.currentBaseArray ? state.currentBaseArray[idx] : null;
        let unit = escalas[varName] ? escalas[varName].unit : '';
        let txtLat = lat > 0 ? `${lat.toFixed(2)}°N` : `${Math.abs(lat).toFixed(2)}°S`;
        let txtLon = lon > 0 ? `${lon.toFixed(2)}°E` : `${Math.abs(lon).toFixed(2)}°W`;
        let strFinal = `📍 ${txtLat}, ${txtLon} | `;

        if (varName !== 'none' && val !== null && !isNaN(val) && val < 1e20) {
            if (varName !== 'w') strFinal += `${val.toFixed(1)}${unit}`;
        }

        if (state.currentUArray && state.currentVArray) {
            let u = state.currentUArray[idx]; let v = state.currentVArray[idx];
            if (!isNaN(u) && !isNaN(v)) {
                let dir = (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
                let speed = Math.sqrt(u * u + v * v);
                if (varName === 'w') strFinal += `${speed.toFixed(1)} m/s, ${dir.toFixed(0)}°`;
                else strFinal += ` (🌬️ ${speed.toFixed(1)} m/s, ${dir.toFixed(0)}°)`;
            }
        }
        hoverText.innerText = strFinal;
    }
});

// ==========================================
// 3. EVENTOS DOM (UI)
// ==========================================
const LAYER_LABELS = {
    states:  '📍 Departamentos',
    labels:  '🏷️ Etiquetas',
    borders: '🗺️ Fronteras',
    glm:     '⚡ Rayos GLM',
    rivers:  '🌊 Ríos AC',
    wind:    '🌬️ Viento Animado',
    goes:    '🛰️ Satélite GOES',
    model:   '🌡️ Variable Modelo',
    roads:   '🛣️ Vías Críticas',
    stations: '📡 Estaciones Met.',
};

function renderLayerManager() {
    const container = document.getElementById('layer-manager-list');
    if (!container) return;
    container.innerHTML = '';

    state.layerOrder.forEach((layerId, idx) => {
        const opVal = state.layerOpacity[layerId] ?? 1.0;
        const hasToggle = layerId === 'labels' || layerId === 'borders' || layerId === 'states';
        const isChecked = layerId === 'labels'
            ? state.showLabels
            : (layerId === 'borders' ? state.showBorders : state.showStates);

        const colorPickerHtml = layerId === 'borders'
            ? `<input type="color" class="inp-border-color w-5 h-5 bg-transparent border-0 cursor-pointer shrink-0" value="${state.borderColor || '#facc15'}" title="Color de fronteras">`
            : (layerId === 'states'
                ? `<input type="color" class="inp-states-color w-5 h-5 bg-transparent border-0 cursor-pointer shrink-0" value="${state.statesColor || '#e2e8f0'}" title="Color de departamentos">`
                : '');

        const row = document.createElement('div');
        row.className = 'flex items-center justify-between gap-2 bg-slate-900/80 px-2.5 py-1.5 rounded border border-slate-700 text-xs';
        row.innerHTML = `
            <div class="flex items-center gap-1.5 min-w-[140px]">
                <div class="flex flex-col leading-none">
                    <button class="btn-layer-up text-[9px] text-slate-400 hover:text-white disabled:opacity-25" ${idx === 0 ? 'disabled' : ''} title="Subir capa">▲</button>
                    <button class="btn-layer-down text-[9px] text-slate-400 hover:text-white disabled:opacity-25" ${idx === state.layerOrder.length - 1 ? 'disabled' : ''} title="Bajar capa">▼</button>
                </div>
                ${hasToggle ? `<input type="checkbox" class="chk-layer-vis accent-blue-500 cursor-pointer" ${isChecked ? 'checked' : ''}>` : ''}
                <span class="font-bold text-slate-200 truncate">${LAYER_LABELS[layerId] || layerId}</span>
                ${colorPickerHtml}
            </div>
            <div class="flex items-center gap-1.5 flex-1 justify-end">
                <input type="range" class="rng-layer-op w-24 accent-blue-500 cursor-pointer" min="0" max="1" step="0.05" value="${opVal}">
                <span class="lbl-layer-op w-8 text-right text-[10px] text-slate-400">${Math.round(opVal * 100)}%</span>
            </div>
        `;
        row.querySelector('.inp-border-color')?.addEventListener('input', (e) => {
                    setBordersColor(e.target.value);
        });
        row.querySelector('.inp-states-color')?.addEventListener('input', (e) => {
            setStatesColor(e.target.value);
        });

        row.querySelector('.btn-layer-up')?.addEventListener('click', () => {
            if (idx > 0) {
                [state.layerOrder[idx - 1], state.layerOrder[idx]] = [state.layerOrder[idx], state.layerOrder[idx - 1]];
                applyLayerStyles();
                renderLayerManager();
            }
        });

        row.querySelector('.btn-layer-down')?.addEventListener('click', () => {
            if (idx < state.layerOrder.length - 1) {
                [state.layerOrder[idx + 1], state.layerOrder[idx]] = [state.layerOrder[idx], state.layerOrder[idx + 1]];
                applyLayerStyles();
                renderLayerManager();
            }
        });

        row.querySelector('.chk-layer-vis')?.addEventListener('change', (e) => {
          if (layerId === 'labels') setLabelsVisible(e.target.checked);
          if (layerId === 'borders') setBordersVisible(e.target.checked);
          if (layerId === 'states') setStatesVisible(e.target.checked);
      });

        row.querySelector('.rng-layer-op')?.addEventListener('input', (e) => {
            const v = parseFloat(e.target.value);
            state.layerOpacity[layerId] = v;
            row.querySelector('.lbl-layer-op').innerText = `${Math.round(v * 100)}%`;
            applyLayerStyles();
        });

        container.appendChild(row);
    });
}

// ==========================================
// REPRODUCCIÓN AUTOMÁTICA
// ==========================================
const MS_POR_PASO_MODELO = 700; // 3 h de pronóstico
const MS_POR_PASO_GOES = 250;
const MS_PAUSA_FINAL = 700;
const MIN_CUADROS_GOES = 4;     // Cuadros en memoria para empezar a moverse
let reproduciendo = null;

function pintarBotonPlay(cargando = false) {
    const btn = document.getElementById('btn-play');
    if (!btn) return;
    btn.innerText = reproduciendo ? '⏸' : '▶';
    btn.classList.toggle('animate-pulse', Boolean(reproduciendo) && cargando);
    btn.title = btn.ariaLabel = reproduciendo ? 'Pausar' : 'Reproducir';
}

function detenerReproduccion() {
    if (!reproduciendo) return;
    reproduciendo = null;
    pintarBotonPlay();
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function reproducir(slider) {
    const turno = reproduciendo = {};
    const activa = () => reproduciendo === turno;
    pintarBotonPlay();
    if (state.goesVar !== 'none') return reproducirGoes(slider, activa);

    while (activa()) {
        const siguiente = Number(slider.value) >= Number(slider.max) ? 0 : Number(slider.value) + 1;
        slider.value = String(siguiente);
        // La transición dura todo el paso: el movimiento es continuo. Al volver al inicio, salta.
        await actualizarMapa(false, { duracion: siguiente === 0 ? 0 : MS_POR_PASO_MODELO, adelante: 6, reproduciendo: true });
        await esperar(MS_POR_PASO_MODELO);
    }
}

// Cada cuadro del satélite pesa 1-2 MB: se reproduce lo que ya llegó, saltando lo que falta,
// mientras el resto se descarga. Nunca se detiene a esperar un cuadro.
async function reproducirGoes(slider, activa) {
    const total = state.syncedFrames.length;
    const listo = (i) => cuadroGoesEnMemoria(i) && pasoEnMemoria(state.syncedFrames[i].modelIdx);

    // Al mover el mapa cambia el recorte: se vuelve a precargar para la vista nueva
    let vista = 0;
    const precargarVista = () => {
        const mia = ++vista;
        precargarAnimacionGoes(() => activa() && mia === vista);
    };
    // Igual para el modelo si cambia la variable, el nivel o el viento durante la reproducción
    const pasosModelo = [...new Set(state.syncedFrames.map((f) => f.modelIdx))];
    const valor = (id) => document.getElementById(id).value;
    let seleccion = null;
    precargarVista();
    map.on('moveend', precargarVista);

    while (activa()) {
        const seleccionActual = `${valor('var-select')}_${valor('level-select')}_${state.isWindActive}`;
        if (seleccionActual !== seleccion) {
            seleccion = seleccionActual;
            precargarPasos(pasosModelo);
        }
        const listos = Array.from({ length: total }, (_, i) => i).filter(listo);
        pintarBotonPlay(listos.length < total);
        if (listos.length < Math.min(MIN_CUADROS_GOES, total)) {
            await esperar(100);
            continue;
        }
        const actual = Number(slider.value);
        const siguiente = listos.find((i) => i > actual) ?? listos[0];
        slider.value = String(siguiente);
        await actualizarMapa(false, { reproduciendo: true });
        const despues = listos.find((i) => i > siguiente);
        // Con cuadros faltantes se avanza más despacio, para conservar el ritmo
        await esperar(despues === undefined ? MS_PAUSA_FINAL : Math.min(MS_PAUSA_FINAL, MS_POR_PASO_GOES * (despues - siguiente)));
    }
    map.off('moveend', precargarVista);
}

export function initUI() {
    resetearControlesPorDefecto();
    // Controles de Tiempo Generales
    const sliderTiempo = document.getElementById('time-slider');
    if (sliderTiempo) {
        document.getElementById('btn-time-prev')?.addEventListener('click', () => {
            if (sliderTiempo.value > 0) { sliderTiempo.value--; sliderTiempo.dispatchEvent(new Event('input')); sliderTiempo.dispatchEvent(new Event('change')); }
        });
        document.getElementById('btn-time-next')?.addEventListener('click', () => {
            if (parseInt(sliderTiempo.value) < parseInt(sliderTiempo.max)) { sliderTiempo.value++; sliderTiempo.dispatchEvent(new Event('input')); sliderTiempo.dispatchEvent(new Event('change')); }
        });
        // Arrastrar el slider mueve el mapa en vivo; si faltan datos, espera a que el dedo se detenga
        let esperaArrastre = null;
        let ultimoPedido = null;
        const mostrarPaso = () => {
            clearTimeout(esperaArrastre);
            if (ultimoPedido === sliderTiempo.value) return;
            ultimoPedido = sliderTiempo.value;
            actualizarMapa(false).finally(() => { ultimoPedido = null; });
        };
        const syncStationStyleUI = () => {
          const valores = Boolean(document.getElementById('cfg-station-valores')?.checked ?? true);
          const proportional = Boolean(document.getElementById('cfg-station-proportional')?.checked);
          const colormap = document.getElementById('cfg-station-colormap')?.value || 'default';
          const baseRadius = parseFloat(document.getElementById('cfg-station-radius')?.value ?? '6');
          const zoomScale = Boolean(document.getElementById('cfg-station-zoom-scale')?.checked ?? true);
          const showZeros = Boolean(document.getElementById('cfg-station-show-zeros')?.checked);

          const rawMin = document.getElementById('cfg-station-vmin')?.value;
          const rawMax = document.getElementById('cfg-station-vmax')?.value;
          const vmin = rawMin === '' || rawMin === undefined ? null : Number(rawMin);
          const vmax = rawMax === '' || rawMax === undefined ? null : Number(rawMax);

          const lblRad = document.getElementById('lbl-station-radius');
          if (lblRad) lblRad.innerText = baseRadius.toFixed(1);

          setStationsStyle({
              valores,
              proportional,
              colormap,
              baseRadius: Number.isFinite(baseRadius) ? baseRadius : 6,
              zoomScale,
              showZeros,
              vmin: Number.isFinite(vmin) ? vmin : null,
              vmax: Number.isFinite(vmax) ? vmax : null,
          });
      };

      for (const id of [
          'cfg-station-valores',
          'cfg-station-proportional',
          'cfg-station-colormap',
          'cfg-station-radius',
          'cfg-station-zoom-scale',
          'cfg-station-show-zeros',
          'cfg-station-vmin',
          'cfg-station-vmax',
      ]) {
          const el = document.getElementById(id);
          el?.addEventListener(el.type === 'number' ? 'change' : 'input', syncStationStyleUI);
          el?.addEventListener('change', syncStationStyleUI);
      }        
        sliderTiempo.addEventListener('input', (e) => {
            detenerReproduccion();
            actualizarTextosFecha(e.target.value);
            clearTimeout(esperaArrastre);
            const v = Number(e.target.value);
            const paso = state.goesVar !== 'none' ? state.syncedFrames[v]?.modelIdx : v;
            if (pasoEnMemoria(paso)) mostrarPaso();
            else esperaArrastre = setTimeout(mostrarPaso, 120);
        });
        sliderTiempo.addEventListener('change', mostrarPaso);
        document.getElementById('btn-play')?.addEventListener('click', () => {
            if (reproduciendo) detenerReproduccion();
            else reproducir(sliderTiempo);
        });
    }

    // Modal Config y Paletas
    document.getElementById('colorbar-container')?.addEventListener('click', () => {
        document.getElementById('modal-config').classList.remove('hidden'); document.getElementById('config-colormap-r').focus();
    });
    document.getElementById('btn-config')?.addEventListener('click', () => document.getElementById('modal-config').classList.remove('hidden'));
    document.getElementById('btn-close-config')?.addEventListener('click', () => document.getElementById('modal-config').classList.add('hidden'));

    document.getElementById('config-basemap')?.addEventListener('change', (e) => cargarMapaBase(e.target.value));

    document.getElementById('config-colormap-r')?.addEventListener('change', (e) => {
        let customBuilder = document.getElementById('custom-palette-builder');
        if (e.target.value === 'custom') customBuilder.classList.remove('hidden'); else customBuilder.classList.add('hidden');
        if (state.currentBaseArray) renderizarCalor(state.currentBaseArray, document.getElementById('var-select').value);
    });

    document.getElementById('config-opacity-modal')?.addEventListener('input', (e) => {
        const opacityValue = parseFloat(e.target.value);
        if(document.getElementById('lbl-opacity-modal')) document.getElementById('lbl-opacity-modal').innerText = `${Math.round(opacityValue * 100)}%`;
        if (state.heatLayer) state.heatLayer.setOpacity(opacityValue);
    });

    document.getElementById('config-wind-speed-modal')?.addEventListener('input', (e) => {
        let speed = parseFloat(e.target.value);
        let lbl = speed < 0.01 ? 'Lenta' : (speed > 0.03 ? 'Rápida' : 'Normal');
        if(document.getElementById('lbl-wind-speed-modal')) document.getElementById('lbl-wind-speed-modal').innerText = lbl;
        if (state.isWindActive && state.currentUArray && state.currentVArray) renderizarViento(state.currentUArray, state.currentVArray);
    });

    document.getElementById('model-select')?.addEventListener('change', (e) => {
        detenerReproduccion();
        state.activeModel = e.target.value;
        state.fechaActual = state.fechas?.[state.activeModel] || state.fechaActual;
        state.lastModelIdx = null;
        actualizarMapa(true);
    });

    // Controladores de Variables y Niveles
    document.getElementById('var-select')?.addEventListener('change', (e) => {
        const selectedVar = e.target.value;
        const cSel = document.getElementById('config-colormap-r');
        const dOpt = cSel ? cSel.querySelector('option[value="discrete"]') : null;
        const levelSelect = document.getElementById('level-select');
        const optgroupLevels = document.getElementById('optgroup-levels');
        const optgroupSfc = document.getElementById('optgroup-sfc');

        if(cSel && dOpt) {
            if (selectedVar === 'r' || selectedVar === 'r2m') {
                dOpt.style.display = 'block';
                if (['continuous', 'discrete'].includes(cSel.value)) cSel.value = 'discrete';
            } else {
                dOpt.style.display = 'none';
                if (cSel.value === 'discrete') cSel.value = 'continuous';
            }
        }

        // 1. Clasificación de Variables
        const variablesSoloSuperficie = ['t2m', 'tp', 'msl'];
        const variablesMixtas = ['none', 'w', 'r', 'q'];
        const variablesSoloNiveles = ['vo', 'd', 'conv_q', 'adv_q', 'adv_t'];

        if(levelSelect && optgroupLevels && optgroupSfc) {
            // Guardamos el nivel actual para saber de dónde venimos
            const nivelActual = levelSelect.value;

            if (variablesSoloSuperficie.includes(selectedVar)) {
                            // Caso A: Variable de superficie (t2m, tp, msl), pero se permite elegir
                            // libremente el nivel de la animación del viento (SFC o niveles de presión)
                            optgroupLevels.style.display = 'block';
                            optgroupSfc.style.display = 'block';
                            levelSelect.disabled = false;
                            levelSelect.classList.remove('opacity-50', 'cursor-not-allowed');
                            // Conservamos el levelSelect.value actual sin forzar 'surface'
            }
            else if (variablesSoloNiveles.includes(selectedVar)) {
                // Caso B: Seleccionó una variable estrictamente 3D (ej. Vorticidad)
                optgroupLevels.style.display = 'block';
                optgroupSfc.style.display = 'none';
                levelSelect.disabled = false;
                levelSelect.classList.remove('opacity-50', 'cursor-not-allowed');

                // REGLA SOLICITADA: Si venía de 'surface' (ya sea porque estaba viendo
                // una variable de superficie pura o una mixta en superficie), saltar a 850 hPa.
                if (nivelActual === 'surface') {
                    let opcion850 = Array.from(optgroupLevels.children).find(opt => opt.text.includes('850'));
                    levelSelect.value = opcion850 ? opcion850.value : '2';
                }
                // Si el nivelActual ya era un número (ej. '4' que es 600hPa), no se hace nada
                // y se mantiene ese nivel.
            }
            else if (variablesMixtas.includes(selectedVar)) {
                // Caso C: Seleccionó una variable mixta (ej. Viento, que puede ser 3D o Surface)
                optgroupLevels.style.display = 'block';
                optgroupSfc.style.display = 'block';
                levelSelect.disabled = false;
                levelSelect.classList.remove('opacity-50', 'cursor-not-allowed');

                // En este caso, como la variable admite todos los niveles (incluido 'surface'),
                // simplemente dejamos el levelSelect.value tal como está, sin forzar cambios.
            }
        }

        // Ejecutamos la actualización del mapa con los nuevos parámetros
        actualizarMapa(true);
    });

    document.getElementById('level-select')?.addEventListener('change', () => actualizarMapa(true));

    // Botones de interfaz para ocultar/mostrar paneles
    document.getElementById('btn-hide-ui')?.addEventListener('click', () => {
        // Ocultar barra inferior
        document.getElementById('bottom-bar').classList.add('translate-y-full');
        // Ocultar panel derecho (Perfil y Cronograma)
        document.getElementById('right-panel').classList.add('opacity-0', 'pointer-events-none');
        // Mostrar el botón de restaurar
        document.getElementById('btn-show-ui').classList.remove('hidden');
    });

    document.getElementById('btn-show-ui')?.addEventListener('click', () => {
        // Restaurar barra inferior
        document.getElementById('bottom-bar').classList.remove('translate-y-full');
        // Restaurar panel derecho (Perfil y Cronograma)
        document.getElementById('right-panel').classList.remove('opacity-0', 'pointer-events-none');
        // Ocultar el botón de restaurar
        document.getElementById('btn-show-ui').classList.add('hidden');
    });

    // ==========================================
    // Eventos del Modal de Niveles de Pronosticador
    // ==========================================
    document.getElementById('btn-info-niveles')?.addEventListener('click', () => {
        document.getElementById('modal-niveles').classList.remove('hidden');
    });

    // Cerrar con la "X" superior
    document.getElementById('btn-cerrar-niveles')?.addEventListener('click', () => {
        document.getElementById('modal-niveles').classList.add('hidden');
    });

    // Cerrar con el botón "Entendido" inferior
    document.getElementById('btn-entendido-niveles')?.addEventListener('click', () => {
        document.getElementById('modal-niveles').classList.add('hidden');
    });

    const btnWind = document.getElementById('btn-wind-toggle');
    btnWind?.addEventListener('click', () => {
        state.isWindActive = !state.isWindActive;
        btnWind.innerText = state.isWindActive ? "🌬️ Viento: ON" : "🌬️ Viento: OFF";
        btnWind.className = state.isWindActive ? "px-2 py-0.5 bg-blue-600 hover:bg-blue-500 text-white rounded transition font-bold border border-blue-400" : "px-2 py-0.5 bg-red-600 hover:bg-red-500 text-white rounded transition font-bold border border-red-400";
        actualizarMapa(true);
    });

    iniciarCorte();

    // Constructor Paletas
    document.getElementById('btn-add-stop')?.addEventListener('click', () => {
        let div = document.createElement('div'); div.className = 'flex gap-2 items-center stop-row';
        div.innerHTML = `<input type="number" value="50" class="stop-val w-16 bg-slate-900 border border-slate-600 rounded px-1 py-1 text-xs"><input type="color" value="#00ff00" class="stop-color w-full h-6 bg-transparent border-0 cursor-pointer"><button class="btn-remove-stop text-red-400 hover:text-red-300 font-bold">&times;</button>`;
        document.getElementById('custom-stops-container').appendChild(div);
        div.querySelector('.btn-remove-stop').addEventListener('click', function() { this.parentElement.remove(); });
    });

    document.querySelectorAll('.btn-remove-stop').forEach(btn => btn.addEventListener('click', function() { this.parentElement.remove(); }));

    document.getElementById('btn-apply-custom')?.addEventListener('click', () => {
        let minV = parseFloat(document.getElementById('custom-min').value), maxV = parseFloat(document.getElementById('custom-max').value);
        if (isNaN(minV) || isNaN(maxV) || minV >= maxV) return alert('Rango inválido.');

        let rawStops = [];
        document.querySelectorAll('.stop-row').forEach(row => {
            let val = parseFloat(row.querySelector('.stop-val').value), hex = row.querySelector('.stop-color').value;
            let result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
            let rgb = result ? { r: parseInt(result[1], 16), g: parseInt(result[2], 16), b: parseInt(result[3], 16) } : null;
            if (!isNaN(val) && rgb) { let t = Math.max(0, Math.min(1, (val - minV) / (maxV - minV))); rawStops.push({ val, t, r: rgb.r, g: rgb.g, b: rgb.b, hex }); }
        });
        if (rawStops.length < 2) return alert('Mínimo 2 paradas.');

        rawStops.sort((a, b) => a.val - b.val);
        state.customPaletteMin = minV; state.customPaletteMax = maxV; state.customPaletteStops = rawStops;

        let gStr = 'linear-gradient(to right'; rawStops.forEach(s => gStr += `, ${s.hex} ${Math.round(s.t * 100)}%`); gStr += ')';
        const cbGrad = document.querySelector('#model-colorbar-wrap .cb-gradient');
        if (cbGrad) cbGrad.style.background = gStr;
        if(document.getElementById('cb-min')) document.getElementById('cb-min').innerText = minV + '%';
        if(document.getElementById('cb-max')) document.getElementById('cb-max').innerText = maxV + '%';

        if (state.currentBaseArray) renderizarCalor(state.currentBaseArray, document.getElementById('var-select').value);
    });

    // Inicializar Gestor de Capas en el modal de configuración
    renderLayerManager();

    // Selector de Satélite GOES-19 (OFF / IR / WV)
    const satSelect = document.getElementById('sat-select');
    const btnGlm = document.getElementById('btn-glm-toggle');
    let volverA = null; // Paso del modelo que se veía al encender el satélite
    satSelect?.addEventListener('change', async (e) => {
        detenerReproduccion();
        const wasGoesActive = state.goesVar !== 'none';
        const val = e.target.value;
        const pasoPrevio = Number(sliderTiempo?.value ?? 0);
        state.goesVar = val;

        if (val !== 'none') {
            if (!await initGoesSystem()) {
                state.goesVar = 'none';
                e.target.value = 'none';
                alert('No se pudo cargar el satélite. Inténtalo de nuevo en unos minutos.');
                return;
            }
            const frames = buildSyncedFrames(40);
            if (frames.length > 0 && sliderTiempo) {
                sliderTiempo.min = '0';
                sliderTiempo.max = String(frames.length - 1);
                if (!wasGoesActive) {
                    // Al encender, quedarse en la hora que se estaba viendo. El satélite solo tiene
                    // imágenes hasta ahora: para una hora futura se muestra la más reciente.
                    const frame = cuadroMasCercano(horaDelModelo(pasoPrevio));
                    sliderTiempo.value = String(frame);
                    volverA = { frame, paso: pasoPrevio };
                    state.lastModelIdx = null;
                } else {
                    // Al cambiar entre IR y WV, mantener el frame actual
                    const clamped = Math.max(0, Math.min(Number(sliderTiempo.value), frames.length - 1));
                    sliderTiempo.value = String(clamped);
                }
            }
            if (btnGlm) {
                btnGlm.disabled = false;
                btnGlm.classList.remove('opacity-40', 'cursor-not-allowed');
            }
            drawGoesColorbar(val);
        } else {
            state.lastModelIdx = null;
            if (sliderTiempo) {
                sliderTiempo.min = '0';
                sliderTiempo.max = '40';
                // Volver al paso original o, si se movió el slider, al que corresponde a esa imagen
                const paso = volverA?.frame === pasoPrevio ? volverA.paso : state.syncedFrames[pasoPrevio]?.modelIdx;
                sliderTiempo.value = String(paso ?? 0);
            }
            state.showGLM = false;
            if (btnGlm) {
                btnGlm.disabled = true;
                btnGlm.innerText = '⚡ Rayos: OFF';
                btnGlm.className = 'px-2 py-0.5 bg-slate-700 text-slate-300 rounded transition font-bold border border-slate-600 opacity-40 cursor-not-allowed';
            }
            drawGoesColorbar('none');
        }
        actualizarMapa(!wasGoesActive);
    });

    // Botón Rayos GLM (solo activo cuando GOES está ON)
    btnGlm?.addEventListener('click', () => {
        if (state.goesVar === 'none') return;
        state.showGLM = !state.showGLM;
        animarRayos();
        btnGlm.innerText = state.showGLM ? '⚡ Rayos: ON' : '⚡ Rayos: OFF';
        btnGlm.className = state.showGLM
            ? 'px-2 py-0.5 bg-violet-600 hover:bg-violet-500 text-white rounded transition font-bold border border-violet-400'
            : 'px-2 py-0.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded transition font-bold border border-slate-500';
    });

    // Botón Ríos AC (100% independiente)
    const btnRivers = document.getElementById('btn-rivers-toggle');
    btnRivers?.addEventListener('click', async () => {
        const next = !state.showRivers;
        btnRivers.innerText = next ? '🌊 Ríos: ON' : '🌊 Ríos: OFF';
        btnRivers.className = next
            ? 'px-2 py-0.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded transition font-bold border border-cyan-400'
            : 'px-2 py-0.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded transition font-bold border border-slate-500';
        btnRivers.classList.add('animate-pulse');
        await setRiversVisible(next).finally(() => btnRivers.classList.remove('animate-pulse'));
    });

    // Botón Carreteras Críticas (100% independiente)
    const btnRoads = document.getElementById('btn-roads-toggle');
    btnRoads?.addEventListener('click', async () => {
        const next = !state.showRoads;
        btnRoads.innerText = next ? '🛣️ Vías: ON' : '🛣️ Vías: OFF';
        btnRoads.className = next
            ? 'px-2 py-0.5 bg-amber-600 hover:bg-amber-500 text-white rounded transition font-bold border border-amber-400'
            : 'px-2 py-0.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded transition font-bold border border-slate-500';
        btnRoads.classList.add('animate-pulse');
        await setRoadsVisible(next).finally(() => btnRoads.classList.remove('animate-pulse'));
    });

    // Botón Estaciones Automáticas (100% independiente)
    const btnStations = document.getElementById('btn-stations-toggle');
    btnStations?.addEventListener('click', async () => {
        const next = !state.showStations;
        btnStations.innerText = next ? '📡 Estaciones: ON' : '📡 Estaciones: OFF';
        btnStations.className = next
            ? 'px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded transition font-bold border border-emerald-400'
            : 'px-2 py-0.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded transition font-bold border border-slate-500';
        btnStations.classList.add('animate-pulse');
        await setStationsVisible(next).finally(() => btnStations.classList.remove('animate-pulse'));
    });

    document.getElementById('station-var-select')?.addEventListener('change', (e) => {
        setStationsVariable(e.target.value);
    });

    // Inicializar Centro de Alertas
        initAlertsUI();
}
