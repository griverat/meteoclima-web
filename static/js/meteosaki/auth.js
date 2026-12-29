// static/js/meteosaki/auth.js

import {
    signInWithPopup,
    signInWithEmailAndPassword,
    onAuthStateChanged,
    signOut
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { doc, getDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { reloadGoesSilently } from "./goes_controller.js";

import { state, auth, db, provider } from "./config.js";
import { cargarMapaBase } from "./mapa.js";
import { actualizarMapa } from "./datos.js";
import { importAesKey } from "./cripto.js";
import { actualizarTextosFecha } from "./interfaz.js";

const btnLogin = document.getElementById('btn-login');
const formEmail = document.getElementById('form-login-email');
const btnLoginEmail = document.getElementById('btn-login-email');
const authErrorEl = document.getElementById('auth-error');

const METEOCLIMA_LOGO = '../static/img/logo.svg';
let sesionIniciada = false;
let unsubscribeEstado = null;
let ultimaLlaveGoesB64 = null;

function mostrarError(msg) {
    if (!authErrorEl) return;
    authErrorEl.innerText = msg;
    authErrorEl.classList.remove('hidden');
}

function limpiarError() {
    if (!authErrorEl) return;
    authErrorEl.innerText = '';
    authErrorEl.classList.add('hidden');
}

function restaurarBotonesLogin() {
    if (btnLogin) {
        btnLogin.innerHTML = "Iniciar sesión con Google";
        btnLogin.disabled = false;
        btnLogin.className = "w-full px-5 py-2.5 bg-blue-600 text-white text-sm font-bold rounded-lg hover:bg-blue-700 transition shadow-lg cursor-pointer flex items-center justify-center gap-3";
    }
    if (btnLoginEmail) {
        btnLoginEmail.innerText = "Iniciar sesión";
        btnLoginEmail.disabled = false;
    }
}

async function obtenerDatosUsuarioPermitido(email) {
    if (!email) return null;
    // Intenta primero con el correo tal cual y luego en minúsculas
    let snap = await getDoc(doc(db, "allowed_users", email));
    if (!snap.exists() && email !== email.toLowerCase()) {
        snap = await getDoc(doc(db, "allowed_users", email.toLowerCase()));
    }
    return snap.exists() ? snap.data() : null;
}

export function initAuth() {
    // 1. Escuchador del estado de autenticación
    onAuthStateChanged(auth, async (user) => {
        if (user) {
            if (sesionIniciada) return;

            limpiarError();
            if (btnLogin) btnLogin.innerText = "Conectando al servidor...";

            try {
                // Consultamos metadatos del modelo y perfil en allowed_users en paralelo
                const [docSnap, allowedUser] = await Promise.all([
                    getDoc(doc(db, "metadatos_modelo", "estado_actual")),
                    obtenerDatosUsuarioPermitido(user.email)
                ]);

                if (!allowedUser) {
                    await signOut(auth);
                    throw new Error("Tu correo no está autorizado en allowed_users.");
                }

                if (!docSnap.exists()) {
                    throw new Error("No hay documento de estado_actual en BD.");
                }

                const data = docSnap.data();
                const fechaEcmwf = data.fecha_disponible_ecmwf || data.fecha_disponible;
                const fechaGfs   = data.fecha_disponible_gfs || fechaEcmwf;

                if (!fechaEcmwf || fechaEcmwf.length < 10) {
                    throw new Error("El formato de fecha_disponible_ecmwf en Firestore es incorrecto. Debe incluir hora (%Y%m%d%H).");
                }

                const [kEcmwf, kGfs, kGoes, kAlertas, kReporte] = await Promise.all([
                    importAesKey(data.llave_aes_ecmwf || data.llave_aes),
                    importAesKey(data.llave_aes_gfs),
                    importAesKey(data.llave_goes),
                    importAesKey(data.llave_alertas),
                    importAesKey(data.llave_reporte),
                ]);

                state.fechas = { ecmwf: fechaEcmwf, gfs: fechaGfs };
                state.fechaActual = fechaEcmwf;
                state.cryptoKey = kEcmwf; // Compatibilidad
                state.keys = {
                    ecmwf: kEcmwf,
                    gfs: kGfs,
                    model: kEcmwf,
                    goes: kGoes,
                    alertas: kAlertas,
                    reporte: kReporte,
                };

                // --- Lógica de Nombre, Foto y Role ---
                const isGoogle = user.providerData.some(p => p.providerId === 'google.com');
                const dbName = allowedUser.nombre || allowedUser.Nombre || allowedUser.name || allowedUser.Name || user.email.split('@')[0];
                const role = String(allowedUser.Role ?? allowedUser.role ?? '').trim();
                const isMeteoclima = role === 'Meteoclima';

                const profileUI = document.getElementById('user-profile');
                const profileName = document.getElementById('profile-name');
                const profileImg = document.getElementById('profile-img');
                const profileLevelIcon = document.getElementById('profile-level-icon');
                const profileLevelName = document.getElementById('profile-level-name');
                const btnInfoNiveles = document.getElementById('btn-info-niveles');
                const btnCrono = document.getElementById('btn-cronograma');

                // Nombre y foto según proveedor
                if (profileName) {
                    profileName.innerText = isGoogle ? (user.displayName || dbName) : dbName;
                }
                if (profileImg) {
                    profileImg.src = (isGoogle && user.photoURL) ? user.photoURL : METEOCLIMA_LOGO;
                    profileImg.classList.remove('hidden');
                }

                // Visibilidad de niveles y cronograma según Role
                if (isMeteoclima) {
                    profileLevelIcon?.classList.remove('hidden');
                    btnInfoNiveles?.classList.remove('hidden');
                    btnCrono?.classList.remove('hidden');
                    if (profileLevelName) {
                        profileLevelName.innerText = allowedUser.nivel || 'Lvl. Pollito';
                    }
                } else {
                    profileLevelIcon?.classList.add('hidden');
                    btnInfoNiveles?.classList.add('hidden');
                    btnCrono?.classList.add('hidden');
                    if (profileLevelName) {
                        profileLevelName.innerText = role || 'Invitado';
                    }
                }

                // Mostrar interfaz principal
                document.getElementById('auth-overlay').style.display = 'none';
                document.getElementById('bottom-bar').classList.remove('translate-y-full');
                document.getElementById('right-panel').classList.remove('opacity-0', 'pointer-events-none');
                profileUI?.classList.remove('hidden');

                sesionIniciada = true;

                // --- Disparadores Iniciales del Mapa ---
                actualizarTextosFecha(0);
                cargarMapaBase(document.getElementById('config-basemap')?.value || 'satellite1');
                await actualizarMapa();
                ultimaLlaveGoesB64 = data.llave_goes || null;

                // Escuchar rotación de llaves en tiempo real sin necesidad de F5
                if (unsubscribeEstado) unsubscribeEstado();
                unsubscribeEstado = onSnapshot(doc(db, "metadatos_modelo", "estado_actual"), async (snap) => {
                    if (!snap.exists()) return;
                    const d = snap.data();

                    const [newEcmwf, newGfs, newAlertas, newReporte] = await Promise.all([
                        importAesKey(d.llave_aes_ecmwf || d.llave_aes),
                        importAesKey(d.llave_aes_gfs),
                        importAesKey(d.llave_alertas),
                        importAesKey(d.llave_reporte),
                    ]);

                    if (newEcmwf) {
                        state.keys.ecmwf = newEcmwf;
                        state.keys.model = newEcmwf;
                        state.cryptoKey = newEcmwf;
                    }
                    if (newGfs)     state.keys.gfs = newGfs;
                    if (newAlertas) state.keys.alertas = newAlertas;
                    if (newReporte) state.keys.reporte = newReporte;

                    if (d.fecha_disponible_ecmwf) state.fechas.ecmwf = d.fecha_disponible_ecmwf;
                    if (d.fecha_disponible_gfs)   state.fechas.gfs = d.fecha_disponible_gfs;

                    if (d.llave_goes && d.llave_goes !== ultimaLlaveGoesB64) {
                        ultimaLlaveGoesB64 = d.llave_goes;
                        state.keys.goes = await importAesKey(d.llave_goes);
                        console.log("🔑 Nueva llave GOES recibida — recargando capa en segundo plano...");
                        await reloadGoesSilently();
                    }
                });

            } catch (error) {
                console.error("Error validando metadatos Auth:", error);
                mostrarError("Error: " + error.message);
                restaurarBotonesLogin();
            }
        } else {
            // Usuario no logueado
            restaurarBotonesLogin();
            document.getElementById('auth-overlay').style.display = 'flex';
            document.getElementById('user-profile')?.classList.add('hidden');
            document.getElementById('btn-cronograma')?.classList.add('hidden');
            sesionIniciada = false;
            if (unsubscribeEstado) {
              unsubscribeEstado();
              unsubscribeEstado = null;
            }
            ultimaLlaveGoesB64 = null;
        }
    });

    // 2. Botón de Cerrar Sesión
    document.getElementById('btn-logout')?.addEventListener('click', () => {
        const btnOut = document.getElementById('btn-logout');
        if (btnOut) btnOut.innerText = "Saliendo...";
        signOut(auth).then(() => {
            window.location.reload();
        }).catch((error) => {
            console.error("Error al cerrar sesión:", error);
            if (btnOut) btnOut.innerText = "Error";
        });
    });

    // 3. Login con Google (Popup)
    btnLogin?.addEventListener('click', () => {
        limpiarError();
        btnLogin.innerText = "Abriendo Google...";
        btnLogin.disabled = true;
        signInWithPopup(auth, provider).catch(err => {
            console.error("Fallo popup Auth:", err);
            mostrarError("No se pudo iniciar sesión con Google.");
            restaurarBotonesLogin();
        });
    });

    // 4. Login con Email y Contraseña
    formEmail?.addEventListener('submit', async (e) => {
        e.preventDefault();
        limpiarError();

        const email = document.getElementById('login-email')?.value.trim();
        const pass = document.getElementById('login-password')?.value;
        if (!email || !pass) return;

        if (btnLoginEmail) {
            btnLoginEmail.innerText = "Verificando...";
            btnLoginEmail.disabled = true;
        }

        try {
            await signInWithEmailAndPassword(auth, email, pass);
        } catch (err) {
            console.error("Fallo login Email/Pass:", err);
            const msg = (err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password' || err.code === 'auth/user-not-found')
                ? "Correo o contraseña incorrectos."
                : `Error al iniciar sesión (${err.code}).`;
            mostrarError(msg);
            restaurarBotonesLogin();
        }
    });
}
