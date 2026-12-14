# Pruebas de aceptación — Apps2Samsung (W1–W4)

Estado: pendiente de ejecución en la TV. Marca cada casilla cuando pase.

Prueba 1 confirmada por el dueño el 2026-12-04: el repositorio se añade a
Apps2Samsung y la app se instala correctamente.

TV de referencia: Samsung UN58MU6120, Tizen 3.0 / Chromium 47
(`192.168.1.77`). La app instalada al cerrar W2 es `NuvioTV001` versión
`1.5.2.1`, firmada con el perfil `nuvio-tizen3` y sin lanzar.

## 1. Instalación desde Apps2Samsung

- [x] En Apps2Samsung, **Ajustes > Instalación > Tus fuentes**, añade
      `https://github.com/ignaciochvzg-boop/Nuvio-Tizen-3.0`. La app aparece como
      **Nuvio Tizen 3.0 (lean)** (o dentro de **Nuvio**, variante
      _Tizen 3.0 lean_).
- [x] Instálala: Apps2Samsung descarga `NuvioTV001_1.5.2.wgt`, lo firma para la
      TV y lo instala.

Resultado esperado: la app arranca y funciona igual que la instalada con Tizen
Studio.

## 2. Identidad y versión

- [ ] Tras instalar, `python scripts/sdb_cmd.py 192.168.1.77 "0 vd_applist"`
      muestra `app_id=NuvioTV001`, `app_version=1.5.2.1` y un `install_date`
      nuevo.
- [ ] En Apps2Samsung, el detalle de la app muestra la versión del paquete y el
      package id sigue siendo `NuvioTV001`.

Resultado esperado: no hay dos entradas de Nuvio en la TV; actualizar no borra
sesión, perfiles ni claves.

## 3. Actualización encima y detección de revisión

- [ ] Con una release posterior del fork (p. ej. `v1.5.2-t2`, `.wgt`
      `1.5.2.2`), Apps2Samsung marca **Actualizar** aunque la versión base siga
      siendo 1.5.2.
- [ ] Instala encima desde Apps2Samsung y comprueba que se conservan sesión,
      perfiles, claves y progreso.

Resultado esperado: Apps2Samsung distingue las revisiones por el cuarto
componente `X.Y.Z.R`.

## 4. Aviso dentro de la app

- [ ] Con una versión anterior instalada, al arrancar aparece el aviso de
      versión nueva con **Cómo actualizar**, **Más tarde** y **No avisar de esta
      versión**.
- [ ] **Cómo actualizar** abre la guía con Apps2Samsung como recomendado y Tizen
      Studio como alternativa; el QR abre el README.

Resultado esperado: el aviso interno sigue usando los tags `-tN` y no se rompe
por la versión de 4 componentes.

## 5. Catálogo comunitario (tras fusionar el PR)

- [ ] En Apps2Samsung, la app aparece en **Streaming** dentro de la entrada
      **Nuvio**, variante _Tizen 3.0 lean_.
- [ ] Instálala desde el bundle comunitario y comprueba que no se ofrecen
      fuentes ni addons de contenido preinstalados (solo Cinemeta y
      OpenSubtitles v3).

Resultado esperado: el manifiesto del catálogo instala la misma app y no
duplica la entrada de Nuvio.

## Notas

- No desinstalar entre pruebas: las actualizaciones encima conservan los datos.
- Si una prueba falla, anota el mensaje exacto de Apps2Samsung/TV y la versión
  instalada antes de reintentar.
