// static/js/meteosaki/viento.js
// Animación de viento: lee u/v directamente de la grilla del modelo en cada cuadro,
// sin reconstruir campos por píxel, así que mover el mapa o cambiar de hora no la reinicia.
import { state, latInicio, latFin, lonInicio, lonFin, dx, dy, width, height } from './config.js';

const DEG = Math.PI / 180;
const VIDA_S = 6;             // Vida máxima de una partícula
const PX_POR_PARTICULA = 500;
const MAX_PARTICULAS = 5000;
const PASO_ESTELA_S = 0.05;   // La estela se desvanece a 20 Hz, sin importar los fps
const DESVANECIDO = 0.05;
const FPS_MINIMOS = 35;        // Si el equipo no llega a esto...
const INTERVALO_LENTO_MS = 30; // ...el viento se dibuja en CPU, a ~30 Hz como máximo

// Mercator "mundo" de Leaflet a zoom 0 (256 px)
const lonAMundo = (lon) => (lon + 180) / 360 * 256;
const latAMundo = (lat) => 128 - Math.log(Math.tan(Math.PI / 4 + lat * DEG / 2)) * 128 / Math.PI;
const mundoALat = (y) => (2 * Math.atan(Math.exp((128 - y) * Math.PI / 128)) - Math.PI / 2) / DEG;

const DOMINIO = {
    x0: lonAMundo(lonInicio), x1: lonAMundo(lonFin),
    y0: latAMundo(latFin), y1: latAMundo(latInicio),
};

const VientoLayer = L.Layer.extend({
    initialize(opciones) {
        L.setOptions(this, opciones);
        this._actual = null;
        this._previo = null;
        this._mezcla = 1;
        this._duracion = 0;
    },

    onAdd(map) {
        this._map = map;
        this._crearCanvas();
        this._animandoZoom = false;
        map.on('zoomanim', this._alAnimarZoom, this);
        map.on('zoomend', this._alTerminarZoom, this);
        document.addEventListener('visibilitychange', this._alCambiarVisibilidad = () => this._reiniciarMedicion());
        this._reiniciarMedicion();
        this._lentas = 0;
        this._ultimo = performance.now();
        this._raf = requestAnimationFrame((t) => this._cuadro(t));
    },

    onRemove(map) {
        cancelAnimationFrame(this._raf);
        document.removeEventListener('visibilitychange', this._alCambiarVisibilidad);
        map.off('zoomanim', this._alAnimarZoom, this);
        map.off('zoomend', this._alTerminarZoom, this);
        L.DomUtil.remove(this._canvas);
    },

    setVelocidad(escala) {
        this.options.velocityScale = escala;
    },

    // duracion > 0 interpola en el tiempo desde el campo anterior hasta el nuevo
    setCampo(u, v, duracion = 0) {
        if (this._actual && this._actual.u === u && this._actual.v === v) return;
        this._previo = duracion > 0 ? this._actual : null;
        this._actual = { u, v };
        this._duracion = duracion / 1000;
        this._mezcla = this._previo ? 0 : 1;
    },

    _alAnimarZoom(e) {
        this._animandoZoom = true;
        const escala = this._map.getZoomScale(e.zoom);
        const origen = this._map._latLngBoundsToNewLayerBounds(this._map.getBounds(), e.zoom, e.center).min;
        L.DomUtil.setTransform(this._canvas, origen, escala);
    },

    _alTerminarZoom() {
        this._animandoZoom = false;
        this._zoomDibujado = null;
    },

    _ajustarTamano() {
        const tam = this._map.getSize();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(tam.x * dpr), h = Math.round(tam.y * dpr);
        if (this._canvas.width === w && this._canvas.height === h) return;
        this._canvas.width = w;
        this._canvas.height = h;
        this._canvas.style.width = `${tam.x}px`;
        this._canvas.style.height = `${tam.y}px`;
        this._dpr = dpr;

        const densidad = L.Browser.mobile ? Math.cbrt(window.devicePixelRatio || 1) : 1;
        const n = Math.min(MAX_PARTICULAS, Math.round(tam.x * tam.y / PX_POR_PARTICULA * densidad));
        this._n = n;
        this._px = new Float64Array(n);
        this._py = new Float64Array(n);
        this._edad = new Float32Array(n).fill(Infinity); // Nacen en el primer cuadro
        this._primera = true;
    },

    _cuadro(t) {
        this._raf = requestAnimationFrame((s) => this._cuadro(s));
        this._medirRitmo(t);
        if (state.equipoLento && t - this._ultimo < INTERVALO_LENTO_MS) return;
        const dt = Math.min(0.1, (t - this._ultimo) / 1000);
        this._ultimo = t;
        if (this._animandoZoom || !this._actual || dt <= 0) return;

        this._ajustarTamano();
        this._seguirMapa();
        if (this._mezcla < 1) {
            this._mezcla = Math.min(1, this._mezcla + dt / this._duracion);
            if (this._mezcla === 1) this._previo = null;
        }
        this._desvanecer(dt);
        this._mover(dt);
    },

    // Cuenta cuadros en ventanas de 2 s para detectar equipos sin GPU utilizable
    _medirRitmo(t) {
        if (state.equipoLento) return;
        this._inicioVentana ??= t;
        this._cuadros++;
        const ms = t - this._inicioVentana;
        if (ms < 2000) return;
        // Dos ventanas lentas seguidas: no es una carga puntual
        this._lentas = this._cuadros * 1000 / ms < FPS_MINIMOS ? this._lentas + 1 : 0;
        this._reiniciarMedicion();
        if (this._lentas === 2) {
            state.equipoLento = true;
            L.DomUtil.remove(this._canvas);
            this._crearCanvas();
        }
    },

    _reiniciarMedicion() {
        this._inicioVentana = null;
        this._cuadros = 0;
    },

    // En equipos lentos el canvas se dibuja en CPU: sin una GPU real, es varias veces más rápido
    _crearCanvas() {
        this._canvas = L.DomUtil.create('canvas', 'leaflet-layer leaflet-zoom-animated', this._map.getPane(this.options.pane));
        this._ctx = this._canvas.getContext('2d', { willReadFrequently: Boolean(state.equipoLento) });
        this._zoomDibujado = null;
        this._ajustarTamano();
    },

    // Mantiene el canvas sobre la vista y arrastra las estelas ya dibujadas
    _seguirMapa() {
        const zoom = this._map.getZoom();
        const origen = this._map.containerPointToLayerPoint([0, 0]);
        const ctx = this._ctx;
        if (zoom !== this._zoomDibujado) {
            ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
        } else if (origen.x !== this._origen.x || origen.y !== this._origen.y) {
            ctx.globalCompositeOperation = 'copy';
            ctx.drawImage(this._canvas, (this._origen.x - origen.x) * this._dpr, (this._origen.y - origen.y) * this._dpr);
            ctx.globalCompositeOperation = 'source-over';
        } else {
            return;
        }
        L.DomUtil.setPosition(this._canvas, origen);
        this._zoomDibujado = zoom;
        this._origen = origen;
    },

    _desvanecer(dt) {
        this._acumulado = (this._acumulado || 0) + dt;
        if (this._acumulado < PASO_ESTELA_S) return;
        this._acumulado %= PASO_ESTELA_S;
        const ctx = this._ctx;
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = `rgba(0,0,0,${DESVANECIDO})`;
        ctx.fillRect(0, 0, this._canvas.width, this._canvas.height);
        ctx.globalCompositeOperation = 'source-over';
    },

    // Al alejar o arrastrar el mapa las partículas seguirían apretadas donde estaba la vista anterior:
    // se pasan a la zona recién descubierta las que hagan falta para que la densidad quede pareja.
    _repartir(x0, y0, x1, y1) {
        const a = this._vista;
        this._vista = { x0, y0, x1, y1 };
        if (!a || (a.x0 === x0 && a.y0 === y0 && a.x1 === x1 && a.y1 === y1)) return;
        const area = (x1 - x0) * (y1 - y0), previa = (a.x1 - a.x0) * (a.y1 - a.y0);
        const comun = Math.max(0, Math.min(x1, a.x1) - Math.max(x0, a.x0)) * Math.max(0, Math.min(y1, a.y1) - Math.max(y0, a.y0));
        if (area < previa * 0.999 || comun > area * 0.9999) return; // Al acercar, las que salen renacen en toda la vista
        const queda = previa / area;
        const px = this._px, py = this._py, edad = this._edad;
        for (let i = 0; i < this._n; i++) {
            const dentro = px[i] >= x0 && px[i] <= x1 && py[i] >= y0 && py[i] <= y1;
            if (dentro && Math.random() < queda) continue;
            let x, y, intentos = 0;
            do {
                x = x0 + Math.random() * (x1 - x0);
                y = y0 + Math.random() * (y1 - y0);
            } while (x > a.x0 && x < a.x1 && y > a.y0 && y < a.y1 && ++intentos < 200);
            px[i] = x;
            py[i] = y;
            edad[i] = Math.random() * VIDA_S;
        }
    },

    _mover(dt) {
        const escala = Math.pow(2, this._map.getZoom());
        const min = this._map.getPixelBounds().min;
        const tam = this._map.getSize();
        const b = this._map.getBounds();

        // Rectángulo visible dentro del dominio, en coordenadas de mundo
        const x0 = Math.max(DOMINIO.x0, min.x / escala), x1 = Math.min(DOMINIO.x1, (min.x + tam.x) / escala);
        const y0 = Math.max(DOMINIO.y0, min.y / escala), y1 = Math.min(DOMINIO.y1, (min.y + tam.y) / escala);
        if (x0 >= x1 || y0 >= y1) return;
        this._repartir(x0, y0, x1, y1);

        // Misma velocidad aparente que leaflet-velocity a 15 fps
        const area = (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest()) * DEG * DEG;
        const vel = 15 * this.options.velocityScale * Math.cbrt(window.devicePixelRatio || 1)
            * Math.pow(area, 0.4) * (256 / 360) * dt;

        const { u: u1, v: v1 } = this._actual;
        const u0 = this._previo?.u, v0 = this._previo?.v;
        const m = this._mezcla, k = escala * this._dpr;
        const ox = min.x * this._dpr, oy = min.y * this._dpr;
        const px = this._px, py = this._py, edad = this._edad;

        const ctx = this._ctx;
        ctx.strokeStyle = this.options.color;
        ctx.lineWidth = this._dpr;
        ctx.beginPath();

        for (let i = 0; i < this._n; i++) {
            let x = px[i], y = py[i];
            if (edad[i] > VIDA_S || x < x0 || x > x1 || y < y0 || y > y1) {
                x = px[i] = x0 + Math.random() * (x1 - x0);
                y = py[i] = y0 + Math.random() * (y1 - y0);
                // Edades iniciales repartidas para que no mueran todas a la vez
                edad[i] = this._primera ? Math.random() * VIDA_S : 0;
            }
            edad[i] += dt;

            const lat = mundoALat(y);
            const fx = (x / 256 * 360 - 180 - lonInicio) / dx, fy = (lat - latInicio) / dy;
            const ix = Math.min(width - 2, Math.max(0, fx | 0)), iy = Math.min(height - 2, Math.max(0, fy | 0));
            const tx = fx - ix, ty = fy - iy;
            const a = iy * width + ix, c = a + width;
            const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty;

            let u = u1[a] * wa + u1[a + 1] * wb + u1[c] * wc + u1[c + 1] * wd;
            let v = v1[a] * wa + v1[a + 1] * wb + v1[c] * wc + v1[c + 1] * wd;
            if (u0) {
                u = u * m + (u0[a] * wa + u0[a + 1] * wb + u0[c] * wc + u0[c + 1] * wd) * (1 - m);
                v = v * m + (v0[a] * wa + v0[a + 1] * wb + v0[c] * wc + v0[c + 1] * wd) * (1 - m);
            }
            // Sin dato (NaN o valor de relleno): la partícula renace en otro punto
            if (!(Math.abs(u) < 1e3 && Math.abs(v) < 1e3)) { edad[i] = Infinity; continue; }

            const f = vel / Math.cos(lat * DEG);
            const nx = x + u * f, ny = y - v * f;
            ctx.moveTo(x * k - ox, y * k - oy);
            ctx.lineTo(nx * k - ox, ny * k - oy);
            px[i] = nx;
            py[i] = ny;
        }
        ctx.stroke();
        this._primera = false;
    },
});

export const crearCapaViento = (opciones) => new VientoLayer(opciones);
