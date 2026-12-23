// static/js/meteosaki/firebase.js
// Conexión a Firebase, separada de config.js para poder usarla en páginas sin mapa.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, GoogleAuthProvider } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

export const firebaseConfig = {
    apiKey: "AIzaSyCt-F47o7avnEJx6_WuBX0EO845FTiROWo",
    authDomain: "meteoclima-lab.firebaseapp.com",
    projectId: "meteoclima-lab"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const provider = new GoogleAuthProvider();
