# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "zarr>=3.1", "cryptography"]
# ///
"""Genera la copia de los datos del modelo optimizada para los cortes verticales.

Los archivos actuales (current_model1/{variable}/c/{hora}/{nivel}/0/0) cubren todo el dominio en
un nivel: ideales para el mapa, pero un corte necesita 48 de ellos (~8 MB) y usa solo una línea
de cada uno. Esta copia guarda los mismos datos en teselas de 16x16 puntos con todos los niveles
y variables juntos, así un corte descarga ~0.1 MB.

Es un Zarr v3 con "sharding": un archivo por hora, y el navegador pide solo las teselas que
necesita (HTTP Range). Cada tesela va cifrada con AES-256-GCM y la misma llave de siempre
(12 bytes de IV + contenido). Los metadatos (zarr.json) y el índice de posiciones van sin cifrar:
no contienen valores del pronóstico.

Uso, después de publicar current_model1 y antes de subirlo:

    LLAVE_AES=<llave en base64> uv run scripts/generar_cortes.py current_model1 --corrida 2026122212

--corrida debe ser igual a `fecha_disponible` en Firestore: la página ignora los cortes de otra corrida.
"""
import argparse
import base64
import gzip
import os
import shutil
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import zarr
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from zarr.abc.codec import BytesBytesCodec
from zarr.codecs import BytesCodec, GzipCodec, ShardingCodec
from zarr.codecs.numcodecs import Delta, Shuffle
from zarr.registry import register_codec

VARIABLES = ["r", "q", "u", "v", "w"]
NIVELES = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100]
ALTO, ANCHO = 281, 401
TESELA = 16
SIN_DATO = -32768
# Resolución con que se guarda cada variable: 1/8 (o menos) del escalón que ya traen los datos.
# Al ser potencias de 2, no agregan ruido y comprimen igual que el original.
ESCALAS = {"r": 2.0**-3, "u": 2.0**-7, "v": 2.0**-7, "w": 2.0**-10}


@dataclass(frozen=True)
class CifradoAES(BytesBytesCodec):
    """AES-256-GCM por tesela. La llave no se guarda en los metadatos."""

    is_fixed_size = True
    llave = None

    def to_dict(self):
        return {"name": "meteoclima.aes_gcm", "configuration": {}}

    @classmethod
    def from_dict(cls, data):
        return cls()

    def compute_encoded_size(self, tamano, _spec):
        return tamano + 28

    async def _encode_single(self, datos, spec):
        iv = os.urandom(12)
        return spec.prototype.buffer.from_bytes(iv + AESGCM(self.llave).encrypt(iv, datos.to_bytes(), None))

    async def _decode_single(self, datos, spec):
        b = datos.to_bytes()
        return spec.prototype.buffer.from_bytes(AESGCM(self.llave).decrypt(b[:12], b[12:], None))


register_codec("meteoclima.aes_gcm", CifradoAES)


def leer_capa(raiz, variable, hora, nivel, llave):
    b = (raiz / variable / "c" / str(hora) / str(nivel) / "0" / "0").read_bytes()
    if llave:
        b = AESGCM(llave).decrypt(b[:12], b[12:], None)
    if b[:2] == b"\x1f\x8b":
        b = gzip.decompress(b)
    return np.frombuffer(b, "<f4").reshape(ALTO, ANCHO)


def generar(raiz, salida, corrida, llave, cifrar=True):
    horas = sorted(int(p.name) for p in (raiz / "r" / "c").iterdir())
    if horas != list(range(len(horas))):
        raise SystemExit("Faltan horas en los datos de entrada")
    with ThreadPoolExecutor() as ex:
        def hora(t):
            capas = ex.map(lambda vk: leer_capa(raiz, *vk, llave), [(v, t, k) for v in VARIABLES for k in range(len(NIVELES))])
            return np.stack(list(capas)).reshape(len(VARIABLES), len(NIVELES), ALTO, ANCHO)
        datos = np.stack([hora(t) for t in horas])

    validos = np.isfinite(datos) & (np.abs(datos) < 1e19)
    escala = np.empty((len(VARIABLES), len(NIVELES)))
    for i, v in enumerate(VARIABLES):
        for k in range(len(NIVELES)):
            # La humedad específica cambia miles de veces con la altura: escala propia por nivel
            tope = np.abs(datos[:, i, k][validos[:, i, k]]).max(initial=1e-12)
            escala[i, k] = ESCALAS.get(v) or 2.0 ** np.floor(np.log2(tope / 8000))
            while tope / escala[i, k] > 32000:  # Un extremo inusual: se cede resolución
                escala[i, k] *= 2
    enteros = np.where(validos, np.rint(datos / escala[None, :, :, None, None]), SIN_DATO).astype("<i2")

    CifradoAES.llave = llave
    codecs = [Delta(dtype="<i2"), BytesCodec(), Shuffle(elementsize=2), GzipCodec(level=6)]
    if cifrar:
        codecs.append(CifradoAES())
    temporal = salida.with_name(salida.name + ".parcial")
    shutil.rmtree(temporal, ignore_errors=True)
    completo = lambda n: -(-n // TESELA) * TESELA
    destino = zarr.create_array(
        temporal, shape=enteros.shape, dtype="int16", fill_value=SIN_DATO,
        chunks=(1, len(VARIABLES), len(NIVELES), completo(ALTO), completo(ANCHO)),
        serializer=ShardingCodec(chunk_shape=(1, len(VARIABLES), len(NIVELES), TESELA, TESELA), codecs=codecs, index_location="start"),
        filters=None, compressors=None, dimension_names=["time", "variable", "level", "lat", "lon"],
        attributes={"corrida": corrida, "variables": VARIABLES, "niveles": NIVELES, "escala": escala.tolist()},
    )
    for t in horas:
        destino[t] = enteros[t]

    # Comprobación: lo guardado debe coincidir con la entrada
    lectura = zarr.open_array(temporal, mode="r")
    for t in (horas[0], horas[-1]):
        error = np.abs(lectura[t] * escala[:, :, None, None] - datos[t])[validos[t]]
        limite = np.broadcast_to(escala[:, :, None, None], datos[t].shape)[validos[t]]
        if (error > limite * 0.51).any():
            raise SystemExit("La copia no coincide con los datos originales")
    shutil.rmtree(salida, ignore_errors=True)
    temporal.rename(salida)
    total = sum(p.stat().st_size for p in salida.rglob("*") if p.is_file())
    print(f"{salida}: {len(horas)} horas, {total / 1e6:.0f} MB")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("entrada", type=Path, help="carpeta current_model1")
    p.add_argument("--salida", type=Path, help="por defecto, <entrada>/cortes")
    p.add_argument("--corrida", required=True, help="igual a fecha_disponible, p. ej. 2026122212")
    p.add_argument("--sin-cifrar", action="store_true", help="solo para pruebas locales: NO publicar")
    a = p.parse_args()
    if "LLAVE_AES" not in os.environ:
        raise SystemExit("Falta la variable de entorno LLAVE_AES")
    generar(a.entrada, a.salida or a.entrada / "cortes", a.corrida, base64.b64decode(os.environ["LLAVE_AES"]), not a.sin_cifrar)
