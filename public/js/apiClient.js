export function fetchApi(init) {
  const loopback = ['localhost', '127.0.0.1'].includes(location.hostname);
  const endpoint = loopback && window.jarvisLocalApi ? window.jarvisLocalApi : '/api';
  // A URL object also bypasses the string-only fetch interceptor in older HTML.
  return window.fetch(new URL(endpoint, location.origin), init);
}

export function formatearErrorApi(error, status) {
  if (typeof error === 'string' && error.trim() && !error.includes('[object Object]')) return error;
  const causas = {
    TIMEOUT: 'se agotó el tiempo de espera', NETWORK: 'falló la conexión',
    INVALID_RESPONSE: 'respuesta no válida', HTTP_400: 'petición rechazada (HTTP 400)',
    HTTP_429: 'cuota agotada (HTTP 429)', HTTP_413: 'petición demasiado grande (HTTP 413)',
    MISSING_MODEL: 'falta configurar el modelo', MISSING_API_KEY: 'falta configurar la clave'
  };
  const attempts = Array.isArray(error?.attempts) ? error.attempts : [];
  const lines = attempts.filter(a => typeof a?.provider === 'string' && typeof a.code === 'string').map(a => {
    const name = {gemini:'Gemini',groq:'Groq',local:'Modelo local'}[a.provider] || 'Proveedor';
    const reason = Object.hasOwn(causas,a.code) ? causas[a.code] : a.code.replace(/^HTTP_/, 'HTTP ');
    const detail = typeof a.detail === 'string' && !a.detail.includes('[object Object]') ? ' — ' + a.detail : '';
    return name + ': ' + reason + detail;
  });
  if (lines.length) return 'No se pudo completar la extracción. ' + lines.join('; ') + '.';
  if (error?.code === 'INVALID_CONTEXT') return 'Faltan datos válidos para preparar la propuesta.';
  if (error?.code === 'INVALID_CONFIGURATION') {
    const detail = typeof error.detail === 'string' ? error.detail.trim() : '';
    return detail ? 'Revisa la configuración del proveedor. ' + detail : 'Revisa la configuración del proveedor.';
  }
  return status === 401 ? 'Sesión expirada. Vuelve a iniciar sesión.' :
    'No se pudo completar la petición' + (status ? ' (HTTP ' + status + ').' : '.');
}
