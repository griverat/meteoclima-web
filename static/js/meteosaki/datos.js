import {
    state, escalas, traductorSuperficie, MODEL_REPOS, obtenerRangoEscala
} from './config.js';
import { renderStationsFrame } from './estaciones.js';
import { descifrar } from './cripto.js';
import { crearCapaViento } from './viento.js';

import { map, applyLayerStyles } from './mapa.js';
import { actualizarTextosFecha } from './interfaz.js';
import { ForecastRenderer, buildForecastLUT, createHeatCanvasLayer } from './renderizador.js';
import { renderGoesFrame, clearGoesCanvas } from './goes_controller.js';

// Cada capa ocupa ~450 KB en RAM. En móviles se guarda menos para que el navegador no cierre la página.
const MAX_CACHE_CHUNKS = window.matchMedia('(pointer: coarse)').matches ? 130 : 350;
const chunkCache = new Map();
const inFlightRequests = new Map();
const sinDatos = new Set(); // Capas no publicadas o ilegibles: no se vuelven a pedir
const forecastRenderer = new ForecastRenderer();
console.log(`⚡ Motor de renderizado Meteoclima: ${forecastRenderer.mode}`);

function setChunkCache(key, data) {
    if (chunkCache.has(key)) chunkCache.delete(key);
    chunkCache.set(key, data);
    if (chunkCache.size > MAX_CACHE_CHUNKS) {
        // Expulsar la más antigua, salvo la topografía estática 'z'
        for (const oldestKey of chunkCache.keys()) {
            if (oldestKey.endsWith('_z_static')) continue;
            chunkCache.delete(oldestKey);
            break;
        }
    }
}

// ------------------------------------------
// Caché persistente (Cache API): al recargar la página, lo ya visto de la misma corrida no se
// vuelve a descargar. Se guarda cifrado, tal como se publica. Solo existe en HTTPS y localhost.
// ------------------------------------------
const PREFIJO_CACHE = 'meteoclima-modelo-';
const MAX_CACHE_DISCO = 400; // ~70 MB
let cacheDisco = null;

function abrirCacheDisco() {
    if (!('caches' in window) || !state.fechaActual) return Promise.resolve(null);
    cacheDisco ??= (async () => {
        const nombre = PREFIJO_CACHE + state.fechaActual;
        for (const n of await caches.keys()) {
            if (n.startsWith(PREFIJO_CACHE) && n !== nombre) await caches.delete(n);
        }
        const cache = await caches.open(nombre);
        return { cache, total: (await cache.keys()).length };
    })().catch(() => null);
    return cacheDisco;
}

// ==========================================
// 1. DESCARGA Y DESENCRIPTACIÓN (ZARR)
// ==========================================
async function decompressIfGzip(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
        const ds = new DecompressionStream('gzip');
        const stream = new Blob([buffer]).stream().pipeThrough(ds);
        return await new Response(stream).arrayBuffer();
    }
    return buffer;
}

// Traduce variable + nivel de la interfaz a la capa publicada
function ubicarCapa(variableBase, timeIdx, levelIdx) {
    let variableReal = variableBase;
    let indexNivelZarr = levelIdx;

    if (variableReal === 'vel') variableReal = 'w';
    if (levelIdx === 'surface') {
        if (traductorSuperficie[variableBase]) variableReal = traductorSuperficie[variableBase];
        indexNivelZarr = null;
    } else if (['t2m', 'tp', 'msl', 'r2m', 'q2m', 'conv_q2m', 'adv_q2m', 'adv_t2m'].includes(variableBase)) {
        indexNivelZarr = null;
    }

    const modelo = state.activeModel || 'ecmwf';
    const cacheKey = (variableReal === 'z')
        ? `${modelo}_z_static`
        : `${modelo}_${variableReal}_${timeIdx}_${indexNivelZarr ?? 'sfc'}`;
    return { variableReal, indexNivelZarr, cacheKey };
}

// La humedad específica se publica en kg/kg, pero la interfaz y su escala usan g/kg
function aGramosPorKilo(datos) {
    if (datos.some((v) => v > 0.2 && v < 1e19)) return; // Ya está en g/kg
    for (let i = 0; i < datos.length; i++) datos[i] *= 1000;
}

export async function descargarCapa(variableBase, timeIdx, levelIdx = null, prioridad = 'auto') {
    const { variableReal, indexNivelZarr, cacheKey } = ubicarCapa(variableBase, timeIdx, levelIdx);
    const modelo = state.activeModel || 'ecmwf';
    const key = state.keys?.[modelo] || state.cryptoKey;

    // 1. Acierto en caché RAM (0 ms)
    if (chunkCache.has(cacheKey)) {
        const cached = chunkCache.get(cacheKey);
        setChunkCache(cacheKey, cached); // Refrescar LRU
        return cached;
    }

    if (sinDatos.has(cacheKey)) return null;

    // 2. Si ya se está descargando este mismo chunk (ej. por prefetch), reutilizar promesa
    if (inFlightRequests.has(cacheKey)) {
        return inFlightRequests.get(cacheKey);
    }

    const repos = MODEL_REPOS[modelo] || MODEL_REPOS.ecmwf;
    const repoKey = escalas[variableReal] ? escalas[variableReal].repo : 'data1';
    const repoUrl = repos[repoKey] || repos.data1;

    let chunkPath = (indexNivelZarr !== null) ? `c/${timeIdx}/${indexNivelZarr}/0/0` : `c/${timeIdx}/0/0`;
    if (variableReal === 'z') chunkPath = `c/0/0`;

    const url = `https://raw.githubusercontent.com/okasakibot/${repoUrl}/main/${repos.modelDir}/${variableReal}/${chunkPath}`;

    const promise = (async () => {
      try {
          const disco = await abrirCacheDisco();
          let rawBuffer = null;

          const guardada = await disco?.cache.match(url).catch(() => null);
          if (guardada) {
              // Si no se puede descifrar (cambió la llave), se descarga de nuevo
              rawBuffer = await guardada.arrayBuffer()
                  .then((b) => descifrar(b, key)).catch(() => null);
          }

          if (!rawBuffer) {
              const response = await fetch(url, { priority: prioridad });
              if (!response.ok) {
                  if (response.status === 404) sinDatos.add(cacheKey);
                  return null;
              }

              const encryptedBuffer = await response.arrayBuffer();
              if (encryptedBuffer.byteLength <= 12) return null;

              try {
                  rawBuffer = await descifrar(encryptedBuffer, key);
                  if (disco && (guardada || disco.total < MAX_CACHE_DISCO)) {
                      if (!guardada) disco.total++;
                      disco.cache.put(url, new Response(encryptedBuffer)).catch(() => {});
                  }
              } catch {
                  rawBuffer = encryptedBuffer;
              }
          }

          const finalBuffer = await decompressIfGzip(rawBuffer);
          const result = new Float32Array(finalBuffer);
          //if (variableReal === 'q' || variableReal === 'q2m') aGramosPorKilo(result);

          setChunkCache(cacheKey, result);
          return result;
      } catch (netErr) {
          if (netErr instanceof RangeError) sinDatos.add(cacheKey); // Contenido que no es una grilla
          console.error(`[Error de Red] en ${variableReal}:`, netErr);
          return null;
      } finally {
          inFlightRequests.delete(cacheKey);
      }
  })();

  inFlightRequests.set(cacheKey, promise);
  return promise;
}

// ------------------------------------------
// Precarga: pocas descargas a la vez para no competir con lo que el usuario está viendo.
// Cada llamada reemplaza la cola, así lo que ya no interesa no llega a pedirse.
// ------------------------------------------
const MAX_PRECARGAS = 6;
let colaPrecarga = [];
let precargasActivas = 0;

function precargar(capas) {
    colaPrecarga = capas;
    bombearPrecarga();
}

function bombearPrecarga() {
    while (precargasActivas < MAX_PRECARGAS && colaPrecarga.length > 0) {
        const [variable, timeIdx, levelIdx] = colaPrecarga.shift();
        const { cacheKey } = ubicarCapa(variable, timeIdx, levelIdx);
        if (chunkCache.has(cacheKey) || inFlightRequests.has(cacheKey)) continue;
        precargasActivas++;
        descargarCapa(variable, timeIdx, levelIdx, 'low').catch(() => {}).finally(() => {
            precargasActivas--;
            bombearPrecarga();
        });
    }
}

// Capas que necesita el mapa 2D en un paso de tiempo
function capasDelPaso(variable, timeIdx, levelIdx) {
    const capas = [];
    if (variable !== 'w' && variable !== 'none') capas.push([variable, timeIdx, levelIdx]);
    if (state.isWindActive || variable === 'w') capas.push(['u', timeIdx, levelIdx], ['v', timeIdx, levelIdx]);
    return capas;
}

// Precarga silenciosa de los siguientes frames del mapa 2D (variable + viento u/v)
export function prefetchMapa2D(variable, currentTimeIdx, levelIdx, maxTimeIdx, ahead = 2) {
    const capas = [];
    for (let step = 1; step <= ahead; step++) {
        const nextIdx = Number(currentTimeIdx) + step;
        if (nextIdx > maxTimeIdx) break;
        capas.push(...capasDelPaso(variable, nextIdx, levelIdx));
    }
    precargar(capas);
}

// ¿El paso ya está en RAM? Permite mover el slider en vivo sin esperar a la red
export function pasoEnMemoria(timeIdx) {
    const variable = document.getElementById('var-select').value;
    const levelIdx = document.getElementById('level-select').value;
    return capasDelPaso(variable, timeIdx, levelIdx)
        .every((c) => {
            const { cacheKey } = ubicarCapa(...c);
            return chunkCache.has(cacheKey) || sinDatos.has(cacheKey);
        });
}

export function precargarPasos(pasos) {
    const variable = document.getElementById('var-select').value;
    const levelIdx = document.getElementById('level-select').value;
    precargar(pasos.flatMap((t) => capasDelPaso(variable, t, levelIdx)));
}

const DURACION_CAMBIO_MS = 200;
const MAX_PASO_MODELO = 40;
let mapRenderToken = 0;
let avisoCarga = null;

// ==========================================
// 2. ORQUESTADOR PRINCIPAL DE ACTUALIZACIÓN
// ==========================================
export function clearModelHeat() {
    if (state.heatLayer) {
        map.removeLayer(state.heatLayer);
        state.heatLayer = null;
    }
    state.currentBaseArray = null;
    document.getElementById('model-colorbar-wrap')?.classList.add('hidden');
}

// duracion: ms de la transición entre pasos de tiempo. adelante: pasos que se precargan.
// reproduciendo: sin aviso de carga; la reproducción gestiona su propia precarga del satélite.
export async function actualizarMapa(forceModelReload = false, { duracion = DURACION_CAMBIO_MS, adelante = 2, reproduciendo = false } = {}) {
    const myToken = ++mapRenderToken;
    const loadingUI = document.getElementById('loading-indicator');
    // El aviso solo aparece si la carga se nota
    clearTimeout(avisoCarga);
    if (!reproduciendo) avisoCarga = setTimeout(() => loadingUI?.classList.remove('hidden'), 250);
    // Solo se funde entre horas de una misma variable y nivel
    const transicion = forceModelReload ? 0 : duracion;

    const variable = document.getElementById('var-select').value;
    const timeSlider = document.getElementById('time-slider');
    const sliderVal = Number(timeSlider.value);
    const levelIdx = document.getElementById('level-select').value;

    const isGoesMode = state.goesVar !== 'none' && state.syncedFrames.length > 0;
    let effectiveModelIdx = sliderVal;

    try {
        // 1. Disparar render de GOES en paralelo si está activo
        let goesPromise = Promise.resolve();
        if (isGoesMode) {
            const frame = state.syncedFrames[Math.max(0, Math.min(sliderVal, state.syncedFrames.length - 1))];
            effectiveModelIdx = frame ? frame.modelIdx : 0;
            goesPromise = renderGoesFrame(sliderVal, !reproduciendo);
        } else {
            clearGoesCanvas();
        }

        // 2. Optimización: si estamos en modo GOES y el paso del modelo (cada 3h) no cambió, no recargar modelo/viento
        const debeActualizarModelo = forceModelReload || !isGoesMode || effectiveModelIdx !== state.lastModelIdx;

        if (debeActualizarModelo) {
            let uArray = null, vArray = null, baseArray = null;
            const requiereViento = state.isWindActive || variable === 'w';
            const promesas = [];

            promesas.push((variable !== 'w' && variable !== 'none')
                ? descargarCapa(variable, effectiveModelIdx, levelIdx)
                : Promise.resolve(null));

            if (requiereViento) {
                promesas.push(descargarCapa('u', effectiveModelIdx, levelIdx));
                promesas.push(descargarCapa('v', effectiveModelIdx, levelIdx));
            }

            const [resultados] = await Promise.all([Promise.all(promesas), goesPromise]);
            if (myToken !== mapRenderToken) return;

            if (variable === 'w') {
                uArray = resultados[1];
                vArray = resultados[2];
                if (uArray && vArray) {
                    baseArray = new Float32Array(uArray.length);
                    for (let i = 0; i < uArray.length; i++) {
                        baseArray[i] = (!isNaN(uArray[i]) && !isNaN(vArray[i]))
                            ? Math.hypot(uArray[i], vArray[i])
                            : NaN;
                    }
                }
            } else {
                baseArray = resultados[0];
                if (requiereViento) {
                    uArray = resultados[1];
                    vArray = resultados[2];
                }
            }

            state.currentBaseArray = baseArray;
            state.currentUArray = requiereViento ? uArray : null;
            state.currentVArray = requiereViento ? vArray : null;
            state.lastModelIdx = effectiveModelIdx;

            if (variable === 'none' || !baseArray) {
                clearModelHeat();
            } else {
                renderizarCalor(baseArray, variable, transicion);
            }

            if (state.isWindActive && uArray && vArray) {
                renderizarViento(uArray, vArray, transicion);
            } else if (state.windLayer) {
                map.removeLayer(state.windLayer);
                state.windLayer = null;
            }

            if (!(isGoesMode && reproduciendo)) prefetchMapa2D(variable, effectiveModelIdx, levelIdx, MAX_PASO_MODELO, adelante);
        } else {
            await goesPromise;
            if (myToken !== mapRenderToken) return;
        }
        if (state.showStations) {
          renderStationsFrame(sliderVal);
        }
        applyLayerStyles();
    } catch (error) {
        console.error("Error al actualizar el mapa:", error);
    } finally {
        if (myToken === mapRenderToken) {
            clearTimeout(avisoCarga);
            loadingUI?.classList.add('hidden');
            actualizarTextosFecha(sliderVal);
        }
    }
}

// ==========================================
// 3. VIENTO Y MAPA DE CALOR
// ==========================================
export function renderizarViento(uArray, vArray, duracion = 0) {
    const velocityScale = parseFloat(document.getElementById('config-wind-speed-modal')?.value ?? 0.015);
    if (!state.windLayer) {
        state.windLayer = crearCapaViento({ pane: 'windPane', color: 'rgba(255, 255, 255, 0.9)', velocityScale }).addTo(map);
    }
    state.windLayer.setVelocidad(velocityScale);
    state.windLayer.setCampo(uArray, vArray, duracion);
}

export function renderizarCalor(dataArray, variable, duracion = 0) {
    const levelIdx = document.getElementById('level-select')?.value ?? 'surface';
    let { min, max } = obtenerRangoEscala(variable, levelIdx);

    const elCbMin = document.getElementById('cb-min');
    const elCbMax = document.getElementById('cb-max');
    const elModelWrap = document.getElementById('model-colorbar-wrap');
    const cbGradient = elModelWrap ? elModelWrap.querySelector('.cb-gradient') : null;
    const tipoColorR = document.getElementById('config-colormap-r')?.value || 'continuous';

    if (tipoColorR === 'custom' && state.customPaletteStops?.length >= 2) {
        min = state.customPaletteMin;
        max = state.customPaletteMax;
    }

    const span = Math.abs(max - min);
    const dec = span < 0.5 ? 2 : (span < 2 ? 1 : 1);
    if (elCbMin) elCbMin.innerText = Number(min.toFixed(dec)) + (escalas[variable]?.unit || '');
    if (elCbMax) elCbMax.innerText = Number(max.toFixed(dec)) + (escalas[variable]?.unit || '');
    if (elModelWrap) elModelWrap.classList.remove('hidden');

    if (cbGradient) {
        if (['r', 'r2m'].includes(variable) && tipoColorR === 'discrete') cbGradient.style.background = 'linear-gradient(to right, #000000 0%, #000000 60%, #e5f5e0 60%, #a1d99b 70%, #41ab5d 80%, #2b8cbe 90%, #084081 100%)';
        else if (tipoColorR === 'viridis') cbGradient.style.background = 'linear-gradient(to right, #440154, #414487, #2a788e, #22a884, #7ad151, #fde725)';
        else if (tipoColorR === 'plasma') cbGradient.style.background = 'linear-gradient(to right, #0d0887, #6a00a8, #b12a90, #e16462, #fca636, #f0f921)';
        else if (tipoColorR !== 'custom') cbGradient.style.background = 'linear-gradient(to right, #0000ff, #00ffff, #00ff00, #ffff00, #ff0000)';
    }

    const lut = buildForecastLUT(variable, tipoColorR, min, max);
    const fundir = duracion > 0 && state.heatLayer && !state.equipoLento;
    forecastRenderer.setData(dataArray, lut, min, max, fundir ? duracion : 0, () => state.heatLayer?._redraw());

    if (!state.heatLayer) {
        state.heatLayer = createHeatCanvasLayer(forecastRenderer).addTo(map);
    }
    state.heatLayer.setOpacity(1.0);
    forecastRenderer.render(map.getBounds());
}
