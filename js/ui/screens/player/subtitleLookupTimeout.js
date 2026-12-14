// FASE 4: la busqueda de subtitulos del addon es opcional. Si el proveedor
// tarda o no responde, el reproductor no puede quedarse con el aviso de carga
// para siempre: Home ya pinto el primer frame y las pistas integradas o
// sidecar siguen disponibles. Este limite corta solo la busqueda opcional.
const DEFAULT_TIMEOUT_MS = 8000;

export function raceWithTimeout(promise, timeoutMs = DEFAULT_TIMEOUT_MS, label = "operation") {
  const limit = Math.max(0, Number(timeoutMs) || 0);
  if (!limit) {
    return Promise.resolve(promise);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new Error(`${label} timed out after ${limit} ms`));
    }, limit);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
