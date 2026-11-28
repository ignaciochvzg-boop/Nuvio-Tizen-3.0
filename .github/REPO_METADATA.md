# Metadatos de visibilidad del repositorio

El rename del repositorio lo ejecuta el **dueño** (GitHub no permite renombrarlo desde
el código). Este archivo reúne lo que hay que aplicar después del rename a
`ignaciochvzg-boop/Nuvio-Tizen-3.0`.

## 1. Rename (acción del dueño)

```bash
gh repo rename Nuvio-Tizen-3.0 --repo ignaciochvzg-boop/NuvioTVSmart
```

GitHub mantiene redirecciones desde el nombre viejo, pero los enlaces directos del fork
(README, `js/config/forkInfo.js`, `package.json`, `scripts/package-tizen.mjs`) ya apuntan
al slug nuevo: tras el rename quedan definitivamente correctos. **No desvincular el fork
del upstream `NuvioMedia/NuvioTVSmart`** (los enlaces de atribución deben seguir ahí).

## 2. Descripción, topics y social preview (acción del dueño)

```bash
gh repo edit ignaciochvzg-boop/Nuvio-Tizen-3.0 \
  --description "Nuvio para Samsung Smart TV 2017 (Tizen 3.0 / Chromium 47) — fork con soporte real para TVs que la versión oficial no soporta" \
  --add-topic tizen \
  --add-topic tizen-3 \
  --add-topic samsung-tv \
  --add-topic smart-tv \
  --add-topic nuvio \
  --add-topic chromium-47 \
  --add-topic wgt
```

Además, subir en **Settings → Social preview** una imagen (recomendado 1280×640) con el
título «Nuvio Tizen 3.0» y el subtítulo del README.

## 3. Verificación post-rename (puede hacerla opencode)

- `grep -rn "ignaciochvzg-boop/NuvioTVSmart" . --include="*" -I | grep -v node_modules | grep -v "^./.git/"`
  → debe quedar vacío (el rename anterior ya dejó el árbol limpio; esta verificación
  confirma que no reaparecieron referencias).
- Los enlaces `NuvioMedia/NuvioTVSmart` (upstream) **no** deben tocarse: son atribución.
- El aviso de actualización de la app usa `FORK_REPO` (`js/config/forkInfo.js`), que ya
  apunta al slug nuevo; `appUpdateService.test.mjs` lo valida por referencia.
